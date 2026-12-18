/**
 * 공유 브라우저의 수명 점검 — 설계 6절 완료 기준 8(끝난 뒤 남는 컨테이너 0)·12(유휴로 자동 반환돼도 질문은 답해지지 않는다).
 * 실제 세션 기록(임시 PostgreSQL) + 데몬 대역 + 컨테이너 목록 대역. 필요: TEST_DATABASE_URL.
 */
process.env.SSRF_ALLOWED_HOSTS = '127.0.0.1:8090';

import { BROWSER_CALL, BROWSER_LIFECYCLE } from '../../../config/agent-task-browser-web';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import { STOPPED_BROWSER_INSTANCE } from '../../../data/repositories/agent-task-browser-repository';
import { AGENT_TASK_RESTART_ERROR } from '../../../services/agent-task/shutdown-drain';
import { BrowserDaemonError, type BrowserDaemonContainer } from '../../../services/task-sandbox/browser-daemon-client';
import { releaseBrowser, takeOverBrowser } from '../../../services/task-sandbox/browser-handover';
import {
    checkSharedBrowsers, reapOrphanBrowsers, restoreBrowserSlots, stopTaskBrowser, type LifecyclePorts,
} from '../../../services/task-sandbox/browser-lifecycle';
import {
    acquireBrowserSlot, browserSlotHolders, getSharedBrowserHooks, resetBrowserSlotsForTest, setSharedBrowserHooks, SharedBrowserSession,
} from '../../../services/task-sandbox/browser-session-service';
import { createDaemonDouble } from '../../helpers/browser-daemon-double';
import { browserSchema } from '../../helpers/shared-browser-db';

const connectionString = process.env.TEST_DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;
const db = browserSchema(connectionString ?? 'postgres://unused');
const { pool, repo, newTask } = db;

beforeAll(async () => {
    if (!connectionString) return;
    await db.create();
    // 점검이 읽는 열·표만 더한다 — 작업의 오류(재시작 판별)와 브라우저 질문
    await pool.query('ALTER TABLE agent_tasks ADD COLUMN error TEXT');
    await pool.query(`CREATE TABLE agent_task_approvals (
        approval_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
        tool_name TEXT NOT NULL, args JSONB, status TEXT NOT NULL DEFAULT 'pending', answer_text TEXT,
        expires_at TIMESTAMPTZ NOT NULL, decided_at TIMESTAMPTZ)`);
});
afterAll(async () => { if (connectionString) await db.drop(); });
beforeEach(() => resetBrowserSlotsForTest());
// 점검은 표 전체를 본다 — 앞 시험의 세션이 다음 시험의 점검에 끼지 않게
afterEach(async () => { if (connectionString) await pool.query('DELETE FROM agent_task_browser_sessions'); });

type Double = ReturnType<typeof createDaemonDouble>;

/** 컨테이너 목록 대역 — stop 은 내리기 직전 확인(before)이 허락할 때만 지운다 */
function lifecycle(d: Double, running: readonly string[]) {
    const containers = new Map(running.map((taskId) => [taskId, { running: true }]));
    const stopped: string[] = [];
    const ports: LifecyclePorts = {
        repo,
        cfg: { ...getTaskSandboxConfig(), browserPersist: false },
        send: d.port.send,
        stop: async (taskId, before) => {
            const found = containers.get(taskId);
            if (!found) return true;
            const present: BrowserDaemonContainer = { state: 'present', running: found.running, legacy: false, egressChanged: false, foreign: false };
            if (before && !await before(present)) return false;
            containers.delete(taskId);
            stopped.push(taskId);
            return true;
        },
        list: async () => new Map(containers),
        release: (taskId, epoch, idleMs) => releaseBrowser(taskId, epoch, { repo, ...d.port }, { idleMs }),
    };
    return { ports, containers, stopped };
}

/** 사용자가 넘겨받은 브라우저 — 세대를 돌려준다 */
async function heldByUser(d: Double): Promise<{ taskId: string; epoch: number }> {
    const taskId = await newTask();
    const out = await takeOverBrowser(taskId, {}, { repo, ...d.port });
    if (out.kind !== 'ok' || out.view.control !== 'user') throw new Error(`넘겨받지 못했다: ${JSON.stringify(out)}`);
    return { taskId, epoch: out.view.epoch };
}

/** 사용자의 마지막 조작을 ms 만큼 앞으로 당긴다 */
const idleUser = (taskId: string, ms: number) => pool.query(
    `UPDATE agent_task_browser_sessions SET last_user_at = NOW() - make_interval(secs => $2), updated_at = NOW() - make_interval(secs => $2)
     WHERE task_id = $1`, [taskId, ms / 1000]);

const askBrowserHelp = (taskId: string) => pool.query(
    `INSERT INTO agent_task_approvals (approval_id, task_id, tool_name, args, expires_at)
     VALUES ($1, $2, 'ask_human', $3, NOW() + interval '1 day')`,
    [`ap_${taskId}`, taskId, JSON.stringify({ question: '로그인해 주세요', handoff: 'browser' })]);

const controlOf = async (taskId: string) => (await repo.getSession(taskId))?.control;

describeDb('유휴 자동 반환(완료 기준 12)', () => {
    it('질문이 없으면 사용자 유휴 시간이 지나면 에이전트에게 돌려준다', async () => {
        const d = createDaemonDouble();
        const { taskId } = await heldByUser(d);
        const { ports } = lifecycle(d, [taskId]);
        await checkSharedBrowsers(ports);
        expect(await controlOf(taskId)).toBe('user');

        await idleUser(taskId, BROWSER_LIFECYCLE.USER_IDLE_MS + 60_000);
        await checkSharedBrowsers(ports);
        expect(await controlOf(taskId)).toBe('agent');
        expect(d.state.ops.at(-1)).toBe('resume');
    });

    it('브라우저 질문이 기다리는 동안은 더 길게 두고, 자동으로 돌려줘도 그 질문은 답하지 않는다', async () => {
        expect(BROWSER_LIFECYCLE.HANDOFF_IDLE_MS).toBeGreaterThan(BROWSER_LIFECYCLE.USER_IDLE_MS + 60_000);
        const d = createDaemonDouble();
        const { taskId } = await heldByUser(d);
        await askBrowserHelp(taskId);
        const { ports } = lifecycle(d, [taskId]);

        await idleUser(taskId, BROWSER_LIFECYCLE.USER_IDLE_MS + 60_000);
        await checkSharedBrowsers(ports);
        expect(await controlOf(taskId)).toBe('user');

        await idleUser(taskId, BROWSER_LIFECYCLE.HANDOFF_IDLE_MS + 60_000);
        await checkSharedBrowsers(ports);
        expect(await controlOf(taskId)).toBe('agent');
        const { rows } = await pool.query('SELECT status, answer_text, decided_at FROM agent_task_approvals WHERE task_id = $1', [taskId]);
        expect(rows).toEqual([{ status: 'pending', answer_text: null, decided_at: null }]);
    });
});

describeDb('끝난 작업의 컨테이너(완료 기준 8)', () => {
    it('끝났거나 지워진 작업의 컨테이너만 내린다 — 실행 중·서버 재시작으로 잠시 failed 인 작업은 둔다', async () => {
        const completed = await newTask('completed');
        const cancelled = await newTask('cancelled');
        const failed = await newTask('failed');
        const restarted = await newTask('failed');
        await pool.query('UPDATE agent_tasks SET error = $2 WHERE id = $1', [restarted, AGENT_TASK_RESTART_ERROR]);
        const running = await newTask('running');
        const deleted = 'tdeleted0000';
        const { ports, containers, stopped } = lifecycle(createDaemonDouble(), [completed, cancelled, failed, restarted, running, deleted]);

        expect(await reapOrphanBrowsers(ports)).toBe(4);
        expect([...stopped].sort()).toEqual([completed, cancelled, failed, deleted].sort());
        expect([...containers.keys()].sort()).toEqual([restarted, running].sort());
    });

    it('작업이 끝나면 사용자가 쥐고 있던 브라우저도 내리고, 세션은 에이전트 제어·브라우저 없음으로 남는다', async () => {
        const d = createDaemonDouble();
        const { taskId } = await heldByUser(d);
        const { ports, containers } = lifecycle(d, [taskId]);

        expect(await stopTaskBrowser(taskId, { saveState: true }, ports)).toBe(true);
        expect(containers.has(taskId)).toBe(false);
        expect(await repo.getSession(taskId)).toMatchObject({ control: 'agent', instance_id: null });
    });

    it('에이전트가 쓰던 브라우저는 내린 뒤 정리된 표시(stopped)를 남긴다 — 다음 사용은 새로 연다', async () => {
        const d = createDaemonDouble();
        const { taskId, epoch } = await heldByUser(d);
        expect(await releaseBrowser(taskId, epoch, { repo, ...d.port })).toBe('released');
        const { ports, containers } = lifecycle(d, [taskId]);

        expect(await stopTaskBrowser(taskId, {}, ports)).toBe(true);
        expect(containers.has(taskId)).toBe(false);
        expect(await repo.getSession(taskId)).toMatchObject({ control: 'agent', instance_id: STOPPED_BROWSER_INSTANCE });
    });

    it('에이전트 유휴 시간이 지나면 컨테이너를 내리고, 다시 쓰면 새로 열 수 있게 표시한다', async () => {
        const d = createDaemonDouble();
        const { taskId, epoch } = await heldByUser(d);
        expect(await releaseBrowser(taskId, epoch, { repo, ...d.port })).toBe('released');
        const { ports, containers } = lifecycle(d, [taskId]);
        await checkSharedBrowsers(ports);
        expect(containers.has(taskId)).toBe(true);

        await pool.query(
            `UPDATE agent_task_browser_sessions SET updated_at = NOW() - make_interval(secs => $2), last_agent_at = NULL,
                last_user_at = NOW() - make_interval(secs => $2) WHERE task_id = $1`,
            [taskId, (BROWSER_LIFECYCLE.AGENT_IDLE_MS + 60_000) / 1000]);
        await checkSharedBrowsers(ports);
        expect(containers.has(taskId)).toBe(false);
        expect((await repo.getSession(taskId))?.instance_id).toBe(STOPPED_BROWSER_INSTANCE);
    });
});

describeDb('동시 실행 자리(고칠 것 10)', () => {
    const hooksBefore = getSharedBrowserHooks();
    afterEach(() => setSharedBrowserHooks(hooksBefore));

    /** 이 서버가 모르는 에이전트 브라우저 — 세션 행과 떠 있는 컨테이너만 있다(재시작 전의 서버가 띄운 것) */
    async function runningBrowser(): Promise<string> {
        const taskId = await newTask();
        const opened = await repo.openSession(taskId, { reason: 'start' });
        await repo.recordInstance(taskId, opened!, `daemon-${taskId}`);
        return taskId;
    }

    it('다시 뜬 서버는 첫 자리 배정 전에 떠 있는 컨테이너를 자리로 적어 상한을 넘겨 띄우지 않는다', async () => {
        const d = createDaemonDouble();
        const running: string[] = [];
        for (let i = 0; i < BROWSER_CALL.MAX_DAEMONS; i++) running.push(await runningBrowser());
        const { ports } = lifecycle(d, running);
        setSharedBrowserHooks({ restoreSlots: () => restoreBrowserSlots(ports) });
        resetBrowserSlotsForTest(true);
        expect(await acquireBrowserSlot(await newTask(), { waitMs: 0 })).toBe(false);
        expect(browserSlotHolders().map((h) => h.taskId).sort()).toEqual([...running].sort());
        // 이미 떠 있던 작업은 제 자리를 그대로 쓴다
        expect(await acquireBrowserSlot(running[0], { waitMs: 0 })).toBe(true);
    });

    it('데몬을 띄우지 못하면 잡은 자리를 바로 돌려주고, 떠 있는데 응답을 모르는 데몬은 자리를 둔다', async () => {
        setSharedBrowserHooks({});
        for (const [code, kept] of [['start_failed', false], ['not_ready', false], ['unknown', true]] as const) {
            const taskId = await newTask();
            const session = new SharedBrowserSession(taskId, {
                repo,
                daemon: { send: async () => ({ kind: 'unavailable', reason: 'no_container' }), ensure: async () => { throw new BrowserDaemonError('실패', code); } },
            });
            expect(await session.ensureReady()).toMatchObject({ kind: 'failed' });
            expect(browserSlotHolders().some((h) => h.taskId === taskId)).toBe(kept);
        }
    });
});
