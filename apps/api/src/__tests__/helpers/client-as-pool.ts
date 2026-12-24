import type { Pool, PoolClient } from 'pg';

const NESTED: Readonly<Record<string, string>> = {
    BEGIN: 'SAVEPOINT repo_tx',
    COMMIT: 'RELEASE SAVEPOINT repo_tx',
    ROLLBACK: 'ROLLBACK TO SAVEPOINT repo_tx',
};

/**
 * 시험이 연 트랜잭션 안의 연결 하나를 저장소의 pool 로 준다 — 일회용 스키마를 ROLLBACK 으로 걷는 시험용.
 * 저장소가 여는 트랜잭션은 세이브포인트로 바꿔, 저장소의 COMMIT 이 시험의 트랜잭션을 끝내지 않게 한다.
 * @param client 연결을 얻은 뒤에 읽도록 함수로 받는다(beforeAll 전에 pool 을 만들 수 있다)
 */
export function clientAsPool(client: () => PoolClient): Pool {
    const query = (sql: string, params?: unknown[]) => client().query(NESTED[sql] ?? sql, params);
    return { query, connect: async () => ({ query, release: () => undefined }) } as unknown as Pool;
}
