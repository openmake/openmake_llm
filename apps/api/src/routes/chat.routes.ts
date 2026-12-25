/**
 * ============================================================
 * Chat Routes - 채팅 API 라우트
 * ============================================================
 * 
 * AI 채팅 메시지 처리를 위한 REST API 엔드포인트입니다.
 * ChatRequestHandler를 통해 공통 로직을 재사용합니다.
 * 
 * @module routes/chat.routes
 * @description
 * - POST /api/chat - 일반 채팅 (동기, 전체 응답 반환)
 * - POST /api/chat/stream - 스트리밍 채팅 (SSE, ChatService 경유)
 * 
 * @requires ChatRequestHandler - 채팅 요청 통합 핸들러
 * @requires ClusterManager - LLM 클러스터 관리
 */

import { randomUUID } from 'node:crypto';
import { Router, Request, Response } from 'express';
import { collectActiveModes } from '../services/chat-service/chat-modes';
import { ClusterManager } from '../cluster/manager';
import { success, serviceUnavailable, unauthorized, forbidden, ErrorCodes } from '../utils/api-response';
import { asyncHandler } from '../utils/error-handler';
import { optionalAuth } from '../auth';
import { isPersistableUserId } from '../utils/user-id-validation';
import { optionalApiKey, requireScope } from '../middlewares/api-key-auth';
import { API_KEY_ACCESS } from '../config/api-key-scopes';
import { chatRateLimiter } from '../middlewares/chat-rate-limiter';
import { validateWithSecurity } from '../middlewares/validation';
import { chatRequestSchema } from '../schemas';
import { ChatRequestHandler, ChatRequestError } from '../chat/request-handler';
import { ensureSession, saveUserMessage, saveAssistantMessage } from '../chat/request-persistence';
import { prepareRestTurn } from '../chat/rest-turn-context';
import { createClient } from '../llm/client';
import { AppError } from '../utils/error-handler';
import { parseFullModelId } from '../providers/i-provider';
import { ProviderRouter } from '../providers/provider-router';
import { ProviderError, PROVIDER_ERROR_HTTP_STATUS } from '../providers/provider-errors';
import { QuotaExceededError } from '../errors/quota-exceeded.error';
import { QuotaUnavailableError } from '../errors/quota-unavailable.error';
import { LocalLLMProvider } from '../providers/local-llm-provider';
import { ExternalKeysRepository } from '../data/repositories/external-keys-repo';
import { getPool } from '../data/models/unified-database';
import { composeStructuredAnswer, type StructuredChatFn } from '../services/answer-composer';
import { toResponseFormat } from '../llm/stream-parser';

/**
 * 구조화 답변 1회 출력 토큰 상한. strict json_schema 가 모든 필드를 채우게 해 출력이 길다 —
 * 상한이 낮으면 finish_reason=length 로 잘려 JSON 파싱이 실패한다(실측 2026-08-24: 1200 부족).
 */
const STRUCTURED_MAX_OUTPUT_TOKENS = parseInt(process.env.STRUCTURED_MAX_OUTPUT_TOKENS || '4096', 10);
import { buildWebSearchContext } from '../tools/web-search/build-search-context';
import type { SearchSourceRef } from '../tools/web-search/types';
import { detectLanguage } from '../chat/language-policy';
import { getCurrentDate } from '../utils/datetime';
import { getConversationDB } from '../data/conversation-db';
import { createLogger } from '../utils/logger';
import { abortOnClientDisconnect } from '../utils/abort-on-client-disconnect';
import { chatApprovalsRouter } from './chat-approvals.routes';

const logger = createLogger('ChatRoutes');
const router = Router();
/** API 키로 왔으면 chat 스코프가 있어야 한다(보안 점검 A1-5) — 쿠키·JWT·게스트는 그대로 통과 */
const requireChatScope = requireScope(API_KEY_ACCESS.chat);
// 채팅 도구 승인(W3 S3) — /api/chat/approvals/* (인증은 그 라우터의 라우트마다)
router.use(chatApprovalsRouter);
let clusterManager: ClusterManager;

/**
 * 클러스터 매니저 참조 설정
 */
export function setClusterManager(cluster: ClusterManager): void {
    clusterManager = cluster;
}

/**
 * POST /api/chat
 * 일반 채팅 API (non-streaming)
 * 🔒 Phase 2 보안 패치: optionalAuth 미들웨어 적용
 */
router.post('/', optionalApiKey, requireChatScope, optionalAuth, chatRateLimiter, validateWithSecurity(chatRequestSchema, { preserveFormattingFields: ['message', 'history'] }), asyncHandler(async (req: Request, res: Response) => {
    const { message, model, nodeId, history, sessionId, tools, tool_choice } = req.body;

    // 인증 확인 (ChatRequestHandler로 통합)
    const userContext = ChatRequestHandler.resolveUserContextFromRequest(req);
    if (!userContext) {
        res.status(401).json(unauthorized('인증이 필요합니다'));
        return;
    }

    // 세션 소유권 검증 (IDOR 방지)
    if (sessionId && isPersistableUserId(userContext.userId)) {
        const convDB = getConversationDB();
        const session = await convDB.getSession(sessionId);
        if (session && String(session.userId) !== String(userContext.userId)) {
            res.status(403).json({ error: '이 세션에 접근할 권한이 없습니다' });
            return;
        }
    }

    // 클라이언트가 응답을 기다리다 끊으면 upstream LLM 호출도 끊는다.
    const abortSignal = abortOnClientDisconnect(res);

    try {
        let thinkingTrace = '';
        let sources: SearchSourceRef[] = [];
        const messageId = randomUUID();
        const turn = await prepareRestTurn({ userContext, sessionId, message, tools, messageId, onSources: (all) => { sources = all; } });
        const result = await ChatRequestHandler.processChat({
            ...turn,
            clientMessageId: messageId,
            message,
            model,
            nodeId,
            history,
            sessionId,
            images: req.body.images,
            mediaFiles: req.body.mediaFiles,
            webSearchContext: req.body.webSearchContext,
            thinkingMode: req.body.thinkingMode,
            thinkingLevel: req.body.thinkingLevel,
            style: req.body.style,
            userAgentId: req.body.userAgentId,
            format: req.body.format,
            tools,
            tool_choice,
            userContext,
            apiKeyId: req.apiKeyId,
            clusterManager,
            abortSignal,
            onToken: () => { /* 일반 채팅은 스트리밍 안 함 */ },
            onThinking: (thinking: string) => { thinkingTrace += thinking; },
        });

        // §9 디버그 정보 — 인증된 관리자 + x-omk-debug 헤더일 때만 노출.
        // (게스트 허용 라우트라 내부 라우팅 정보가 미인증 호출자에게 새지 않도록 admin 게이트.)
        const debugRequested = req.headers['x-omk-debug'] === 'true' && userContext.userRole === 'admin';
        const pipelineInfo = debugRequested ? {
            requestedModel: result.executionPlan.requestedModel,
            engine: result.executionPlan.resolvedEngine,
            strategy: result.executionPlan.executionStrategy,
            thinking: result.executionPlan.thinkingLevel,
            // 이 라우트는 모드를 실행하지 않는다(/stream 만)
            mode: null,
        } : undefined;

        // §10 OpenAI 호환 tool_calls 응답
        res.json(success({
            response: result.response,
            messageId,
            sessionId: result.sessionId,
            model: result.model,
            ...(sources.length > 0 && { sources }),
            ...(thinkingTrace && { thinking: thinkingTrace }),
            ...(result.tool_calls && { tool_calls: result.tool_calls }),
            ...(result.finish_reason && { finish_reason: result.finish_reason }),
            ...(pipelineInfo && { pipeline_info: pipelineInfo }),
        }));
    } catch (error) {
        if (abortSignal.aborted) {
            // 클라이언트 중단 — 끊긴 연결에 에러 응답·error 로그를 남기지 않는다.
            logger.debug(`[chat] 클라이언트 연결 끊김으로 중단: ${error instanceof Error ? error.message : error}`);
            return;
        }
        if (error instanceof ChatRequestError) {
            res.status(error.statusCode).json(
                error.statusCode === 403 ? forbidden(error.message) : serviceUnavailable(error.message)
            );
            return;
        }
        throw error;
    }
}));

/**
 * POST /api/chat/stream
 * 스트리밍 채팅 API (SSE)
 * 🔒 Phase 2 보안 패치: optionalAuth 미들웨어 적용
 * ✅ ChatService 경유: DB 로깅, Discussion, Deep Research, Agent Loop, Memory 지원
 * NOTE: SSE 엔드포인트는 asyncHandler로 감싸지 않음 (수동 에러 처리 필요)
 */
router.post('/stream', optionalApiKey, requireChatScope, optionalAuth, chatRateLimiter, validateWithSecurity(chatRequestSchema, { preserveFormattingFields: ['message', 'history'] }), async (req: Request, res: Response) => {
    const { message, model, nodeId, sessionId, tools, tool_choice } = req.body;

    // 인증 확인 (ChatRequestHandler로 통합)
    const userContext = ChatRequestHandler.resolveUserContextFromRequest(req);
    if (!userContext) {
        res.status(401).json(unauthorized('인증이 필요합니다'));
        return;
    }

    // 세션 소유권 검증 (IDOR 방지)
    if (sessionId && isPersistableUserId(userContext.userId)) {
        const convDB = getConversationDB();
        const session = await convDB.getSession(sessionId);
        if (session && String(session.userId) !== String(userContext.userId)) {
            res.status(403).json({ error: '이 세션에 접근할 권한이 없습니다' });
            return;
        }
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // BUG-R3-001: Nginx 프록시 버퍼링 방지 (실시간 스트리밍 보장)

    const abortSignal = abortOnClientDisconnect(res);

    try {
        const messageId = randomUUID();
        const turn = await prepareRestTurn({
            userContext, sessionId, message, tools, messageId,
            // 답을 쓰기 전에 한 번, 도구가 출처를 더할 때마다 다시 — 늘 전체 목록이라 받는 쪽은 마지막 것을 쓴다
            onSources: (sources) => { if (!abortSignal.aborted) res.write(`data: ${JSON.stringify({ sources })}\n\n`); },
        });
        const result = await ChatRequestHandler.processChat({
            ...turn,
            clientMessageId: messageId,
            message,
            model,
            nodeId,
            history: req.body.history,
            sessionId,
            images: req.body.images,
            mediaFiles: req.body.mediaFiles,
            webSearchContext: req.body.webSearchContext,
            modes: collectActiveModes(req.body as Record<string, unknown>, 'rest'),
            thinkingMode: req.body.thinkingMode,
            thinkingLevel: req.body.thinkingLevel,
            style: req.body.style,
            userAgentId: req.body.userAgentId,
            format: req.body.format,
            tools,
            tool_choice,
            userContext,
            apiKeyId: req.apiKeyId,
            clusterManager,
            abortSignal,
            onToken: (token: string) => {
                if (abortSignal.aborted) return;
                res.write(`data: ${JSON.stringify({ token })}\n\n`);
            },
            onThinking: (thinking: string) => {
                if (abortSignal.aborted) return;
                res.write(`data: ${JSON.stringify({ thinking })}\n\n`);
            },
        });

        if (!abortSignal.aborted) {
            // §10 tool_calls가 있으면 스트리밍 이벤트로 전송
            if (result.tool_calls) {
                res.write(`data: ${JSON.stringify({ tool_calls: result.tool_calls, finish_reason: result.finish_reason })}\n\n`);
            }
            // 세션 ID와 완료 이벤트 전송
            res.write(`data: ${JSON.stringify({ sessionId: result.sessionId, messageId })}\n\n`);
            res.write(`data: ${JSON.stringify({ done: true, finish_reason: result.finish_reason || 'stop' })}\n\n`);
        }
        res.end();
    } catch (error) {
        if (abortSignal.aborted) {
            logger.debug(`[stream] 클라이언트 연결 끊김으로 중단: ${error instanceof Error ? error.message : error}`);
        } else if (error instanceof ChatRequestError) {
            logger.warn(`[stream] ChatRequestError: ${error.message}`);
        } else if (error instanceof ProviderError) {
            logger.warn(`[stream] ProviderError (${error.code}): ${error.message}`);
        } else if (error instanceof QuotaExceededError) {
            logger.warn(`[stream] 쿼터 초과: ${error.message}`);
        } else if (error instanceof QuotaUnavailableError) {
            logger.error(`[stream] 쿼터 저장소 장애 (fail-closed): ${error.internalMessage}`);
        } else {
            logger.error('[stream] 스트리밍 처리 실패:', error);
        }
        if (!abortSignal.aborted) {
            if (error instanceof ChatRequestError) {
                res.write(`data: ${JSON.stringify({ error: error.message })}\n\n`);
            } else if (error instanceof ProviderError) {
                // REST(글로벌 errorHandler)·WS 와 같은 code 를 SSE 이벤트에도 싣는다 — 정책 차단(403) 등이
                // 일반 오류 문구로만 나가던 누락(2026-09-16). SSE 는 헤더가 이미 나갔으므로 status 는 페이로드로.
                res.write(`data: ${JSON.stringify({ error: error.message, code: error.code, status: PROVIDER_ERROR_HTTP_STATUS[error.code] })}\n\n`);
            } else if (error instanceof QuotaExceededError) {
                // 사용자 쿼터 초과 — REST(글로벌 errorHandler)의 429 RATE_LIMITED 와 같은 내용을 SSE 페이로드로.
                res.write(`data: ${JSON.stringify({ error: error.message, code: ErrorCodes.RATE_LIMITED, status: 429, quotaType: error.quotaType, retryAfter: error.retryAfterSeconds })}\n\n`);
            } else if (error instanceof QuotaUnavailableError) {
                // 쿼터 저장소 장애(QUOTA_FAIL_MODE=closed) — 글로벌 errorHandler 의 503 SERVICE_UNAVAILABLE 과 같은 내용.
                // error.message 는 공개 문구(설정 이름 없음) — 원문(internalMessage)은 위 로그에만
                res.write(`data: ${JSON.stringify({ error: error.message, code: ErrorCodes.SERVICE_UNAVAILABLE, status: 503, retryAfter: error.retryAfterSeconds })}\n\n`);
            } else {
                res.write(`data: ${JSON.stringify({ error: '스트리밍 중 오류가 발생했습니다' })}\n\n`);
            }
        }
        res.end();
    }
});

/**
 * POST /api/chat/structured
 * 구조화 답변 API (비스트리밍, opt-in) — Response Formatter Layer.
 * Answer Planner → JSON Schema(strict) 출력 → Validator → formatAnswer 마크다운 조립.
 * 스트리밍 기본 경로(/stream)와 별개 — 완성형 카드/리포트가 필요한 호출 전용.
 * 응답: { intent, structured(StructuredAnswer JSON), markdown } — 이 턴의 출처가 있으면 sources 도.
 */
router.post('/structured', optionalApiKey, requireChatScope, optionalAuth, chatRateLimiter, asyncHandler(async (req: Request, res: Response) => {
    const { message, sessionId } = req.body;
    if (typeof message !== 'string' || !message.trim()) {
        res.status(400).json({ error: 'message 는 필수입니다' });
        return;
    }

    const userContext = ChatRequestHandler.resolveUserContextFromRequest(req);
    if (!userContext) {
        res.status(401).json(unauthorized('인증이 필요합니다'));
        return;
    }

    // 세션 소유권 검증 (IDOR 방지) — /chat·/chat/stream 과 동일 정책.
    if (sessionId && isPersistableUserId(userContext.userId)) {
        const convDB = getConversationDB();
        const session = await convDB.getSession(sessionId);
        if (session && String(session.userId) !== String(userContext.userId)) {
            res.status(403).json({ error: '이 세션에 접근할 권한이 없습니다' });
            return;
        }
    }

    // 출력 언어: 명시적 선호(userLanguage) 우선, 없으면 메시지 내용으로 감지.
    // (WS 채팅 경로와 동일 정책 — 브라우저 로케일에 의존하지 않아 en-* 브라우저의
    //  한국어 사용자가 영어 답변을 받던 비대칭을 제거.)
    // 문자열이 아닌 값(숫자·객체·배열)은 선호 없음 — 종전엔 구조화 합성의 toLowerCase 에서 500 이었다.
    // 문자열은 종전대로 그대로 쓴다: 지원 목록 밖 변형(ko-KR·KO·en-US)도 지금 구조화 답변 언어(ko/en)를 정하므로
    // 지원 언어 정규화(normalizeLanguagePreference)로 바꾸면 그 요청의 답변 언어가 달라진다.
    const rawUserLanguage: unknown = req.body.userLanguage;
    const userLanguage: string = (typeof rawUserLanguage === 'string' && rawUserLanguage) || detectLanguage(message).language;

    // 사용자 중단(abort) — 클라이언트가 fetch 를 취소해 응답 전에 연결이 닫히면 upstream LLM 호출도 끊는다.
    const abortSignal = abortOnClientDisconnect(res);

    // 모델 full id 정규화 — 프론트는 'local-llm:qwen3.6-35b-a3b' / 'anthropic:claude-...' 형식을 보낸다.
    // 'default'·미지정·prefix 없는 경우는 로컬 기본 모델로 폴백.
    const rawModel = req.body.model;
    const fullId = (typeof rawModel === 'string' && rawModel && rawModel !== 'default')
        ? (rawModel.includes(':') ? rawModel : `local-llm:${rawModel}`)
        : null;

    const ctxUserId = isPersistableUserId(userContext.userId) ? String(userContext.userId) : undefined;
    const parsed = fullId ? parseFullModelId(fullId) : { providerId: 'local-llm', modelId: '' };

    let chat: StructuredChatFn;
    let usedModel: string;

    try {
    if (parsed.providerId === 'local-llm') {
        // 로컬(LiteLLM) — json_schema strict 로 최고 신뢰성. (provider 추상화는 format 미지원)
        const client = createClient({
            ...(parsed.modelId ? { model: parsed.modelId } : {}),
            ...(ctxUserId ? { userId: ctxUserId } : {}),
        });
        usedModel = client.model;
        chat = async (messages, format) => {
            const result = await client.chat(
                messages,
                // strict json_schema 는 모든 필드를 채우게 하므로 출력이 길다 — 기본값으로는
                // finish_reason=length 로 잘려 JSON 파싱이 실패한다(실측 2026-08-24).
                { num_predict: STRUCTURED_MAX_OUTPUT_TOKENS },
                undefined,
                // 구조화 출력은 thinking 을 명시적으로 끈다 — 추론 토큰이 strict 스키마 출력 예산을 잠식하지 않게.
                { format, signal: abortSignal, think: false },
            );
            return { text: result.content ?? '', truncated: result.metrics?.finish_reason === 'length' };
        };
    } else {
        // 외부 provider(OpenRouter/ChatGPT 등) — streamChat 을 집계(비스트리밍)하되
        // json_schema 를 함께 넘겨 스키마를 모델에 강제한다. 프롬프트만으로는 required 필드가
        // 누락된다(실측 2026-08-23: chatgpt:gpt-5.6-luna 가 intent·sections 를 빠뜨려 검증 2회
        // 실패 → degrade). 포맷을 거절하는 provider 는 answer-composer 가 포맷 없이 재시도한다.
        const localProvider = new LocalLLMProvider(createClient());
        const providerRouter = new ProviderRouter({
            localProvider,
            externalKeysRepo: new ExternalKeysRepository(getPool()),
        });
        // 외부 키는 실제(영속) user id 로만 조회 — 게스트(anon)는 ctxUserId=undefined → GUEST_NOT_ALLOWED.
        const resolved = await providerRouter.resolve(fullId as string, { userId: ctxUserId });
        usedModel = resolved.fullId;
        chat = async (messages, format) => {
            const responseFormat = toResponseFormat(format);
            const result = await resolved.provider.streamChat(
                {
                    messages,
                    modelId: resolved.modelId,
                    maxTokens: STRUCTURED_MAX_OUTPUT_TOKENS,
                    abortSignal,
                    ...(responseFormat ? { responseFormat } : {}),
                },
                {}, // 토큰 콜백 불필요 — 누적 결과(content)만 사용
            );
            return { text: result.content ?? '', truncated: result.finishReason === 'length' };
        };
    }

        // 웹검색 — 일반 채팅(ws-handler)과 동일 정책. 사용자 토글(webSearch) 또는 시사 질의 자동 감지.
        // (구조화 모드가 웹검색을 건너뛰어 2024 학습지식으로만 답하던 결함 수정.)
        // 대화에 연결된 자료(프로젝트 문서·지침)도 일반 채팅과 같은 훅으로 받는다. 웹 결과 번호는 그 출처 뒤로 잇는다.
        let sources: SearchSourceRef[] = [];
        const messageId = randomUUID();
        const turn = await prepareRestTurn({ userContext, sessionId, message, messageId, onSources: (all) => { sources = all; } });
        const preSearch = await buildWebSearchContext({
            message,
            userLang: userLanguage,
            numberOffset: turn.sourceNumberBase,
            webSearchEnabled: req.body.webSearch === true,
            explicitlyDisabled: req.body.enabledTools?.web_search === false,
            signal: abortSignal,
            userId: userContext.userId,
        });
        turn.onMcpToolResult?.({ toolName: 'web_search', resources: [], sources: preSearch.sources });

        const startTime = Date.now();
        const composed = await composeStructuredAnswer({
            message,
            userLanguage,
            chat,
            webContext: preSearch.webSearchContext || undefined,
            turnContext: turn.fileContext,
            systemPromptPart: turn.turnSystemPromptPart,
            currentDate: getCurrentDate(),
        });

        // 대화 기록 저장 (fail-open) — 원 질문 + 구조화 답변을 conversation DB 에 영속.
        // 스트리밍 경로(request-handler)와 동일한 request-persistence 헬퍼를 재사용해
        // sessionId 미지정 시 ensureSession 이 자동 생성한다. saveHistory === false 는
        // 본문 저장 생략(감사 로그만) — 기존 정책과 동일. 저장 실패는 응답을 죽이지 않는다.
        let savedSessionId: string | undefined;
        try {
            const auditUserId = userContext.authenticatedUserId || userContext.anonSessionId || 'anonymous';
            const persistContent = req.body.saveHistory !== false;
            const currentSessionId = await ensureSession(
                sessionId,
                userContext.authenticatedUserId,
                message,
                userContext.anonSessionId,
                userContext.userRole,
            );
            await saveUserMessage(currentSessionId, auditUserId, message, usedModel, persistContent);
            // 히스토리 재열람 시 JSON blob 이 아니라 완성 답변이 보이도록 렌더된 마크다운을
            // 본문으로 저장한다. (markdown 은 항상 string 이나 방어적으로 직렬화 폴백.)
            const assistantContent = typeof composed.markdown === 'string'
                ? composed.markdown
                : JSON.stringify(composed.markdown);
            await saveAssistantMessage(
                currentSessionId, auditUserId, assistantContent, usedModel, Date.now() - startTime, persistContent,
                undefined, { clientMessageId: messageId }, // 이 id 로 모은 출처를 답과 함께 남긴다
            );
            savedSessionId = currentSessionId;
        } catch (persistErr) {
            logger.warn(`[structured] 대화 기록 저장 실패 (continue): ${persistErr instanceof Error ? persistErr.message : persistErr}`);
        }

        if (composed.degraded) {
            logger.warn(`[structured] degrade 응답 (${composed.degraded}) — model=${usedModel}`);
        }
        res.json(success({
            intent: composed.intent,
            structured: composed.structured,
            markdown: composed.markdown,
            model: usedModel,
            ...(sources.length > 0 ? { sources } : {}),
            // 정상 경로가 아니면 사유를 함께 노출 — 클라이언트가 신뢰도를 판단할 수 있게.
            ...(composed.degraded ? { degraded: composed.degraded } : {}),
            ...(savedSessionId ? { sessionId: savedSessionId } : {}),
        }));
    } catch (err) {
        // 이 엔드포인트는 항상 JSON 으로 응답한다 — Express 기본(비-JSON "Internal Server Error")으로 떨어뜨리지 않아,
        // 프론트(ApiClient.JSON.parse)가 어떤 실패에도 파싱 가능한 본문을 받게 한다.
        if (res.headersSent) return; // abort 등으로 이미 응답 시작 — 중복 전송 방지
        if (abortSignal.aborted) return; // 클라이언트 중단 — 끊긴 연결에 에러 응답 불필요(spurious 500 방지)
        // 쿼터 초과(429)·쿼터 저장소 장애(503)는 글로벌 errorHandler 가 JSON 으로 응답한다 — REST /api/chat 과 같은
        // Retry-After 헤더와 본문 error.details.retryAfter(초). 저장소 장애의 원문(설정 이름)은 errorHandler 로그에만.
        if (err instanceof QuotaExceededError || err instanceof QuotaUnavailableError) throw err;
        if (err instanceof ProviderError) {
            res.status(PROVIDER_ERROR_HTTP_STATUS[err.code] ?? 502).json({ error: err.message, code: err.code });
            return;
        }
        // AppError(예: 422 스키마 검증 실패) 및 기타 — 직접 JSON 으로 매핑.
        const status = err instanceof AppError ? err.statusCode : 500;
        const code = err instanceof AppError && err.code ? err.code : 'STRUCTURED_ERROR';
        res.status(status).json({ error: err instanceof Error ? err.message : '구조화 답변 생성 실패', code });
    }
}));

export default router;
