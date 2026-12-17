/**
 * 넘겨받기 완료 감사(agent_task_browser_takeover_completed) — 관리자 작업 지표가 공유 샌드박스 넘겨받기를 세는 근거다.
 * 서비스가 이번 호출에서 handing_over → user 전이를 일으켰다고 알릴 때(taken)만 남고, 시작(202)·반복 확인·취소에는 남지 않는다.
 * 대상 검증·응답 코드는 agent-task-browser-session.routes.test.ts 가 본다.
 */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const getAgentTask = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getAgentTask }), getPool: () => ({}) }));
jest.mock('../../auth/ownership', () => ({ assertResourceOwnerOrAdmin: jest.fn() }));
const logAudit = jest.fn(async (_entry: Record<string, unknown>) => undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));
const handover = {
    getBrowserControl: jest.fn(), continueBrowserTakeover: jest.fn(), takeOverBrowser: jest.fn(), forceBrowserTakeover: jest.fn(),
    releaseBrowser: jest.fn(), sendBrowserInput: jest.fn(), getBrowserScreenshot: jest.fn(),
};
jest.mock('../../services/task-sandbox/browser-handover', () => handover);
jest.mock('../../services/task-sandbox/browser-handoff-answer', () => ({ answerHandoffQuestion: jest.fn() }));
jest.mock('../../services/task-sandbox/browser-lifecycle', () => ({
    isEndedTask: jest.requireActual('../../services/task-sandbox/browser-lifecycle').isEndedTask, saveBrowserLoginState: jest.fn(async () => true),
}));
jest.mock('../../config/task-sandbox', () => {
    const actual = jest.requireActual('../../config/task-sandbox');
    return { ...actual, getTaskSandboxConfig: () => ({ ...actual.getTaskSandboxConfig(), enabled: true, browserEnabled: true }) };
});

import { browserSessionRouter } from '../agent-task-browser-session.routes';
import { AGENT_TASK_BROWSER_TAKEOVER_COMPLETED_ACTION } from '../../config/audit-actions';

type Method = 'get' | 'post';
function handler(method: Method, path: string) {
    const layer = (browserSessionRouter as any).stack.find((l: any) => l.route?.path === path && l.route.methods[method]);
    const h = layer.route.stack.at(-1).handle as (req: any, res: any, next: any) => void;
    return async (req: any) => {
        const res: any = { statusCode: 200, body: undefined, setHeader: () => undefined };
        const done = new Promise<void>((resolve) => { res.finish = resolve; });
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: unknown) => { res.body = b; res.finish(); return res; };
        h(req, res, jest.fn());
        await done;
        await new Promise(setImmediate); // 감사는 응답을 붙잡지 않는다
        return res as { statusCode: number };
    };
}
const BASE = '/:taskId/browser-session';
let workdir: string;
const req = (body: unknown = {}) => ({ params: { taskId: 't1' }, body, user: { id: 'u1', role: 'user' }, query: {} });
const view = (control: string, epoch = 3) => ({ control, epoch, restored: false });
const completed = () => logAudit.mock.calls.map(([e]) => e).filter((e) => e.action === AGENT_TASK_BROWSER_TAKEOVER_COMPLETED_ACTION);

beforeAll(() => { workdir = mkdtempSync(join(tmpdir(), 'omk-bsr-audit-')); });
afterAll(() => { rmSync(workdir, { recursive: true, force: true }); });
beforeEach(() => {
    jest.clearAllMocks();
    for (const fn of Object.values(handover)) fn.mockReset();
    getAgentTask.mockResolvedValue({ id: 't1', user_id: 'u1', status: 'running', executor: 'sandbox', workspace_path: workdir });
    handover.getBrowserControl.mockResolvedValue(view('agent', 2));
});

describe('넘겨받기 완료 감사', () => {
    it('POST 에서 바로 넘겨받았으면(taken) 세대와 함께 한 번 남긴다', async () => {
        handover.takeOverBrowser.mockResolvedValue({ kind: 'ok', view: view('user'), taken: true });
        expect((await handler('post', BASE)(req())).statusCode).toBe(201);
        expect(completed()).toEqual([expect.objectContaining({ userId: 'u1', resourceType: 'agent_task', resourceId: 't1', details: { epoch: 3 } })]);
    });
    it('202(넘겨받는 중)에는 시작 감사만 남고, 그 뒤 GET 확인이 마쳤을 때 완료를 남긴다', async () => {
        handover.takeOverBrowser.mockResolvedValue({ kind: 'ok', view: view('handing_over') });
        expect((await handler('post', BASE)(req())).statusCode).toBe(202);
        expect(logAudit.mock.calls.map(([e]) => e.action)).toEqual(['agent_task_browser_takeover']);
        handover.continueBrowserTakeover.mockResolvedValue({ kind: 'ok', view: view('handing_over') });
        await handler('get', BASE)(req());
        expect(completed()).toEqual([]);
        handover.continueBrowserTakeover.mockResolvedValue({ kind: 'ok', view: view('user'), taken: true });
        await handler('get', BASE)(req());
        expect(completed()).toEqual([expect.objectContaining({ resourceId: 't1', details: { epoch: 3 } })]);
    });
    it('이미 넘겨받은 뒤의 GET 확인·반복 POST 는 다시 남기지 않는다', async () => {
        handover.continueBrowserTakeover.mockResolvedValue({ kind: 'ok', view: view('user') });
        handover.getBrowserControl.mockResolvedValue(view('user'));
        handover.takeOverBrowser.mockResolvedValue({ kind: 'ok', view: view('user') });
        await handler('get', BASE)(req());
        await handler('post', BASE)(req());
        expect(completed()).toEqual([]);
    });
    it('강제 인계는 완료로 남기되 force 를 표시한다', async () => {
        handover.getBrowserControl.mockResolvedValue(view('handing_over', 3));
        handover.forceBrowserTakeover.mockResolvedValue({ kind: 'ok', view: { ...view('user', 3), restored: true }, taken: true });
        expect((await handler('post', BASE)(req({ force: true, epoch: 3 }))).statusCode).toBe(201);
        expect(completed()).toEqual([expect.objectContaining({ details: { epoch: 3, force: true } })]);
    });
    it('넘겨받기가 실패하면 남기지 않는다', async () => {
        handover.takeOverBrowser.mockResolvedValue({ kind: 'failed', message: 'docker' });
        handover.getBrowserControl.mockResolvedValue(view('agent', 2));
        expect((await handler('post', BASE)(req())).statusCode).toBe(409);
        expect(completed()).toEqual([]);
    });
});
