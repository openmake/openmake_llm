/**
 * 계정을 비활성화하거나 삭제하면 그 사용자의 진행 중 채팅·작업이 유예 없이 멈춘다(보안 점검 H-11)
 * — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * 새 요청은 인증에서 막히지만, 이미 인증을 통과한 채팅은 도구 루프를 끝까지 돌며 작업을 위임하고, 돌고 있던 작업은 계속 도구를 부른다.
 */
import { Pool } from 'pg';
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
    /** 중단될 때까지 작업을 위임하는 채팅. 삭제된 뒤에는 넣을 수 없다(FK) */
    const delegateUntilAborted = async (userId: string, signal: AbortSignal) => {
        for (let i = 0; i < 300 && !signal.aborted; i++) {
            await addTask(randomUUID(), userId, 'pending').catch(() => undefined);
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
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
