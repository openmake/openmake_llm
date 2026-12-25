/**
 * 공유 브라우저 실시간 화면(SSE) 라우트 — agent-task.routes.ts 에서 router.use 로 마운트.
 *   GET /api/agent-tasks/:taskId/browser-session/stream?view=takeover&epoch=N — 넘겨받은 브라우저 조작 화면
 *   GET /api/agent-tasks/:taskId/browser-session/stream?view=live             — 실시간 작업 화면(에이전트 제어 중)
 * 이벤트와 끝나는 이유는 services/task-sandbox/browser-stream-connection 참고.
 *
 * 넘겨받기 라우트와 같은 대상만(작업 소유자 — 관리자도 불가, 샌드박스·브라우저 사용 작업, 끝나지 않음, 작업 공간 있음).
 * 대상이 아니면 4xx JSON 으로 답한다 — 화면(EventSource)은 이를 실패로 보고 종전 주기 조회로 돌아간다.
 * 동시 연결 한도를 넘으면 429.
 * @module routes/agent-task-browser-stream
 */
import { Router, Request, Response } from 'express';
import { because, badRequest, conflict, forbidden, notFound, rateLimited } from '../utils/api-response';
import { asyncHandler } from '../utils/error-handler';
import { BROWSER_STREAM, LIVE_VIEW } from '../config/agent-task-live-view';
import { resolveSessionTarget } from './agent-task-browser-session.routes';
import { openBrowserStream, tryReserveStream } from '../services/task-sandbox/browser-stream-connection';
import type { BrowserStreamView } from '../services/task-sandbox/browser-frame-hub';

export const browserStreamRouter = Router();

/** 선택 쿼리 epoch — 0 이상의 정수가 아니면 무시한다 */
function parseEpoch(q: unknown): number | undefined {
    if (typeof q !== 'string' || q.trim() === '') return undefined;
    const n = Number(q);
    return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

browserStreamRouter.get('/:taskId/browser-session/stream', asyncHandler(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const view: BrowserStreamView = req.query.view === 'live' ? 'live' : 'takeover';
    const target = await resolveSessionTarget(req, res);
    if (!target) return;
    const no = target.ineligible;
    if (no) {
        res.status(no.status).json((no.status === 403 ? forbidden : no.status === 409 ? conflict : badRequest)(no.message));
        return;
    }
    if (!BROWSER_STREAM.ENABLED || (view === 'live' && !LIVE_VIEW.ENABLED)) {
        res.status(404).json(notFound('실시간 화면'));
        return;
    }
    const userId = String(req.user!.id);
    if (!tryReserveStream(userId)) {
        res.status(429).json(rateLimited('열린 실시간 화면이 너무 많습니다. 다른 창을 닫고 다시 시도하세요.', because('LIVE_VIEW_LIMIT')));
        return;
    }
    const viewer = { userId, token: typeof req.token === 'string' ? req.token : undefined };
    openBrowserStream(viewer, res, { taskId: target.taskId, view, epoch: view === 'takeover' ? parseEpoch(req.query.epoch) : undefined });
}));
