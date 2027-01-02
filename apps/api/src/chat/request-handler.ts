/**
 * ============================================================
 * ChatRequestHandler - 채팅 요청 처리 통합 핸들러
 * ============================================================
 *
 * HTTP Sync, HTTP Stream, WebSocket 세 채팅 엔드포인트에서
 * 중복되는 로직(인증, 모델 해석, 클라이언트 생성, 세션 관리, DB 저장)을
 * 단일 클래스로 추출하여 일관된 처리를 보장합니다.
 *
 * @module chat/request-handler
 * @description
 * - resolveUserContextFromRequest() / resolveUserContextFromWebSocket(): Express req·WebSocket 연결에서 사용자 컨텍스트 추출
 * - buildPlan(): 요청 모델 → ExecutionPlan 변환
 * - createClient(): 요청별 격리된 LLMClient 생성
 * - processChat(): 세션 확보·사용자/AI 메시지 저장을 포함한 전체 파이프라인 오케스트레이션
 *
 * @see routes/chat.routes.ts - HTTP 엔드포인트
 * @see sockets/handler.ts - WebSocket 엔드포인트
 * @see services/ChatService.ts - AI 메시지 처리 서비스
 */

import { Request } from 'express';
import { ClusterManager } from '../cluster/manager';
import { LLMClient, createClient as createDirectClient } from '../llm';
import { ChatService } from '../services/ChatService';
import type { ChatMessageRequest } from '../services/ChatService';
import { buildExecutionPlan } from './profile-resolver';
import { applySlashCommand, languageDetectionInput } from './slash-command';
import { resolveLanguagePolicy } from '../services/chat-service/language-resolver';
import { detectFastPath } from './fast-path-detector';
import { buildTaskGateSessionInput, startTaskGateSession } from './task-gate-session';
import { historySummaryCache } from '../services/chat-service/history-summary-cache';
import { scheduleHistoryPresummary } from './history-presummary';
import { createLogger } from '../utils/logger';
import { LocalLLMProvider } from '../providers/local-llm-provider';
import { ProviderRouter } from '../providers/provider-router';
import { ExternalKeysRepository } from '../data/repositories/external-keys-repo';
import { getPool } from '../data/models/unified-database';
import { ensureSession, saveUserMessage, saveAssistantMessage, saveToolConversationQuestion } from './request-persistence';
import { trackInterruptibleTurn } from './interrupted-answer';
import { persistResponseArtifacts } from './request-artifacts';
import { validateBranchMeta } from './request-branch-meta';
import { handleToolCallingPath } from './tool-calling-path';
import { withLiveChat } from './live-chats';
import { createThinkingSummarySession } from '../services/chat-service/thinking-summarizer';
import { getConversationDB } from '../data/conversation-db';
import { DEFAULT_SESSION_TITLE } from '../data/conversation-sessions';
import { resolveInboundImages, resolveHistoryImages, InboundImageError, type InboundImageErrorCode } from './inbound-images';
import { attachStoredHistoryImages } from './history-stored-images';
import { buildTurnAttachments } from '../services/chat-service/turn-attachments';
import { FILE_ATTACH_LIMITS } from '../config/runtime-limits';
import { withoutLimitNotices } from '../prompts/chat-output-limit';
import type {
    ChatUserContext,
    ExecutionPlanResult,
    ChatRequestParams,
    ChatResult,
} from './request-handler-types';
// 정의는 request-handler-types.ts 로 이동 — 기존 `from './request-handler'` import 호환 위해 re-export
export type {
    ChatUserContext,
} from './request-handler-types';
const log = createLogger('ChatRequestHandler');


// ============================================
// ChatRequestHandler 클래스
// ============================================

/**
 * 채팅 요청 처리 통합 핸들러
 *
 * HTTP Sync/Stream, WebSocket 세 엔드포인트의 공통 로직을 통합합니다.
 * 모든 메서드는 static으로, 상태를 갖지 않는 순수 유틸리티 클래스입니다.
 */
export class ChatRequestHandler {
    /**
     * Express 요청에서 사용자 컨텍스트를 추출합니다.
     *
     * @param req - Express Request 객체 (optionalAuth 미들웨어 적용 후)
     * @returns 사용자 컨텍스트 또는 null (인증 실패)
     */
    static resolveUserContextFromRequest(req: Request): ChatUserContext | null {
        const anonSessionId = req.body?.anonSessionId as string | undefined;
        if (!req.user && !anonSessionId) {
            return null;
        }

        const authenticatedUserId = req.user?.id ? String(req.user.id) : null;
        const effectiveAnonSessionId = authenticatedUserId ? undefined : anonSessionId;
        return {
            authenticatedUserId,
            anonSessionId: effectiveAnonSessionId,
            userRole: (req.user as { role?: string } | undefined)?.role as 'admin' | 'user' | 'guest' || 'guest',
            userId: authenticatedUserId ?? undefined,
        };
    }

    /**
     * WebSocket 인증 정보에서 사용자 컨텍스트를 생성합니다.
     *
     * @param wsAuthUserId - WebSocket 연결 인증 시 확인된 사용자 ID
     * @param wsAuthUserRole - 인증된 사용자 역할
     * @param msgUserId - 메시지에 포함된 userId (fallback)
     * @param anonSessionId - 비로그인 브라우저 소유자 ID
     * @returns 사용자 컨텍스트
     */
    static resolveUserContextFromWebSocket(
        wsAuthUserId: string | null,
        wsAuthUserRole: 'admin' | 'user' | 'guest',
        msgUserId?: string,
        anonSessionId?: string,
    ): ChatUserContext {
        void msgUserId;
        const authenticatedUserId = wsAuthUserId || null;
        const effectiveAnonSessionId = authenticatedUserId ? undefined : anonSessionId;
        return {
            authenticatedUserId,
            anonSessionId: effectiveAnonSessionId,
            userRole: wsAuthUserRole,
            userId: authenticatedUserId ?? undefined,
        };
    }

    /**
     * 외부 model 식별자 → ExecutionPlan 변환
     *
     * @param model - 모델명
     * @returns 해석 결과 (plan, engineModel)
     */
    static buildPlan(model: string): ExecutionPlanResult {
        const plan = buildExecutionPlan(model || '');
        const engineModel = plan.resolvedEngine || model;
        return { plan, engineModel };
    }

    /**
     * 요청별 격리된 LLMClient를 생성합니다.
     *
     * @param clusterManager - 클러스터 매니저 인스턴스
     * @param engineModel - 엔진 모델 ID
     * @param nodeId - 특정 노드 ID (선택)
     * @returns LLMClient 또는 undefined (사용 가능한 노드 없음)
     */
    static createClient(
        clusterManager: ClusterManager,
        engineModel: string,
        nodeId?: string,
        userId?: string,
    ): LLMClient | undefined {
        if (nodeId && nodeId.length < 10) {
            return clusterManager.createScopedClient(nodeId, engineModel, userId);
        }

        const bestNode = clusterManager.getBestNode(engineModel);
        return bestNode
            ? clusterManager.createScopedClient(bestNode.id, engineModel, userId)
            : undefined;
    }


    /**
     * 전체 채팅 파이프라인을 오케스트레이션합니다.
     *
     * 1. ExecutionPlan 해석
     * 2. LLMClient 생성
     * 3. 세션 확보 (생성 또는 기존 사용)
     * 4. 사용자 메시지 DB 저장
     * 5. ChatService.processMessage() 호출
     * 6. AI 응답 DB 저장
     *
     * @param params - 전체 요청 파라미터
     * @returns 처리 결과 (response, sessionId, model 등)
     * @throws 사용 가능한 노드 없음, 중단 등
     */
    static async processChat(params: ChatRequestParams): Promise<ChatResult> {
        return withLiveChat(params.userContext.authenticatedUserId, params.abortSignal, (abortSignal) => this.runChat({ ...params, abortSignal }));
    }

    private static async runChat(params: ChatRequestParams): Promise<ChatResult> {
        const {
            message: rawMessage,
            model,
            nodeId,
            history: rawHistory,
            images: rawImages,
            sessionId,
            webSearchContext,
            fileContext,
            sourceNumberBase,
            turnSystemPromptPart,
            mediaFiles,
            modes,
            imageMode,
            artifactMode,
            thinkingMode,
            thinkingLevel,
            style,
            userAgentId,
            saveHistory,
            memoryLearning,
            enabledTools,
            tools,
            tool_choice,
            userContext,
            clusterManager,
            abortSignal,
            onToken,
            onAgentSelected,
            onModeProgress,
            onSkillsActivated,
            onSystemEvent,
            userLanguagePreference,
            originalMessage,
        } = params;

        // 자가개선(F2) 귀속 — 어떤 에이전트가 이 응답을 담당했는지는 onAgentSelected 로만 흘러나가고
        // 핸들러가 보관하지 않아 conversation_messages.agent_id 가 전량 NULL 이었다.
        // 콜백을 감싸 값만 붙잡아 두고(전달은 그대로) 저장 시 함께 기록한다.
        let resolvedAgentId: string | undefined;
        const onAgentSelectedCapture: typeof onAgentSelected = (agent) => {
            resolvedAgentId = agent?.type || undefined;
            onAgentSelected?.(agent);
        };

        // 슬래시 스킬 명령 대칭 적용 — WS 경로(ws-chat-handler)는 processChat 호출 전에 적용하지만
        // REST(chat.routes)·OpenAI-compat(Discord 봇) 경로는 누락돼 /스킬명 호출이 무시됐다
        // (외부 분기 대칭 결함, 2026-07-17). 이미 증강된 메시지는 '/'로 시작하지 않아
        // 재적용이 no-op(멱등)이므로 WS 이중 적용 걱정 없이 단일 chokepoint 에서 처리한다.
        const userInvokedIds = [...(params.userInvokedIds ?? [])];
        const message = await applySlashCommand((rawMessage ?? '').trim(), {
            ...(userContext.authenticatedUserId ? { userId: String(userContext.authenticatedUserId) } : {}),
            onSkillApplied: (_name, id) => { if (id) userInvokedIds.push(id); },
        });
        /** 사용자가 실제로 친 문장 — 제목·대화기록 저장용(확장문 아님).
         *  WS 는 확장 전 원문을 originalMessage 로 넘기고, REST 는 여기서 확장하므로 rawMessage 가 원문이다. */
        const userFacingMessage = (originalMessage ?? rawMessage ?? '').trim() || message;

        // 0. 이미지 입력 정규화 — 주소 형태는 서버가 받아 data URL 로(2026-11-08 점검). 세션·저장 전에 실패시킨다.
        const imageOpts = { signal: abortSignal, budget: { remaining: FILE_ATTACH_LIMITS.MAX_IMAGES } };
        const [images, inboundHistory] = await Promise.all([resolveInboundImages(rawImages, imageOpts), resolveHistoryImages(withoutLimitNotices(rawHistory), imageOpts)])
            .catch((e) => { throw e instanceof InboundImageError ? new ChatRequestError(e.message, 400, `inbound_image_${e.code}`) : e; });

        // 1. ExecutionPlan 해석
        const { plan, engineModel } = ChatRequestHandler.buildPlan(model || '');

        // 2. LLM Client 생성 — cluster 노드 우선, 부재 시 LLM_BASE_URL direct fallback.
        //    이전엔 cluster 미등록 시 즉시 503 throw 했는데, ProviderRouter 가 외부 provider
        //    (OpenRouter/Anthropic 등) 로 dispatch 하는 경로까지 막혀 잘못된 차단이었음.
        //    fallback client 는 external provider 경로에선 *호출 안 되고* 생성만 됨 — 라우터가
        //    실제 dispatch 결정.
        // per-user 토큰 쿼터 enforcement 용 userId (비인증 시 undefined → enforcement skip)
        const quotaUserId = userContext.authenticatedUserId ?? undefined;
        const client =
            ChatRequestHandler.createClient(clusterManager, engineModel, nodeId, quotaUserId)
            ?? createDirectClient({ model: engineModel, ...(quotaUserId ? { userId: quotaUserId } : {}) });

        // 3. 세션 확보 (Phase 3.4: branchFromSessionId 명시 시 metadata.parentSessionId 저장)
        const validatedBranchMeta = await validateBranchMeta(params, userContext);
        let currentSessionId: string;
        try {
            currentSessionId = await ensureSession(
                sessionId,
                userContext.authenticatedUserId,
                // 세션 제목·저장은 **사용자 발화**로 — 슬래시 확장문은 모델용 지시다.
                // 종전엔 확장문을 넘겨 히스토리 제목이 '[슬래시 명령: 스킬 "x" 적용]' 으로 남았다
                // (운영 13건, 2026-09-13 라이브 점검). #619·#620 과 같은 뿌리.
                params.toolConversation?.userAt === null ? DEFAULT_SESSION_TITLE : userFacingMessage,
                userContext.anonSessionId,
                userContext.userRole,
                validatedBranchMeta,
            );
        } catch (e) {
            if (e instanceof Error && e.message === 'SESSION_ACCESS_DENIED') {
                throw new ChatRequestError('이 세션에 접근할 권한이 없습니다', 403, 'session_forbidden');
            }
            throw e;
        }

        // 3-1. 다시 연 대화의 이력 이미지 — history 의 저장 이미지 경로를 요청 세션(위에서 접근 검사를 마친 것)의 것만 저장 파일에서 읽어
        //      싣는다(이미지 총량 상한 안에서, 읽지 못하면 빼고 진행). 이 단계를 지나면 history 에 저장 경로가 남지 않는다.
        const history = await attachStoredHistoryImages(inboundHistory, { sessionId: currentSessionId, currentImageCount: images?.length ?? 0, modelId: client.model });

        // 4. 사용자 메시지 저장
        const maskedModel = client.model;
        // 실제로 답한 모델 — provider gate 해석 전이라 일단 로컬 기본값. 아래에서 gate/폴백이
        // 확정하면 갱신된다. 이 값을 응답과 대화기록에 쓴다(요청 모델이 아니라 응답 모델).
        let servedModel = maskedModel;
        // 감사 로그용 사용자 식별자 — 인증된 user id 우선, 익명 세션 id, 최종 'anonymous'
        const auditUserId = userContext.authenticatedUserId || userContext.anonSessionId || 'anonymous';
        // saveHistory 미지정 → true (기본 보존)
        const persistContent = saveHistory !== false;
        // 저장도 사용자 발화 기준 — 확장문(스킬 본문 수천 자)을 저장하면 히스토리에 그대로 보이고
        // 다음 턴 history 로 재전송돼 토큰까지 낭비된다.
        // 붙인 이미지는 로그인 사용자가 소유한 대화에만 파일로 남긴다(225 — 다시 연 대화의 말풍선용, 모델 입력과 무관)
        if (params.toolConversation) {
            await saveToolConversationQuestion({ sessionId: currentSessionId, userId: auditUserId, message: userFacingMessage, model: maskedModel, persistContent, toolConversation: params.toolConversation, images });
        } else {
            await saveUserMessage(currentSessionId, auditUserId, userFacingMessage, maskedModel, persistContent, params.clientRequestId, { images });
        }

        const startTime = Date.now();
        // 사용자 메시지를 저장한 뒤 중단된 턴은 답 행도 남긴다("중단됨") — 답 없는 질문만 남지 않게
        const turn = trackInterruptibleTurn(abortSignal);
        const interruptedBase = { sessionId: currentSessionId, userId: auditUserId, persistContent, startedAt: startTime, clientMessageId: params.clientMessageId };
        // 저장 대기 중 중단됐으면 늦은 세션 알림·모델 실행 없이 기존 ABORTED 경로로 끝낸다.
        if (abortSignal?.aborted) {
            await turn.saveIfInterrupted({ ...interruptedBase, model: servedModel });
            throw new Error('ABORTED');
        }
        params.onSessionReady?.(currentSessionId);

        // ═══════════════════════════════════════════════════════
        // §10 외부 Tool Calling 경로 — tools 가 있거나 도구 결과가 든 대화
        // ChatService를 우회하여 단일 턴 LLM 호출 후 tool_calls 반환
        // ═══════════════════════════════════════════════════════
        if (params.toolConversation || (tools && tools.length > 0)) {
            return handleToolCallingPath({
                message, history, toolConversation: params.toolConversation, images, tools, tool_choice, model, client, userContext,
                sessionId: currentSessionId, auditUserId, persistContent, plan, startTime,
                onToken, abortSignal,
            });
        }

        // ═══════════════════════════════════════════════════════
        // 기존 경로 — ChatService를 통한 전체 파이프라인
        // ═══════════════════════════════════════════════════════

        // 5. ChatService 호출
        const localProvider = new LocalLLMProvider(client);
        const externalKeysRepo = new ExternalKeysRepository(getPool());
        const providerRouter = new ProviderRouter({ localProvider, externalKeysRepo });
        const chatService = new ChatService(client, providerRouter);

        // §9 ExecutionPlan 설정과 사용자 요청을 병합
        // 채팅 모드는 사용자 명시 토글(modes)만 반영한다 — 프로파일 기본값으로 켜지 않는다.
        // Thinking 모드 결정 우선순위:
        //   1. Fast-path 매칭 (명백한 인사·단답형) → 강제 OFF
        //   2. 사용자 명시적 토글(thinkingMode === true) → ON
        //   3. 그 외 → OFF
        const fastPath = detectFastPath(message);
        const mergedThinkingMode = !fastPath.matched && thinkingMode === true;
        const mergedThinkingLevel = mergedThinkingMode ? (thinkingLevel || 'medium') : undefined;
        if (fastPath.matched && thinkingMode === true) {
            log.info(`[RequestHandler] Fast-path 감지(${fastPath.reason}) — 사용자 thinking 토글 무시하고 OFF`);
        }

        // 작업 게이트(A형 예외 — chat/task-gate-session.ts): 답과 나란히 판정한다. 답은 기다리지 않는다.
        const startTaskGate = (delegated: boolean) => startTaskGateSession(buildTaskGateSessionInput({
            message: userFacingMessage, images, mediaFiles, fastPathMatched: fastPath.matched,
            authenticatedUserId: userContext.authenticatedUserId, apiKeyId: params.apiKeyId, imageMode, modes,
            delegated,
            hasTools: !!tools?.length, suggestable: params.taskSuggestionDeliverable === true, signal: abortSignal,
        }));
        const { delegation } = params;
        let taskGate = startTaskGate(delegation !== undefined);

        // 사전 요약 캐시 조회: 이전 턴 종료 후 백그라운드로 미리 요약된 결과가 있으면 사용.
        // hit 조건은 (sessionId, history.length) 정확 일치. mismatch 시 ChatService 가
        // inline summarize 로 자동 fallback 하므로 안전.
        const cachedSummary = historySummaryCache.get(currentSessionId, history?.length ?? 0);
        if (cachedSummary) {
            log.info(`[RequestHandler] 사전 요약 캐시 히트: length=${history?.length ?? 0} → ${cachedSummary.length}개 (inline summarize 우회)`);
        }
        const effectiveHistory = cachedSummary ?? history;

        // 위임 작업 첨부 — WS·OpenAI 호환은 이번 턴 첨부를 만들어 넘긴다. REST(/api/chat·/stream)는 넘기지 않아 이번 턴 이미지가
        // 위임 작업에 가지 않았고, 이전 메시지 이미지 대체(delegate-attachments)가 방금 저장한 이번 턴 이미지를 "이전 메시지" 로 집었다.
        const turnAttachments = params.attachments ?? buildTurnAttachments(undefined, images);

        let limited = false;
        const chatRequest: ChatMessageRequest = {
            message,
            ...(userInvokedIds.length > 0 ? { userInvokedIds } : {}),
            sessionId: currentSessionId,
            history: effectiveHistory,
            images,
            webSearchContext,
            ...(params.injectedSearchResultUrls?.length ? { injectedSearchResultUrls: params.injectedSearchResultUrls } : {}),
            ...(params.preSearch ? { preSearch: params.preSearch } : {}),
            fileContext,
            ...(sourceNumberBase ? { sourceNumberBase } : {}),
            ...(turnSystemPromptPart ? { turnSystemPromptPart } : {}),
            ...(mediaFiles && mediaFiles.length > 0 ? { mediaFiles } : {}),
            ...(turnAttachments ? { attachments: turnAttachments } : {}),
            // 채팅 요청 id(140) — 위임 도구의 중복 판정 범위(같은 요청의 재전송만 같은 작업, 하네스 C1)
            ...(params.clientRequestId ? { clientRequestId: params.clientRequestId } : {}),
            ...(params.clientMessageId ? { answerMessageId: params.clientMessageId } : {}),
            modes,
            imageMode,
            artifactMode,
            thinkingMode: mergedThinkingMode,
            thinkingLevel: mergedThinkingLevel,
            style,
            userAgentId,
            memoryLearning,
            userId: userContext.userId,
            apiKeyId: params.apiKeyId,
            userRole: userContext.userRole,
            enabledTools,
            contextRefs: params.contextRefs,
            ...(params.approvalCards ? { approvalCards: true } : {}),
            ...(params.taskCards ? { taskCards: true } : {}),
            ...(params.taskApprovalPolicy ? { taskApprovalPolicy: params.taskApprovalPolicy } : {}),
            // 맡기지 못해 일반 경로로 답하게 되면 그때부터는 보통 턴이다 — 작업 게이트도 그때 판정한다
            ...(delegation ? { delegation: { ...delegation, prepare: () => { taskGate = startTaskGate(false); return delegation.prepare(); } } } : {}),
            abortSignal,
            ...(params.limitNotice === false ? { limitNotice: false as const } : {}),
            onAnswerLimited: () => { limited = true; },
            userLanguagePreference,
            // 언어 감지용 원문 — WS 는 확장 전 원문을 넘기고, REST 는 여기서 확장하므로 입력이 곧 원문
            originalMessage: originalMessage ?? rawMessage,
            userLocation: params.userLocation,
            format: params.format,
            onServedModel: (fullId) => { servedModel = fullId; params.onServedModel?.(fullId); },
            ...(params.startUserServers ? { startUserServers: params.startUserServers } : {}),
        };

        // 생각 요약 세션 (클로드 웹식 헤드라인): 중간(진행형)·최종(과거형) 요약을
        // onThinkingSummary 로 발행하고, 누적 원문은 저장 시 thinking 컬럼에 영속화.
        // 헤드라인 언어는 파이프라인(message-pipeline Step 1)과 같은 판정으로 정한다 — 결정 로그는 파이프라인이 남기므로 끈다.
        const summaryLanguage = resolveLanguagePolicy(
            languageDetectionInput(originalMessage ?? rawMessage ?? message ?? '', message || '', effectiveHistory),
            userLanguagePreference,
            { log: false },
        )?.resolvedLanguage;
        const summarySession = createThinkingSummarySession(
            message,
            userContext.authenticatedUserId ?? undefined,
            (summary) => params.onThinkingSummary?.(summary),
            summaryLanguage,
        );
        let sawFirstToken = false;
        const onTokenWithSummary = (token: string) => {
            if (!sawFirstToken) {
                sawFirstToken = true;
                void summarySession.startFinal(); // 첫 응답 토큰 = 생각 종료 → 최종 요약 시작
            }
            onToken(token); // 중단된 뒤의 조각은 여기서 던진다 — 화면에 나간 글만 센다
            turn.onToken(token);
        };
        const onThinkingWithSummary = (thinking: string) => {
            summarySession.onThinking(thinking);
            params.onThinking?.(thinking);
        };

        const response = await chatService.processMessage(
            chatRequest,
            onTokenWithSummary,
            onAgentSelectedCapture,
            onModeProgress,
            plan,
            onSkillsActivated,
            onThinkingWithSummary,
            onSystemEvent,
            params.onMcpToolResult,
            params.onMcpToolStart,
            params.onChatApprovalPending,
            params.onChatApprovalDecided,
        ).catch(async (e: unknown) => {
            await turn.saveIfInterrupted({ ...interruptedBase, model: servedModel, thinking: summarySession.getThinking(), agentId: resolvedAgentId, error: e });
            throw e;
        });

        const endTime = Date.now();
        const responseTime = endTime - startTime;

        // 6·6.5 Artifacts 후처리·유령 placeholder 가드 — request-artifacts.ts
        // 문서형 아티팩트의 인용은 이 턴의 출처(clientMessageId 로 모은 것)로 저장 전에 링크로 푼다 — 목록 라벨은 답변 언어
        const { cleanedResponse, extractedArtifacts } = await persistResponseArtifacts(response, currentSessionId, userContext, {
            clientMessageId: params.clientMessageId,
            language: summaryLanguage,
        });

        // 7. AI 응답 저장 — placeholder 적용된 cleanedResponse 사용
        void summarySession.startFinal(); // 안전망: 응답 토큰 없이 종료된 경우에도 최종 요약
        const savedMessageId = await saveAssistantMessage(
            currentSessionId,
            auditUserId,
            cleanedResponse,
            servedModel,
            responseTime,
            persistContent,
            summarySession.getThinking() || undefined,
            { agentId: resolvedAgentId, clientMessageId: params.clientMessageId },
        );
        // 요약 헤드라인은 비동기 도착 — 저장된 메시지에 fire-and-forget UPDATE (재열람 표시용)
        if (savedMessageId) {
            void summarySession.startFinal().then((summary) => {
                if (!summary) return;
                return getConversationDB().updateMessageReasoningSummary(savedMessageId, summary);
            }).catch((e) => log.warn(`reasoning_summary 영속화 실패 (무시): ${e instanceof Error ? e.message : e}`));
        }
        const taskSuggestion = taskGate.finish({ sessionId: currentSessionId, messageId: savedMessageId });

        // 8. 다음 턴을 위한 사전 요약 (백그라운드, fire-and-forget) — history-presummary.ts
        scheduleHistoryPresummary(history, message, cleanedResponse, maskedModel, currentSessionId, images);

        // routingMeta.agentBypass 는 ChatService.handleChat 의 agentBypassed 조건과
        // 동기화되어야 함 — drift 시 ChatMetrics 의 agent_bypass= 가 거짓 N 으로 표시됨.
        // SSoT 는 ChatService 측이지만, 호출 시점에 ChatService 가 결과를 노출하지 않아
        // 동일 식을 여기서 재계산. 조건 변경 시 양쪽 동시 수정 필수.
        const userAgentBypass = !!(userAgentId && userContext.userId && userContext.userId !== 'guest');
        return {
            response: cleanedResponse,
            artifacts: extractedArtifacts.length > 0 ? extractedArtifacts : undefined,
            ...(chatService.getDelegatedTasks().length > 0 ? { agentTasks: chatService.getDelegatedTasks() } : {}),
            sessionId: currentSessionId,
            model: servedModel,
            executionPlan: plan,
            responseTime,
            finish_reason: limited ? 'length' : 'stop',
            routingMeta: {
                fastPath: fastPath.matched,
                agentBypass: !!(params.apiKeyId || fastPath.matched || userAgentBypass),
                summaryCacheHit: cachedSummary !== null,
            },
            ...(taskSuggestion ? { taskSuggestion } : {}),
        };
    }

}

/** 요청을 거절한 종류 — WS 는 이 값으로 안내를 오류 안내 언어로 고른다(REST 는 message 그대로) */
export type ChatRequestErrorCode = 'session_forbidden' | `inbound_image_${InboundImageErrorCode}`;

/**
 * 채팅 요청 처리 에러
 * HTTP 상태 코드를 포함하여 핸들러에서 적절한 응답 생성을 지원합니다.
 */
export class ChatRequestError extends Error {
    /** HTTP 상태 코드 */
    public readonly statusCode: number;
    /** 거절 종류(있으면) — 언어별 안내를 고르는 열쇠 */
    public readonly code?: ChatRequestErrorCode;

    constructor(message: string, statusCode: number, code?: ChatRequestErrorCode) {
        super(message);
        this.name = 'ChatRequestError';
        this.statusCode = statusCode;
        this.code = code;
    }
}
