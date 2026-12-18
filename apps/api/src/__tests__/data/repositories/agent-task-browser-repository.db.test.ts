import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { Pool, type PoolClient } from 'pg';
import {
    AgentTaskBrowserRepository, type BrowserSessionRow,
} from '../../../data/repositories/agent-task-browser-repository';
import type { TransactionClient } from '../../../data/retry-wrapper';
import { hashBrowserSpec } from '../../../utils/browser-call-rules';

const connectionString = process.env.TEST_DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;
const schema = 'browser_' + randomUUID().replaceAll('-', '');
const migration = '231_agent_task_browser.sql';
const writeMigration = '232_agent_task_browser_call_write.sql';
const readMigration = (file: string) => readFileSync(resolve(__dirname, '../../../../../../db/migrations', file), 'utf8');
const goto = { type: 'goto', url: 'https://example.test' };
const click = { type: 'click', selector: '#submit' };

function onConnection(client: PoolClient, beforeCommit?: () => Promise<void>): AgentTaskBrowserRepository {
    const query = async (sql: string, params?: unknown[]) => {
        if (sql === 'COMMIT' && beforeCommit) await beforeCommit();
        return client.query(sql, params);
    };
    return new AgentTaskBrowserRepository({ query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool);
}

describeDb('AgentTaskBrowserRepository (PostgreSQL)', () => {
    let pool: Pool;
    let a: PoolClient;
    let b: PoolClient;
    let repo: AgentTaskBrowserRepository;
    let other: AgentTaskBrowserRepository;
    let taskId: string;
    let pidB: number;

    beforeAll(async () => {
        pool = new Pool({ connectionString, max: 2 });
        a = await pool.connect();
        b = await pool.connect();
        await a.query(`CREATE SCHEMA "${schema}"`);
        for (const client of [a, b]) {
            await client.query("SELECT set_config('search_path', $1, false), set_config('lock_timeout', $2, false)", [schema, '3s']);
        }
        pidB = (await b.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        await a.query('CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, status TEXT NOT NULL, error TEXT)');
        await a.query('CREATE TABLE approvals (call_id TEXT PRIMARY KEY)');
        await a.query(readMigration(migration));
        await a.query(readMigration(migration));
        await a.query(readMigration(writeMigration));
        await a.query(readMigration(writeMigration));
        repo = onConnection(a);
        other = onConnection(b);
    });

    beforeEach(async () => {
        taskId = randomUUID();
        await a.query('INSERT INTO agent_tasks VALUES ($1, $2)', [taskId, 'running']);
    });

    afterAll(async () => {
        try {
            if (a) await a.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        } finally {
            a?.release();
            b?.release();
            await pool?.end();
        }
    });

    async function open(): Promise<BrowserSessionRow> {
        const opened = await repo.openSession(taskId, { reason: 'start' });
        expect(opened).toBeDefined();
        return (await repo.recordInstance(taskId, opened!, 'daemon'))!;
    }

    function start(session: BrowserSessionRow, callId: string, actions: readonly { type: string }[] = [click]) {
        return {
            taskId, callId, epoch: session.epoch, owner_generation: session.owner_generation,
            instanceId: session.instance_id!, firstAction: actions[0], hasWrite: actions.some((action) => action.type === 'click'),
            specHash: hashBrowserSpec({ actions }),
        };
    }

    async function finishUnknown(session: BrowserSessionRow, callId: string): Promise<void> {
        const execution = start(session, callId);
        expect(await repo.startCall(execution)).toBe('started');
        expect(await repo.finishCall(taskId, callId, session.owner_generation, execution, { state: 'unknown', unresolved: true }))
            .toBe(true);
    }

    async function waitForBlocked(): Promise<void> {
        for (let i = 0; i < 100; i++) {
            const result = await a.query<{ blocked: boolean }>(
                'SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked', [pidB]);
            if (result.rows[0].blocked) return;
            await setTimeout(10);
        }
        throw new Error('두 번째 연결이 첫 번째 연결의 행 잠금을 기다리지 않았습니다');
    }

    it('인계가 세대 행을 먼저 잡으면 겹친 실행 선점은 실패한다', async () => {
        const session = await open();
        await repo.planCalls(taskId, ['race']);
        await a.query('BEGIN');
        let attempt: Promise<string> | undefined;
        try {
            const takeover = await repo.beginTakeover(taskId, session);
            expect(takeover).toMatchObject({ control: 'handing_over', epoch: 2, takeover_epoch: 2 });
            attempt = other.startCall(start(session, 'race'));
            await waitForBlocked();
        } finally {
            await a.query('COMMIT');
            await attempt;
        }
        expect(await attempt).toBe('conflict');
        expect(await repo.getCall(taskId, 'race')).toMatchObject({ state: 'planned', epoch: null });
    });

    it('실행이 먼저 잡히면 겹친 인계는 커밋 뒤 시작하고 진행 중 호출을 보존한다', async () => {
        const session = await open();
        await repo.planCalls(taskId, ['first']);
        let takeover: Promise<BrowserSessionRow | undefined> | undefined;
        const first = onConnection(a, async () => {
            takeover = other.beginTakeover(taskId, session);
            await waitForBlocked();
        });
        try {
            expect(await first.startCall(start(session, 'first'))).toBe('started');
        } finally {
            await takeover;
        }
        expect(await takeover).toMatchObject({ control: 'handing_over', epoch: 2 });
        expect(await repo.getCall(taskId, 'first')).toMatchObject({ state: 'running', epoch: 1 });
    });

    it('인계 취소가 늦은 확정을 막고 실제 반환 기록을 남기지 않는다', async () => {
        const session = await open();
        const handover = (await repo.beginTakeover(taskId, session))!;
        let late: Promise<BrowserSessionRow | undefined> | undefined;
        const cancelling = onConnection(a, async () => {
            late = other.completeTakeover(taskId, handover);
            await waitForBlocked();
        });
        try {
            expect(await cancelling.release(taskId, handover)).toBe('cancelled');
        } finally {
            await late;
        }
        expect(await late).toBeUndefined();
        expect(await repo.getSession(taskId)).toMatchObject({ control: 'agent', epoch: 2, released_epoch: 0 });
    });

    it('겹쳐 들어온 늦은 강제와 반환은 다음 세대를 바꾸지 않는다', async () => {
        const session = await open();
        const cancelled = (await repo.beginTakeover(taskId, session))!;
        let lateForce: Promise<BrowserSessionRow | undefined> | undefined;
        let next: BrowserSessionRow | undefined;
        const transition = onConnection(a, async () => {
            next = await repo.beginTakeover(taskId, cancelled);
            lateForce = other.forceTakeover(taskId, cancelled, 'late-reset', []);
            await waitForBlocked();
        });
        try {
            expect(await transition.release(taskId, cancelled)).toBe('cancelled');
        } finally {
            await lateForce;
        }
        expect(await lateForce).toBeUndefined();
        await a.query('BEGIN');
        let lateRelease: Promise<string> | undefined;
        try {
            expect(await repo.completeTakeover(taskId, next!)).toMatchObject({ control: 'user', epoch: 3 });
            lateRelease = other.release(taskId, cancelled);
            await waitForBlocked();
        } finally {
            await a.query('COMMIT');
            await lateRelease;
        }
        expect(await lateRelease).toBe('conflict');
        expect(await repo.getSession(taskId)).toMatchObject({ control: 'user', epoch: 3, instance_id: 'daemon' });
        expect(await other.release(taskId, next!)).toBe('released');
        expect(await repo.release(taskId, next!)).toBe('already_released');
    });

    it('한 응답의 후속 호출은 첫 호출 도중 인계가 시작되면 반환 뒤에도 막힌다', async () => {
        const session = await open();
        await repo.recordObservation(taskId, session);
        const batch = await repo.planCalls(taskId, ['batch-a', 'batch-b']);
        expect(batch.map((row) => row.seen_epoch)).toEqual([1, 1]);
        const execution = start(session, 'batch-a');
        expect(await repo.startCall(execution)).toBe('started');
        const handover = (await other.beginTakeover(taskId, session))!;
        expect(await other.completeTakeover(taskId, handover)).toBeDefined();
        expect(await other.release(taskId, handover)).toBe('released');
        expect(await repo.recordObservation(taskId, handover)).toBe(true);
        expect(await other.recordObservation(taskId, session)).toBe(false);
        expect(await repo.finishCall(taskId, 'batch-a', session.owner_generation, execution, { state: 'done', unresolved: false }))
            .toBe(true);
        expect(await other.startCall(start(handover, 'batch-b'))).toBe('conflict');
        expect(await repo.markNotRun(taskId, 'batch-b', 'stale_screen')).toBe(true);
        expect(await other.getCall(taskId, 'batch-b')).toMatchObject({ seen_epoch: 1, state: 'not_run' });
    });

    it('인계 뒤 유휴 종료로 재시작해도 예전 goto, click 은 막힌다', async () => {
        const session = await open();
        await repo.planCalls(taskId, ['old-goto']);
        const handover = (await other.beginTakeover(taskId, session))!;
        await other.completeTakeover(taskId, handover);
        await other.release(taskId, handover);
        await a.query('BEGIN');
        let oldCall: Promise<string> | undefined;
        try {
            const restarted = (await repo.openSession(taskId, { ...handover, reason: 'restart' }))!;
            expect(restarted).toMatchObject({ epoch: 3, takeover_epoch: 2, epoch_reason: 'restart', restored: true, instance_id: null });
            const daemon = (await repo.recordInstance(taskId, restarted, 'restarted-daemon'))!;
            oldCall = other.startCall(start(daemon, 'old-goto', [goto, click]));
            await waitForBlocked();
        } finally {
            await a.query('COMMIT');
            await oldCall;
        }
        expect(await oldCall).toBe('conflict');
        expect(await repo.getCall(taskId, 'old-goto')).toMatchObject({ state: 'planned', seen_epoch: 0 });
    });

    it('미해결 쓰기와 승인 소비는 최신 확인 집합으로 실제 선점할 때만 함께 확정된다', async () => {
        const session = await open();
        await repo.planCalls(taskId, ['lost', 'approved', 'refused', 'read']);
        await finishUnknown(session, 'lost');
        expect(await other.startCall(start(session, 'approved'))).toBe('approval_required');
        const consume = jest.fn(async (client: TransactionClient, id: string, accepted: boolean) => {
            await client.query('INSERT INTO approvals VALUES ($1)', [id]);
            return accepted;
        });
        const approval = { unresolvedIds: ['lost'], consume: (client: TransactionClient) => consume(client, 'approved', true) };
        expect(await repo.startCall({
            ...start(session, 'refused'),
            approval: { ...approval, consume: (client) => consume(client, 'refused', false) },
        })).toBe('approval_required');
        expect((await b.query('SELECT * FROM approvals')).rows).toEqual([]);
        expect(await other.listUnresolved(taskId)).toEqual(['lost']);
        expect(await other.getCall(taskId, 'refused')).toMatchObject({ state: 'planned' });
        const read = start(session, 'read', [goto]);
        expect(await other.startCall(read)).toBe('started');
        expect(await other.listUnresolved(taskId)).toEqual(['lost']);
        expect(await other.finishCall(taskId, 'read', session.owner_generation, read, { state: 'done', unresolved: false }))
            .toBe(true);
        const handover = (await other.beginTakeover(taskId, session))!;
        expect(await repo.startCall({ ...start(session, 'approved'), approval })).toBe('conflict');
        expect(consume).toHaveBeenCalledTimes(1);
        expect(await repo.listUnresolved(taskId)).toEqual(['lost']);
        await other.release(taskId, handover);
        await other.recordObservation(taskId, handover);
        await repo.planCalls(taskId, ['fresh']);
        const starting = onConnection(a, async () => {
            expect(await other.getCall(taskId, 'fresh')).toMatchObject({ state: 'planned' });
            expect(await other.listUnresolved(taskId)).toEqual(['lost']);
            expect((await b.query('SELECT * FROM approvals')).rows).toEqual([]);
        });
        expect(await starting.startCall({ ...start(handover, 'fresh'), approval })).toBe('started');
        expect(await other.listUnresolved(taskId)).toEqual([]);
        expect((await b.query('SELECT * FROM approvals')).rows).toEqual([{ call_id: 'approved' }]);
    });

    it('강제 인계는 실행 중 쓰기만 미해결로 만들고 옛 소유자는 종결할 수 없다', async () => {
        const session = await open();
        await repo.planCalls(taskId, ['force-write', 'force-read']);
        const write = start(session, 'force-write');
        expect(await repo.startCall(write)).toBe('started');
        expect(await other.startCall(start(session, 'force-read', [goto]))).toBe('started');
        const handover = (await repo.beginTakeover(taskId, session))!;
        const owned = (await other.claimOwner(taskId, handover.owner_generation))!;
        expect(owned.owner_generation).toBe('2');
        expect(await repo.forceTakeover(taskId, handover, 'old-owner', [])).toBeUndefined();
        expect(await repo.finishCall(taskId, 'force-write', handover.owner_generation, write, { state: 'done', unresolved: false }))
            .toBe(false);
        expect(await other.forceTakeover(taskId, owned, 'new-context', ['force-read']))
            .toMatchObject({ control: 'user', restored: true, epoch: 2, instance_id: 'new-context' });
        expect(await repo.listUnresolved(taskId)).toEqual(['force-write']);
        expect(await repo.getCall(taskId, 'force-read')).toMatchObject({ state: 'failed', unresolved: false });
    });

    it('선점 때 쓰기 여부를 남겨, 결과를 받지 못한 읽기 전용 호출은 실행하던 서버가 없어도 미해결 쓰기로 닫지 않는다', async () => {
        const session = await open();
        await repo.planCalls(taskId, ['gone-read', 'gone-write', 'gone-old']);
        expect(await repo.startCall(start(session, 'gone-read', [goto]))).toBe('started');
        // 실행 중인 읽기 전용 호출은 다른 쓰기의 선점을 막지 않는다
        expect(await repo.startCall(start(session, 'gone-write'))).toBe('started');
        expect(await repo.startCall(start(session, 'gone-old', [goto]))).toBe('started');
        expect(await repo.getCall(taskId, 'gone-read')).toMatchObject({ state: 'running', has_write: false });
        expect(await repo.getCall(taskId, 'gone-write')).toMatchObject({ state: 'running', has_write: true });
        // 열이 생기기 전에 시작한 호출 — 쓰기 여부를 모른다
        await a.query("UPDATE agent_task_browser_calls SET has_write = NULL WHERE call_id = 'gone-old'");
        // 서버 재시작 — 이 서버는 실행 중 호출을 모른다(읽기 전용 목록이 비어 있다)
        await repo.settleLostCalls(taskId);
        expect(await repo.getCall(taskId, 'gone-read')).toMatchObject({ state: 'failed', unresolved: false });
        expect(await repo.getCall(taskId, 'gone-write')).toMatchObject({ state: 'unknown', unresolved: true });
        expect(await repo.getCall(taskId, 'gone-old')).toMatchObject({ state: 'unknown', unresolved: true });
    });

    it('끝난 작업에서는 사용자의 새 반환을 거절하고 이미 돌려준 세대의 재시도만 받는다', async () => {
        const ended = { refuseEnded: { restartError: 'server restarted' } };
        const session = await open();
        const user = (await repo.completeTakeover(taskId, (await repo.beginTakeover(taskId, session))!))!;
        await a.query("UPDATE agent_tasks SET status = 'completed' WHERE id = $1", [taskId]);
        expect(await repo.release(taskId, user, ended)).toBe('task_ended');
        expect(await repo.getSession(taskId)).toMatchObject({ control: 'user', released_epoch: 0 });
        // 부팅 복구가 되살릴 실패는 끝난 것이 아니다
        await a.query("UPDATE agent_tasks SET status = 'failed', error = 'server restarted' WHERE id = $1", [taskId]);
        expect(await repo.release(taskId, user, ended)).toBe('released');
        await a.query("UPDATE agent_tasks SET status = 'cancelled', error = NULL WHERE id = $1", [taskId]);
        expect(await repo.release(taskId, user, ended)).toBe('already_released');
    });

    it('이어가기를 미루고 반환 뒤 미해결 쓰기와 못 본 인계 경계를 한 번에 옮긴다', async () => {
        const session = await open();
        const child = randomUUID();
        await a.query('INSERT INTO agent_tasks VALUES ($1, $2)', [child, 'pending']);
        await repo.planCalls(taskId, ['parent-lost']);
        await finishUnknown(session, 'parent-lost');
        const handover = (await other.beginTakeover(taskId, session))!;
        expect(await repo.inheritContinuation(taskId, child)).toBe(false);
        await other.release(taskId, handover);
        expect(await repo.inheritContinuation(taskId, child)).toBe(true);
        expect(await other.inheritContinuation(taskId, child)).toBe(true);
        expect(await repo.listUnresolved(taskId)).toEqual([]);
        expect(await other.listUnresolved(child)).toEqual(['parent-lost']);
        expect(await repo.getSession(child)).toMatchObject({
            takeover_epoch: 1, observed_epoch: 0, epoch: 1, epoch_reason: 'start', instance_id: null,
        });
        const [planned] = await other.planCalls(child, ['child-write']);
        expect(planned.seen_epoch).toBe(0);
        await a.query('DELETE FROM agent_tasks WHERE id = $1', [taskId]);
        expect(await other.getSession(taskId)).toBeUndefined();
        expect(await other.getCall(child, 'parent-lost')).toMatchObject({ unresolved: true });
    });

    it('첫 인계는 세대 1이며, 끝난 작업은 새 세션을 열지 못한다', async () => {
        expect(await repo.openSession(taskId, { reason: 'takeover' }))
            .toMatchObject({ epoch: 1, takeover_epoch: 1, epoch_reason: 'takeover', control: 'handing_over' });
        expect(await other.openSession(taskId, { reason: 'takeover' })).toBeUndefined();
        const ended = randomUUID();
        await a.query('INSERT INTO agent_tasks VALUES ($1, $2)', [ended, 'completed']);
        expect(await other.openSession(ended, { reason: 'start' })).toBeUndefined();
    });

    it('컨테이너가 사라진 세션의 넘겨받기는 새로 열며 바로 인계하고 restored 를 남긴다', async () => {
        const session = await open();
        await repo.planCalls(taskId, ['before-idle']);
        let racing: Promise<BrowserSessionRow | undefined> | undefined;
        const reopening = onConnection(a, async () => {
            racing = other.reopenTakeover(taskId, session, 'daemon');
            await waitForBlocked();
        });
        let reopened: BrowserSessionRow | undefined;
        try {
            reopened = await reopening.reopenTakeover(taskId, session, 'daemon');
        } finally {
            await racing;
        }
        expect(reopened).toMatchObject({
            control: 'handing_over', epoch: 2, epoch_reason: 'takeover', takeover_epoch: 2, restored: true, instance_id: null,
        });
        expect(await racing).toBeUndefined();
        expect(await other.openSession(taskId, { ...session, reason: 'restart' })).toBeUndefined();
        const daemon = (await repo.recordInstance(taskId, reopened!, 'reopened'))!;
        expect(await repo.completeTakeover(taskId, daemon)).toMatchObject({ control: 'user', restored: true, epoch: 2 });
        // 인계 뒤 화면을 보지 않은 예전 호출은 여전히 막힌다.
        expect(await repo.release(taskId, daemon)).toBe('released');
        expect(await other.startCall(start(daemon, 'before-idle', [goto, click]))).toBe('conflict');
    });

    it('조작 중 데몬이 죽은 세션은 다시 열 때만 다음 세대로 인계되고 늦은 반환은 거절된다', async () => {
        const session = await open();
        const handover = (await repo.beginTakeover(taskId, session))!;
        const user = (await repo.completeTakeover(taskId, handover))!;
        expect(await other.reopenTakeover(taskId, user, 'someone-else')).toBeUndefined();
        const reopened = (await other.reopenTakeover(taskId, user, 'daemon'))!;
        expect(reopened).toMatchObject({ control: 'handing_over', epoch: 3, takeover_epoch: 3, restored: true, released_epoch: 0 });
        expect(await repo.release(taskId, user)).toBe('conflict');
        const ended = randomUUID();
        await a.query('INSERT INTO agent_tasks VALUES ($1, $2)', [ended, 'running']);
        const endedSession = (await repo.openSession(ended, { reason: 'start' }))!;
        await a.query('UPDATE agent_tasks SET status = $2 WHERE id = $1', [ended, 'cancelled']);
        expect(await repo.reopenTakeover(ended, endedSession, null)).toBeUndefined();
    });

    it('아무도 다시 열지 않으면 점검이 agent 로 되돌리고 실행 중 호출을 같은 트랜잭션에서 종결한다', async () => {
        const session = await open();
        await repo.planCalls(taskId, ['lost-write', 'lost-read']);
        const write = start(session, 'lost-write');
        expect(await repo.startCall(write)).toBe('started');
        expect(await repo.startCall(start(session, 'lost-read', [goto]))).toBe('started');
        const handover = (await repo.beginTakeover(taskId, session))!;
        expect(await repo.returnLostControl(taskId, handover, 'other-instance', [])).toBeUndefined();
        let lateFinish: Promise<boolean> | undefined;
        const reverting = onConnection(a, async () => {
            // 커밋 전에는 바깥에서 아무것도 바뀌지 않았고, 옛 조회의 종결은 세션 잠금을 기다린다.
            expect(await other.getSession(taskId)).toMatchObject({ control: 'handing_over' });
            expect(await other.getCall(taskId, 'lost-write')).toMatchObject({ state: 'running' });
            lateFinish = other.finishCall(taskId, 'lost-write', session.owner_generation, write, { state: 'done', unresolved: false });
            await waitForBlocked();
        });
        let reverted: BrowserSessionRow | undefined;
        try {
            reverted = await reverting.returnLostControl(taskId, handover, 'daemon', ['lost-read']);
        } finally {
            await lateFinish;
        }
        expect(reverted).toMatchObject({ control: 'agent', epoch: 2, instance_id: null, released_epoch: 0 });
        expect(await lateFinish).toBe(false);
        expect(await repo.getCall(taskId, 'lost-write')).toMatchObject({ state: 'unknown', unresolved: true });
        expect(await repo.getCall(taskId, 'lost-read')).toMatchObject({ state: 'failed', unresolved: false });
        expect(await repo.listUnresolved(taskId)).toEqual(['lost-write']);
        // 되돌린 뒤에는 에이전트의 다음 호출이 restart 로 새로 연다.
        expect(await other.openSession(taskId, { ...reverted!, reason: 'restart' }))
            .toMatchObject({ control: 'agent', epoch: 3, epoch_reason: 'restart', restored: true });
    });

    it('사용자 제어 중이던 세션을 점검이 되돌리면 실제 반환으로 기록한다', async () => {
        const session = await open();
        const handover = (await repo.beginTakeover(taskId, session))!;
        const user = (await repo.completeTakeover(taskId, handover))!;
        expect(await other.returnLostControl(taskId, user, 'daemon', [])).toMatchObject({ control: 'agent', released_epoch: 2 });
        expect(await repo.release(taskId, user)).toBe('already_released');
        expect(await repo.returnLostControl(taskId, user, null, [])).toBeUndefined();
    });

    it('롤백을 두 번 적용하고 재적용할 수 있다', async () => {
        const index = "SELECT to_regclass('idx_agent_task_browser_calls_task') AS idx";
        expect((await a.query(index)).rows[0].idx).not.toBeNull();
        await a.query('BEGIN');
        try {
            const column = "SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'agent_task_browser_calls' AND column_name = 'has_write'";
            await a.query(readMigration('rollbacks/' + writeMigration));
            await a.query(readMigration('rollbacks/' + writeMigration));
            expect((await a.query(column)).rowCount).toBe(0);
            await a.query(readMigration(writeMigration));
            expect((await a.query(column)).rowCount).toBe(1);
            await a.query(readMigration('rollbacks/' + migration));
            expect((await a.query(index)).rows[0]).toEqual({ idx: null });
            await a.query(readMigration('rollbacks/' + migration));
            const result = await a.query("SELECT to_regclass('agent_task_browser_calls') AS calls, to_regclass('agent_task_browser_sessions') AS sessions");
            expect(result.rows[0]).toEqual({ calls: null, sessions: null });
            await a.query(readMigration(migration));
            expect(await repo.getSession(taskId)).toBeUndefined();
        } finally {
            await a.query('ROLLBACK');
        }
    });
});
