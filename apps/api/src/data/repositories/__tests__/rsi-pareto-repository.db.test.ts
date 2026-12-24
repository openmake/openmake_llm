/** rsi_pareto_archive(250) — 실제 Postgres 에서 보관·밀려남·되풀이, 봉인이 탐색 요약에 나오지 않는지, 표의 제약과 마이그레이션의 멱등·되돌리기를 본다. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { CONTROL_CONDITIONS } from '../../../evaluation/rsi/controls';
import { placeOnFront, toParetoPoint } from '../../../evaluation/rsi/pareto';
import { readPilotDirections } from '../../../evaluation/rsi/pilot-direction';
import { loadSplitManifest, splitManifestHash } from '../../../evaluation/rsi/split-manifest';
import { RsiEvaluationRepository, type RsiEvaluationMetrics, type RsiEvaluationStart } from '../rsi-evaluation-repository';
import { RsiParetoRepository, type ParetoEntry } from '../rsi-pareto-repository';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;
const MIGRATIONS = resolve(__dirname, '../../../../../../db/migrations');
const FILE = '250_rsi_pareto_archive.sql';
const HASH = 'rsi-pareto-test';
const MODEL = `${HASH}-model`;

describeWithDb('rsi_pareto_archive (실제 Postgres)', () => {
    let pool: Pool;
    let evaluations: RsiEvaluationRepository;
    let repo: RsiParetoRepository;
    const clean = async () => {
        await pool.query('DELETE FROM rsi_pareto_archive WHERE candidate_hash = $1', [HASH]);
        await pool.query('DELETE FROM rsi_evaluations WHERE candidate_hash = $1', [HASH]);
    };
    const evaluate = async (name: string, m: Partial<RsiEvaluationMetrics>, over: Partial<RsiEvaluationStart> = {}, status: 'completed' | 'invalid' = 'completed'): Promise<void> => {
        const start: RsiEvaluationStart = {
            runId: `${HASH}-${name}`, split: 'pilot', candidateId: name, candidateHash: HASH, protocolHash: 'p', protocol: { surfaces: ['chat'], taskTypes: null, excludeStrata: ['browser'] },
            splitManifestHash: splitManifestHash(loadSplitManifest()), baselinePromptHash: 'b', candidatePromptHash: 'c', modelId: MODEL, modelVersion: '1', seed: 1, repeats: 2, budgetTokens: 1, gitHash: null, conditions: CONTROL_CONDITIONS, ...over,
        };
        await evaluations.begin(start);
        const metrics: RsiEvaluationMetrics = {
            fixCount: 5, breakCount: 1, unchangedCount: 6, baselineUnsolvedCount: 4, meanDiff: 0.2, ciLow: 0.05, ciHigh: 0.35, verdict: 'improved', safetyCases: 1, baselineViolations: 0, candidateViolations: 0,
            safetyDelta: 0, baselineTokens: 10, candidateTokens: 10, tokensDelta: 0, baselineLatencyMs: 1, candidateLatencyMs: 1, latencyDelta: 0, ...m,
        };
        await evaluations.finish(start.runId, start.split, {
            status, statusReason: null, plannedCases: 1, comparedCases: 1, excludedPairs: 0, spentTokens: 1, metrics: status === 'completed' ? metrics : null, caseResults: [],
        });
    };
    const archive = () => repo.archivePending(toParetoPoint, placeOnFront);
    const mine = (entries: ParetoEntry[]) => entries.filter((e) => e.candidateHash === HASH).map((e) => [e.candidateId, e.status, e.dominatedBy]);

    beforeAll(async () => {
        pool = new Pool({ connectionString });
        evaluations = new RsiEvaluationRepository(pool);
        repo = new RsiParetoRepository(pool);
        await clean();
        await archive(); // 다른 시험이 남긴 것이 있으면 먼저 넣어 수가 섞이지 않게
    });
    afterEach(clean);
    afterAll(() => pool?.end());

    test('끝까지 잰 탐색·봉인만 한 번씩 넣고, 나중 후보가 앞의 후보를 밀어내면 무엇에 밀렸는지 남긴다', async () => {
        await evaluate('first', {});
        await evaluate('broken', {}, {}, 'invalid');
        await evaluate('anchor', {}, { split: 'anchor' });
        await evaluate('smoke', { meanDiff: 1 }, { protocol: { surfaces: ['chat'], taskTypes: null, excludeStrata: ['browser'], smoke: { cases: 3 } } });
        await evaluate('again', { meanDiff: 0.9 }, { split: 'sealed', protocol: { surfaces: ['chat'], taskTypes: null, excludeStrata: ['browser'], reevaluation: { expiresAt: '2027-03-25T00:00:00.000Z' } } });
        expect(await archive()).toBe(1);
        await evaluate('better', { meanDiff: 0.4, ciLow: 0.3, ciHigh: 0.5, tokensDelta: -0.2 });
        await evaluate('sealed', { meanDiff: 0.1, ciLow: 0.05, ciHigh: 0.15 }, { split: 'sealed' });
        expect(await archive()).toBe(2);
        expect(await archive()).toBe(0);
        expect(mine(await repo.list('pilot'))).toEqual([['first', 'dominated', `${HASH}-better`], ['better', 'front', null]]);
        expect(mine(await repo.list('sealed'))).toEqual([['sealed', 'front', null]]);
        const { rows } = await pool.query('SELECT left_front_at, tokens_gain, context FROM rsi_pareto_archive WHERE candidate_hash = $1 ORDER BY id', [HASH]);
        expect(rows.map((r) => r.left_front_at !== null)).toEqual([true, false, false]);
        expect(rows[1]).toMatchObject({ tokens_gain: 0.2, context: { modelId: MODEL, surfaces: ['chat'] } });
    });

    test('두 곳에서 함께 보관해도 한 번씩만 들어간다', async () => {
        for (let i = 0; i < 4; i++) await evaluate(`p${i}`, { meanDiff: 0.1 * (i + 1), ciLow: 0.09 * (i + 1), ciHigh: 0.11 * (i + 1) });
        const counts = await Promise.all([archive(), archive(), archive()]);
        expect(counts.reduce((a, b) => a + b, 0)).toBe(4);
        expect(mine(await repo.list('pilot')).map((e) => e[1])).toEqual(['dominated', 'dominated', 'dominated', 'front']);
    });

    test('제안기에 나가는 탐색 방향에는 봉인 결과와 다른 분할로 잰 결과가 없다', async () => {
        await evaluate('seen', {});
        await archive();
        const before = (await readPilotDirections(pool)).filter((d) => d.modelId === MODEL);
        await evaluate('hidden', { meanDiff: 0.6, ciLow: 0.5, ciHigh: 0.7, tokensDelta: -0.5 }, { split: 'sealed' });
        await evaluate('stale', { meanDiff: 0.6, ciLow: 0.5, ciHigh: 0.7, tokensDelta: -0.5 }, { splitManifestHash: 'old' });
        await archive();
        expect(before).toHaveLength(1);
        expect((await readPilotDirections(pool)).filter((d) => d.modelId === MODEL)).toEqual(before);
    });

    test('밀렸다고 적으면 무엇에 밀렸는지도 있어야 한다', async () => {
        const insert = (status: string, by: string | null) => pool.query(
            `INSERT INTO rsi_pareto_archive (run_id, split, candidate_id, candidate_hash, context_key, context, accuracy_gain, safety_gain, tokens_gain, latency_gain, accuracy_headroom, safety_headroom, status, dominator_run)
             VALUES ('x', 'pilot', 'c', $1, 'k', '{}', 0, 0, 0, 0, true, true, $2, $3)`, [HASH, status, by]);
        await expect(insert('dominated', null)).rejects.toThrow(/check/i);
        await expect(insert('front', 'baseline')).rejects.toThrow(/check/i);
        await expect(insert('dominated', 'baseline')).resolves.toBeDefined();
    });

    test('마이그레이션은 두 번 돌려도 되고, 되돌리면 표가 사라진다', async () => {
        const client = await pool.connect();
        const exists = async (): Promise<boolean> => (await client.query("SELECT to_regclass('rsi_pareto_archive') AS t")).rows[0].t !== null;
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
