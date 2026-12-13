/**
 * 명세서 물질화 upsert 가 라인의 단가 미등록 수량(229)을 함께 넣는다 — 없으면 NULL(근거 미기록), 0 은 0 그대로.
 */
import type { Pool } from 'pg';
import { BillingStatementRepository } from '../../../data/repositories/billing-statement-repository';

test('upsert: 라인마다 unpriced_quantity 를 7번째 값으로 넣고, 없으면 NULL', async () => {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const client = {
        query: async (sql: string, params?: unknown[]) => { calls.push({ sql, params }); return { rows: [{ id: 7 }] }; },
        release: () => undefined,
    };
    const repo = new BillingStatementRepository({ connect: async () => client } as unknown as Pool);
    await repo.upsert('user', 'u1', '2026-12-01', '2027-01-01', 0, [
        { kind: 'llm.external', rate_key: 'hasa:m', unit: 'token_in', quantity: 300, usd_micros: 0, unpriced_quantity: 300 },
        { kind: 'llm.external', rate_key: 'free:m', unit: 'token_in', quantity: 50, usd_micros: 0, unpriced_quantity: 0 },
        { kind: 'llm.external', rate_key: 'old:m', unit: 'token_in', quantity: 5, usd_micros: 0 },
    ]);
    const lineInserts = calls.filter((c) => c.sql.startsWith('INSERT INTO billing_statement_lines'));
    expect(lineInserts[0].sql).toContain('unpriced_quantity');
    expect(lineInserts.map((c) => c.params?.[6])).toEqual([300, 0, null]);
    expect(calls.at(-1)?.sql).toBe('COMMIT');
});
