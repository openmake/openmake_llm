/**
 * 실시간 화면(SSE) 라우트 — 넘겨받기와 같은 대상만(소유자·샌드박스·끝나지 않음·작업 공간), 꺼져 있으면 404, 한도를 넘으면 429,
 * 대상이면 화면·세대를 연결에 넘긴다. 연결 자체는 services/task-sandbox/__tests__/browser-stream-connection.test.ts 가 본다.
 */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const getAgentTask = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getAgentTask }), getPool: () => ({}) }));
jest.mock('../../auth/ownership', () => ({ assertResourceOwnerOrAdmin: jest.fn() }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn() }) }));
jest.mock('../../services/task-sandbox/browser-handover', () => ({}));
jest.mock('../../services/task-sandbox/browser-handoff-answer', () => ({}));
jest.mock('../../services/task-sandbox/browser-lifecycle', () => ({
    isEndedTask: jest.requireActual('../../services/task-sandbox/browser-lifecycle').isEndedTask, saveBrowserLoginState: jest.fn(),
}));
jest.mock('../../config/task-sandbox', () => {
    const actual = jest.requireActual('../../config/task-sandbox');
    return { ...actual, getTaskSandboxConfig: () => ({ ...actual.getTaskSandboxConfig(), enabled: true, browserEnabled: true }) };
});
let streamEnabled = true;
let liveEnabled = true;
jest.mock('../../config/agent-task-live-view', () => {
    const actual = jest.requireActual('../../config/agent-task-live-view');
    return {
        ...actual,
        LIVE_VIEW: new Proxy(actual.LIVE_VIEW, { get: (t, k) => (k === 'ENABLED' ? liveEnabled : t[k]) }),
        BROWSER_STREAM: new Proxy(actual.BROWSER_STREAM, { get: (t, k) => (k === 'ENABLED' ? streamEnabled : t[k]) }),
    };
});
const openBrowserStream = jest.fn();
const tryReserveStream = jest.fn(() => true);
jest.mock('../../services/task-sandbox/browser-stream-connection', () => ({ openBrowserStream, tryReserveStream }));

import { browserStreamRouter } from '../agent-task-browser-stream.routes';

const PATH = '/:taskId/browser-session/stream';
function run(query: Record<string, unknown>, user = { id: 'u1', role: 'user' }) {
    const layer = (browserStreamRouter as any).stack.find((l: any) => l.route?.path === PATH && l.route.methods.get);
    const h = layer.route.stack.at(-1).handle as (req: any, res: any, next: any) => void;
    const res: any = { statusCode: 200, body: undefined, setHeader: () => undefined };
    const done = new Promise<void>((resolve) => { res.finish = resolve; });
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; res.finish(); return res; };
    openBrowserStream.mockImplementation(() => res.finish());
    h({ params: { taskId: 't1' }, query, user }, res, jest.fn());
    return done.then(() => res as { statusCode: number; body: any });
}

let workdir: string;
const task = (extra: Record<string, unknown> = {}) => ({ id: 't1', user_id: 'u1', status: 'running', executor: 'sandbox', workspace_path: workdir, ...extra });

beforeAll(() => { workdir = mkdtempSync(join(tmpdir(), 'omk-bstream-')); });
afterAll(() => { rmSync(workdir, { recursive: true, force: true }); });
beforeEach(() => {
    jest.clearAllMocks();
    streamEnabled = true;
    liveEnabled = true;
    tryReserveStream.mockReturnValue(true);
    getAgentTask.mockResolvedValue(task());
});

it('넘겨받은 화면은 세대와 함께 연결을 연다', async () => {
    await run({ view: 'takeover', epoch: '3' });
    expect(openBrowserStream).toHaveBeenCalledWith(expect.anything(), expect.anything(), { taskId: 't1', view: 'takeover', epoch: 3 });
    expect(tryReserveStream).toHaveBeenCalledWith('u1');
});

it('실시간 작업 화면은 세대 없이 열고, 모르는 view 는 넘겨받은 화면으로, 틀린 세대는 무시한다', async () => {
    await run({ view: 'live', epoch: '3' });
    expect(openBrowserStream).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { taskId: 't1', view: 'live', epoch: undefined });
    await run({ view: 'other', epoch: 'abc' });
    expect(openBrowserStream).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { taskId: 't1', view: 'takeover', epoch: undefined });
});

it('관리자도 남의 작업 화면은 열 수 없다(403)', async () => {
    const res = await run({ view: 'live' }, { id: 'admin1', role: 'admin' });
    expect(res.statusCode).toBe(403);
    expect(openBrowserStream).not.toHaveBeenCalled();
});

it('끝난 작업은 409, 작업 공간이 없으면 400', async () => {
    getAgentTask.mockResolvedValue(task({ status: 'completed' }));
    expect((await run({ view: 'live' })).statusCode).toBe(409);
    getAgentTask.mockResolvedValue(task({ workspace_path: join(workdir, 'gone') }));
    expect((await run({ view: 'live' })).statusCode).toBe(400);
    expect(openBrowserStream).not.toHaveBeenCalled();
});

it('꺼져 있으면 404 — 실시간 작업 화면은 작업 화면 스위치도 본다', async () => {
    streamEnabled = false;
    expect((await run({ view: 'takeover' })).statusCode).toBe(404);
    streamEnabled = true;
    liveEnabled = false;
    expect((await run({ view: 'live' })).statusCode).toBe(404);
    await run({ view: 'takeover' });
    expect(openBrowserStream).toHaveBeenCalledTimes(1);
});

it('동시 연결 한도를 넘으면 429', async () => {
    tryReserveStream.mockReturnValue(false);
    const res = await run({ view: 'takeover' });
    expect(res.statusCode).toBe(429);
    expect(openBrowserStream).not.toHaveBeenCalled();
});
