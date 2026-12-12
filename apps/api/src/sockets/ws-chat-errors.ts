/**
 * WebSocket 채팅 에러 응답 발행 — ws-chat-handler.ts 의 catch 블록에서 분리 (max-lines 가드).
 * 에러 종류별 사용자 메시지 분류 + 일반 오류의 디버그 자동 보존(B4).
 * @module sockets/ws-chat-errors
 */
import { ChatRequestError, type ChatRequestErrorCode } from '../chat/request-handler';
import { enqueueDebugCapture, DEBUG_QUEUE_TTL_MS } from '../data/conversation-debug-queue';
import { QuotaExceededError } from '../errors/quota-exceeded.error';
import { QuotaUnavailableError } from '../errors/quota-unavailable.error';
import { ProviderError } from '../providers/provider-errors';
import { stripArtifactMarkup } from '../llm/artifact-parser';
import { createLogger } from '../utils/logger';
import { WS_ERROR_MESSAGES, providerErrorMessage, quotaExceededMessage, getLocalizedTemplate, requestErrorMessage, type WsRequestErrorKey } from './ws-chat-locales';
import type { WsChatOut } from './ws-chat-artifacts';

/**
 * 오류로 끊긴 답을 히스토리에 남길 본문 — 남길 글이 없으면 null(저장하지 않는다).
 *
 * 받은 토큰 원문에는 `<artifact …>` 마크업이 섞여 있다. 그대로 저장하면 새로 고친 화면 · 다음 턴 이력에 태그 원문이 남는다.
 * 그래서 화면에 나간 글(stripArtifactMarkup — 스트리밍 파서와 같은 문법)만 남긴다. 끊긴 아티팩트 본문은 저장하지 않는다
 * (웹 · iOS 가 "저장 안 됨 · 받은 데까지만" 으로 보여 준 것과 같은 뜻). 아티팩트만 받다 끊겨 남는 글이 없으면,
 * 첫 토큰 전 오류와 같이 아무것도 저장하지 않는다 — 위에 아무 글 없는 "위 내용은 부분 응답" 안내만 남기지 않는다.
 */
export function partialAnswerToSave(partialAssistantResponse: string, partialNotice: string): string | null {
    const { content, artifactIds } = stripArtifactMarkup(partialAssistantResponse);
    // 아티팩트를 걷어 낸 자리의 빈 줄만 정리한다 — 아티팩트 없는 답은 받은 글 그대로
    const visible = artifactIds.length > 0 ? content.trimEnd() : content;
    if (!visible.trim()) return null;
    return `${visible}\n\n> ⚠️ ${partialNotice}`;
}

/** 요청 거절 종류 → 오류 안내 문구 — 종류가 없는 ChatRequestError 는 원문(message)을 그대로 보낸다 */
const CHAT_REQUEST_ERROR_NOTICES: Record<ChatRequestErrorCode, WsRequestErrorKey> = {
    session_forbidden: 'sessionForbidden',
    inbound_image_too_many: 'imageUrlTooMany',
    inbound_image_fetch_failed: 'imageUrlFetchFailed',
    inbound_image_unsupported_scheme: 'imageUrlUnsupported',
};

export function sendChatError(error: unknown, ctx: {
    out: WsChatOut;
    log: ReturnType<typeof createLogger>;
    userLang: string;
    validSessionId: string | undefined;
    message: string;
    authenticatedUserId: string | null;
    selectedModel: string | undefined;
    tokenCount: number;
    partialAssistantResponse: string;
}): void {
    const { out, log, userLang, validSessionId, message, selectedModel, tokenCount, partialAssistantResponse } = ctx;
    /** WebSocket 에러 응답 페이로드 */
    interface ChatWSErrorPayload {
        type: 'error';
        message: string;
        errorType?: string;
        retryAfter?: number;
        resetTime?: string;
        totalKeys?: number;
        keysInCooldown?: number;
    }

    const safeSend = (data: ChatWSErrorPayload) => out({ ...data });

    if (error instanceof ChatRequestError) {
        log.warn('[Chat] 요청 처리 에러:', error.message);
        const notice = error.code ? CHAT_REQUEST_ERROR_NOTICES[error.code] : undefined;
        safeSend({ type: 'error', message: notice ? requestErrorMessage(userLang, notice) : error.message });
    } else if (error instanceof QuotaExceededError) {
        log.warn('[Chat] API 할당량 초과:', error.message);
        safeSend({
            type: 'error',
            message: `⚠️ ${quotaExceededMessage(userLang, error)}`,
            errorType: 'quota_exceeded',
            retryAfter: error.retryAfterSeconds,
            ...(error.approvalRequestId ? { approvalRequestId: error.approvalRequestId } : {}),
        });
    } else if (error instanceof QuotaUnavailableError) {
        // 안내는 사용자 언어의 공개 문구(설정 이름 없음) — 설정 이름이 든 원문은 로그에만
        log.error('[Chat] 쿼터 저장소 장애 (fail-closed):', error.internalMessage);
        safeSend({
            type: 'error',
            message: `⚠️ ${getLocalizedTemplate(WS_ERROR_MESSAGES, userLang).quotaUnavailable}`,
            errorType: 'quota_unavailable',
            retryAfter: error.retryAfterSeconds,
        });
    } else if (error instanceof ProviderError) {
        // 외부 provider(Anthropic/OpenRouter) 에러 — 코드별 사용자 친화 메시지로 분류
        // raw upstream 메시지(error.message)는 stack/credential 누출 위험으로 노출하지 않음
        const causeDetail = error.cause instanceof Error
            ? `${error.cause.message}${(error.cause as { status?: number }).status ? ` [status=${(error.cause as { status?: number }).status}]` : ''}`
            : (error.cause ? JSON.stringify(error.cause).slice(0, 300) : '');
        log.warn(`[Chat] 외부 provider 에러 (${error.code}): ${error.message} | cause: ${causeDetail}`);
        safeSend({
            type: 'error',
            message: providerErrorMessage(userLang, error.code, (error as { status?: number }).status),
            errorType: error.code.toLowerCase(),
        });
    } else {
        log.error('[Chat] 처리 중 오류:', error);
        // 🔒 Phase 2: 내부 에러 상세 누출 방지 — 제네릭 메시지만 전송
        safeSend({ type: 'error', message: getLocalizedTemplate(WS_ERROR_MESSAGES, userLang).genericError });

        // B+ Phase B4: 디버그 자동 보존 — 사용자 saveHistory=false 여도
        // 에러 재현을 위해 본문을 24h 임시 보관 (TTL 후 자동 삭제)
        if (validSessionId && message) {
            const auditUserId = ctx.authenticatedUserId || 'anonymous';
            const errorCode = error instanceof Error ? error.name : 'UnknownError';
            enqueueDebugCapture({
                sessionId: validSessionId,
                userId: auditUserId,
                reason: 'auto-error',
                userMessage: message,
                assistantMessage: partialAssistantResponse,
                errorCode,
                routingMetadata: {
                    model: selectedModel,
                    tokenCountAtError: tokenCount,
                    partialResponseLength: partialAssistantResponse.length,
                },
            }).then((capture) => {
                if (capture) {
                    // 사용자에게 보존 사실 + 만료 시각 알림 (선택적 신뢰 회복)
                    const expiresInMs = DEBUG_QUEUE_TTL_MS['auto-error'];
                    out({
                        type: 'debug_retained',
                        captureId: capture.id,
                        expiresAt: capture.expiresAt.toISOString(),
                        ttlHours: Math.round(expiresInMs / 3600000),
                    });
                }
            }).catch(() => {/* 디버그 큐 실패는 사용자 흐름 안 막음 */});
        }
    }
}
