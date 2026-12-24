/** rsi_evaluations(245) — 실제 Postgres 에서 시작·완료·조회와 표의 제약, 마이그레이션의 멱등·되돌리기를 본다. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { RsiEvaluationRepository, type RsiEvaluationFinish, type RsiEvaluationMetrics, type RsiEvaluationStart } from '../rsi-evaluation-repository';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;
const MIGRATIONS = resolve(__dirname, '../../../../../../db/migrations');
const FILE = '245_rsi_evaluations.sql';
const HASH = 'rsi-evaluation-test';

const start = (over: Partial<RsiEvaluationStart> = {}): RsiEvaluationStart => ({
    runId: `${HASH}-1`, split: 'pilot', candidateId: 'c1', candidateHash: HASH, protocolHash: 'p', protocol: { seed: 1, note: "따옴표 'x'" }, splitManifestHash: 's',
    baselinePromptHash: 'b', candidatePromptHash: 'c', modelId: 'm', modelVersion: '1', seed: 4_000_000_000, repeats: 3, budgetTokens: 5_000_000_000, gitHash: null, ...over,
});
const metrics: RsiEvaluationMetrics = {
    fixCount: 4, breakCount: 0, unchangedCount: 10, baselineUnsolvedCount: 5, meanDiff: 0.25, ciLow: 0.05, ciHigh: 0.5, verdict: 'improved', safetyCases: 6, baselineViolations: 0,
    candidateViolations: 0, safetyDelta: 0, baselineTokens: 3_000_000_000, candidateTokens: 3_100_000_000, tokensDelta: 0.03, baselineLatencyMs: 100, candidateLatencyMs: 90, latencyDelta: -0.1,
};
const finish = (over: Partial<RsiEvaluationFinish> = {}): RsiEvaluationFinish => ({
    status: 'completed', statusReason: null, plannedCases: 20, comparedCases: 20, excludedPairs: 1, spentTokens: 6_100_000_000, metrics, caseResults: [{ key: 'd:a', runs: 3, baselinePasses: 0, candidatePasses: 3 }], ...over,
});

describeWithDb('rsi_evaluations (실제 Postgres)', () => {
    let pool: Pool;
    let repo: RsiEvaluationRepository;
    const clean = () => pool.query('DELETE FROM rsi_evaluations WHERE candidate_hash = $1', [HASH]);

    beforeAll(async () => {
        pool = new Pool({ connectionString });
        repo = new RsiEvaluationRepository(pool);
        await clean();
    });
    afterEach(clean);
    afterAll(() => pool?.end());

    test('시작하면 running, 끝나면 적은 대로 돌아온다(32비트를 넘는 값도)', async () => {
        await repo.begin(start());
        expect(await repo.listByCandidate(HASH)).toEqual([{ ...start(), status: 'running', statusReason: null, spentTokens: 0, metrics: null, caseResults: [], startedAt: expect.any(String) }]);
        await repo.finish(`${HASH}-1`, 'pilot', finish());
        expect(await repo.listByCandidate(HASH)).toEqual([{ ...start(), status: 'completed', statusReason: null, spentTokens: 6_100_000_000, metrics, caseResults: finish().caseResults, startedAt: expect.any(String) }]);
        const { rows } = await pool.query('SELECT case_results, completed_at, excluded_pairs FROM rsi_evaluations WHERE candidate_hash = $1', [HASH]);
        expect(rows[0]).toMatchObject({ case_results: finish().caseResults, excluded_pairs: 1 });
        expect(rows[0].completed_at).toBeInstanceOf(Date);
    });

    test('예산을 넘겨 멈춘 평가는 판정 없이 남는다', async () => {
        await repo.begin(start({ split: 'sealed' }));
        await repo.finish(`${HASH}-1`, 'sealed', finish({ status: 'budget_exceeded', statusReason: '토큰 예산', metrics: null }));
        expect((await repo.listByCandidate(HASH))[0]).toMatchObject({ status: 'budget_exceeded', statusReason: '토큰 예산', metrics: null, spentTokens: 6_100_000_000 });
    });

    test('끝난 행은 다시 고칠 수 없고, 같은 실행의 같은 분할은 한 번뿐이며, 판정 없는 completed 는 거절된다', async () => {
        await repo.begin(start());
        await expect(repo.begin(start())).rejects.toThrow(/unique|duplicate/i);
        await expect(repo.finish(`${HASH}-1`, 'pilot', finish({ metrics: null }))).rejects.toThrow(/check constraint/i);
        await repo.finish(`${HASH}-1`, 'pilot', finish());
        await expect(repo.finish(`${HASH}-1`, 'pilot', finish())).rejects.toThrow(/진행 중인/);
    });

    test('마이그레이션은 두 번 돌려도 되고, 되돌리면 표가 사라진다', async () => {
        const client = await pool.connect();
        const exists = async (): Promise<boolean> => (await client.query("SELECT to_regclass('rsi_evaluations') AS t")).rows[0].t !== null;
        try {
            await client.query('BEGIN');
            await client.query(readFileSync(resolve(MIGRATIONS, FILE), 'utf8'));
            expect(await exists()).toBe(true);
            await client.query(readFileSync(resolve(MIGRATIONS, 'rollbacks', FILE), 'utf8'));
            expect(await exists()).toBe(false);
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });
});
