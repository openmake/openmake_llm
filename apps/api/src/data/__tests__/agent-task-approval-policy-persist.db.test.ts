/**
 * 작업 행의 승인 정책 저장(setApprovalPolicy) — 실제 Postgres. TEST_DATABASE_URL 이 없으면 skip 한다(일회용 컨테이너 전용).
 * 디스패치가 실행마다 부르므로(대기열 진입 시점 저장) 값 쓰기·비우기·같은 값이면 쓰지 않기를 실제 SQL 로 본다.
 *  ① 값 쓰기 · null 로 비우기(지정 없음 = 실행기 기본값)
 *  ② 같은 값이면 행을 갱신하지 않는다(xmin 그대로 — 새 작업의 NULL → NULL 같은 헛쓰기 없음) · updated_at 도 건드리지 않는다
 *     (부팅 복구가 대기열 증발분의 updated_at 을 대기 등록 시각으로 쓴다)
 *  ③ 다른 작업 행은 그대로
 *  ④ 추론 수준(setThinkingLevel)도 같은 규칙 — 값 쓰기 · null 로 비우기(지정 없음 = off) · 같은 값이면 쓰지 않기
 */
jest.mock('../models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { AgentTaskParkRepository } from '../repositories/agent-task-park-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_task_policy_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeOrSkip('작업 승인 정책 저장 — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;
    let repo: AgentTaskParkRepository;

    const rowOf = async (id: string) => (await pool.query<{ approval_policy: string | null; xmin: string; updated_at: Date }>(
        'SELECT approval_policy, xmin::text AS xmin, updated_at FROM agent_tasks WHERE id = $1', [id])).rows[0];

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 2, options: `-c search_path=${SCHEMA},public` });
        await pool.query(`CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, goal TEXT NOT NULL, approval_policy TEXT, thinking_level TEXT,
            updated_at TIMESTAMPTZ DEFAULT '2026-12-20T00:00:00Z')`);
        repo = new AgentTaskParkRepository(pool);
    });
    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });

    it('① 값을 쓰고, null 이면 비운다', async () => {
        await pool.query(`INSERT INTO agent_tasks (id, goal) VALUES ('a', 'g')`);
        await repo.setApprovalPolicy('a', 'none');
        expect((await rowOf('a')).approval_policy).toBe('none');
        await repo.setApprovalPolicy('a', 'high-risk');
        expect((await rowOf('a')).approval_policy).toBe('high-risk');
        await repo.setApprovalPolicy('a', null);
        expect((await rowOf('a')).approval_policy).toBeNull();
    });

    it('② 같은 값이면 행을 갱신하지 않고 updated_at 도 그대로다', async () => {
        await pool.query(`INSERT INTO agent_tasks (id, goal, approval_policy) VALUES ('b', 'g', 'all'), ('c', 'g', NULL)`);
        const b0 = await rowOf('b');
        const c0 = await rowOf('c');
        await repo.setApprovalPolicy('b', 'all');
        await repo.setApprovalPolicy('c', null);
        expect(await rowOf('b')).toEqual(b0);
        expect(await rowOf('c')).toEqual(c0);
        await repo.setApprovalPolicy('b', 'none');
        const b1 = await rowOf('b');
        expect(b1.approval_policy).toBe('none');
        expect(b1.xmin).not.toBe(b0.xmin);
        expect(b1.updated_at).toEqual(b0.updated_at);
    });

    it('③ 다른 작업 행은 그대로', async () => {
        await pool.query(`INSERT INTO agent_tasks (id, goal, approval_policy) VALUES ('d', 'g', 'none'), ('e', 'g', 'all')`);
        await repo.setApprovalPolicy('d', 'all');
        expect((await rowOf('d')).approval_policy).toBe('all');
        expect((await rowOf('e')).approval_policy).toBe('all');
        await repo.setApprovalPolicy('missing', 'none'); // 없는 작업 — 아무것도 바뀌지 않고 throw 하지 않는다
        expect((await pool.query('SELECT count(*)::int AS n FROM agent_tasks')).rows[0].n).toBe(5);
    });

    it('④ 추론 수준 — 값을 쓰고 null 이면 비우며, 같은 값이면 행을 갱신하지 않는다', async () => {
        const levelOf = async (id: string) => (await pool.query<{ thinking_level: string | null; xmin: string; updated_at: Date }>(
            'SELECT thinking_level, xmin::text AS xmin, updated_at FROM agent_tasks WHERE id = $1', [id])).rows[0];
        await pool.query(`INSERT INTO agent_tasks (id, goal, thinking_level) VALUES ('f', 'g', NULL), ('h', 'g', 'low')`);
        await repo.setThinkingLevel('f', 'high');
        expect((await levelOf('f')).thinking_level).toBe('high');
        await repo.setThinkingLevel('f', null);
        expect((await levelOf('f')).thinking_level).toBeNull();
        const f0 = await levelOf('f');
        const h0 = await levelOf('h');
        await repo.setThinkingLevel('f', null);
        await repo.setThinkingLevel('h', 'low');
        expect(await levelOf('f')).toEqual(f0);
        expect(await levelOf('h')).toEqual(h0);
        await repo.setThinkingLevel('h', 'medium');
        const h1 = await levelOf('h');
        expect(h1.thinking_level).toBe('medium');
        expect(h1.xmin).not.toBe(h0.xmin);
        expect(h1.updated_at).toEqual(h0.updated_at);
    });
});
