import type { Pool, PoolClient } from 'pg';

/** COMMIT 을 붙잡아 두는 pool — 커밋되지 않은 트랜잭션과 겹치는 순서를 기다림 없이 만든다 */
export interface HeldCommitPool {
    pool: Pool;
    /** 트랜잭션이 COMMIT 에 닿았다 */
    reached: Promise<void>;
    /** 붙잡은 COMMIT 을 보낸다 */
    release: () => void;
}

export function heldCommitPool(real: Pool): HeldCommitPool {
    let [arrive, release] = [() => {}, () => {}];
    const reached = new Promise<void>((resolve) => { arrive = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    const connect = async () => {
        const client = await real.connect();
        const query = async (sql: string, params?: unknown[]) => {
            if (sql === 'COMMIT') { arrive(); await released; }
            return client.query(sql, params);
        };
        return { query, release: () => client.release() } as unknown as PoolClient;
    };
    return { pool: { connect, query: real.query.bind(real) } as unknown as Pool, reached, release };
}

/** 사용자 행의 잠금을 기다리는 연결이 생길 때까지 — DB 시험은 파일을 하나씩 돌리므로(--runInBand) 다른 시험의 대기와 섞이지 않는다 */
export async function waitsForUserRow(pool: Pool): Promise<void> {
    for (let i = 0; i < 200; i++) {
        const { rows } = await pool.query(
            `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%users%'`);
        if (rows.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('사용자 행의 잠금을 기다리는 연결이 없다');
}
