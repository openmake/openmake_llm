/**
 * 브라우저 넘겨받기(Take control) 라우트 — agent-task.routes.ts 에서 router.use 로 마운트. 계약은 shared-types browser-session.
 *   GET    /api/agent-tasks/:taskId/browser-session             — 제어권·세대(넘겨받을 수 없는 작업도 200 + eligible:false)
 *   POST   /api/agent-tasks/:taskId/browser-session { url?, force?, epoch? } — 넘겨받기(멱등). 201 = user, 202 = 에이전트 동작을 마치는 중
 *   GET    /api/agent-tasks/:taskId/browser-session/screenshot  — 현재 화면(JPEG base64)·주소·제목(사용자 제어가 아니면 image:null)
 *   POST   /api/agent-tasks/:taskId/browser-session/input       — 클릭·입력·키·스크롤·주소 이동·뒤로(+ epoch)
 *   POST   /api/agent-tasks/:taskId/browser-session/release { epoch, approvalId?, text? } — 돌려주기(또는 인계 취소) + 질문 답변
 *   DELETE /api/agent-tasks/:taskId/browser-session?epoch=      — 답 없는 돌려주기
 *
 * 작업 소유자만 쓸 수 있다(관리자도 불가 — 사용자의 로그인된 브라우저다). 샌드박스(docker) 실행 작업만 대상이다.
 * 세대(epoch)가 지금 세션과 다른 요청은 409 — 늦게 닿은 요청이 다음 인계에 듣지 않게 한다.
 * @module routes/agent-task-browser-session
 */
import { Router, Request, Response } from 'express';
import { stat } from 'fs/promises';
import type { BrowserReleaseResult, BrowserSessionStatus } from '@openmake/shared-types';
import { createLogger } from '../utils/logger';
import { success, badRequest, forbidden, conflict } from '../utils/api-response';
import { asyncHandler } from '../utils/error-handler';
import { AGENT_TASK_BROWSER_TAKEOVER_COMPLETED_ACTION, type AuditAction } from '../config/audit-actions';
import { getTaskSandboxConfig } from '../config/task-sandbox';
import { browserSessionInputLimiter, browserSessionWriteLimiter } from '../middlewares/browser-session-limiters';
import { loadOwnedTask } from './agent-task.helpers';
import {
    continueBrowserTakeover, forceBrowserTakeover, getBrowserControl, getBrowserScreenshot, releaseBrowser, sendBrowserInput,
    takeOverBrowser, type BrowserControlView,
} from '../services/task-sandbox/browser-handover';
import { browserInputDeadline, INPUT_TIMED_OUT, untilDeadline } from '../services/task-sandbox/browser-input-deadline';
import { answerHandoffQuestion } from '../services/task-sandbox/browser-handoff-answer';
import { isEndedTask, saveBrowserLoginState } from '../services/task-sandbox/browser-lifecycle';
import {
    browserSessionInputSchema, browserSessionReleaseSchema, browserSessionStartSchema, isBlockedSessionUrl,
} from '../services/task-sandbox/browser-session-request';

const logger = createLogger('AgentTaskBrowserSessionRoutes');
export const browserSessionRouter = Router();

const BLOCKED_URL = '내부망·로컬 주소로는 이동할 수 없습니다. 공개 웹 주소만 열 수 있습니다.';
const STALE = '브라우저 상태가 바뀌었습니다(이미 돌려줬거나 다른 창에서 다시 넘겨받았을 수 있습니다).';
const TASK_ENDED = '작업이 끝나 브라우저를 쓸 수 없습니다.';
const OPEN_FAILED = '브라우저를 열지 못했습니다. 잠시 후 다시 시도하세요.';

/** 넘겨받을 수 없는 이유 — 상태 조회는 이것을 200 으로 돌려주고, 조작 라우트는 status 로 응답한다. */
export interface SessionIneligible { status: 400 | 403 | 409; message: string; reason: NonNullable<BrowserSessionStatus['reason']> }
type SessionTarget = { taskId: string; ineligible?: SessionIneligible };

/**
 * 소유자·실행 방식·종료·작업 공간 검증 — 작업이 없거나 권한이 없으면(loadOwnedTask) 응답을 끝내고 undefined.
 * 실시간 화면 흐름(agent-task-browser-stream.routes)도 같은 판정을 쓴다.
 */
export async function resolveSessionTarget(req: Request, res: Response): Promise<SessionTarget | undefined> {
    const task = await loadOwnedTask(req, res, req.params.taskId);
    if (!task) return undefined;
    const no = (status: SessionIneligible['status'], reason: SessionIneligible['reason'], message: string): SessionTarget =>
        ({ taskId: task.id, ineligible: { status, reason, message } });
    if (String(task.user_id) !== String(req.user!.id)) return no(403, 'not_owner', '브라우저는 작업 소유자만 넘겨받을 수 있습니다.');
    const cfg = getTaskSandboxConfig();
    const workdir = (task as { workspace_path?: string | null }).workspace_path;
    if (!cfg.enabled || !cfg.browserEnabled || task.executor === 'local' || !workdir) {
        return no(400, 'not_sandbox', '이 작업의 브라우저는 넘겨받을 수 없습니다(샌드박스에서 실행된 작업만 가능합니다).');
    }
    if (isEndedTask(task)) return no(409, 'task_ended', TASK_ENDED);
    if (!(await stat(workdir).then((s) => s.isDirectory(), () => false))) {
        return no(400, 'workspace_gone', '작업 공간이 정리되어 브라우저를 넘겨받을 수 없습니다.');
    }
    return { taskId: task.id };
}

/** 조작 라우트용 — 넘겨받을 수 없으면 응답을 끝내고 undefined. endedOk 는 끝난 작업도 받는다(돌려주기 재시도의 결과 조회). */
async function loadSessionTarget(req: Request, res: Response, opts: { endedOk?: boolean } = {}): Promise<string | undefined> {
    const target = await resolveSessionTarget(req, res);
    if (!target) return undefined;
    const { ineligible: no, taskId } = target;
    if (!no || (opts.endedOk && no.reason === 'task_ended')) return taskId;
    res.status(no.status).json((no.status === 403 ? forbidden : no.status === 409 ? conflict : badRequest)(no.message));
    return undefined;
}

/** 검증한 본문 — 잘못됐으면 400 으로 응답을 끝내고 undefined */
function parseBody<T>(
    res: Response, schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } } }, body: unknown,
): T | undefined {
    const parsed = schema.safeParse(body ?? {});
    if (parsed.success) return parsed.data;
    res.status(400).json(badRequest(parsed.error.issues[0]?.message ?? '잘못된 요청입니다.'));
    return undefined;
}

const statusOf = (view: BrowserControlView): BrowserSessionStatus => ({ active: view.control === 'user', eligible: true, ...view });
const ineligibleStatus = (reason: SessionIneligible['reason']): BrowserSessionStatus =>
    ({ active: false, eligible: false, reason, control: 'none', epoch: 0, restored: false });

/**
 * 넘겨받기 완료 — 시작(takeover, 202 포함)과 달리 사용자가 실제로 넘겨받은 순간이다. 전이를 일으킨 요청에서만 남아
 * (POST 의 바로 완료·강제 인계, 202 뒤 GET 확인의 완료) 세대마다 한 번이다. 관리자 작업 지표가 이것을 센다.
 */
const TAKEOVER_COMPLETED = AGENT_TASK_BROWSER_TAKEOVER_COMPLETED_ACTION;

/** 감사 — 화면·입력 내용은 남기지 않는다 */
async function audit(req: Request, taskId: string, action: AuditAction, details: Record<string, unknown>): Promise<void> {
    try {
        const { getAuditService } = await import('../services/AuditService');
        await getAuditService().logAudit({ action, userId: String(req.user!.id), resourceType: 'agent_task', resourceId: taskId, details });
    } catch { /* 감사 실패가 조작을 막지 않는다 */ }
}

browserSessionRouter.get('/:taskId/browser-session', asyncHandler(async (req: Request, res: Response) => {
    // 상태 조회는 작업 상세 화면이 모든 작업에 대해 부른다 — 넘겨받을 수 없는 작업(브라우저 꺼짐·로컬 실행·작업 공간 정리·
    // 다른 사용자 작업을 보는 관리자)은 오류가 아니라 "해당 없음"이므로 200 으로 알린다(400/403 은 브라우저 콘솔에 오류로 남았다).
    const target = await resolveSessionTarget(req, res);
    if (!target) return;
    if (target.ineligible) return res.json(success(ineligibleStatus(target.ineligible.reason)));
    // 넘겨받는 중이면 확인할 때마다 이어서 마치려 한다(아니면 지금 상태 그대로다)
    const outcome = await continueBrowserTakeover(target.taskId);
    if (outcome.kind === 'failed') logger.warn(`[${target.taskId}] 넘겨받기 진행 실패(다음 확인에서 다시): ${outcome.message}`);
    if (outcome.kind === 'ok' && outcome.taken) void audit(req, target.taskId, TAKEOVER_COMPLETED, { epoch: outcome.view.epoch });
    res.json(success(statusOf(outcome.kind === 'ok' ? outcome.view : await getBrowserControl(target.taskId))));
}));

browserSessionRouter.post('/:taskId/browser-session', browserSessionWriteLimiter, asyncHandler(async (req: Request, res: Response) => {
    const taskId = await loadSessionTarget(req, res);
    if (!taskId) return;
    const body = parseBody(res, browserSessionStartSchema, req.body);
    if (!body) return;
    if (body.url && await isBlockedSessionUrl(body.url)) return res.status(400).json(badRequest(BLOCKED_URL));
    const before = await getBrowserControl(taskId);
    const outcome = body.force ? await forceBrowserTakeover(taskId, body.epoch!) : await takeOverBrowser(taskId, { url: body.url });
    if (outcome.kind === 'ended' || outcome.kind === 'conflict') return res.status(409).json(conflict(STALE));
    if (outcome.kind === 'failed') {
        logger.warn(`[${taskId}] 브라우저 넘겨받기 실패: ${outcome.message}`);
        // 열지 못한 인계를 남겨 두면 에이전트가 멈춰 기다린다 — 되돌린다(강제 인계의 실패는 넘겨받는 중 그대로 둔다)
        const now = body.force ? undefined : await getBrowserControl(taskId);
        if (now?.control === 'handing_over') await releaseBrowser(taskId, now.epoch);
        return res.status(409).json(conflict(OPEN_FAILED));
    }
    const { view } = outcome;
    if (view.control !== 'user' && view.control !== 'handing_over') return res.status(409).json(conflict(STALE));
    if (body.force || view.epoch !== before.epoch) {
        void audit(req, taskId, body.force ? 'agent_task_browser_force_takeover' : 'agent_task_browser_takeover', { epoch: view.epoch });
    }
    if (outcome.taken) void audit(req, taskId, TAKEOVER_COMPLETED, { epoch: view.epoch, ...(body.force ? { force: true } : {}) });
    res.status(view.control === 'user' ? 201 : 202).json(success(statusOf(view)));
}));

browserSessionRouter.get('/:taskId/browser-session/screenshot', asyncHandler(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const taskId = await loadSessionTarget(req, res, { endedOk: true });
    if (!taskId) return;
    // 사용자 제어가 아니면 오류가 아니라 지금 상태를 알린다 — 돌려주기와 겹친 확인이 409 로 콘솔·서버 경고에 남았다
    const { view, image, url, title } = await getBrowserScreenshot(taskId);
    res.json(success({ active: view.control === 'user', image, url, title, control: view.control, epoch: view.epoch }));
}));

browserSessionRouter.post('/:taskId/browser-session/input', browserSessionInputLimiter, asyncHandler(async (req: Request, res: Response) => {
    const taskId = await loadSessionTarget(req, res);
    if (!taskId) return;
    const body = parseBody(res, browserSessionInputSchema, req.body);
    if (!body) return;
    const { epoch, ...input } = body;
    // 응답 상한은 들어온 때부터 — 주소 검사(DNS)가 늦어도 그 안에 답한다
    const deadline = browserInputDeadline(input);
    if (input.op === 'goto') {
        const blocked = await untilDeadline(isBlockedSessionUrl(input.url), deadline);
        if (blocked === INPUT_TIMED_OUT) return res.json(success({ ok: false, error: 'timeout' }));
        if (blocked) return res.status(400).json(badRequest(BLOCKED_URL));
    }
    const r = await sendBrowserInput(taskId, epoch, input, undefined, { deadline });
    if (r.kind === 'conflict') return res.status(409).json(conflict(STALE));
    // 세션은 살아 있는데 조작이 실패한 경우(이동 시간 초과 등)는 화면에 사유를 보여 준다
    res.json(success({ ok: r.ok, ...(r.ok ? {} : { error: typeof r.body.error === 'string' ? r.body.error : 'failed' }) }));
}));

/** 돌려주기 — 세대가 다르면 409 로 응답을 끝내고 undefined */
async function release(req: Request, res: Response, taskId: string, epoch: number): Promise<Awaited<ReturnType<typeof releaseBrowser>> | undefined> {
    const result = await releaseBrowser(taskId, epoch, undefined, { userRequest: true });
    if (result === 'conflict' || result === 'task_ended') {
        res.status(409).json(conflict(result === 'task_ended' ? TASK_ENDED : STALE));
        return undefined;
    }
    if (result === 'released') {
        // 사용자가 로그인한 상태를 에이전트용으로 저장하는 때는 여기다
        void saveBrowserLoginState(taskId);
        void audit(req, taskId, 'agent_task_browser_release', { epoch });
    } else if (result === 'cancelled') {
        void audit(req, taskId, 'agent_task_browser_release', { epoch, cancelled: true });
    }
    return result;
}

browserSessionRouter.post('/:taskId/browser-session/release', browserSessionWriteLimiter, asyncHandler(async (req: Request, res: Response) => {
    const taskId = await loadSessionTarget(req, res, { endedOk: true });
    if (!taskId) return;
    const body = parseBody(res, browserSessionReleaseSchema, req.body);
    if (!body) return;
    const result = await release(req, res, taskId, body.epoch);
    if (!result) return;
    const reply: BrowserReleaseResult = { released: result !== 'none', answer: 'none', resumed: false };
    // 인계 취소는 조작을 마친 것이 아니다 — 질문에 답하지 않는다
    if (body.approvalId && (result === 'released' || result === 'already_released')) {
        Object.assign(reply, await answerHandoffQuestion({ taskId, approvalId: body.approvalId, text: body.text!, actorId: String(req.user!.id) }));
        if (reply.answer === 'answered') void audit(req, taskId, 'agent_task_browser_handoff_answer', { epoch: body.epoch, approvalId: body.approvalId });
    }
    res.json(success(reply));
}));

browserSessionRouter.delete('/:taskId/browser-session', browserSessionWriteLimiter, asyncHandler(async (req: Request, res: Response) => {
    // 세대를 모르는 요청(이전 판의 화면) — 지금 인계가 그 화면의 것인지 알 수 없어 바꾸지 않고 상태만 알린다
    if (req.query.epoch === undefined) {
        const target = await resolveSessionTarget(req, res);
        if (!target) return;
        return res.json(success(target.ineligible ? ineligibleStatus(target.ineligible.reason) : statusOf(await getBrowserControl(target.taskId))));
    }
    const taskId = await loadSessionTarget(req, res, { endedOk: true });
    if (!taskId) return;
    const epoch = Number(req.query.epoch);
    if (!Number.isInteger(epoch) || epoch < 0) return res.status(400).json(badRequest('epoch 가 올바르지 않습니다'));
    if (!await release(req, res, taskId, epoch)) return;
    res.json(success({ active: false }));
}));
