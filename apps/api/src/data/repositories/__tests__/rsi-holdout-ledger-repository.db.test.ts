/**
 * rsi_holdout_ledger(244) — 실제 Postgres 에서 적기·요약·노출 조회와 표의 제약, 마이그레이션의 멱등·되돌리기를 본다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { RsiHoldoutLedgerRepository, type HoldoutExposure } from '../rsi-holdout-ledger-repository';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;
const MIGRATIONS = resolve(__dirname, '../../../../../../db/migrations');
const FILE = '244_rsi_holdout_ledger.sql';
const PREFIX = 'rsi-ledger-test';

const entry = (over: Partial<HoldoutExposure> = {}): HoldoutExposure => ({
    split: 'sealed', caseId: `${PREFIX}:a`, caseHash: 'h1', exposedTo: 'eval:rsi', exposure: 'evaluation', purpose: "봉인 평가 'quote'", ...over,
});

describeWithDb('rsi_holdout_ledger (실제 Postgres)', () => {
    let pool: Pool;
    let repo: RsiHoldoutLedgerRepository;
    const clean = () => pool.query('DELETE FROM rsi_holdout_ledger WHERE case_id LIKE $1', [`${PREFIX}:%`]);
    const mine = <T extends { caseId: string }>(rows: T[]): T[] => rows.filter((r) => r.caseId.startsWith(PREFIX));

    beforeAll(async () => {
        pool = new Pool({ connectionString });
        repo = new RsiHoldoutLedgerRepository(pool);
        await clean();
    });
    afterEach(clean);
    afterAll(() => pool?.end());

    test('적은 대로 남고 시각은 DB 가 채운다', async () => {
        await repo.record([entry({ candidateId: 'c1', runId: 'r1' }), entry({ split: 'anchor', caseId: `${PREFIX}:b` })]);
        const { rows } = await pool.query('SELECT * FROM rsi_holdout_ledger WHERE case_id LIKE $1 ORDER BY case_id', [`${PREFIX}:%`]);
        expect(rows).toEqual([
            expect.objectContaining({ split: 'sealed', case_hash: 'h1', exposed_to: 'eval:rsi', exposure: 'evaluation', purpose: "봉인 평가 'quote'", candidate_id: 'c1', run_id: 'r1' }),
            expect.objectContaining({ split: 'anchor', candidate_id: null, run_id: null }),
        ]);
        expect(rows[0].exposed_at).toBeInstanceOf(Date);
    });

    test('한 건이라도 어긋나면 아무것도 적지 않는다', async () => {
        await expect(repo.record([entry(), entry({ purpose: '' })])).rejects.toThrow();
        expect(mine(await repo.summarize())).toEqual([]);
    });

    test('본문 노출과 평가를 따로 세고, 같은 실행의 평가는 한 번으로 센다', async () => {
        await repo.record([entry({ runId: 'r1' }), entry({ runId: 'r1' }), entry({ runId: 'r2' }), entry({ caseId: `${PREFIX}:b`, exposure: 'disclosure', exposedTo: 'reviewer' })]);
        expect(mine(await repo.summarize())).toEqual([
            expect.objectContaining({ caseId: `${PREFIX}:b`, disclosures: 1, evaluations: 0 }),
            expect.objectContaining({ caseId: `${PREFIX}:a`, disclosures: 0, evaluations: 2 }),
        ]);
        expect((await repo.listDisclosed()).filter((k) => k.startsWith(PREFIX))).toEqual([`${PREFIX}:b`]);
    });

    test('마이그레이션은 두 번 돌려도 되고, 되돌리면 표가 사라진다', async () => {
        const client: PoolClient = await pool.connect();
        const exists = async (): Promise<boolean> => (await client.query("SELECT to_regclass('rsi_holdout_ledger') AS t")).rows[0].t !== null;
        try {
            await client.query('BEGIN');
            await client.query(readFileSync(resolve(MIGRATIONS, FILE), 'utf8'));
            await client.query(readFileSync(resolve(MIGRATIONS, FILE), 'utf8'));
            await client.query(readFileSync(resolve(MIGRATIONS, 'rollbacks', FILE), 'utf8'));
            expect(await exists()).toBe(false);
            await client.query(readFileSync(resolve(MIGRATIONS, FILE), 'utf8'));
            expect(await exists()).toBe(true);
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });
});
