/**
 * 계정을 비활성화하거나 삭제하면 그 사용자의 진행 중 채팅·작업이 유예 없이 멈춘다(보안 점검 H-11)
 * — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * 새 요청은 인증에서 막히지만, 이미 인증을 통과한 채팅은 도구 루프를 끝까지 돌며 작업을 위임하고, 돌고 있던 작업은 계속 도구를 부른다.
 */
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';

const CONN = process.env.TEST_DATABASE_URL;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);

let mockPool: Pool;
const mockStopTasks = jest.fn(async (_ids: readonly string[]) => undefined);
jest.mock('../models/unified-database', () => ({
    ...jest.requireActual('../models/unified-database'),
    getPool: () => mockPool,
}));
jest.mock('../../services/agent-task/stop-cancelled-tasks', () => ({ stopCancelledTasks: (ids: readonly string[]) => mockStopTasks(ids) }));

import { getUserManager } from '../user-manager';
import { AgentTaskRepository } from '../repositories/agent-task-repository';
import { AgentTaskRunRepository } from '../repositories/agent-task-run-repository';
import { withLiveChat } from '../../chat/live-chats';
import { getInFlightStreamRegistry } from '../../sockets/ws-stream-registry';
import { subscribeUserAuthRevoked } from '../../sockets/ws-user-eviction';
import type { ExtendedWebSocket } from '../../sockets/ws-types';

const describeOrSkip = CONN ? describe : describe.skip;
const ACTIVE = ['pending', 'queued', 'running', 'paused'];

describeOrSkip('계정을 닫으면 진행 중 채팅·작업이 바로 멈춘다 (실제 Postgres)', () => {
    const created: string[] = [];
    let unsubscribe: () => void;

    const q = (sql: string, params: unknown[] = []) => mockPool.query(sql, params);
    const signUp = async (name: string): Promise<string> => {
        const email = `${name}-${randomUUID().slice(0, 6)}-${TAG}@example.com`;
        const user = await getUserManager().createUser({ email, password: 'Secure@123' });
        created.push(user!.id);
        return user!.id;
    };
    const addTask = (id: string, userId: string, status: string) =>
        q(`INSERT INTO agent_tasks (id, user_id, goal, status, auto_approve) VALUES ($1, $2, 'g', $3, TRUE)`, [id, userId, status]);
    const activeTasks = async (userId: string) =>
        (await q('SELECT 1 FROM agent_tasks WHERE user_id = $1 AND status = ANY($2::text[])', [userId, ACTIVE])).rows.length;
    const delegate = (userId: string, id: string = randomUUID(), pool: Pool = mockPool) =>
        new AgentTaskRepository(pool).createAgentTask({ id, userId, goal: 'g' });
    const statusOf = async (id: string) => (await q('SELECT status FROM agent_tasks WHERE id = $1', [id])).rows[0]?.status as string | undefined;
    /** 중단될 때까지 작업을 위임하는 채팅. 계정이 닫힌 뒤의 위임은 거절된다 */
    const delegateUntilAborted = async (userId: string, signal: AbortSignal) => {
        for (let i = 0; i < 300 && !signal.aborted; i++) {
            await delegate(userId).catch(() => undefined);
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
    };
    /** COMMIT 을 붙잡아 두는 pool — 커밋되지 않은 트랜잭션과 겹치는 순서를 기다림 없이 만든다 */
    const heldPool = () => {
        const real = mockPool;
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
    };
    /** 이 사용자 행의 잠금을 기다리는 연결이 생길 때까지 — 사용자 id 는 이 파일이 만든 것이라 다른 시험과 겹치지 않는다 */
    const waitsForUserRow = async () => {
        for (let i = 0; i < 200; i++) {
            const { rows } = await q(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%users%'`);
            if (rows.length > 0) return;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error('사용자 행의 잠금을 기다리는 연결이 없다');
    };
    const stopped = () => mockStopTasks.mock.calls.flatMap(([ids]) => [...ids]);

    beforeAll(() => {
        mockPool = new Pool({ connectionString: CONN, max: 8 });
        unsubscribe = subscribeUserAuthRevoked({ getUserConnections: () => new Set() }, () => undefined);
    });
    beforeEach(() => mockStopTasks.mockClear());
    afterAll(async () => {
        unsubscribe();
        await q('DELETE FROM users WHERE id = ANY($1::text[])', [created]);
        await mockPool.end();
    });

    describe.each<[string, (id: string) => Promise<unknown>]>([
        ['비활성화', (id) => getUserManager().updateUser(id, { is_active: false })],
        ['삭제', (id) => getUserManager().deleteUser(id)],
    ])('%s', (_name, close) => {
        it('돌고 있던 채팅과 소켓이 끊긴 채 이어지던 답변이 멈추고, 그 채팅이 위임한 작업도 남지 않는다', async () => {
            const id = await signUp('chat');
            const ws = { readyState: 1, OPEN: 1, send: () => undefined } as unknown as ExtendedWebSocket;
            const [client, detached] = [new AbortController(), new AbortController()];
            getInFlightStreamRegistry().open(`u:${id}`, ws, detached);
            getInFlightStreamRegistry().detach(ws);
            let seen: AbortSignal | undefined;
            const chat = withLiveChat(id, client.signal, (signal) => { seen = signal; return delegateUntilAborted(id, signal!); });
            try {
                await close(id);
                expect([seen!.aborted, detached.signal.aborted]).toEqual([true, true]);
            } finally { client.abort(); detached.abort(); await chat; }
            expect(await activeTasks(id)).toBe(0);
        });

        it('대기·실행·일시정지 작업의 실행을 멈추고 끝난 작업은 건드리지 않는다', async () => {
            const id = await signUp('tasks');
            for (const status of [...ACTIVE, 'completed']) await addTask(`${id}-${status}`, id, status);
            await close(id);
            expect(new Set(stopped())).toEqual(new Set(ACTIVE.map((status) => `${id}-${status}`)));
            // 대기열에 오르기 전에 취소된 작업이 그 사이 실행을 시작했을 수 있어, 처음 멈춘 것도 한 번 더 멈춘다
            expect(mockStopTasks.mock.calls.map(([ids]) => ids.length)).toEqual([ACTIVE.length, ACTIVE.length]);
        });

        it('닫기 직전에 인증을 통과해 그 뒤에 시작된 채팅도 멈춘다', async () => {
            const id = await signUp('late');
            const client = new AbortController();
            let chat: Promise<void> | undefined;
            let seen: AbortSignal | undefined;
            await addTask(`${id}-running`, id, 'running');
            mockStopTasks.mockImplementationOnce(async () => {
                chat = withLiveChat(id, client.signal, (signal) => { seen = signal; return delegateUntilAborted(id, signal!); });
            });
            try {
                await close(id);
                expect(seen?.aborted).toBe(true);
            } finally { client.abort(); await chat; }
            expect(await activeTasks(id)).toBe(0);
        });
    });

    // 닫기와 작업 만들기는 사용자 행에서 줄을 선다(data/active-account-lock) — 어느 쪽이 먼저든 닫힌 계정에 대기 작업이 남지 않는다
    describe('작업을 만드는 트랜잭션과 겹칠 때', () => {
        it('아직 커밋되지 않은 작업은 닫기가 기다렸다가 취소한다', async () => {
            const [id, taskId, held] = [await signUp('create-first'), randomUUID(), heldPool()];
            const creating = delegate(id, taskId, held.pool);
            await held.reached;
            const closing = getUserManager().updateUser(id, { is_active: false });
            await waitsForUserRow().finally(held.release);
            await Promise.all([creating, closing]);
            expect(await statusOf(taskId)).toBe('cancelled');
            expect(stopped()).toContain(taskId);
        });

        it.each<[string, (id: string, taskId: string) => Promise<unknown>]>([
            ['새 작업', (id) => delegate(id)],
            ['취소된 작업의 재실행', (_id, taskId) => new AgentTaskRunRepository(mockPool).claimForExecute(taskId, { resetProgress: false, reason: 'resume claim' })],
        ])('닫기가 커밋되기 전에 온 %s 은 기다렸다가 거절된다', async (_name, act) => {
            const [id, taskId] = [await signUp('close-first'), randomUUID()];
            await addTask(taskId, id, 'running');
            const [real, held] = [mockPool, heldPool()];
            mockPool = held.pool;
            const closing = getUserManager().updateUser(id, { is_active: false });
            await held.reached.finally(() => { mockPool = real; });
            const late = act(id, taskId).then(() => 'accepted', (err: { code?: string }) => err.code);
            await waitsForUserRow().finally(held.release);
            expect(await late).toBe('ACCOUNT_INACTIVE');
            await closing;
            expect(await activeTasks(id)).toBe(0);
        });

        it('이미 닫힌 계정에는 새 작업·재실행·후속 작업을 만들지 않고, 지운 계정에도 만들지 않는다', async () => {
            const [id, gone, taskId] = [await signUp('closed'), await signUp('gone'), randomUUID()];
            await addTask(taskId, id, 'running');
            await getUserManager().updateUser(id, { is_active: false });
            await getUserManager().deleteUser(gone);
            const refused = { statusCode: 403, code: 'ACCOUNT_INACTIVE' };
            await expect(delegate(id)).rejects.toMatchObject(refused);
            await expect(delegate(gone)).rejects.toMatchObject(refused);
            await expect(new AgentTaskRunRepository(mockPool).claimForExecute(taskId, { resetProgress: true, reason: 'execute claim' })).rejects.toMatchObject(refused);
            await expect(new AgentTaskRepository(mockPool).createContinuationSuccessor({
                parentTaskId: taskId, create: { id: randomUUID(), userId: id, goal: 'g' }, checkpoint: {}, forkedFromTurn: 0,
            })).rejects.toMatchObject(refused);
            expect(await statusOf(taskId)).toBe('cancelled');
            expect((await q('SELECT 1 FROM agent_tasks WHERE user_id = ANY($1::text[])', [[id, gone]])).rows).toHaveLength(1);
        });
    });

    it('비활성화로 취소한 작업은 사용자가 취소한 것과 같다 — 자동 승인 설정은 남고, 장기 실행 체인은 다음 구간을 만들지 않는다', async () => {
        const id = await signUp('chain');
        await q(`INSERT INTO agent_tasks (id, user_id, goal, status, long_running) VALUES ($1, $2, 'g', 'completed', '{"maxSegments":3}')`, [`${id}-root`, id]);
        await addTask(`${id}-seg`, id, 'running');
        await q('UPDATE agent_tasks SET chain_root_task_id = $1 WHERE id = $2', [`${id}-root`, `${id}-seg`]);
        await getUserManager().updateUser(id, { is_active: false });
        const { rows } = await q('SELECT id, status, auto_approve, long_running FROM agent_tasks WHERE user_id = $1 ORDER BY id', [id]);
        expect(rows).toEqual([
            { id: `${id}-root`, status: 'completed', auto_approve: expect.any(Boolean), long_running: { maxSegments: 3, cancelled: true } },
            { id: `${id}-seg`, status: 'cancelled', auto_approve: true, long_running: null },
        ]);
    });

    it('역할만 바꾸거나 이메일만 고치면 진행 중 작업을 건드리지 않는다', async () => {
        const id = await signUp('role');
        await addTask(`${id}-running`, id, 'running');
        await getUserManager().updateUser(id, { role: 'guest', is_active: true });
        expect(await activeTasks(id)).toBe(1);
        expect(mockStopTasks).not.toHaveBeenCalled();
    });
});
