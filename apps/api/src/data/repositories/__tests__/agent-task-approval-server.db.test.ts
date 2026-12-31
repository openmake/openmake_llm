/**
 * 승인 기록의 대상 서버(259) — **실제 Postgres**. 저장된 결정은 같은 호출이라도 서버 id 가
 * 같을 때만 이어받고, 이어받을 것이 없어 새로 물을 때 서버가 다른 미소비 결정을 닫는다. 모든 행은 트랜잭션 ROLLBACK 으로 사라진다.
 * TEST_DATABASE_URL(격리 시험 DB) 이 없으면 skip.
 */
import { randomUUID } from 'crypto';
import { Pool, type PoolClient } from 'pg';
import { AGENT_TASK_PARKED_REASON } from '../../../config/agent-task-park-reasons';
import { AgentTaskApprovalRepository, hashApprovalArgs } from '../agent-task-approval-repository';
import { AgentTaskRepository } from '../agent-task-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('AgentTaskApprovalRepository — 대상 서버로 이어받기 (실제 Postgres)', () => {
    let pool: Pool;
    const tag = `srv-${randomUUID().slice(0, 8)}`;
    const userId = `${tag}-user`;
    const args = { server: 'crm', tool: 'search', args: { q: 'x' } };
    const argsHash = hashApprovalArgs(args);

    async function inTx(fn: (repo: AgentTaskApprovalRepository, task: (key: string) => Promise<string>, c: PoolClient) => Promise<void>): Promise<void> {
        const c: PoolClient = await pool.connect();
        try {
            await c.query('BEGIN');
            await c.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')`, [userId]);
            const task = async (key: string): Promise<string> => {
                const id = `${tag}-${key}`;
                await c.query(`INSERT INTO agent_tasks (id, user_id, goal, status) VALUES ($1, $2, 'server fixture', 'paused')`, [id, userId]);
                return id;
            };
            await fn(new AgentTaskApprovalRepository(c as unknown as Pool), task, c);
        } finally {
            await c.query('ROLLBACK').catch(() => undefined);
            c.release();
        }
    }

    /** 결정까지 끝난 미소비 승인 행 하나를 만든다. */
    async function decided(repo: AgentTaskApprovalRepository, taskId: string, key: string, serverId: string | null, status: 'approved' | 'rejected' = 'approved', hash = argsHash): Promise<string> {
        const approvalId = `${taskId}-${key}`;
        await repo.insertPending({
            approvalId, taskId, userId, toolName: 'mcp_call', args, argsHash: hash, timeoutMs: 60_000,
            serverId, serverName: 'crm',
        });
        await repo.markDecided(approvalId, status, undefined, userId, false);
        return approvalId;
    }

    beforeAll(() => { pool = new Pool({ connectionString: CONN, max: 2 }); });
    afterAll(async () => {
        await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => undefined);
        await pool.end();
    });

    it('서버가 같으면 이어받는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('same');
            const id = await decided(repo, t, 'a', 'mcp-a');
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-a'))
                .resolves.toMatchObject({ approval_id: id, server_id: 'mcp-a', server_name: 'crm' });
        });
    });

    const SERVERS: Array<[string, string | null, string | null]> = [
        ['다른 서버', 'mcp-a', 'mcp-b'], ['서버가 없던 행 → 서버', null, 'mcp-a'], ['서버 → 정하지 못함', 'mcp-a', null],
    ];

    it.each(SERVERS)('%s: 이어받지 않고, 옛 승인은 이력을 남긴 채 쓸 수 없게 닫는다', async (_label, before, now) => {
        await inTx(async (repo, task, c) => {
            const t = await task('diff');
            const id = await decided(repo, t, 'a', before);
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, now)).resolves.toBeUndefined();
            expect(await repo.getById(id)).toMatchObject({ status: 'aborted', consumed_at: null, decided_by: userId, server_id: before });
            const events = await c.query('SELECT kind, detail FROM agent_task_approval_events WHERE approval_id = $1', [id]);
            expect(events.rows).toEqual([{ kind: 'aborted', detail: { reason: 'server_changed', serverId: now } }]);
            // 옛 서버로 돌아와도 닫힌 승인은 쓰지 않고, 다시 닫거나 이력을 늘리지 않는다
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, before)).resolves.toBeUndefined();
            expect((await c.query('SELECT 1 FROM agent_task_approval_events WHERE approval_id = $1', [id])).rowCount).toBe(1);
        });
    });

    it.each(SERVERS)('%s: 새로 묻고 다시 주차한 작업은 스윕이 재개 대상으로 세지 않고, 답이 없으면 만료된다', async (_label, before, now) => {
        await inTx(async (repo, task, c) => {
            const tasks = new AgentTaskRepository(c as unknown as Pool);
            const t = await task('park');
            await c.query(`INSERT INTO agent_task_events (task_id, from_status, to_status, reason) VALUES ($1, 'running', 'paused', $2)`, [t, AGENT_TASK_PARKED_REASON]);
            const parked = async () => (await tasks.listParkedTasks()).find((r) => r.id === t);
            await decided(repo, t, 'a', before);
            expect(await parked()).toMatchObject({ has_decision: true });
            await repo.takeoverForCall(t, 'mcp_call', argsHash, now);
            await repo.insertPending({ approvalId: `${t}-b`, taskId: t, userId, toolName: 'mcp_call', args, argsHash, timeoutMs: 60_000, serverId: now });
            expect(await parked()).toMatchObject({ has_decision: false, has_live_pending: true });
            const fail = () => tasks.failParkedTask(t, { reason: AGENT_TASK_PARKED_REASON, error: 'hitl_park_expired' });
            expect(await fail()).toBe(false);
            await c.query(`UPDATE agent_task_approvals SET expires_at = NOW() WHERE approval_id = $1`, [`${t}-b`]);
            expect(await parked()).toMatchObject({ has_decision: false, has_live_pending: false });
            expect(await fail()).toBe(true);
        });
    });

    it('새로 물을 때 옛 거절은 상태를 둔 채 닫고, 다른 호출의 결정은 건드리지 않는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('rejected');
            const rejected = await decided(repo, t, 'a', 'mcp-a', 'rejected');
            const other = await decided(repo, t, 'c', 'mcp-a', 'approved', 'other-hash');
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-b')).resolves.toBeUndefined();
            expect(await repo.getById(rejected)).toMatchObject({ status: 'rejected', consumed_at: expect.anything() });
            expect((await repo.listRejectedForTask(t)).length).toBe(1);
            expect(await repo.getById(other)).toMatchObject({ status: 'approved', consumed_at: null });
        });
    });

    it('이어받았으면 다른 서버의 결정은 그대로 둔다 — 그 서버의 호출이 따로 받아 쓴다', async () => {
        await inTx(async (repo, task, c) => {
            const t = await task('mixed');
            const rejected = await decided(repo, t, 'a', 'mcp-a', 'rejected');
            const approved = await decided(repo, t, 'b', 'mcp-b');
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-b')).resolves.toMatchObject({ approval_id: approved });
            expect(await repo.getById(rejected)).toMatchObject({ status: 'rejected', consumed_at: null });
            expect((await c.query('SELECT 1 FROM agent_task_approval_events WHERE approval_id = $1', [rejected])).rowCount).toBe(0);
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-a')).resolves.toMatchObject({ approval_id: rejected, status: 'rejected' });
        });
    });

    it('이어받고 남은 다른 서버의 결정으로는 주차한 작업을 깨우지 않고, 만료도 막지 않는다', async () => {
        await inTx(async (repo, task, c) => {
            const tasks = new AgentTaskRepository(c as unknown as Pool);
            const t = await task('left');
            await c.query(`INSERT INTO agent_task_events (task_id, from_status, to_status, reason) VALUES ($1, 'running', 'paused', $2)`, [t, AGENT_TASK_PARKED_REASON]);
            const parked = async () => (await tasks.listParkedTasks()).find((r) => r.id === t);
            const ask = (key: string, serverId: string, hash = argsHash) => repo.insertPending({
                approvalId: `${t}-${key}`, taskId: t, userId, toolName: 'mcp_call', args, argsHash: hash, timeoutMs: 60_000, serverId });
            // 같은 호출을 B 로 다시 물어 놓은 뒤, 남아 있던 A 카드에 답했다 — B 의 답을 기다린다
            await ask('b', 'mcp-b');
            const late = await decided(repo, t, 'a', 'mcp-a', 'rejected');
            expect(await parked()).toMatchObject({ has_decision: false, has_live_pending: true });
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-b')).resolves.toMatchObject({ approval_id: `${t}-b`, status: 'pending' });
            expect(await repo.getById(late)).toMatchObject({ consumed_at: null });
            // B 의 답이 오면 깨어나 이어받고, 다른 호출을 물으며 다시 주차한다
            await repo.markDecided(`${t}-b`, 'approved', undefined, userId, false);
            expect(await parked()).toMatchObject({ has_decision: true });
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-b')).resolves.toMatchObject({ approval_id: `${t}-b` });
            await ask('next', 'mcp-b', 'other-hash');
            expect(await parked()).toMatchObject({ has_decision: false, has_live_pending: true });
            const fail = () => tasks.failParkedTask(t, { reason: AGENT_TASK_PARKED_REASON, error: 'hitl_park_expired' });
            expect(await fail()).toBe(false);
            await c.query(`UPDATE agent_task_approvals SET expires_at = NOW() WHERE approval_id = $1`, [`${t}-next`]);
            expect(await fail()).toBe(true);
        });
    });

    it('B 의 물음이 답 없이 끝났으면 남은 A 의 결정으로 깨어나고, B 를 새로 물으며 그 결정을 닫는다', async () => {
        await inTx(async (repo, task, c) => {
            const tasks = new AgentTaskRepository(c as unknown as Pool);
            const t = await task('expired-b');
            await c.query(`INSERT INTO agent_task_events (task_id, from_status, to_status, reason) VALUES ($1, 'running', 'paused', $2)`, [t, AGENT_TASK_PARKED_REASON]);
            await repo.insertPending({ approvalId: `${t}-b`, taskId: t, userId, toolName: 'mcp_call', args, argsHash, timeoutMs: 60_000, serverId: 'mcp-b' });
            const late = await decided(repo, t, 'a', 'mcp-a');
            await c.query(`UPDATE agent_task_approvals SET expires_at = NOW() WHERE approval_id = $1`, [`${t}-b`]);
            const parked = async () => (await tasks.listParkedTasks()).find((r) => r.id === t);
            expect(await parked()).toMatchObject({ has_decision: true });
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-b')).resolves.toBeUndefined();
            expect(await repo.getById(late)).toMatchObject({ status: 'aborted' });
            expect(await parked()).toMatchObject({ has_decision: false });
        });
    });

    it('둘 다 NULL 이면 이어받는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('both-null');
            const id = await decided(repo, t, 'a', null);
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, null))
                .resolves.toMatchObject({ approval_id: id, server_id: null, server_name: 'crm' });
        });
    });

    it('대기 중인 행도 서버가 다르면 이어받지 않는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('pending');
            await repo.insertPending({
                approvalId: `${t}-p`, taskId: t, userId, toolName: 'mcp_call', args, argsHash,
                timeoutMs: 60_000, serverId: 'mcp-a', serverName: 'crm',
            });
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-b')).resolves.toBeUndefined();
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-a'))
                .resolves.toMatchObject({ approval_id: `${t}-p`, status: 'pending' });
        });
    });
});
