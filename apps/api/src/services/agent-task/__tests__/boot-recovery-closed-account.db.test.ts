/**
 * 부팅 복구가 닫힌 계정의 작업을 되살리지 않는다 — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * 재시작으로 끊긴 작업은 failed('server restarted') 로 적힌다. 계정 닫기는 끝나지 않은 작업만 취소하므로 이 행은 그대로 남고,
 * 그 뒤의 복구가 닫힌 계정으로 다시 실행했다.
 */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);

let mockPool: Pool;
const mockDispatch = jest.fn(async (_entry: { taskId: string }) => 'started');
jest.mock('../../../data/models/unified-database', () => {
    const { AgentTaskRepository: Repo } = jest.requireActual('../../../data/repositories/agent-task-repository');
    const repo = () => new Repo(mockPool);
    return {
        ...jest.requireActual('../../../data/models/unified-database'),
        getPool: () => mockPool,
        getUnifiedDatabase: () => ({
            updateAgentTask: (id: string, u: unknown) => repo().updateAgentTask(id, u),
            getAgentTask: (id: string) => repo().getAgentTask(id),
            getLatestAgentTaskStep: (id: string) => repo().getLatestAgentTaskStep(id),
            getUserById: async () => ({ role: 'user' }),
        }),
    };
});
jest.mock('../task-queue', () => ({
    dispatchAgentTask: (entry: { taskId: string }) => mockDispatch(entry), getAgentTaskQueue: () => ({ has: () => false }),
}));
jest.mock('../../AgentTaskService', () => ({ AgentTaskService: Object.assign(jest.fn(() => ({ execute: async () => undefined })), { isRunning: () => false }) }));
jest.mock('../stop-cancelled-tasks', () => ({ stopCancelledTasks: async () => undefined }));
jest.mock('../../../monitoring/agent-task-alerts', () => ({ ...jest.requireActual('../../../monitoring/agent-task-alerts'), sendAgentTaskAlert: async () => undefined }));

import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import { LOCAL_BRIDGE } from '../../../config/local-bridge';
import { withTransaction } from '../../../data/retry-wrapper';
import { cancelInterruptedTaskOfClosedAccount } from '../../../data/user-delegated-access';
import { getUserManager } from '../../../data/user-manager';
import { AgentTaskRepository } from '../../../data/repositories/agent-task-repository';
import { heldCommitPool, waitsForUserRow } from '../../../__tests__/helpers/held-commit-pool';
import { recoverInterruptedAgentTasks, sweepExpiredTaskLeases } from '../boot-recovery';

const [limits, bridge] = [AGENT_TASK_LIMITS, LOCAL_BRIDGE] as unknown as Array<Record<string, unknown>>;
const original = { limits: { ...limits }, bridge: { ...bridge } };
const CHECKPOINT = { conversation: [{ role: 'system', content: 's' }, { role: 'user', content: 'g' }], completedTurn: 1 };

describeOrSkip('닫힌 계정의 끊긴 작업은 부팅 복구가 되살리지 않고 취소로 적는다 (실제 Postgres)', () => {
    const created: string[] = [];
    const q = (sql: string, params: unknown[] = []) => mockPool.query(sql, params);
    const signUp = async (name: string): Promise<string> => {
        const user = await getUserManager().createUser({ email: `${name}-${randomUUID().slice(0, 6)}-${TAG}@example.com`, password: 'Secure@123' });
        created.push(user!.id);
        return user!.id;
    };
    const addTask = async (userId: string, cols: Record<string, unknown>): Promise<string> => {
        const row = { id: randomUUID(), user_id: userId, goal: 'g', checkpoint: JSON.stringify(CHECKPOINT), ...cols };
        const names = Object.keys(row);
        await q(`INSERT INTO agent_tasks (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
        return row.id;
    };
    /** 서버가 멈추며 끊어 둔 작업 — 종료 정리(shutdown-drain)와 부팅의 좀비 정리가 이렇게 적는다 */
    const interruptedTask = (userId: string, cols: Record<string, unknown> = {}) =>
        addTask(userId, { status: 'failed', error: 'server restarted', failure_class: 'interrupted', completed_at: new Date(), terminal_notify_pending: true, ...cols });
    const deactivate = (id: string) => getUserManager().updateUser(id, { is_active: false });
    const taskOf = async (id: string) =>
        (await q('SELECT status, error, failure_class, terminal_notify_pending FROM agent_tasks WHERE id = $1', [id])).rows[0] as Record<string, unknown> | undefined;
    const lastEvent = async (id: string) =>
        (await q('SELECT from_status, to_status, reason FROM agent_task_events WHERE task_id = $1 ORDER BY id DESC LIMIT 1', [id])).rows[0] as Record<string, unknown> | undefined;
    const dispatched = (id: string) => mockDispatch.mock.calls.filter(([entry]) => entry.taskId === id).length;
    const CANCELLED = { status: 'cancelled', error: null, failure_class: null, terminal_notify_pending: false };

    beforeAll(() => { mockPool = new Pool({ connectionString: CONN, max: 8 }); });
    beforeEach(() => {
        mockDispatch.mockClear();
        Object.assign(limits, original.limits, { BOOT_RECOVERY_ENABLED: true, LEASE_ENABLED: true, RECOVERY_MAX_ATTEMPTS: 0 });
        Object.assign(bridge, original.bridge);
    });
    afterAll(async () => {
        Object.assign(limits, original.limits);
        Object.assign(bridge, original.bridge);
        await q('DELETE FROM users WHERE id = ANY($1::text[])', [created]);
        await mockPool.end();
    });

    it('재시작으로 끊긴 뒤 닫은 계정의 작업은 취소로 적고 실행하지 않으며, 열린 계정의 작업은 이어 실행한다', async () => {
        const [closed, open] = [await signUp('closed'), await signUp('open')];
        const [mine, other] = [await interruptedTask(closed), await interruptedTask(open)];
        await deactivate(closed);
        expect(await taskOf(mine)).toMatchObject({ status: 'failed', error: 'server restarted' });

        await recoverInterruptedAgentTasks();

        expect([dispatched(mine), dispatched(other)]).toEqual([0, 1]);
        expect(await taskOf(mine)).toEqual(CANCELLED);
        expect(await lastEvent(mine)).toEqual({ from_status: 'failed', to_status: 'cancelled', reason: 'account_inactive' });
        expect(await taskOf(other)).toMatchObject({ status: 'pending' });
    });

    it('지운 계정의 작업은 행과 함께 사라져 되살아나지 않는다', async () => {
        const id = await signUp('deleted');
        const taskId = await interruptedTask(id);
        await getUserManager().deleteUser(id);
        await recoverInterruptedAgentTasks();
        expect([await taskOf(taskId), dispatched(taskId)]).toEqual([undefined, 0]);
    });

    it.each(['running', 'queued'])('이미 닫힌 계정에 %s 로 남아 있던 작업도 취소한다', async (status) => {
        const id = await signUp(status);
        await deactivate(id);
        const taskId = await addTask(id, { status });
        await recoverInterruptedAgentTasks();
        expect([(await taskOf(taskId))?.status, dispatched(taskId)]).toEqual(['cancelled', 0]);
    });

    it('소유권이 지난 작업을 가져와 이어 실행하는 점검도 같다', async () => {
        const id = await signUp('lease');
        await deactivate(id);
        const taskId = await addTask(id, { status: 'running', lease_owner: 'gone:0', lease_until: new Date(Date.now() - 60_000) });
        await sweepExpiredTaskLeases();
        expect([(await taskOf(taskId))?.status, dispatched(taskId)]).toEqual(['cancelled', 0]);
    });

    it('로컬 기기 작업은 기기 대기로 주차하지 않고 취소한다', async () => {
        Object.assign(bridge, { ENABLED: true, DEVICE_WAIT_ENABLED: true });
        const id = await signUp('local');
        const taskId = await interruptedTask(id, { executor: 'local', device_id: 'd1' });
        await deactivate(id);
        await recoverInterruptedAgentTasks();
        expect(await taskOf(taskId)).toEqual(CANCELLED);
    });

    it('디스패치되지 못한 이어가기 후속도 취소한다', async () => {
        const id = await signUp('successor');
        await deactivate(id);
        const parent = await addTask(id, { status: 'completed' });
        const taskId = await addTask(id, { status: 'pending', continued_from_task_id: parent, updated_at: new Date(0) });
        await recoverInterruptedAgentTasks();
        expect([(await taskOf(taskId))?.status, dispatched(taskId)]).toEqual(['cancelled', 0]);
    });

    it('장기 실행 체인의 구간이면 루트에도 취소를 표시해 다음 구간을 만들지 않는다', async () => {
        const id = await signUp('chain');
        const root = await addTask(id, { status: 'completed', long_running: '{"maxSegments":3}' });
        const taskId = await interruptedTask(id, { chain_root_task_id: root });
        await deactivate(id);
        await recoverInterruptedAgentTasks();
        expect(await taskOf(taskId)).toEqual(CANCELLED);
        expect((await q('SELECT long_running FROM agent_tasks WHERE id = $1', [root])).rows[0].long_running).toEqual({ maxSegments: 3, cancelled: true });
    });

    it('거절된 뒤 계정이 다시 켜졌으면 취소하지 않는다 — 주인이 이어 할 수 있게 둔다', async () => {
        const id = await signUp('reopened');
        const taskId = await interruptedTask(id);
        await expect(withTransaction(mockPool, (tx) => cancelInterruptedTaskOfClosedAccount(tx, taskId))).resolves.toBe(false);
        expect(await taskOf(taskId)).toMatchObject({ status: 'failed', error: 'server restarted' });
    });

    // 복구와 닫기는 사용자 행에서 줄을 선다(data/active-account-lock) — 어느 쪽이 먼저든 닫힌 계정의 작업이 돌지 않는다
    describe('복구와 계정 닫기가 겹칠 때', () => {
        it('닫기가 커밋되기 전에 온 복구는 기다렸다가 취소한다', async () => {
            const id = await signUp('close-first');
            const taskId = await interruptedTask(id);
            const [real, held] = [mockPool, heldCommitPool(mockPool)];
            mockPool = held.pool;
            const closing = deactivate(id);
            await held.reached.finally(() => { mockPool = real; });
            const recovering = recoverInterruptedAgentTasks();
            await waitsForUserRow(mockPool).finally(held.release);
            await Promise.all([recovering, closing]);
            expect(await taskOf(taskId)).toEqual(CANCELLED);
            expect(dispatched(taskId)).toBe(0);
        });

        it('복구가 먼저 잡은 작업은 닫기가 기다렸다가 취소한다', async () => {
            const id = await signUp('claim-first');
            const taskId = await interruptedTask(id);
            const held = heldCommitPool(mockPool);
            const claiming = new AgentTaskRepository(held.pool).claimAgentTaskForRecovery(taskId, 'failed');
            await held.reached;
            const closing = deactivate(id);
            await waitsForUserRow(mockPool).finally(held.release);
            expect(await claiming).toBe(true);
            await closing;
            expect((await taskOf(taskId))?.status).toBe('cancelled');
        });
    });
});
