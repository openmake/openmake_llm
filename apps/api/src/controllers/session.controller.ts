/**
 * ============================================================
 * Session Controller
 * ============================================================
 * 대화 세션 관리 API 라우트
 */

import { Request, Response, Router } from 'express';
import { getConversationDB, ConversationSession } from '../data/conversation-db';
import { optionalAuth, requireAuth } from '../auth';
import { createLogger } from '../utils/logger';
import { success, unauthorized, badRequest, forbidden, notFound } from '../utils/api-response';
import { asyncHandler, AppError } from '../utils/error-handler';
import { historySummaryCache } from '../services/chat-service/history-summary-cache';
import { isAdminRole } from '../data/user-manager';
import { parseSessionListFilter, sessionOrganizationSchema, normalizeTags } from '../schemas/conversation-organization.schema';
import { isFolderOwnedBy } from '../data/conversation-folders';
import { getHistorySummary } from '../data/history-summary';
import { collectHiddenSessionIds } from '../services/chat-service/turn-integrations';
import type { SessionListFilter } from '../data/conversation-sessions';
import { SessionPinLimitError } from '../data/conversation-session-pin';
import { attachOwnFeedback, feedbackUserIdOf } from '../data/message-feedback-history';
import { PAGINATION } from '../config/http-data-limits';
import { CONVERSATION_LIMITS } from '../config/runtime-limits';
import { isClaimableAnonSessionId } from '../utils/anon-session-id';

const log = createLogger('SessionController');

/** 조회 개수 — [1, max]. 상한이 없으면 한 번에 전부 읽고, 음수는 DB 오류(500)가 된다. 숫자가 아니거나 0 이면 기본값 */
function clampLimit(raw: unknown, fallback: number, max: number): number {
    return Math.min(Math.max(parseInt(raw as string, 10) || fallback, 1), max);
}

/**
 * 세션 접근 권한 판정 (순수 함수 — 단위 테스트 가능).
 *
 * ⚠️ 양쪽 비교값이 truthy 일 때만 매칭한다. session 의 userId/anonSessionId 는 서로
 * 배타적이라 항상 한쪽이 undefined 이고, 요청측도 미인증·무파라미터면 둘 다 undefined 라
 * `undefined === undefined` 로 통과하는 IDOR 가 발생한다 (artifact-session-access.ts 와 동일 가드).
 */
export function evaluateSessionAccess(
    session: Pick<ConversationSession, 'userId' | 'anonSessionId'> | undefined,
    ctx: { userId?: string; anonSessionId?: string; isAdmin: boolean },
): boolean {
    if (ctx.isAdmin) {
        return true;
    }
    if (!session) {
        return false;
    }
    if (ctx.userId && session.userId === ctx.userId) {
        return true;
    }
    if (ctx.anonSessionId && session.anonSessionId === ctx.anonSessionId) {
        return true;
    }
    return false;
}

/** 세션 목록 조회 범위 (순수 함수 — 단위 테스트 가능) */
type SessionListScope = 'all' | 'user' | 'anon' | 'none';

/**
 * 세션 목록 조회 범위 판정.
 *
 * 관리자 전체 조회는 명시적 옵트인(`viewAll=true`, 관리자 전용 화면 /admin/conversations 사용)
 * 으로만 허용한다 — 과거엔 관리자 기본이 전체 조회라 개인 히스토리·사이드바에
 * 모든 사용자의 대화가 섞여 노출됐다. 비관리자의 viewAll 은 무시된다.
 */
export function resolveSessionListScope(
    ctx: { isAdmin: boolean; viewAll: boolean; userId?: string; anonSessionId?: string },
): SessionListScope {
    if (ctx.isAdmin && ctx.viewAll) {
        return 'all';
    }
    if (ctx.userId) {
        return 'user';
    }
    if (ctx.anonSessionId) {
        return 'anon';
    }
    return 'none';
}

/**
 * 세션 목록에 보일 모델 — 마지막 답변의 모델(대화가 지금 쓰는 모델), 없으면 첫 메시지의 모델, 없으면 기본 문구.
 * 사용자 메시지는 provider 해석 전의 엔진 기본값으로 저장되므로 첫 메시지만 보면 외부 모델이 답한 대화가 기본 모델로 보인다.
 */
export function sessionDisplayModel(messages: ReadonlyArray<{ role: string; model?: string }> | undefined): string {
    const lastAnswer = [...(messages ?? [])].reverse().find((m) => m.role === 'assistant' && m.model);
    return lastAnswer?.model || messages?.[0]?.model || 'OpenMake LLM Auto';
}

/**
 * 대화 세션 관리 컨트롤러
 * 
 * @class SessionController
 * @description
 * - 세션 목록 조회 (사용자 격리)
 * - 세션 생성
 * - 세션 메시지 조회
 * - 메시지 저장
 * - 세션 제목 업데이트
 * - 세션 삭제
 */
class SessionController {
    /** Express 라우터 인스턴스 */
    private router: Router;

    /**
     * SessionController 인스턴스를 생성합니다.
     */
    constructor() {
        this.router = Router();
        this.setupRoutes();
    }

    private setupRoutes(): void {
        const conversationDb = getConversationDB();
        const hasSessionAccess = (session: ConversationSession | undefined, req: Request): boolean =>
            evaluateSessionAccess(session, {
                userId: req.user?.id ? String(req.user.id) : undefined,
                anonSessionId: typeof req.query.anonSessionId === 'string' ? req.query.anonSessionId : undefined,
                isAdmin: isAdminRole(req.user?.role),
            });

         // 세션 목록 조회 (사용자 격리 적용). ?q= 지정 시 제목+메시지 본문 검색
         // (user/anon 스코프 전용 — admin viewAll 전체 목록에는 미적용).
         this.router.get('/', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
             const user = req.user;
             const anonSessionId = req.query.anonSessionId as string;
             const limit = clampLimit(req.query.limit, PAGINATION.DEFAULT_LIMIT, CONVERSATION_LIMITS.SESSION_LIST_MAX);
             // offset 은 관리자 전체 조회(scope 'all') 페이지네이션 전용 — 음수/비정상 입력은 0
             const offset = Math.max(0, parseInt(req.query.offset as string) || PAGINATION.DEFAULT_OFFSET);
             const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
             // 폴더·태그 필터(157) — 로그인 사용자 목록·검색에만 적용
             const listFilter = parseSessionListFilter(req.query as { folderId?: unknown; tag?: unknown });

             const userIdStr = user?.id ? String(user.id) : undefined;
             const scope = resolveSessionListScope({
                 isAdmin: isAdminRole(user?.role),
                 viewAll: req.query.viewAll === 'true',
                 userId: userIdStr,
                 anonSessionId: typeof anonSessionId === 'string' ? anonSessionId : undefined,
             });

             let sessions: ConversationSession[];
             let snippets: Record<string, string> = {};
             // 관리자 전체 조회의 총 건수 — 페이지네이션 UI 용 (다른 scope 는 undefined 유지, 하위 호환)
             let total: number | undefined;
             if (q && (scope === 'user' || scope === 'anon')) {
                 const hit = await conversationDb.searchSessionsByOwner(
                     scope === 'user' ? { userId: userIdStr } : { anonSessionId },
                     q, limit, listFilter,
                 );
                 sessions = hit.sessions;
                 snippets = hit.snippets;
                 log.info(`[Chat Sessions] 검색(${scope}) "${q.slice(0, 40)}": ${sessions.length}개`);
             } else if (scope === 'all') {
                 // 🔑 관리자 전용 화면(/admin/conversations)의 명시적 전체 조회 — offset 페이지네이션
                 [sessions, total] = await Promise.all([
                     conversationDb.getAllSessions(limit, offset),
                     conversationDb.countAllSessions(),
                 ]);
                 log.info(`[Chat Sessions] 관리자 전체 조회: ${sessions.length}개 (offset=${offset}, total=${total})`);
             } else if (scope === 'user') {
                 // 🔐 로그인 사용자: 자신의 대화만 (관리자도 개인 화면에선 동일)
                 // ?excludeHidden=true(사이드바 "최근 대화")면 통합이 숨기려는 세션(예: 프로젝트 연결 대화)을 뺀다.
                 // 기본(미지정)은 전부 포함 — /history·관리자 목록은 그대로 보인다(플래그 없이 호출).
                 let userFilter: SessionListFilter = listFilter;
                 if (req.query.excludeHidden === 'true') {
                     const hidden = await collectHiddenSessionIds(userIdStr);
                     if (hidden.size > 0) userFilter = { ...listFilter, excludeSessionIds: [...hidden] };
                 }
                 sessions = await conversationDb.getSessionsByUserId(userIdStr!, limit, userFilter);
                 log.info(`[Chat Sessions] 사용자 ${userIdStr} 조회: ${sessions.length}개`);
             } else if (scope === 'anon') {
                 // 🔒 비로그인 사용자: 해당 익명 세션만
                 sessions = await conversationDb.getSessionsByAnonId(anonSessionId, limit);
                 log.info(`[Chat Sessions] 익명 세션 ${anonSessionId} 조회: ${sessions.length}개`);
             } else {
                 // 인증 정보 없음: 빈 배열 반환
                 sessions = [];
                 log.info(`[Chat Sessions] 인증 정보 없음 - 빈 배열 반환`);
             }

             // 프론트엔드 호환을 위해 snake_case → camelCase 변환
             const formattedSessions = sessions.map((s) => ({
                 id: s.id,
                 userId: s.userId,
                 anonSessionId: s.anonSessionId,
                 title: s.title,
                 createdAt: s.created_at,
                 updatedAt: s.updated_at,
                 metadata: s.metadata,
                 folderId: s.folderId ?? null,
                 tags: s.tags ?? [],
                 // 고정 시각(227) — null 이면 고정 안 함. 웹이 "고정됨" 묶음을 이 값 내림차순으로 그린다(목록 순서는 그대로 최신순)
                 pinnedAt: s.pinnedAt ?? null,
                 messageCount: s.messages?.length || 0,
                 // 마지막 답변의 모델(없으면 첫 메시지) — sessionDisplayModel
                 model: sessionDisplayModel(s.messages),
                 // 본문 검색(?q=) 매칭 시 발췌 — 비검색 응답에는 항상 undefined (하위 호환)
                 ...(snippets[s.id] ? { snippet: snippets[s.id] } : {}),
             }));

             // total 은 관리자 전체 조회(scope 'all')에만 실림 — 기존 소비처(사이드바/히스토리) 무영향
             res.json(success({ sessions: formattedSessions, ...(total !== undefined ? { total } : {}) }));
         }));

         // 기록 화면 머리 총계(H3) — 내 대화·에이전트 작업·폴더 수. 읽기 전용 집계(data/history-summary).
         // GET /:sessionId 라우트가 없어 파라미터와 겹치지 않지만, 정적 경로는 위쪽에 둔다(/claim 과 같은 관례)
         this.router.get('/summary', requireAuth, asyncHandler(async (req: Request, res: Response) => {
             res.json(success(await getHistorySummary(String(req.user!.id))));
         }));

         // 🆕 익명 세션 이관: 로그인 후 기존 익명 대화를 사용자에게 귀속
         // ⚠️ /:sessionId 라우트보다 앞에 위치해야 '/claim'이 파라미터로 잡히지 않음
         this.router.post('/claim', requireAuth, asyncHandler(async (req: Request, res: Response) => {
             const user = req.user;
             const { anonSessionId } = req.body;

             if (!user?.id) {
                 res.status(401).json(unauthorized('인증이 필요합니다'));
                 return;
             }

             if (!anonSessionId || typeof anonSessionId !== 'string') {
                 res.status(400).json(badRequest('anonSessionId가 필요합니다'));
                 return;
             }

             // 🔒 Phase 3 보안 패치: anonSessionId 형식 검증
             // UUID v4(+ 예전 웹 클라이언트 형식)만 허용하여 무작위 대입 공격 방지 — utils/anon-session-id
             if (!isClaimableAnonSessionId(anonSessionId)) {
                 res.status(400).json(badRequest('유효하지 않은 세션 ID 형식입니다'));
                 return;
             }

             // 🔒 Phase 3 보안 패치: 클레이밍 속도 제한
             // 동일 사용자가 짧은 시간에 여러 세션을 클레이밍하는 것을 방지
             const userId = String(user.id);
             const claimed = await conversationDb.claimAnonymousSessions(userId, anonSessionId);
             log.info(`[Chat Sessions] 익명 세션 이관: userId=${userId}, anonSessionId=${anonSessionId}, claimed=${claimed}`);

             res.json(success({ claimed }));
         }));

         // 🆕 전체 세션 삭제: 로그인 사용자의 모든 대화 기록 삭제
         this.router.delete('/', requireAuth, asyncHandler(async (req: Request, res: Response) => {
             const user = req.user;
             if (!user?.id) {
                 res.status(401).json(unauthorized('인증이 필요합니다'));
                 return;
             }
             const userId = String(user.id);
             const deletedCount = await conversationDb.deleteAllSessionsByUserId(userId);
             log.info(`[Chat Sessions] 전체 삭제: userId=${userId}, deleted=${deletedCount}`);
             res.json(success({ deleted: true, count: deletedCount }));
         }));

         // 새 세션 생성 (anonSessionId 지원)
         this.router.post('/', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
             const user = req.user;
             const { title, model, anonSessionId } = req.body;

             // 로그인 사용자는 userId 사용, 비로그인은 anonSessionId 사용
             const userId = user?.id ? String(user.id) : undefined;
             const anonId = userId ? undefined : anonSessionId;

             const session = await conversationDb.createSession(userId, title, model, anonId);

             // 응답에 camelCase 포맷 적용
             res.json(success({
                 session: {
                     id: session.id,
                     userId: session.userId,
                     anonSessionId: session.anonSessionId,
                     title: session.title,
                     createdAt: session.created_at,
                     updatedAt: session.updated_at
                 }
             }));
         }));

         // 세션 메시지 조회
         this.router.get('/:sessionId/messages', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
              const { sessionId } = req.params;
              const session = await conversationDb.getSession(sessionId);
              if (!hasSessionAccess(session, req)) {
                  res.status(403).json(forbidden('권한이 없습니다'));
                  return;
              }

              const limit = clampLimit(req.query.limit, PAGINATION.SESSION_DEFAULT_LIMIT, CONVERSATION_LIMITS.MESSAGES_MAX);
              const messages = await conversationDb.getMessages(sessionId, limit);
              // 다시 연 대화의 👍/👎(D10) — 요청한 사용자의 마지막 신호를 같은 응답에 싣는다(요청 수를 늘리지 않는다)
              res.json(success({ messages: await attachOwnFeedback(messages, sessionId, feedbackUserIdOf(req.user)) }));
          }));

         // 메시지 저장
         this.router.post('/:sessionId/messages', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
              const { sessionId } = req.params;
              const session = await conversationDb.getSession(sessionId);
              if (!hasSessionAccess(session, req)) {
                  res.status(403).json(forbidden('권한이 없습니다'));
                  return;
              }

              const { role, content, model, tokensUsed, responseTime } = req.body;
              // 입력 검증 — role 스푸핑('admin' 등)·통계 오염(음수/비정수 토큰) 방지
              if (role !== 'user' && role !== 'assistant' && role !== 'system') {
                  res.status(400).json(badRequest("role 은 'user' | 'assistant' | 'system' 이어야 합니다"));
                  return;
              }
              if (typeof content !== 'string') {
                  res.status(400).json(badRequest('content 는 문자열이어야 합니다'));
                  return;
              }
              if (tokensUsed != null && (!Number.isInteger(tokensUsed) || tokensUsed < 0)) {
                  res.status(400).json(badRequest('tokensUsed 는 0 이상의 정수여야 합니다'));
                  return;
              }
              if (responseTime != null && (typeof responseTime !== 'number' || !Number.isFinite(responseTime) || responseTime < 0)) {
                  res.status(400).json(badRequest('responseTime 은 0 이상의 숫자여야 합니다'));
                  return;
              }
              if (model != null && typeof model !== 'string') {
                  res.status(400).json(badRequest('model 은 문자열이어야 합니다'));
                  return;
              }
              const message = await conversationDb.saveMessage(sessionId, role, content, {
                  model, tokensUsed, responseTime
              });
              res.json(success({ message }));
          }));

         // 세션 복제(F08 PR-6) — 부모 메시지를 uptoMessageId 까지 복사한 새 세션. 소유권은 요청자(로그인이면 user, 아니면 익명).
         this.router.post('/:sessionId/clone', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
              const { sessionId } = req.params;
              const session = await conversationDb.getSession(sessionId);
              if (!hasSessionAccess(session, req)) { res.status(403).json(forbidden('권한이 없습니다')); return; }
              const body = (req.body ?? {}) as { uptoMessageId?: unknown; title?: unknown; anonSessionId?: unknown };
              const upto = body.uptoMessageId == null ? null : Number(body.uptoMessageId);
              if (upto !== null && (!Number.isInteger(upto) || upto < 1)) { res.status(400).json(badRequest('uptoMessageId 는 양의 정수여야 합니다')); return; }
              const userId = req.user?.id ? String(req.user.id) : undefined;
              const anonId = userId ? undefined : (typeof body.anonSessionId === 'string' ? body.anonSessionId : session?.anonSessionId);
              const cloned = await conversationDb.cloneSession(sessionId, { uptoMessageId: upto, title: typeof body.title === 'string' ? body.title : null, userId, anonSessionId: anonId });
              if (!cloned) { res.status(404).json(notFound('세션을 찾을 수 없습니다')); return; }
              log.info(`[Chat Sessions] 복제: ${sessionId} → ${cloned.id} (${cloned.copied}개, upto=${upto ?? 'all'})`);
              res.status(201).json(success({ session: { id: cloned.id, title: cloned.title, parentSessionId: sessionId, parentMessageId: upto }, copied: cloned.copied }));
          }));

         // 세션 트리(F08 PR-6) — 조상 체인 + 직계 자식
         this.router.get('/:sessionId/tree', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
              const { sessionId } = req.params;
              const session = await conversationDb.getSession(sessionId);
              if (!hasSessionAccess(session, req)) { res.status(403).json(forbidden('권한이 없습니다')); return; }
              res.json(success({ self: { id: sessionId, title: session?.title ?? '' }, ...(await conversationDb.getSessionTree(sessionId)) }));
          }));

         // 세션 제목 업데이트
         this.router.patch('/:sessionId', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
              const { sessionId } = req.params;
              const session = await conversationDb.getSession(sessionId);
              if (!hasSessionAccess(session, req)) {
                  res.status(403).json(forbidden('권한이 없습니다'));
                  return;
              }

              const { title, expectedVersion, folderId, tags, pinned } = req.body as { title?: unknown; expectedVersion?: unknown; folderId?: unknown; tags?: unknown; pinned?: unknown };
              // 폴더·태그 정리(157) · 고정(227) — 로그인 사용자 세션만, 폴더는 본인 소유만
              if (folderId !== undefined || tags !== undefined || pinned !== undefined) {
                  const userIdStr = req.user?.id ? String(req.user.id) : undefined;
                  if (!userIdStr || session?.userId !== userIdStr) { res.status(403).json(forbidden('폴더·태그는 로그인한 본인 대화에만 쓸 수 있습니다')); return; }
                  const parsed = sessionOrganizationSchema.safeParse({ folderId, tags, pinned });
                  if (!parsed.success) { res.status(400).json(badRequest(parsed.error.issues[0]?.message ?? '잘못된 입력입니다')); return; }
                  if (parsed.data.folderId && !(await isFolderOwnedBy(userIdStr, parsed.data.folderId))) { res.status(403).json(forbidden('폴더에 접근할 수 없습니다')); return; }
                  const hasOrganization = parsed.data.folderId !== undefined || parsed.data.tags !== undefined;
                  const organized = hasOrganization
                      ? await conversationDb.updateSessionOrganization(sessionId, {
                          ...(parsed.data.folderId !== undefined ? { folderId: parsed.data.folderId } : {}),
                          ...(parsed.data.tags !== undefined ? { tags: normalizeTags(parsed.data.tags) } : {}),
                      })
                      : null;
                  // 고정 상한은 409 PIN_LIMIT(웹이 코드로 안내 문구를 고른다). 폴더·태그를 함께 보냈다면 그것은 이미 바뀌었다
                  let pinnedAt: string | null | undefined;
                  if (parsed.data.pinned !== undefined) {
                      try {
                          pinnedAt = await conversationDb.setSessionPinned(sessionId, userIdStr, parsed.data.pinned);
                      } catch (e) {
                          if (e instanceof SessionPinLimitError) throw new AppError(e.message, 409, true, 'PIN_LIMIT');
                          throw e;
                      }
                  }
                  const updated = (!hasOrganization || !!organized) && (parsed.data.pinned === undefined || pinnedAt !== undefined);
                  if (typeof title !== 'string') {
                      res.json(success({ updated, ...(organized ?? {}), ...(pinnedAt !== undefined ? { pinnedAt } : {}) }));
                      return;
                  }
              }
              if (typeof title !== 'string') { res.status(400).json(badRequest('title 은 문자열이어야 합니다')); return; }
              // 낙관적 잠금(140) — expectedVersion 을 보낸 클라이언트만 409 를 받는다(구 클라이언트는 종전 동작)
              if (typeof expectedVersion === 'number') {
                  const r = await conversationDb.updateSessionTitleIfVersion(sessionId, title, expectedVersion);
                  if (!r.ok) { res.status(409).json({ success: false, error: { code: 'VERSION_CONFLICT', message: '다른 곳에서 세션이 바뀌었습니다. 다시 불러오세요.' }, currentVersion: r.version }); return; }
                  res.json(success({ updated: true, version: r.version }));
                  return;
              }
              const updated = await conversationDb.updateSessionTitle(sessionId, title);
              res.json(success({ updated }));
          }));

         // 세션 삭제
         this.router.delete('/:sessionId', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
              const { sessionId } = req.params;
              const session = await conversationDb.getSession(sessionId);
              if (!hasSessionAccess(session, req)) {
                  res.status(403).json(forbidden('권한이 없습니다'));
                  return;
              }

              const deleted = await conversationDb.deleteSession(sessionId);
              historySummaryCache.invalidate(sessionId);
              // 지운 기록 — 성공 응답은 요청 로그에 debug 로만 남아 운영 로그로는 삭제 요청이 서버에 닿았는지 알 수 없었다(2026-12-05).
              // deleted=false 는 이미 없는 세션(관리자 권한으로 통과한 재시도 등). 익명 세션 id 는 소유 증명이라 남기지 않는다.
              // 경로 값은 그대로 찍지 않는다 — 관리자는 없는 id 로도 여기까지 오므로 줄바꿈 등으로 로그 줄을 위조할 수 있다.
              const loggedId = String(sessionId).replace(/[^\w.:-]/g, '_');
              log.info(`[SessionController] 세션 삭제 sessionId=${loggedId} deleted=${deleted} by=${req.user?.id ? `user:${req.user.id}` : 'anon'}`);
              res.json(success({ deleted }));
          }));

        log.info('[SessionController] 세션 관리 API 라우트 설정 완료');
    }

    /**
     * Express 라우터를 반환합니다.
     * @returns 설정된 Router 인스턴스
     */
    getRouter(): Router {
        return this.router;
    }
}

/**
 * SessionController 인스턴스를 생성하는 팩토리 함수
 * 
 * @returns 설정된 Express Router
 */
export function createSessionController(): Router {
    return new SessionController().getRouter();
}
