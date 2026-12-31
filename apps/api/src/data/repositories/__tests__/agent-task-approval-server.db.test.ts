/**
 * 승인 기록의 대상 서버(259) — **실제 Postgres**. 저장된 결정은 같은 호출이라도 서버 id 가
 * 같을 때만 이어받는다. 한 호출의 살아 있는 행(대기 중이거나 미소비 결정)은 서버 하나의 것만 있다 — 다른 서버로 물으면 앞의 것을 닫는다.
 * 동시 요청 시험 말고는 모든 행이 트랜잭션 ROLLBACK 으로 사라진다.
 * TEST_DATABASE_URL(격리 시험 DB) 이 없으면 skip.
 */
import { randomUUID } from 'crypto';
import { Pool, type PoolClient } from 'pg';
import { AGENT_TASK_PARKED_REASON } from '../../../config/agent-task-park-reasons';
import { AgentTaskApprovalRepository, ApprovalOutcomeUnknownError, hashApprovalArgs } from '../agent-task-approval-repository';
import { clientAsPool } from '../../../__tests__/helpers/client-as-pool';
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
            await fn(new AgentTaskApprovalRepository(clientAsPool(() => c)), task, c);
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
            const next = { approvalId: `${t}-n`, taskId: t, userId, toolName: 'mcp_call', args, argsHash, timeoutMs: 60_000, serverId: now, serverName: 'crm' };
            await expect(repo.insertPending(next)).resolves.toEqual([id]);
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
            await repo.insertPending({ approvalId: `${t}-b`, taskId: t, userId, toolName: 'mcp_call', args, argsHash, timeoutMs: 60_000, serverName: 'crm', serverId: now });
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
            expect(await repo.getById(rejected)).toMatchObject({ status: 'rejected', consumed_at: null }); // 찾아보기만 해서는 닫지 않는다
            await decided(repo, t, 'b', 'mcp-b');
            expect(await repo.getById(rejected)).toMatchObject({ status: 'rejected', consumed_at: expect.anything() });
            expect((await repo.listRejectedForTask(t)).length).toBe(1);
            expect(await repo.getById(other)).toMatchObject({ status: 'approved', consumed_at: null });
        });
    });

    /** 주차한 작업 하나 — ask 는 레지스트리가 새로 물을 때처럼 이어받기를 본 뒤 행을 넣는다 */
    async function parkedTask(repo: AgentTaskApprovalRepository, task: (key: string) => Promise<string>, c: PoolClient) {
        const tasks = new AgentTaskRepository(c as unknown as Pool);
        const t = await task('invariant');
        await c.query(`INSERT INTO agent_task_events (task_id, from_status, to_status, reason) VALUES ($1, 'running', 'paused', $2)`, [t, AGENT_TASK_PARKED_REASON]);
        const ask = async (key: string, serverId: string | null, hash = argsHash) => {
            const prior = await repo.takeoverForCall(t, 'mcp_call', hash, serverId);
            if (!prior) await repo.insertPending({ approvalId: `${t}-${key}`, taskId: t, userId, toolName: 'mcp_call', args, argsHash: hash, timeoutMs: 60_000, serverName: 'crm', serverId });
            return prior;
        };
        return {
            t, ask,
            answer: (key: string, status: 'approved' | 'rejected' = 'approved') => repo.markDecided(`${t}-${key}`, status, undefined, userId, false),
            parked: async () => (await tasks.listParkedTasks()).find((r) => r.id === t),
            expire: (key: string) => c.query(`UPDATE agent_task_approvals SET expires_at = NOW() WHERE approval_id = $1`, [`${t}-${key}`]),
            fail: () => tasks.failParkedTask(t, { reason: AGENT_TASK_PARKED_REASON, error: 'hitl_park_expired' }),
        };
    }

    it.each(SERVERS)('%s: 다시 물으면 앞의 대기를 닫고, 닫힌 카드에는 답할 수 없다', async (_label, before, now) => {
        await inTx(async (repo, task, c) => {
            const { t, ask, answer } = await parkedTask(repo, task, c);
            await ask('a', before);
            await expect(ask('b', now)).resolves.toBeUndefined();
            expect(await repo.getById(`${t}-a`)).toMatchObject({ status: 'aborted', decided_at: expect.anything(), consumed_at: null });
            expect(await repo.getPending(`${t}-a`)).toBeUndefined();
            expect((await repo.listPending(userId)).map((r) => r.approval_id)).toEqual([`${t}-b`]);
            expect(await answer('a')).toBe(false);
            expect(await repo.extendPending(`${t}-a`, 60_000)).toBe(false);
            expect(await repo.getById(`${t}-a`)).toMatchObject({ status: 'aborted' });
            const events = await c.query('SELECT kind, detail FROM agent_task_approval_events WHERE approval_id = $1', [`${t}-a`]);
            expect(events.rows).toEqual([{ kind: 'aborted', detail: { reason: 'server_changed', serverId: now } }]);
        });
    });

    it.each(SERVERS)('%s: 앞의 요청이 남아 있던 작업도 새 서버의 답으로 바로 깨어난다', async (_label, before, now) => {
        await inTx(async (repo, task, c) => {
            const { t, ask, answer, parked } = await parkedTask(repo, task, c);
            await ask('a', before);
            await ask('b', now);
            await answer('b');
            expect(await parked()).toMatchObject({ has_decision: true, has_live_pending: false });
            await expect(ask('b2', now)).resolves.toMatchObject({ approval_id: `${t}-b`, status: 'approved' });
        });
    });

    it.each(SERVERS)('%s: 앞 카드에 늦게 답해도 다른 호출을 기다리는 작업을 깨우거나 만료를 막지 않는다', async (_label, before, now) => {
        await inTx(async (repo, task, c) => {
            const { t, ask, answer, parked, expire, fail } = await parkedTask(repo, task, c);
            await ask('a', before);
            await ask('b', now);
            await answer('b');
            await ask('b2', now);
            await ask('next', now, 'other-hash');
            expect(await answer('a')).toBe(false);
            expect(await parked()).toMatchObject({ has_decision: false, has_live_pending: true });
            await expect(ask('next2', now, 'other-hash')).resolves.toMatchObject({ approval_id: `${t}-next`, status: 'pending' });
            expect(await fail()).toBe(false);
            await expire('next');
            expect(await parked()).toMatchObject({ has_decision: false, has_live_pending: false });
            expect(await fail()).toBe(true);
        });
    });

    it('A 를 거절한 뒤 B 를 물으면 A 의 거절이 닫힌다 — 두 서버의 결정이 함께 남지 않고, A 로 돌아가면 다시 묻는다', async () => {
        await inTx(async (repo, task, c) => {
            const { t, ask, answer } = await parkedTask(repo, task, c);
            await ask('a', 'mcp-a');
            await answer('a', 'rejected');
            await ask('b', 'mcp-b');
            expect(await repo.getById(`${t}-a`)).toMatchObject({ status: 'rejected', consumed_at: expect.anything() });
            await answer('b');
            await expect(ask('a2', 'mcp-a')).resolves.toBeUndefined();
            expect(await repo.getById(`${t}-b`)).toMatchObject({ status: 'aborted' });
        });
    });

    it.each(['pending', 'approved', 'rejected'] as const)('새 행을 넣지 못하면 닫은 것도 되돌려진다 — 앞 서버의 %s 가 그대로 살아 있다', async (status) => {
        await inTx(async (repo, task, c) => {
            const t = await task('atomic');
            const row = { taskId: t, userId, toolName: 'mcp_call', args, argsHash, timeoutMs: 60_000, serverName: 'crm' };
            await repo.insertPending({ ...row, approvalId: `${t}-a`, serverId: 'mcp-a' });
            if (status !== 'pending') await repo.markDecided(`${t}-a`, status, undefined, userId);
            await expect(repo.insertPending({ ...row, approvalId: `${t}-b`, serverId: 'mcp-b', timeoutMs: Number.NaN })).rejects.not.toBeInstanceOf(ApprovalOutcomeUnknownError);
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-a')).resolves.toMatchObject({ approval_id: `${t}-a`, status });
            expect((await c.query('SELECT 1 FROM agent_task_approval_events WHERE approval_id = $1', [`${t}-a`])).rowCount).toBe(0);
        });
    });

    it('커밋된 뒤 응답이 끊기면 다시 넣지 않고 모른다고 알린다 — 그 사이 다른 서버로 받은 승인이 그대로다', async () => {
        const t = `${tag}-lost`;
        await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')`, [userId]);
        await pool.query(`INSERT INTO agent_tasks (id, user_id, goal, status) VALUES ($1, $2, 'server fixture', 'paused')`, [t, userId]);
        try {
            const repo = new AgentTaskApprovalRepository(pool);
            const row = { taskId: t, userId, toolName: 'mcp_call', args, argsHash, timeoutMs: 60_000, serverName: 'crm' };
            let begun = 0;
            const cut = new AgentTaskApprovalRepository({ connect: async () => {
                const c = await pool.connect();
                return { release: () => c.release(), query: async (sql: string, params?: unknown[]) => {
                    if (sql === 'BEGIN') begun++;
                    const r = await c.query(sql, params);
                    if (sql !== 'COMMIT') return r;
                    await repo.insertPending({ ...row, approvalId: `${t}-b`, serverId: 'mcp-b' });
                    await repo.markDecided(`${t}-b`, 'approved', undefined, userId);
                    throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
                } };
            } } as unknown as Pool);
            await expect(cut.insertPending({ ...row, approvalId: `${t}-a`, serverId: 'mcp-a' })).rejects.toBeInstanceOf(ApprovalOutcomeUnknownError);
            expect(begun).toBe(1);
            expect(await repo.getById(`${t}-a`)).toMatchObject({ status: 'aborted' });
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-b')).resolves.toMatchObject({ approval_id: `${t}-b`, status: 'approved' });
        } finally {
            await pool.query('DELETE FROM agent_tasks WHERE id = $1', [t]);
            await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        }
    });

    it('서버가 없는 요청은 연결이 한 번 끊겨도 다시 넣는다 — 행은 하나다', async () => {
        await inTx(async (_repo, task, c) => {
            const t = await task('plain');
            let calls = 0;
            const flaky = new AgentTaskApprovalRepository({ query: async (sql: string, params?: unknown[]) => {
                const r = await c.query(sql, params);
                if (calls++ === 0) throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
                return r;
            } } as unknown as Pool);
            await flaky.insertPending({ approvalId: `${t}-q`, taskId: t, userId, toolName: 'ask_human', args, argsHash, timeoutMs: 60_000 });
            expect(calls).toBe(2);
            expect((await c.query('SELECT 1 FROM agent_task_approvals WHERE task_id = $1', [t])).rowCount).toBe(1);
        });
    });

    it('같은 서버로 물은 것은 닫지 않는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('same-insert');
            const a = await decided(repo, t, 'a', 'mcp-a');
            const row = { approvalId: `${t}-b`, taskId: t, userId, toolName: 'mcp_call', args, argsHash, timeoutMs: 60_000, serverId: 'mcp-a', serverName: 'crm' };
            await expect(repo.insertPending(row)).resolves.toEqual([]);
            expect(await repo.getById(a)).toMatchObject({ status: 'approved', consumed_at: null });
        });
    });

    it('새 행을 넣을 때 다른 서버의 살아 있는 결정을 닫는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('insert');
            const a = await decided(repo, t, 'a', 'mcp-a');
            const b = await decided(repo, t, 'b', 'mcp-b');
            expect(await repo.getById(a)).toMatchObject({ status: 'aborted' });
            expect(await repo.getById(b)).toMatchObject({ status: 'approved', consumed_at: null });
        });
    });

    it('같은 호출을 여러 서버로 동시에 물어도 살아 있는 행은 하나다', async () => {
        const t = `${tag}-race`;
        const racers = new Pool({ connectionString: CONN, max: 6 });
        try {
            await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')`, [userId]);
            await pool.query(`INSERT INTO agent_tasks (id, user_id, goal, status) VALUES ($1, $2, 'server fixture', 'paused')`, [t, userId]);
            const repo = new AgentTaskApprovalRepository(racers);
            for (let round = 0; round < 5; round++) {
                await Promise.all([0, 1, 2, 3, 4, 5].map(async (n) => {
                    await repo.takeoverForCall(t, 'mcp_call', argsHash, `mcp-${n}`);
                    await repo.insertPending({ approvalId: `${t}-${round}-${n}`, taskId: t, userId, toolName: 'mcp_call', args, argsHash, timeoutMs: 60_000, serverName: 'crm', serverId: `mcp-${n}` });
                }));
                expect(await repo.listPending(userId)).toHaveLength(1);
            }
        } finally {
            await racers.end();
            await pool.query('DELETE FROM agent_tasks WHERE id = $1', [t]);
            await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        }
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
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-a'))
                .resolves.toMatchObject({ approval_id: `${t}-p`, status: 'pending' });
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-b')).resolves.toBeUndefined();
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-a')).resolves.toMatchObject({ approval_id: `${t}-p` });
        });
    });
});
