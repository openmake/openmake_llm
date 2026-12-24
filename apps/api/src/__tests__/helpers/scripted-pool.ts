import type { Pool } from 'pg';

type Result = { rows: unknown[]; rowCount?: number };

/**
 * 정해 둔 결과를 차례로 돌려주는 pool — 저장소가 보낸 문장을 보는 단위 시험용.
 * `calls` 는 트랜잭션 제어와 계정 잠금(data/active-account-lock)을 뺀 문장이고, `tx` 는 트랜잭션 연결에서 돈 문장 전부다(순서 그대로).
 */
export function scriptedPool(results: Result[], ownerActive = true) {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const tx: string[] = [];
    const query = jest.fn(async (sql: string, params: unknown[] = []) => { calls.push({ sql, params }); return results.shift() ?? { rows: [], rowCount: 0 }; });
    const client = {
        query: async (sql: string, params?: unknown[]) => {
            tx.push(sql);
            if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [], rowCount: null };
            if (sql.includes('JOIN users')) return { rows: [{ is_active: ownerActive }], rowCount: 1 };
            return query(sql, params);
        },
        release: () => undefined,
    };
    return { pool: { query, connect: async () => client } as unknown as Pool, calls, tx };
}
