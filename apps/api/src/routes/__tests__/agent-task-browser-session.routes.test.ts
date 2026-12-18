/**
 * 브라우저 넘겨받기 라우트 — 소유자만, 샌드박스 실행 작업만, 검증된 요청만, 세대가 맞을 때만 세션으로 간다.
 * 실제 DB·데몬을 지나는 흐름은 __tests__/services/task-sandbox/shared-browser-flow.db.test.ts 가 본다.
 * asyncHandler 는 promise 를 기다리지 않으므로 응답(res.json)이 쓰일 때까지 기다린다.
 */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const getAgentTask = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getAgentTask }), getPool: () => ({}) }));
jest.mock('../../auth/ownership', () => ({ assertResourceOwnerOrAdmin: jest.fn() }));
const logAudit = jest.fn(async (_entry: Record<string, unknown>) => undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));
// 주소 검사는 이름 풀이(DNS)를 한다 — 테스트에서는 막힐 호스트만 정해 둔다(실제 판정은 ssrf-guard 의 테스트가 본다).
const BLOCKED_HOSTS = new Set(['127.0.0.1', '169.254.169.254', 'intra.example']);
jest.mock('../../security/ssrf-guard', () => ({
    ...jest.requireActual('../../security/ssrf-guard'),
    validateOutboundUrl: jest.fn(async (u: string) => {
        if (BLOCKED_HOSTS.has(new URL(u).hostname)) throw new Error('blocked');
        return new URL(u);
    }),
}));
const handover = {
    getBrowserControl: jest.fn(), continueBrowserTakeover: jest.fn(), takeOverBrowser: jest.fn(), forceBrowserTakeover: jest.fn(),
    releaseBrowser: jest.fn(), sendBrowserInput: jest.fn(), getBrowserScreenshot: jest.fn(),
};
jest.mock('../../services/task-sandbox/browser-handover', () => handover);
const answerHandoffQuestion = jest.fn();
jest.mock('../../services/task-sandbox/browser-handoff-answer', () => ({ answerHandoffQuestion }));
const saveBrowserLoginState = jest.fn(async () => true);
jest.mock('../../services/task-sandbox/browser-lifecycle', () => ({
    isEndedTask: jest.requireActual('../../services/task-sandbox/browser-lifecycle').isEndedTask, saveBrowserLoginState,
}));
jest.mock('../../config/task-sandbox', () => {
    const actual = jest.requireActual('../../config/task-sandbox');
    return { ...actual, getTaskSandboxConfig: () => ({ ...actual.getTaskSandboxConfig(), enabled: true, browserEnabled: true }) };
});

import * as inputDeadline from '../../services/task-sandbox/browser-input-deadline';
import { browserSessionRouter } from '../agent-task-browser-session.routes';

type Method = 'get' | 'post' | 'delete';
function handler(method: Method, path: string) {
    const layer = (browserSessionRouter as any).stack.find((l: any) => l.route?.path === path && l.route.methods[method]);
    // 요청 제한은 앞 층이다 — 마지막 층이 핸들러다
    const h = layer.route.stack.at(-1).handle as (req: any, res: any, next: any) => void;
    // 핸들러는 실제 파일 조회(stat)를 거친다 — 틱 수를 세지 않고 응답이 쓰일 때까지 기다린다(CI 에서 틱 수 대기는 모자랐다).
    return async (req: any) => {
        const res = mockRes();
        h(req, res, jest.fn());
        await res.done;
        return res as { statusCode: number; body: { data?: any } };
    };
}
function mockRes() {
    const res: any = { statusCode: 200, body: undefined, setHeader: () => undefined };
    res.done = new Promise<void>((resolve) => { res.finish = resolve; });
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; res.finish(); return res; };
    return res;
}
const BASE = '/:taskId/browser-session';
let workdir: string;
const task = (extra: Record<string, unknown> = {}) => ({ id: 't1', user_id: 'u1', status: 'running', executor: 'sandbox', workspace_path: workdir, ...extra });
const req = (body: unknown = {}, user = { id: 'u1', role: 'user' }, query: Record<string, unknown> = {}) => ({ params: { taskId: 't1' }, body, user, query });
const view = (control: string, epoch = 3, restored = false) => ({ control, epoch, restored });

beforeAll(() => { workdir = mkdtempSync(join(tmpdir(), 'omk-bsr-')); });
afterAll(() => { rmSync(workdir, { recursive: true, force: true }); });
beforeEach(() => {
    jest.clearAllMocks();
    for (const fn of [...Object.values(handover), answerHandoffQuestion]) fn.mockReset();
    getAgentTask.mockResolvedValue(task());
    handover.getBrowserControl.mockResolvedValue(view('agent', 2));
    handover.continueBrowserTakeover.mockResolvedValue({ kind: 'ok', view: view('user') });
    handover.takeOverBrowser.mockResolvedValue({ kind: 'ok', view: view('user') });
    handover.releaseBrowser.mockResolvedValue('released');
});
const touched = () => Object.values(handover).some((fn) => fn.mock.calls.length > 0);

describe('대상 검증', () => {
    it.each([['post', BASE], ['post', `${BASE}/input`], ['post', `${BASE}/release`], ['delete', BASE], ['get', `${BASE}/screenshot`]] as Array<[Method, string]>)(
        '%s %s — 소유자가 아니면 관리자여도 403', async (method, path) => {
            const res = await handler(method, path)(req({ epoch: 3, op: 'back' }, { id: 'admin1', role: 'admin' }, { epoch: '3' }));
            expect(res.statusCode).toBe(403);
            expect(touched()).toBe(false);
        });
    it.each([
        ['로컬 실행 작업', { executor: 'local' }, 400], ['작업 공간이 없는 작업', { workspace_path: '/nonexistent-omk' }, 400],
        ['완료된 작업', { status: 'completed' }, 409], ['실패한 작업', { status: 'failed', error: 'x' }, 409], ['취소된 작업', { status: 'cancelled' }, 409],
    ])('%s 의 넘겨받기는 거절한다', async (_label, extra, status) => {
        getAgentTask.mockResolvedValue(task(extra));
        expect((await handler('post', BASE)(req())).statusCode).toBe(status);
        expect(touched()).toBe(false);
    });
    it('서버 재시작으로 잠시 failed 인 작업은 끝난 것이 아니다 — 조작하던 사용자의 화면이 닫히지 않는다', async () => {
        getAgentTask.mockResolvedValue(task({ status: 'failed', error: 'server restarted' }));
        expect((await handler('get', BASE)(req())).body.data).toMatchObject({ eligible: true, control: 'user' });
    });
});

describe('상태 조회(GET)', () => {
    it('제어권과 세대를 준다 — 넘겨받는 중이면 이어서 마치려 한다', async () => {
        const res = await handler('get', BASE)(req());
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ active: true, eligible: true, control: 'user', epoch: 3, restored: false });
        expect(handover.continueBrowserTakeover).toHaveBeenCalledWith('t1');
    });
    it('이어서 마치지 못해도 지금 상태를 준다', async () => {
        handover.continueBrowserTakeover.mockResolvedValue({ kind: 'failed', message: 'docker' });
        handover.getBrowserControl.mockResolvedValue(view('handing_over'));
        expect((await handler('get', BASE)(req())).body.data).toMatchObject({ active: false, eligible: true, control: 'handing_over' });
    });
    it.each([
        ['로컬 실행 작업', { executor: 'local' }, 'not_sandbox'],
        ['작업 공간이 정리된 작업', { workspace_path: 'gone-dir' }, 'workspace_gone'],
        ['끝난 작업', { status: 'completed' }, 'task_ended'],
    ])('%s 은 200 + eligible:false (%s)', async (_label, extra, reason) => {
        getAgentTask.mockResolvedValue(task(extra as Record<string, unknown>));
        const res = await handler('get', BASE)(req());
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ active: false, eligible: false, reason, control: 'none', epoch: 0, restored: false });
        expect(touched()).toBe(false);
    });
    it('다른 사용자의 작업을 보는 관리자도 200 + eligible:false (not_owner)', async () => {
        const res = await handler('get', BASE)(req({}, { id: 'admin1', role: 'admin' }));
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject({ active: false, eligible: false, reason: 'not_owner' });
    });
});

describe('POST 넘겨받기', () => {
    it('넘겨받았으면 201, 에이전트의 동작을 마치는 중이면 202', async () => {
        const done = await handler('post', BASE)(req({ url: 'https://example.com/login' }));
        expect(done.statusCode).toBe(201);
        expect(done.body.data).toEqual({ active: true, eligible: true, control: 'user', epoch: 3, restored: false });
        expect(handover.takeOverBrowser).toHaveBeenCalledWith('t1', { url: 'https://example.com/login' });
        handover.takeOverBrowser.mockResolvedValue({ kind: 'ok', view: view('handing_over') });
        const waiting = await handler('post', BASE)(req());
        expect(waiting.statusCode).toBe(202);
        expect(waiting.body.data).toMatchObject({ active: false, control: 'handing_over' });
    });
    it('새 인계만 감사에 남긴다 — 이미 넘겨받은 뒤의 반복 요청은 남기지 않는다', async () => {
        await handler('post', BASE)(req());
        await new Promise(setImmediate); // 감사는 응답을 붙잡지 않는다
        expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'agent_task_browser_takeover', details: { epoch: 3 } }));
        logAudit.mockClear();
        handover.getBrowserControl.mockResolvedValue(view('user'));
        await handler('post', BASE)(req());
        await new Promise(setImmediate);
        expect(logAudit).not.toHaveBeenCalled();
    });
    it.each([
        ['http(s) 가 아닌 주소', { url: 'file:///etc/passwd' }], ['내부망·메타데이터 주소', { url: 'http://169.254.169.254/latest/meta-data/' }],
        ['세대 없는 강제 인계', { force: true }],
    ])('%s 는 400', async (_label, body) => {
        expect((await handler('post', BASE)(req(body))).statusCode).toBe(400);
        expect(touched()).toBe(false);
    });
    it('열지 못하면 409 — 시작한 인계를 되돌려 에이전트가 멈춰 있지 않게 한다', async () => {
        handover.takeOverBrowser.mockResolvedValue({ kind: 'failed', message: 'docker 없음' });
        handover.getBrowserControl.mockResolvedValue(view('handing_over', 4));
        expect((await handler('post', BASE)(req())).statusCode).toBe(409);
        expect(handover.releaseBrowser).toHaveBeenCalledWith('t1', 4);
    });
    it('강제 인계 — 그 세대에만 듣고 감사에 남긴다', async () => {
        handover.forceBrowserTakeover.mockResolvedValueOnce({ kind: 'ok', view: view('user', 3, true) });
        const ok = await handler('post', BASE)(req({ force: true, epoch: 3 }));
        expect(ok.statusCode).toBe(201);
        expect(ok.body.data).toMatchObject({ restored: true });
        expect(handover.forceBrowserTakeover).toHaveBeenCalledWith('t1', 3);
        await new Promise(setImmediate);
        expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'agent_task_browser_force_takeover' }));
        handover.forceBrowserTakeover.mockResolvedValueOnce({ kind: 'conflict' });
        expect((await handler('post', BASE)(req({ force: true, epoch: 2 }))).statusCode).toBe(409);
        // 강제 인계의 실패는 넘겨받는 중을 그대로 둔다
        handover.forceBrowserTakeover.mockResolvedValueOnce({ kind: 'failed', message: 'reset' });
        expect((await handler('post', BASE)(req({ force: true, epoch: 3 }))).statusCode).toBe(409);
        expect(handover.releaseBrowser).not.toHaveBeenCalled();
    });
});

describe('POST 입력', () => {
    const input = handler('post', `${BASE}/input`);
    it('검증된 입력만 세대와 함께 보낸다', async () => {
        handover.sendBrowserInput.mockResolvedValue({ kind: 'reply', ok: true, body: {} });
        expect((await input(req({ op: 'click', x: 10, y: 20, epoch: 3 }))).body.data).toEqual({ ok: true });
        expect(handover.sendBrowserInput).toHaveBeenCalledWith('t1', 3, { op: 'click', x: 10, y: 20 }, undefined, { deadline: expect.any(Number) });
    });
    it.each([
        ['허용되지 않은 명령', { op: 'close', epoch: 3 }], ['세대 없는 입력', { op: 'back' }],
        ['내부망·로컬 주소로 이동', { op: 'goto', url: 'http://127.0.0.1:52418/api/admin', epoch: 3 }],
    ])('%s 은 400 — 세션에 닿지 않는다', async (_label, body) => {
        expect((await input(req(body))).statusCode).toBe(400);
        expect(touched()).toBe(false);
    });
    it('세대가 다르거나 제어 중이 아니면 409', async () => {
        handover.sendBrowserInput.mockResolvedValue({ kind: 'conflict' });
        expect((await input(req({ op: 'back', epoch: 2 }))).statusCode).toBe(409);
    });
    it('주소 검사(DNS)가 늦어도 들어온 때부터의 상한 안에 timeout 으로 답하고 세션에 보내지 않는다', async () => {
        const { validateOutboundUrl } = jest.requireMock('../../security/ssrf-guard') as { validateOutboundUrl: jest.Mock };
        validateOutboundUrl.mockImplementationOnce(() => new Promise(() => undefined));
        // 상한은 들어온 때부터 — 이 시험에서는 짧게 두고, 상한 계산 자체는 browser-handover.test 가 본다
        const deadline = jest.spyOn(inputDeadline, 'browserInputDeadline').mockImplementation(() => Date.now() + 50);
        try {
            const res = await input(req({ op: 'goto', url: 'https://slow-dns.example', epoch: 3 }));
            expect(res.statusCode).toBe(200);
            expect(res.body.data).toEqual({ ok: false, error: 'timeout' });
            expect(handover.sendBrowserInput).not.toHaveBeenCalled();
        } finally { deadline.mockRestore(); }
    });
    it('조작이 실패하면 200 으로 사유를 돌려준다', async () => {
        handover.sendBrowserInput.mockResolvedValue({ kind: 'reply', ok: false, body: { error: 'Timeout 5000ms exceeded' } });
        const res = await input(req({ op: 'goto', url: 'https://example.com', epoch: 3 }));
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ ok: false, error: 'Timeout 5000ms exceeded' });
    });
});

it('GET 화면 — 종전 필드에 제어권과 세대를 더한다. 끝난 작업도 오류가 아니다', async () => {
    const shot = handler('get', `${BASE}/screenshot`);
    handover.getBrowserScreenshot.mockResolvedValue({ view: view('user'), image: 'QUJD', url: 'https://example.com/', title: 'Example' });
    expect((await shot(req())).body.data).toEqual({ active: true, image: 'QUJD', url: 'https://example.com/', title: 'Example', control: 'user', epoch: 3 });
    getAgentTask.mockResolvedValue(task({ status: 'completed' }));
    handover.getBrowserScreenshot.mockResolvedValue({ view: view('agent'), image: null, url: '', title: '' });
    const ended = await shot(req());
    expect(ended.statusCode).toBe(200);
    expect(ended.body.data).toEqual({ active: false, image: null, url: '', title: '', control: 'agent', epoch: 3 });
});

describe('돌려주기', () => {
    const release = handler('post', `${BASE}/release`);
    it('돌려준 뒤 로그인 상태를 저장하고, 답을 함께 보냈으면 그 질문을 끝낸다', async () => {
        answerHandoffQuestion.mockResolvedValue({ answer: 'answered', resumed: true });
        const res = await release(req({ epoch: 3, approvalId: 'a1', text: ' 로그인했습니다 ' }));
        expect(res.body.data).toEqual({ released: true, answer: 'answered', resumed: true });
        expect(answerHandoffQuestion).toHaveBeenCalledWith({ taskId: 't1', approvalId: 'a1', text: '로그인했습니다', actorId: 'u1' });
        expect(saveBrowserLoginState).toHaveBeenCalledWith('t1');
        await new Promise(setImmediate);
        expect(logAudit.mock.calls.map(([e]) => e.action).sort()).toEqual(['agent_task_browser_handoff_answer', 'agent_task_browser_release']);
        // 감사에는 답의 내용을 남기지 않는다
        expect(JSON.stringify(logAudit.mock.calls)).not.toContain('로그인했습니다');
    });
    it('답 없이 돌려주면 질문은 그대로 둔다', async () => {
        expect((await release(req({ epoch: 3 }))).body.data).toEqual({ released: true, answer: 'none', resumed: false });
        expect(answerHandoffQuestion).not.toHaveBeenCalled();
    });
    it('인계 취소는 답을 함께 보내도 답하지 않는다', async () => {
        handover.releaseBrowser.mockResolvedValue('cancelled');
        expect((await release(req({ epoch: 3, approvalId: 'a1', text: '완료' }))).body.data).toEqual({ released: true, answer: 'none', resumed: false });
        expect(answerHandoffQuestion).not.toHaveBeenCalled();
        expect(saveBrowserLoginState).not.toHaveBeenCalled();
    });
    it('이미 돌려준 세대로 다시 오면 답변만 처리한다 — 끝난 작업에서도', async () => {
        getAgentTask.mockResolvedValue(task({ status: 'completed' }));
        handover.releaseBrowser.mockResolvedValue('already_released');
        answerHandoffQuestion.mockResolvedValue({ answer: 'already_answered', resumed: false });
        const res = await release(req({ epoch: 3, approvalId: 'a1', text: '완료' }));
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ released: true, answer: 'already_answered', resumed: false });
        expect(saveBrowserLoginState).not.toHaveBeenCalled();
    });
    it('세션이 없으면 released:false, 세대가 다르면 409', async () => {
        handover.releaseBrowser.mockResolvedValue('none');
        expect((await release(req({ epoch: 3, approvalId: 'a1', text: '완료' }))).body.data).toEqual({ released: false, answer: 'none', resumed: false });
        handover.releaseBrowser.mockResolvedValue('conflict');
        expect((await release(req({ epoch: 2, approvalId: 'a1', text: '완료' }))).statusCode).toBe(409);
        expect(answerHandoffQuestion).not.toHaveBeenCalled();
    });
    it.each([
        ['세대가 없으면', {}], ['질문 id 만 있고 답이 비면', { epoch: 3, approvalId: 'a1', text: '  ' }], ['답이 없으면', { epoch: 3, approvalId: 'a1' }],
        ['답이 상한을 넘으면', { epoch: 3, approvalId: 'a1', text: 'a'.repeat(100_000) }],
    ])('%s 400 — 돌려주지도 않는다', async (_label, body) => {
        expect((await release(req(body))).statusCode).toBe(400);
        expect(touched()).toBe(false);
    });
    it('DELETE ?epoch= 는 답 없는 돌려주기와 같다', async () => {
        const del = handler('delete', BASE);
        expect((await del(req({}, undefined, { epoch: '3' }))).body.data).toEqual({ active: false });
        expect(handover.releaseBrowser).toHaveBeenCalledWith('t1', 3, undefined, { userRequest: true });
        handover.releaseBrowser.mockResolvedValue('conflict');
        expect((await del(req({}, undefined, { epoch: '2' }))).statusCode).toBe(409);
        expect((await del(req({}, undefined, { epoch: 'x' }))).statusCode).toBe(400);
    });
    it('epoch 없는 DELETE(이전 판의 화면)는 아무것도 바꾸지 않고 지금 상태를 준다', async () => {
        handover.getBrowserControl.mockResolvedValue(view('user'));
        expect((await handler('delete', BASE)(req())).body.data).toMatchObject({ active: true, control: 'user', epoch: 3 });
        expect(handover.releaseBrowser).not.toHaveBeenCalled();
    });
});
