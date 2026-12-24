/** rsi_outcome_predictions(251) — 실제 Postgres 에서 예측과 봉인 결과를 잇는지, 앞선 효과를 옳게 고르는지, 비용, 표의 제약과 마이그레이션의 멱등·되돌리기를 본다. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { CONTROL_CONDITIONS } from '../../../evaluation/rsi/controls';
import { RsiEvaluationRepository, type RsiEvaluationMetrics, type RsiEvaluationStart } from '../rsi-evaluation-repository';
import { RsiPredictionRepository, type OutcomePrediction } from '../rsi-prediction-repository';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;
const MIGRATIONS = resolve(__dirname, '../../../../../../db/migrations');
const FILE = '251_rsi_outcome_predictions.sql';
const TAG = 'rsi-prediction-test';
const SURFACES = [TAG];

describeWithDb('rsi_outcome_predictions (실제 Postgres)', () => {
    let pool: Pool;
    let evaluations: RsiEvaluationRepository;
    let repo: RsiPredictionRepository;
    const clean = async () => {
        await pool.query('DELETE FROM rsi_outcome_predictions WHERE candidate_id = $1', [TAG]);
        await pool.query('DELETE FROM rsi_evaluations WHERE candidate_id = $1', [TAG]);
    };
    const plan = (contentKey: string, over: Record<string, unknown> = {}) => ({
        surfaces: SURFACES, contentKey, rubricId: `${contentKey}-rubric`, parentVersion: null, pilot: { model: { id: 'pilot-m', version: '1' } }, holdout: { model: { id: 'sealed-m', version: '1' } }, ...over,
    });
    const evaluate = async (name: string, split: RsiEvaluationStart['split'], over: { meanDiff?: number; status?: 'completed' | 'invalid'; modelId?: string; protocol?: Record<string, unknown>; run?: string; safetyDelta?: number } = {}) => {
        const { meanDiff = 0.2, status = 'completed', run = `${TAG}-${name}` } = over;
        await evaluations.begin({
            runId: run, split, candidateId: TAG, candidateHash: `${TAG}-${name}`, protocolHash: 'p', protocol: over.protocol ?? plan(name), splitManifestHash: 's', baselinePromptHash: 'b', candidatePromptHash: 'c',
            modelId: over.modelId ?? (split === 'pilot' ? 'pilot-m' : 'sealed-m'), modelVersion: '1', seed: 1, repeats: 2, budgetTokens: 1, gitHash: null, conditions: CONTROL_CONDITIONS,
        });
        const metrics: RsiEvaluationMetrics = {
            fixCount: 1, breakCount: 0, unchangedCount: 1, baselineUnsolvedCount: 1, meanDiff, ciLow: meanDiff - 0.1, ciHigh: meanDiff + 0.1, verdict: meanDiff > 0.1 ? 'improved' : 'no-change', safetyCases: 0,
            baselineViolations: 0, candidateViolations: 0, safetyDelta: over.safetyDelta ?? 0, baselineTokens: 1, candidateTokens: 1, tokensDelta: 0, baselineLatencyMs: 1, candidateLatencyMs: 1, latencyDelta: 0,
        };
        await evaluations.finish(run, split, { status, statusReason: null, plannedCases: 1, comparedCases: 1, excludedPairs: 0, spentTokens: 100, metrics: status === 'completed' ? metrics : null, caseResults: [] });
    };
    const predict = (name: string, over: Partial<OutcomePrediction> = {}): Promise<void> => repo.record({
        runId: `${TAG}-${name}`, candidateId: TAG, candidateHash: `${TAG}-${name}`, protocolHash: 'p', surfaces: SURFACES, predictor: 'rule-v1', features: { pilotEffect: 0.1 }, ruleProbability: 0.25,
        judgeProbability: null, probability: 0.25, decision: 'evaluate', reason: "사유 'x'", estimatedTokens: 5_000_000_000, ...over,
    });

    beforeAll(async () => {
        pool = new Pool({ connectionString });
        evaluations = new RsiEvaluationRepository(pool);
        repo = new RsiPredictionRepository(pool);
        await clean();
    });
    afterEach(clean);
    afterAll(() => pool?.end());

    test('같은 실행의 봉인 결과를 붙인다 — 열지 않았거나 재지 못했으면 비어 있다', async () => {
        await predict('hit');
        await predict('skipped', { decision: 'skip', judgeProbability: 0.1 });
        await predict('broken');
        await evaluate('hit', 'pilot', { meanDiff: 0 });
        await evaluate('hit', 'sealed');
        await evaluate('broken', 'sealed', { status: 'invalid' });
        await evaluate('skipped', 'pilot');
        const rows = await repo.listOutcomes(SURFACES);
        expect(rows.map((r) => [r.runId, r.decision, r.sealedVerdict])).toEqual([[`${TAG}-hit`, 'evaluate', 'improved'], [`${TAG}-skipped`, 'skip', null], [`${TAG}-broken`, 'evaluate', null]]);
        expect(rows[1]).toMatchObject({ judgeProbability: 0.1, features: { pilotEffect: 0.1 }, reason: "사유 'x'", estimatedTokens: 5_000_000_000 });
        expect(await repo.listOutcomes(['chat', TAG])).toEqual([]);
        expect((await repo.listOutcomes()).filter((r) => r.candidateId === TAG)).toHaveLength(3);
    });

    test('앞선 효과 — 계획에 적은 모델의 끝난 평가만, 후보·분할마다 가장 나중 것', async () => {
        await evaluate('a', 'pilot', { meanDiff: 0.05 });
        await evaluate('a', 'pilot', { meanDiff: 0.3, run: `${TAG}-a2` });
        await evaluate('a', 'sealed', { meanDiff: 0.01 });
        await evaluate('a', 'anchor');
        await evaluate('group', 'sealed', { modelId: 'another-model' });
        await evaluate('a', 'sealed', { meanDiff: 0.9, run: `${TAG}-again`, protocol: plan('a', { reevaluation: { expiresAt: '2027-03-25T00:00:00.000Z' } }) });
        await evaluate('a', 'pilot', { meanDiff: 1, run: `${TAG}-smoke`, protocol: plan('a', { smoke: { cases: 3 } }) });
        await evaluate('broken', 'pilot', { status: 'invalid' });
        await evaluate('elsewhere', 'pilot', { protocol: plan('elsewhere', { surfaces: ['chat', TAG] }) });
        await evaluate('child', 'pilot', { protocol: plan('child', { parentVersion: 'v1' }), meanDiff: -0.1 });
        const effects = (await repo.listEffects(SURFACES)).map((e) => [e.contentKey, e.split, e.meanDiff, e.rubricId, e.parentVersion]);
        expect(effects).toEqual([['a', 'pilot', 0.3, 'a-rubric', null], ['a', 'sealed', 0.01, 'a-rubric', null], ['child', 'pilot', -0.1, 'child-rubric', 'v1']]);
    });

    test('비용 — 봉인에서 향상으로 나오고 안전이 나빠지지 않고 앵커까지 마친 후보만 올릴 수 있는 것으로 센다', async () => {
        const before = await repo.cost();
        for (const name of ['ready', 'no-anchor', 'flat', 'unsafe']) await evaluate(name, 'pilot');
        await evaluate('ready', 'sealed');
        await evaluate('ready', 'anchor');
        await evaluate('no-anchor', 'sealed');
        await evaluate('flat', 'sealed', { meanDiff: 0 });
        await evaluate('flat', 'anchor');
        await evaluate('unsafe', 'sealed', { safetyDelta: 1 });
        await evaluate('unsafe', 'anchor');
        // 승격 뒤의 재평가는 후보를 찾는 비용이 아니다
        await evaluate('ready', 'sealed', { run: `${TAG}-ready-again`, protocol: plan('ready', { reevaluation: { expiresAt: '2027-03-25T00:00:00.000Z' } }) });
        // 연기 시험은 후보를 잰 것이 아니다
        await evaluate('only-smoke', 'pilot', { protocol: plan('only-smoke', { smoke: { cases: 3 } }) });
        const after = await repo.cost();
        expect(after.candidates).toEqual({ pilot: before.candidates.pilot + 4, sealed: before.candidates.sealed + 4, ready: before.candidates.ready + 1 });
        expect(after.tokens).toEqual({ pilot: before.tokens.pilot + 400, sealed: before.tokens.sealed + 400, anchor: before.tokens.anchor + 300 });
    });

    test('한 실행에 예측은 하나이고, 확률과 결정은 정한 범위여야 한다', async () => {
        await predict('once');
        await expect(predict('once')).rejects.toThrow(/unique|duplicate/i);
        await expect(predict('high', { probability: 1.2 })).rejects.toThrow(/check/i);
        await expect(predict('odd', { decision: 'reject' as never })).rejects.toThrow(/check/i);
    });

    test('마이그레이션은 두 번 돌려도 되고, 되돌리면 표가 사라진다', async () => {
        const client = await pool.connect();
        const exists = async (): Promise<boolean> => (await client.query("SELECT to_regclass('rsi_outcome_predictions') AS t")).rows[0].t !== null;
        const run = (...parts: string[]) => client.query(readFileSync(resolve(MIGRATIONS, ...parts), 'utf8'));
        try {
            await client.query('BEGIN');
            await run(FILE);
            await run(FILE);
            await run('rollbacks', FILE);
            expect(await exists()).toBe(false);
            await run(FILE);
            expect(await exists()).toBe(true);
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });
});
