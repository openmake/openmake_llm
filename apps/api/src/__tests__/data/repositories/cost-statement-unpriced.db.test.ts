/**
 * 명세서의 단가 미등록 수량 — 실제 Postgres 의미 검증(229).
 * 원장 meta.rateSource=unpriced 행만 미등록으로 센다(DB 단가표에 0 으로 등록한 명시적 0·근거 이전 행은 세지 않는다).
 * 물질화 라인의 unpriced_quantity 는 NULL(이 열 이전) 허용, 음수·수량 초과는 CHECK 로 거절.
 * 한 연결의 트랜잭션 안에서만 쓰고 끝나면 ROLLBACK(마이그레이션이 적용된 DB 전제 — CI Gate 1.5). TEST_DATABASE_URL 이 없으면 skip.
 */
import { Pool, type PoolClient } from 'pg';
import { CostLedgerRepository } from '../../../data/repositories/cost-ledger-repository';
import { BillingStatementRepository } from '../../../data/repositories/billing-statement-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('명세서 단가 미등록 수량 (트랜잭션 + ROLLBACK)', () => {
    let pool: Pool; let client: PoolClient;
    let ledger: CostLedgerRepository; let statements: BillingStatementRepository;
    const from = new Date('2031-01-01T00:00:00Z'); const to = new Date('2031-02-01T00:00:00Z');
    const at = new Date('2031-01-15T00:00:00Z');
    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 1 });
        client = await pool.connect();
        await client.query('BEGIN');
        ledger = new CostLedgerRepository(client as unknown as Pool);
        statements = new BillingStatementRepository(client as unknown as Pool);
    });
    afterAll(async () => { await client?.query('ROLLBACK').catch(() => undefined); client?.release(true); await pool?.end(); });

    const row = (rateKey: string, quantity: number, cost: number, meta: Record<string, unknown>, key: string) => ledger.insert({
        userId: 'unpriced-u1', orgId: null, kind: 'llm.external', rateKey, unit: 'token_in', quantity, usdMicrosPerUnit: quantity ? cost / quantity : 0,
        costUsdMicros: cost, costOwner: 'byok', meta, idempotencyKey: `unpriced-test:${key}`, occurredAt: at,
    });

    it('미등록 행만 세고, 명시적 0·근거 이전 행·단가 있는 행은 세지 않는다', async () => {
        await row('hasa:m', 300, 0, { rateSource: 'unpriced' }, 'a');
        await row('hasa:m', 20, 0, { rateSource: 'unpriced' }, 'b');
        await row('free:m', 50, 0, { rateSource: 'db_exact' }, 'c');
        await row('old:m', 5, 0, {}, 'd');
        await row('mixed:m', 30, 0, { rateSource: 'unpriced' }, 'e');
        await row('mixed:m', 10, 900, { rateSource: 'db_exact' }, 'f');
        const lines = await ledger.summarizeBySubject('user', 'unpriced-u1', from, to);
        const by = Object.fromEntries(lines.map((l) => [l.rate_key, [Number(l.quantity), Number(l.cost_usd_micros), Number(l.unpriced_quantity)]]));
        expect(by).toEqual({ 'hasa:m': [320, 0, 320], 'free:m': [50, 0, 0], 'old:m': [5, 0, 0], 'mixed:m': [40, 900, 30] });
    });

    it('물질화 라인: 미등록 수량을 읽고, 이 열 이전 라인은 NULL 그대로', async () => {
        const h = await client.query<{ id: number }>(
            `INSERT INTO billing_statements (subject_type, subject_id, period_start, period_end, total_usd_micros) VALUES ('user', 'unpriced-u1', '2031-01-01', '2031-02-01', 0) RETURNING id`);
        const id = h.rows[0].id;
        await client.query(`INSERT INTO billing_statement_lines (statement_id, kind, rate_key, unit, quantity, usd_micros, unpriced_quantity) VALUES ($1, 'llm.external', 'hasa:m', 'token_in', 320, 0, 320)`, [id]);
        await client.query(`INSERT INTO billing_statement_lines (statement_id, kind, rate_key, unit, quantity, usd_micros) VALUES ($1, 'llm.external', 'old:m', 'token_in', 5, 0)`, [id]);
        const saved = await statements.get('user', 'unpriced-u1', '2031-01-01');
        const by = Object.fromEntries((saved?.lines ?? []).map((l) => [l.rate_key, l.unpriced_quantity === null ? null : Number(l.unpriced_quantity)]));
        expect(by).toEqual({ 'hasa:m': 320, 'old:m': null });
    });

    it.each([
        ['음수', -1],
        ['수량 초과', 6],
    ])('물질화 라인 CHECK: %s 는 거절', async (_label, unpriced) => {
        const h = await client.query<{ id: number }>(
            `INSERT INTO billing_statements (subject_type, subject_id, period_start, period_end, total_usd_micros) VALUES ('org', $1, '2031-01-01', '2031-02-01', 0) RETURNING id`, [`unpriced-o-${unpriced}`]);
        await client.query('SAVEPOINT chk');
        await expect(client.query(
            `INSERT INTO billing_statement_lines (statement_id, kind, rate_key, unit, quantity, usd_micros, unpriced_quantity) VALUES ($1, 'llm.external', 'x:m', 'token_in', 5, 0, $2)`,
            [h.rows[0].id, unpriced])).rejects.toThrow();
        await client.query('ROLLBACK TO SAVEPOINT chk');
    });
});
