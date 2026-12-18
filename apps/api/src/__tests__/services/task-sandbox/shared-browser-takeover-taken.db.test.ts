/**
 * 넘겨받기 완료 신호(taken) — 라우트가 "넘겨받기 완료" 감사를 남기는 근거이고, 관리자 작업 지표가 그 감사를 센다.
 * handing_over → user 전이를 DB 에서 일으킨 호출만 taken 이다(같은 세대에 한 번). 시작·반복 확인·취소에는 없다.
 * 실제 세션 기록(임시 PostgreSQL) + 데몬 대역. 필요: TEST_DATABASE_URL.
 */
process.env.SSRF_ALLOWED_HOSTS = '127.0.0.1:8090';
jest.mock('../../../config/agent-task-browser-web', () => {
    const actual = jest.requireActual('../../../config/agent-task-browser-web');
    return { ...actual, BROWSER_CALL: { ...actual.BROWSER_CALL, TAKEOVER_PAUSE_WAIT_MS: 100 } };
});

import { createDaemonDouble, type DoubleFault } from '../../helpers/browser-daemon-double';
import { browserSchema } from '../../helpers/shared-browser-db';
import { resetBrowserSlotsForTest } from '../../../services/task-sandbox/browser-session-service';
import {
    continueBrowserTakeover, forceBrowserTakeover, releaseBrowser, takeOverBrowser, type HandoverPorts,
} from '../../../services/task-sandbox/browser-handover';
import type { BrowserDaemonOutcome } from '../../../services/task-sandbox/browser-daemon-client';

const connectionString = process.env.TEST_DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;
const db = browserSchema(connectionString ?? 'postgres://unused');
const { repo, newTask } = db;

beforeAll(async () => { if (connectionString) await db.create(); });
afterAll(async () => { if (connectionString) await db.drop(); });
beforeEach(() => resetBrowserSlotsForTest());

type Double = ReturnType<typeof createDaemonDouble>;
const portsOf = (d: Double): HandoverPorts => ({ repo, ...d.port });
/** 에이전트 동작이 아직 끝나지 않았다 — pause 가 idle 이 아니다(넘겨받기는 handing_over 에 머문다) */
const busy: DoubleFault = (c, _fence, d): BrowserDaemonOutcome | undefined => (c.op === 'pause'
    ? { kind: 'reply', reply: { ok: true, idle: false, instanceId: d.instanceId, epoch: d.epoch, ownerGeneration: String(d.owner) } }
    : undefined);

describeDb('넘겨받기 완료 신호(taken)', () => {
    it('바로 넘겨받으면 그 호출만 taken — 다음 확인과 반복 넘겨받기에는 없다', async () => {
        const taskId = await newTask();
        const ports = portsOf(createDaemonDouble());
        const first = await takeOverBrowser(taskId, {}, ports);
        expect(first).toMatchObject({ kind: 'ok', view: { control: 'user' }, taken: true });
        const again = await continueBrowserTakeover(taskId, ports);
        expect(again).toMatchObject({ kind: 'ok', view: { control: 'user' } });
        expect(again).not.toHaveProperty('taken');
        expect(await takeOverBrowser(taskId, {}, ports)).not.toHaveProperty('taken');
    });

    it('동작을 마치는 중(202)에는 없고, 마친 확인에서 한 번만 taken', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble({ intercept: busy });
        const ports = portsOf(d);
        const start = await takeOverBrowser(taskId, {}, ports);
        expect(start).toMatchObject({ kind: 'ok', view: { control: 'handing_over' } });
        expect(start).not.toHaveProperty('taken');
        expect(await continueBrowserTakeover(taskId, ports)).not.toHaveProperty('taken');
        d.setIntercept(undefined);
        const done = await continueBrowserTakeover(taskId, ports);
        expect(done).toMatchObject({ kind: 'ok', view: { control: 'user', epoch: start.kind === 'ok' ? start.view.epoch : -1 }, taken: true });
        expect(await continueBrowserTakeover(taskId, ports)).not.toHaveProperty('taken');
    });

    it('넘겨받는 중에 취소한 인계는 완료가 아니다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble({ intercept: busy });
        const ports = portsOf(d);
        const start = await takeOverBrowser(taskId, {}, ports);
        if (start.kind !== 'ok') throw new Error('넘겨받기 시작 실패');
        expect(await releaseBrowser(taskId, start.view.epoch, ports)).toBe('cancelled');
        d.setIntercept(undefined);
        const after = await continueBrowserTakeover(taskId, ports);
        expect(after).toMatchObject({ kind: 'ok', view: { control: 'agent' } });
        expect(after).not.toHaveProperty('taken');
    });

    it('강제 인계는 그 세대의 완료다', async () => {
        const taskId = await newTask();
        const ports = portsOf(createDaemonDouble({ intercept: busy }));
        const start = await takeOverBrowser(taskId, {}, ports);
        if (start.kind !== 'ok') throw new Error('넘겨받기 시작 실패');
        const forced = await forceBrowserTakeover(taskId, start.view.epoch, ports);
        expect(forced).toMatchObject({ kind: 'ok', view: { control: 'user', epoch: start.view.epoch, restored: true }, taken: true });
    });

    it('강제 요청이 세션을 읽은 뒤 인계 취소가 먼저 확정되면 페이지를 버리지 않는다(reset 을 보내지 않는다)', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble({ intercept: busy });
        const ports = portsOf(d);
        const start = await takeOverBrowser(taskId, {}, ports);
        if (start.kind !== 'ok') throw new Error('넘겨받기 시작 실패');
        // 강제 요청이 handing_over 를 읽은 직후 다른 창의 취소가 확정된다
        const racing: HandoverPorts = {
            ...ports,
            repo: Object.assign(Object.create(repo) as typeof repo, {
                getSession: async (id: string) => {
                    const seen = await repo.getSession(id);
                    expect(await releaseBrowser(taskId, start.view.epoch, ports)).toBe('cancelled');
                    return seen;
                },
            }),
        };
        expect(await forceBrowserTakeover(taskId, start.view.epoch, racing)).toEqual({ kind: 'conflict' });
        expect(d.state.ops).not.toContain('reset');
        expect(await repo.getSession(taskId)).toMatchObject({ control: 'agent', restored: false });
    });

    it('reset 결과를 모르면 실패로 알리고, 다음 사용이 새로 연 것으로 알도록 브라우저를 내린 표시를 남긴다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble({ intercept: busy });
        const start = await takeOverBrowser(taskId, {}, portsOf(d));
        if (start.kind !== 'ok') throw new Error('넘겨받기 시작 실패');
        d.setIntercept((c, fence, dd) => (c.op === 'reset' ? { kind: 'unknown', reason: 'timeout' } : busy(c, fence, dd)));
        expect(await forceBrowserTakeover(taskId, start.view.epoch, portsOf(d))).toMatchObject({ kind: 'failed' });
        expect(await repo.getSession(taskId)).toMatchObject({ control: 'handing_over', instance_id: 'stopped' });
    });
});
