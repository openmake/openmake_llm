/**
 * ============================================================
 * 채팅 요청 영속화 (세션/메시지 DB 저장)
 * ============================================================
 * request-handler.ts 에서 분리 (파일 크기 가드 — DB 영속화 책임 분리).
 * 세션 확보 + 사용자/AI 메시지 저장 + audit log 기록을 담당하는 순수 함수 모음.
 * leaf 데이터 계층(conversation-db, conversation-audit)만 import → 순환 없음.
 *
 * 저장 정책 (B+): audit log 는 항상 INSERT(운영 메트릭), 본문 INSERT 는
 * saveHistory !== false 일 때만 (사용자 통제).
 *
 * @module chat/request-persistence
 */

import { takeMessageSources } from './message-sources';
import { takeMessageSearchCount } from './message-search-count';
import { logGroundingShadow } from '../services/decision/grounding-gate';
import { getConversationDB } from '../data/conversation-db';
import { takeMessageKey } from '../data/conversation-messages';
import { issuedCallsKey, type ToolConversation } from './tool-conversation';
import type { OpenAIToolCall } from './request-handler-types';
import { adoptFirstMessageTitle, DEFAULT_SESSION_TITLE } from '../data/conversation-sessions';
import { SESSION_TITLE_FROM_MESSAGE_CHARS } from '../config/service-limits';
import { recordAuditLog } from '../data/conversation-audit';
import { persistUserMessageImages } from '../data/message-images';
import { createLogger } from '../utils/logger';

const log = createLogger('ChatRequestPersistence');

/**
 * 세션이 없으면 새로 생성합니다.
 *
 * @param sessionId - 기존 세션 ID (없으면 생성)
 * @param authenticatedUserId - 인증된 사용자 ID (FK 호환)
 * @param message - 세션 제목용 메시지 (앞 30자)
 * @param anonSessionId - 비로그인 브라우저 소유자 ID
 * @returns 유효한 세션 ID
 */
export async function ensureSession(
    sessionId: string | undefined,
    authenticatedUserId: string | null,
    message: string,
    anonSessionId?: string,
    userRole: 'admin' | 'user' | 'guest' = 'guest',
    // 2026-05-26 Phase 3.4 fork: 메시지 편집 분기 시 부모 세션 추적 (metadata 에 저장).
    branchMeta?: { parentSessionId?: string; parentMessageId?: string },
): Promise<string> {
    const conversationDb = getConversationDB();

    if (sessionId) {
        const session = await conversationDb.getSession(sessionId);
        if (userRole !== 'admin') {
            const ownsAuthenticatedSession = !!authenticatedUserId && session?.userId === authenticatedUserId;
            const ownsAnonymousSession = !authenticatedUserId && !!anonSessionId && session?.anonSessionId === anonSessionId;
            if (!session || (!ownsAuthenticatedSession && !ownsAnonymousSession)) {
                throw new Error('SESSION_ACCESS_DENIED');
            }
        } else if (!session) {
            return sessionId;
        }
        // 미리 만든 빈 세션이면 첫 메시지로 제목을 붙인다(새로 만드는 경로와 같은 규칙)
        if (session?.title === DEFAULT_SESSION_TITLE) {
            await adoptFirstMessageTitle(sessionId, message.substring(0, SESSION_TITLE_FROM_MESSAGE_CHARS))
                .catch((e) => log.warn(`첫 메시지 제목 반영 실패(무시): ${e instanceof Error ? e.message : String(e)}`));
        }
        return sessionId;
    }

    const metadata: Record<string, unknown> | undefined = branchMeta && branchMeta.parentSessionId
        ? {
            parentSessionId: branchMeta.parentSessionId,
            ...(branchMeta.parentMessageId ? { parentMessageId: branchMeta.parentMessageId } : {}),
            forkedAt: new Date().toISOString(),
        }
        : undefined;

    const session = await conversationDb.createSession(
        authenticatedUserId || undefined,
        message.substring(0, SESSION_TITLE_FROM_MESSAGE_CHARS),
        metadata,
        anonSessionId,
    );

    log.info(
        `새 세션 생성: ${session.id}, userId: ${authenticatedUserId || 'null'}, anonSessionId: ${anonSessionId || 'none'}` +
        (branchMeta?.parentSessionId ? ` ← branch from ${branchMeta.parentSessionId}` : '')
    );
    return session.id;
}

/**
 * 사용자 메시지를 DB에 저장합니다.
 *
 * @param sessionId - 세션 ID
 * @param userId - 감사 로그용 사용자 ID
 * @param message - 메시지 본문
 * @param model - 표시용 모델명
 * @param saveHistory - 본문 저장 여부 (기본 true)
 */
/**
 * 메시지 토큰 수 근사 추정.
 *
 * 정확한 LLM usage 는 ChatService.processMessage 반환값에 실려있지 않아(반환 타입
 * 변경 시 광범위 회귀 위험), conversation_messages.tokens(오직 일별/애널리틱스
 * breakdown 쿼리만 소비 — 쿼터/총량은 usage-tracker 별도 소스)를 추정치로 채운다.
 * 한글/CJK ~1.1 char/token, 영문/기타 ~4 char/token 블렌드 근사.
 */
function estimateTokens(text: string): number {
    if (!text) return 0;
    const cjk = (text.match(/[ㄱ-힝一-鿿぀-ヿ]/g) || []).length;
    const rest = text.length - cjk;
    return Math.max(1, Math.round(cjk / 1.1 + rest / 4));
}

export async function saveUserMessage(
    sessionId: string,
    userId: string,
    message: string,
    model?: string,
    saveHistory: boolean = true,
    clientRequestId?: string,
    /**
     * 붙인 이미지(225) — 로그인 사용자가 소유한 세션이면 파일로 저장해 다시 연 대화에 보인다(익명 세션은 저장하지 않는다).
     * 저장 실패는 채팅을 막지 않는다(로그). 모델 입력에는 영향이 없다.
     */
    attachments?: { images?: readonly string[] },
): Promise<void> {
    // 1. 감사 로그 — 항상 (실패해도 채팅 흐름 유지)
    await recordAuditLog({
        sessionId,
        userId,
        messageRole: 'user',
        model,
        contentSkipped: !saveHistory,
        contentLength: message.length,
    });

    // 2. 본문 저장 — saveHistory=true 일 때만
    if (saveHistory) {
        const conversationDb = getConversationDB();
        const saved = await conversationDb.addMessage(sessionId, 'user', message, { model, tokensUsed: estimateTokens(message), ...(clientRequestId ? { clientMessageId: clientRequestId } : {}) });
        // 3. 붙인 이미지 — 새로 넣은 행에만(멱등 재전송으로 기존 행을 돌려받았으면 이미 처리됐다)
        if (saved && !saved.deduplicated && attachments?.images?.length) {
            await persistUserMessageImages({ sessionId, messageId: saved.id, images: attachments.images })
                .catch((e) => log.warn(`첨부 이미지 저장 실패(대화는 계속, 다시 연 대화에 이미지 없음): ${e instanceof Error ? e.message : String(e)}`));
        }
    }
}

/** 이 세션에서 서버가 내준 도구 호출의 열쇠를 쓴다. 한 번 쓰면 없어진다. 확인하지 못하면 없는 것으로 본다 */
async function takeIssuedCalls(sessionId: string, key: string): Promise<boolean> {
    return takeMessageKey(sessionId, 'assistant', key).catch((e) => {
        log.warn(`내준 도구 호출의 확인 실패: ${e instanceof Error ? e.message : String(e)}`);
        return false;
    });
}

/**
 * 도구 대화의 질문 저장.
 *
 * 저장과 감사 기록을 건너뛰는 것은 이 질문에 답하며 서버가 내준 도구 호출의 결과를 가져온 요청뿐이다(내준 호출 하나에 한 번).
 * 나머지는 모두 새 질문이다 — 요청마다 본문 한 줄과 감사 기록 한 줄이 짝으로 남는다. 사용자 글이 없는 대화는 감사 기록만 남긴다.
 */
export async function saveToolConversationQuestion(q: {
    sessionId: string; userId: string; message: string; model?: string; persistContent: boolean;
    toolConversation: Pick<ToolConversation, 'questionKey' | 'answeredCallsKey'>; images?: readonly string[];
}): Promise<void> {
    const { questionKey, answeredCallsKey } = q.toolConversation;
    if (questionKey === null) return saveUserMessage(q.sessionId, q.userId, '', q.model, false);
    if (q.persistContent && answeredCallsKey && await takeIssuedCalls(q.sessionId, answeredCallsKey)) return;
    await saveUserMessage(q.sessionId, q.userId, q.message, q.model, q.persistContent, undefined, { images: q.images });
}

/** 도구 대화의 답 저장. 도구를 불렀으면 그 호출의 열쇠를 행에 적어, 결과를 가져온 요청을 알아본다 */
export async function saveToolConversationAnswer(a: {
    sessionId: string; userId: string; response: string; model?: string; responseTime: number; persistContent: boolean;
    questionKey: string | null; calls?: ReadonlyArray<OpenAIToolCall>;
}): Promise<void> {
    const key = a.persistContent && a.questionKey !== null && a.calls?.length ? issuedCallsKey(a.questionKey, a.calls) : undefined;
    // id 를 차례마다 처음부터 매기는 상류는 같은 열쇠를 다시 낸다. 쓰지 않은 옛것에서 열쇠를 떼는 것과 저장이 한 묶음이라 이 답도 늘 새 행이 된다
    await saveAssistantMessage(a.sessionId, a.userId, a.response, a.model, a.responseTime, a.persistContent, undefined, key ? { clientMessageId: key, replacesMessageKey: true } : undefined);
}

/**
 * AI 응답을 DB에 저장합니다.
 *
 * @param sessionId - 세션 ID
 * @param userId - 감사 로그용 사용자 ID
 * @param response - 응답 본문
 * @param model - 표시용 모델명
 * @param responseTime - 응답 소요 시간 (ms)
 * @param saveHistory - 본문 저장 여부 (기본 true)
 */
export async function saveAssistantMessage(
    sessionId: string,
    userId: string,
    response: string,
    model?: string,
    responseTime?: number,
    saveHistory: boolean = true,
    /** 생각(추론) 원문 — 재열람 타임라인용. 요약 헤드라인은 비동기 도착이라 별도 UPDATE. */
    thinking?: string,
    /**
     * 자가개선(F2) 귀속용 메타.
     * - agentId: 이 응답을 담당한 에이전트 (없으면 미기록)
     * - clientMessageId: 클라이언트에 발급한 message id — 피드백 신호를 이 행에 되짚는 조인 키
     * - replacesMessageKey: 같은 clientMessageId 의 앞 행이 있으면 그 행에서 떼고 이 행을 새로 남긴다(기본은 앞 행을 두고 저장하지 않는다)
     * - interruptedAt: 중단된 답이면 중단된 때(chat/interrupted-answer) — "중단됨" 상태로 저장한다
     */
    attribution?: { agentId?: string; clientMessageId?: string; interruptedAt?: Date; replacesMessageKey?: boolean },
): Promise<string | null> {
    // 1. 감사 로그 — 항상
    await recordAuditLog({
        sessionId,
        userId,
        messageRole: 'assistant',
        model,
        responseTimeMs: responseTime,
        contentSkipped: !saveHistory,
        contentLength: response.length,
    });

    // 2. 본문 저장 — saveHistory=true 일 때만. 저장된 메시지 id 반환 (요약 헤드라인 후속 UPDATE 용)
    if (saveHistory) {
        const conversationDb = getConversationDB();
        // 스트리밍 중 search_sources 로 보낸 출처(F19.4) — 같은 messageId 로 모아 둔 것을 1회 꺼낸다
        const sources = takeMessageSources(attribution?.clientMessageId);
        // 스트리밍 중 search_count 로 보낸 검색 횟수(D12) — 같은 값을 남겨 다시 연 답의 알약이 생성 중과 같다
        const searchCount = takeMessageSearchCount(attribution?.clientMessageId);
        const saved = await conversationDb.addMessage(sessionId, 'assistant', response, {
            model,
            responseTime,
            tokensUsed: estimateTokens(response),
            ...(thinking ? { thinking } : {}),
            ...(attribution?.agentId ? { agentId: attribution.agentId } : {}),
            ...(attribution?.clientMessageId ? { clientMessageId: attribution.clientMessageId } : {}),
            ...(attribution?.replacesMessageKey ? { replacesMessageKey: true } : {}),
            ...(sources ? { sources } : {}),
            ...(searchCount ? { searchCount } : {}),
            ...(attribution?.interruptedAt ? { interruptedAt: attribution.interruptedAt } : {}),
        });
        // 근거 게이트(기록 전용, C형 — services/decision/grounding-gate.ts): 출처가 있는 끝난 답만, 저장 뒤에, 기다리지 않고 판정한다
        if (sources?.length && saved?.id && !attribution?.interruptedAt) void logGroundingShadow({ userId, sessionId, messageId: saved.id, sources, answer: response });
        return saved?.id ?? null;
    }
    return null;
}
