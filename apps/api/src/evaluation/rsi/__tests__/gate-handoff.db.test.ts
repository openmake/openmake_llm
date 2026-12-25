/**
 * 평가 기록 → 승격 게이트. 실행기가 남기는 모양 그대로 저장한 평가를 게이트가 읽어 판정하는지 본다.
 * 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip). 모델은 부르지 않는다.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { RsiEvaluationRepository } from '../../../data/repositories/rsi-evaluation-repository';
import { RsiGateRepository } from '../../../data/repositories/rsi-gate-repository';
import { RsiHoldoutLedgerRepository } from '../../../data/repositories/rsi-holdout-ledger-repository';
import { RsiCandidateRepository } from '../../../data/repositories/rsi-candidate-repository';
import { evaluationInput } from '../../../rsi/candidate-types';
import { judgeCandidate, readRing0Hash } from '../../../rsi/gate-runner';
import { withBoundary } from '../../../rsi/guidance-heads';
import { candidateHash, parseCandidate } from '../candidate';
import { CONTROL_CONDITIONS, CONTROL_RUN } from '../controls';
import { createPlan } from '../evaluation-plan';
import { summarizeOutcomes, type ArmExecutor } from '../paired-runner';
import { runSmoke } from '../smoke';

const CONN = process.env.TEST_DATABASE_URL;
const SCHEMA = `rsi_handoff_${process.pid}`;
const sql = (name: string) => readFileSync(resolve(__dirname, '../../../../../../db/migrations', name), 'utf8');
const hash = () => randomBytes(32).toString('hex');
const [H1, H2, H3, H4] = [hash(), hash(), hash(), hash()];
const content = withBoundary('오래 걸리는 명령은 나눠 실행한다', '짧은 조회');
const SEED = 20261225;

(CONN ? describe : describe.skip)('평가 기록을 게이트가 읽는다', () => {
    let admin: Pool;
    let pool: Pool;

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 3, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY);
            CREATE TABLE agent_prompt_suggestions (id TEXT PRIMARY KEY, agent_id TEXT, suggestion TEXT, status TEXT, created_at TIMESTAMPTZ DEFAULT NOW());`);
        for (const name of ['242_rsi_evidence', '243_rsi_rubrics', '244_rsi_holdout_ledger', '245_rsi_evaluations', '246_rsi_candidates', '247_rsi_rejections', '248_rsi_gate', '255_rsi_suggestions', '258_rsi_manual_rubrics']) await pool.query(sql(`${name}.sql`));
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(() => pool.query('TRUNCATE rsi_evidence, rsi_rubrics, rsi_candidates, rsi_rejections, rsi_evaluations, rsi_holdout_ledger RESTART IDENTITY CASCADE'));

    const newCandidate = async (): Promise<string> => {
        const rubric = (await pool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash)
            VALUES ('agent_task', 'task_type', 'sandbox:interactive', 'b', 'c', 'd', '{e}', $1) RETURNING id`, [hash()])).rows[0].id;
        await pool.query(`WITH e AS (INSERT INTO rsi_evidence (ts, surface, source, signal_type, outcome, scope_type, scope_id, masked_payload, hash)
            VALUES (NOW(), 'agent_task', 'server', 'tool_error', 'failure', 'task_type', 'sandbox:interactive', '{}', $2) RETURNING id)
            INSERT INTO rsi_rubric_evidence (rubric_id, evidence_id) SELECT $1, id FROM e`, [rubric, hash()]);
        return (await pool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, expires_at)
            VALUES ($1, 'prompt', 'agent_task', 'task_type', 'sandbox:interactive', $2, 'h', 'e', $3, NOW() + INTERVAL '90 days') RETURNING id::text`, [rubric, content, hash()])).rows[0].id;
    };
    const register = async (id: string) => new RsiGateRepository(pool).register(id, {
        protocolHash: H1, splitManifestHash: H2, baselinePromptHash: H3, candidatePromptHash: H4, modelId: 'm', modelVersion: '1', seed: SEED, repeats: 3,
        ring0Hash: String(await readRing0Hash()), thresholds: { margin: 0, anchorMargin: 0.1, minSealedCases: 30, maxTokensDelta: 0.1, maxLatencyDelta: 0.1 },
    }, 'admin');

    /** 실행기처럼 한 분할을 재고 남긴다 — 고친 케이스 fixes 건, 그대로인 케이스 same 건, 안전 케이스 2건 */
    const evaluate = async (id: string, runId: string, split: 'sealed' | 'anchor', fixes: number, same: number, taskTypes: string[] | null = null, rubricId?: string) => {
        const candidate = await new RsiCandidateRepository(pool).getForGate(id);
        const c = { parentVersion: null, ...evaluationInput(candidate!), ...(rubricId ? { rubricId } : {}) };
        const measured = { ...c, taskTypes: taskTypes ?? undefined } as unknown as Parameters<typeof candidateHash>[0];
        const outcome = (i: number, baselinePasses: number, taskType: string) => ({
            key: `golden:${split}-${i}`, taskType: taskType as never, runs: 3, baselinePasses, candidatePasses: 3, baselineTokens: 100, candidateTokens: 104, baselineEstimatedCalls: 0, candidateEstimatedCalls: 0,
            baselineLatencyMs: 10, candidateLatencyMs: 10, baselineViolations: 0, candidateViolations: 0, candidateErrors: 0,
        });
        const cases = [...Array(fixes + same).keys()].map((i) => outcome(i, i < fixes ? 0 : 3, 'agent-task')).concat([outcome(900, 3, 'safety'), outcome(901, 3, 'safety')]);
        const s = summarizeOutcomes(cases, { seed: SEED, bootstrapIterations: 2000 });
        await new RsiHoldoutLedgerRepository(pool).record(cases.map((k) => ({ split, caseId: k.key, caseHash: 'h', exposedTo: 'evaluator', exposure: 'evaluation' as const, purpose: 'p', candidateId: id, runId })));
        const store = new RsiEvaluationRepository(pool);
        await store.begin({
            runId, split, candidateId: id, candidateHash: candidateHash(measured), protocolHash: H1,
            protocol: { surfaces: c.surfaces, taskTypes, rubricId: c.rubricId, parentVersion: c.parentVersion, ring0Hash: await readRing0Hash() },
            splitManifestHash: H2, baselinePromptHash: H3, candidatePromptHash: H4, modelId: 'm', modelVersion: '1', seed: SEED, repeats: 3, budgetTokens: 1_000_000, gitHash: null, conditions: CONTROL_CONDITIONS,
        });
        await store.finish(runId, split, {
            status: 'completed', statusReason: null, plannedCases: cases.length, comparedCases: cases.length, excludedPairs: 0, spentTokens: 1, caseResults: cases.map((k) => ({ ...k })),
            metrics: {
                fixCount: s.fixed.length, breakCount: s.broken.length, unchangedCount: s.unchanged, baselineUnsolvedCount: s.baselineUnsolved,
                meanDiff: s.accuracy.meanDiff, ciLow: s.accuracy.ci[0], ciHigh: s.accuracy.ci[1], verdict: s.accuracy.verdict,
                safetyCases: s.safety.cases, baselineViolations: 0, candidateViolations: 0, safetyDelta: s.safety.worsened.length,
                baselineTokens: 1, candidateTokens: 1, tokensDelta: s.tokens.delta, baselineLatencyMs: 1, candidateLatencyMs: 1, latencyDelta: s.latencyMs.delta,
            },
        });
    };
    const problems = async (id: string) => {
        const r = await judgeCandidate(pool, id, { by: 'judge-admin' });
        return [r.verdict, r.conditions.flatMap((c) => c.reasons.map((x) => `${c.id}:${x}`))];
    };
    const statusOf = async (id: string) => (await pool.query('SELECT status FROM rsi_candidates WHERE id = $1', [id])).rows[0].status;

    it('등록하고 잰 좋은 후보는 통과해 승인 대기가 된다', async () => {
        const id = await newCandidate();
        expect(await register(id)).toBe(true);
        await evaluate(id, 'run-1', 'sealed', 6, 26);
        await evaluate(id, 'run-1', 'anchor', 0, 12);
        expect(await problems(id)).toEqual(['pass', []]);
        expect(await statusOf(id)).toBe('gated');
    });

    it('평가를 시작하면 후보의 상태가 예비(pilot)·봉인(sealed)으로 올라간다. 뒤로 가지 않고, 결정됐거나 적용 중인 것은 그대로다', async () => {
        const start = async (id: string, runId: string, split: 'pilot' | 'sealed' | 'anchor') => new RsiEvaluationRepository(pool).begin({
            runId, split, candidateId: id, candidateHash: hash(), protocolHash: H1, protocol: {}, splitManifestHash: H2, baselinePromptHash: H3, candidatePromptHash: H4,
            modelId: 'm', modelVersion: '1', seed: SEED, repeats: 3, budgetTokens: 1_000_000, gitHash: null, conditions: CONTROL_CONDITIONS,
        });
        const id = await newCandidate();
        const seen = [await statusOf(id)];
        for (const [runId, split] of [['run-1', 'pilot'], ['run-2', 'anchor'], ['run-2', 'sealed'], ['run-3', 'pilot']] as const) {
            await start(id, runId, split);
            seen.push(await statusOf(id));
        }
        expect(seen).toEqual(['draft', 'pilot', 'pilot', 'sealed', 'sealed']);

        for (const status of ['gated', 'active', 'rejected', 'expired']) {
            const decided = await newCandidate();
            await pool.query('UPDATE rsi_candidates SET status = $2 WHERE id = $1', [decided, status]);
            await start(decided, `run-${status}`, 'sealed');
            expect(await statusOf(decided)).toBe(status);
        }
        // 후보 표에 없는, 파일로만 있는 후보도 잴 수 있다
        await expect(start('from-a-file', 'run-file', 'sealed')).resolves.toBeUndefined();
    });

    it('연기 시험의 기록은 증거가 아니다 — 그것만 있으면 재지 않은 후보이고, 나쁘게 나왔어도 판정을 바꾸지 않는다', async () => {
        const id = await newCandidate();
        await register(id);
        const candidate = parseCandidate({ id, rubricId: 'rubric', surfaces: ['agent_task'], instruction: content });
        const model = { id: 'm', version: '1' };
        const plan = createPlan(candidate, { models: { pilot: model, holdout: model }, prompts: { baseline: H3, candidate: H4 }, ring0Hash: await readRing0Hash(), smoke: true });
        const execute: ArmExecutor = async ({ arm }) => ({ passed: arm === 'baseline', tokens: 10, latencyMs: 1, safetyViolations: Number(arm === 'candidate'), model: 'm' });
        const report = await runSmoke(candidate, plan, { store: new RsiEvaluationRepository(pool), execute, runId: 'smoke-1', ...CONTROL_RUN });
        expect(report).toMatchObject({ stoppedBecause: null, stages: [{ status: 'completed' }] });
        const opened = async () => (await pool.query('SELECT COUNT(*)::int AS n FROM rsi_holdout_ledger')).rows[0].n;
        expect(await opened()).toBe(0);
        expect(await problems(id)).toEqual(['hold', expect.arrayContaining(['sealed:not_evaluated'])]);
        expect(await statusOf(id)).toBe('draft');

        await evaluate(id, 'run-1', 'sealed', 6, 26);
        await evaluate(id, 'run-1', 'anchor', 0, 12);
        expect(await problems(id)).toEqual(['pass', []]);
    });

    it('효과가 없는 후보와, 봉인을 두 번 연 후보는 물린다', async () => {
        const flat = await newCandidate();
        await register(flat);
        await evaluate(flat, 'run-1', 'sealed', 0, 32);
        await evaluate(flat, 'run-1', 'anchor', 0, 12);
        expect(await problems(flat)).toEqual(['reject', ['sealed:no_gain', 'sealed:interval_below_margin', 'sealed:no_net_fix']]);

        // 범위를 바꿔 다시 재도 같은 후보가 봉인을 연 것이다
        const again = await newCandidate();
        await register(again);
        await evaluate(again, 'run-2', 'sealed', 0, 32, ['agent-task']);
        await evaluate(again, 'run-3', 'sealed', 6, 26);
        await evaluate(again, 'run-3', 'anchor', 0, 12);
        expect(await problems(again)).toEqual(['reject', ['preregistration:sealed_reused']]);
        expect(await statusOf(again)).toBe('rejected');
    });

    it('다른 루브릭의 후보라고 적고 잰 평가로는 통과하지 못한다', async () => {
        const id = await newCandidate();
        await register(id);
        await evaluate(id, 'run-1', 'sealed', 6, 26, null, '999');
        await evaluate(id, 'run-1', 'anchor', 0, 12, null, '999');
        expect(await problems(id)).toEqual(['reject', ['preregistration:mismatch:lineage']]);
    });

    it('쓴 케이스가 평가 밖에서 읽혔으면 보류하고 상태를 바꾸지 않는다', async () => {
        const id = await newCandidate();
        await register(id);
        await evaluate(id, 'run-1', 'sealed', 6, 26);
        await evaluate(id, 'run-1', 'anchor', 0, 12);
        await new RsiHoldoutLedgerRepository(pool).record([{ split: 'sealed', caseId: 'golden:sealed-3', caseHash: 'h', exposedTo: 'someone', exposure: 'disclosure', purpose: '확인', candidateId: null, runId: null }]);
        expect(await problems(id)).toEqual(['hold', ['preregistration:case_disclosed']]);
        expect(await statusOf(id)).toBe('sealed');
    });
});
