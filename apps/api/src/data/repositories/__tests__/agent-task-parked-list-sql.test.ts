/**
 * 주차 목록 사유 거르기·커서(하네스 A3)와 조건부 만료(A2)의 SQL 모양. 실제 실행은 agent-task-parked-list.db.test.ts(실제 Postgres, CI).
 */
import type { Pool } from 'pg';
import { AgentTaskRepository } from '../agent-task-repository';

function fakePool(rows: unknown[] = []) {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const pool = { query: jest.fn(async (sql: string, params: unknown[] = []) => { calls.push({ sql, params }); return { rows, rowCount: rows.length }; }) };
    return { pool: pool as unknown as Pool, calls };
}
const squash = (s: string) => s.replace(/\s+/g, ' ');

describe('listParkedTasks — 사유 거르기·커서(A3)', () => {
    it('인자 없이 부르면 종전처럼 모든 주차 사유, 한도 200 — 정렬에 id 를 더해 같은 시각도 순서가 정해진다', async () => {
        const { pool, calls } = fakePool();
        await new AgentTaskRepository(pool).listParkedTasks();
        const sql = squash(calls[0].sql);
        expect(calls[0].params).toEqual([200]);
        expect(sql).toContain('ORDER BY t.updated_at ASC, t.id ASC LIMIT $1');
        expect(sql).toContain('t.updated_at::text AS cursor_updated_at');
        expect(sql).toContain('AS park_event_id');
        expect(sql).not.toContain('model_wait_total_ms');
    });

    it('사유를 주면 SQL 에서 거른다(한도 전에) — 모델 대기면 진행 없이 이어진 대기 시간도 읽는다', async () => {
        const { pool, calls } = fakePool();
        await new AgentTaskRepository(pool).listParkedTasks(50, { reason: 'model_wait' });
        const sql = squash(calls[0].sql);
        expect(calls[0].params[0]).toBe(50);
        expect(calls[0].params[1]).toBe('model_wait');
        expect(sql).toMatch(/ORDER BY e\.id DESC LIMIT 1\), ''\) = \$2/);
        expect(sql).toContain('AS model_wait_total_ms');
        expect(sql).toContain('agent_task_checkpoints');
        expect(calls[0].params[2]).toEqual(expect.arrayContaining(['execute claim', 'resume claim']));
    });

    it('다른 사유는 모델 대기 시간을 읽지 않는다', async () => {
        const { pool, calls } = fakePool();
        await new AgentTaskRepository(pool).listParkedTasks(50, { reason: 'device_wait' });
        expect(squash(calls[0].sql)).not.toContain('model_wait_total_ms');
        expect(calls[0].params).toEqual([50, 'device_wait']);
    });

    it('커서를 주면 (updated_at, id) 다음부터 — 마이크로초 문자열을 그대로 넘긴다', async () => {
        const { pool, calls } = fakePool();
        await new AgentTaskRepository(pool).listParkedTasks(10, { after: { updatedAt: '2026-12-12 10:00:00.123456+09', id: 't9' } });
        expect(squash(calls[0].sql)).toContain('AND (t.updated_at, t.id) > ($2::timestamptz, $3)');
        expect(calls[0].params).toEqual([10, '2026-12-12 10:00:00.123456+09', 't9']);
    });
});

describe('failParkedTask — 조건부 만료(A2)', () => {
    it('paused·같은 사유·같은 주차 표식일 때만 failed 로 바꾸고 전이 이벤트를 같은 문장에 남긴다', async () => {
        const { pool, calls } = fakePool([{ prev: 'paused' }]);
        const ok = await new AgentTaskRepository(pool).failParkedTask('t1', { parkEventId: '42', reason: 'model_wait', error: 'model_wait_expired' });
        expect(ok).toBe(true);
        const sql = squash(calls[0].sql);
        expect(sql).toContain("o.prev = 'paused'");
        expect(sql).toContain('= $4');
        expect(sql).toContain('($5::bigint IS NULL OR');
        expect(sql).toContain('terminal_notify_pending = TRUE');
        expect(sql).toContain('INSERT INTO agent_task_events');
        expect(calls[0].params).toEqual(['t1', 'model_wait_expired', 'llm_error', 'model_wait', '42']);
    });

    it('0행이면 false — 그 사이 재개됐거나 다시 대기에 들어갔다', async () => {
        const { pool } = fakePool([]);
        await expect(new AgentTaskRepository(pool).failParkedTask('t1', { parkEventId: 1, reason: 'model_wait', error: 'model_wait_expired' })).resolves.toBe(false);
    });

    it('주차 표식을 모르면 null 로 넘겨 사유만 맞춘다', async () => {
        const { pool, calls } = fakePool([{ prev: 'paused' }]);
        await new AgentTaskRepository(pool).failParkedTask('t1', { reason: 'model_wait', error: 'model_wait_expired' });
        expect(calls[0].params[4]).toBeNull();
    });
});
