/**
 * 사용자 메시지 첨부 이미지 내려주기(225, 2026-12-05) — `GET /api/chat/sessions/:sessionId/messages/:messageId/images/:index`.
 *
 * 메시지 조회 응답의 `images`(같은 출처 경로, data/message-image-refs `messageImageUrl`)가 가리키는 곳이다. 세션 접근 판정은
 * 메시지 조회(`GET /:sessionId/messages`, controllers/session.controller)와 같은 함수(`evaluateSessionAccess`)다 — 소유자 본인·관리자.
 * 공개 정적 경로(`/generated`) 밖이고, 공유 대화(conversation-share)는 본문만 싣는다(이미지 없음).
 * 이미지를 저장하는 건 로그인 사용자가 소유한 세션뿐이라 익명 세션에는 내려줄 것이 없다.
 *
 * 응답은 저장 때 바이트로 확인한 래스터 형식만이고(data/message-image-files), nosniff·sandbox CSP 로 능동 콘텐츠 실행을 막는다.
 * 레이트 리밋은 전용(middlewares/message-image-limiter `messageImageLimiter`, config RL_MESSAGE_IMAGES)이다.
 *
 * @module routes/chat-message-images.routes
 */
import { Router, type Request, type Response } from 'express';
import { optionalAuth } from '../auth';
import { asyncHandler, AppError, AuthorizationError } from '../utils/error-handler';
import { evaluateSessionAccess } from '../controllers/session.controller';
import { getSessionMeta } from '../data/conversation-sessions';
import { getMessageImageRef } from '../data/message-images';
import { resolveSessionImageFile } from '../data/message-image-files';
import { isAdminRole } from '../data/user-manager';
import { FILE_ATTACH_LIMITS } from '../config/runtime-limits';
import { messageImageLimiter } from '../middlewares/message-image-limiter';

const POSITIVE_INT = /^[1-9]\d{0,9}$/;
const INDEX = /^\d{1,4}$/;
/** 이미지 응답 — 문서로 열려도 스크립트·하위 리소스를 실행하지 않는다 */
const IMAGE_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";

const notFound = (): AppError => new AppError('이미지를 찾을 수 없습니다', 404, true, 'NOT_FOUND');

/** `/api/chat/sessions` 에 마운트 — 세션 컨트롤러와 같은 접두 */
export const chatMessageImagesRouter = Router();

// 레이트 리밋: 채팅 리미터(`/api/chat`)는 이 경로를 세지 않고 전용 리미터가 센다 — 썸네일 묶음이 채팅 전송 예산을 먹지 않게
chatMessageImagesRouter.get('/:sessionId/messages/:messageId/images/:index', messageImageLimiter, optionalAuth, asyncHandler(async (req: Request, res: Response) => {
    const { sessionId, messageId, index } = req.params as Record<string, string>;
    const session = await getSessionMeta(sessionId);
    const allowed = evaluateSessionAccess(
        session ? { userId: session.userId ?? undefined, anonSessionId: session.anonSessionId ?? undefined } : undefined,
        {
            userId: req.user?.id ? String(req.user.id) : undefined,
            anonSessionId: typeof req.query.anonSessionId === 'string' ? req.query.anonSessionId : undefined,
            isAdmin: isAdminRole(req.user?.role),
        },
    );
    // 메시지 조회와 같게 — 없는 세션도 권한 없음으로(관리자만 404)
    if (!allowed) throw new AuthorizationError('권한이 없습니다');
    if (!session || !POSITIVE_INT.test(messageId) || !INDEX.test(index) || Number(index) >= FILE_ATTACH_LIMITS.MAX_IMAGES) throw notFound();

    const ref = await getMessageImageRef(sessionId, Number(messageId), Number(index));
    const absPath = ref ? resolveSessionImageFile(session.userId, sessionId, ref.file) : null;
    if (!ref || !absPath) throw notFound();

    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', IMAGE_CSP);
    res.type(ref.mime);
    // 소유권·실경로 검사 뒤 전달 — 설치 경로의 숨김 상위 디렉터리(.openmake 등)도 허용한다(routes/generated-artifacts 와 같음)
    await new Promise<void>((resolve, reject) => {
        res.sendFile(absPath, { dotfiles: 'allow' }, (err) => (err && !res.headersSent ? reject(err) : resolve()));
    });
}));
