/**
 * ============================================================
 * Conversation Types - 대화 관련 타입 정의
 * ============================================================
 *
 * ConversationDB에서 사용하는 인터페이스, 내부 Row 타입, 헬퍼 함수를 정의합니다.
 *
 * @module data/conversation-types
 */

import { messageImageUrls } from './message-image-refs';

/**
 * 대화 세션 인터페이스 (프론트엔드 호환 camelCase)
 * @interface ConversationSession
 */
export interface ConversationSession {
    /** 세션 고유 식별자 (UUID) */
    id: string;
    /** 소유 사용자 ID (로그인 사용자) */
    userId?: string;
    /** 비로그인 브라우저 소유자 식별자 (여러 세션이 공유 가능) */
    anonSessionId?: string;
    /** 대화 제목 */
    title: string;
    /** 낙관적 잠금 버전(140) — getSession 만 채운다 */
    version?: number;
    /** 세션 생성 일시 (ISO 8601) */
    created_at: string;
    /** 마지막 업데이트 일시 (ISO 8601) */
    updated_at: string;
    /** 세션 메타데이터 (JSONB) */
    metadata?: Record<string, unknown> | null;
    /** 폴더(157) — 없으면 미분류 */
    folderId?: string | null;
    /** 태그(157) */
    tags?: string[];
    /** 고정 시각(227) — null 이면 고정 안 함. 열이 없는 DB(적용 전)면 필드 없음 */
    pinnedAt?: string | null;
    /** 세션에 속한 메시지 목록 */
    messages: ConversationMessage[];
}

/**
 * 대화 메시지 인터페이스 (프론트엔드 호환 camelCase)
 * @interface ConversationMessage
 */
export interface ConversationMessage {
    /** 멱등 충돌로 기존 행을 돌려준 경우(140) */
    deduplicated?: boolean;
    /** 메시지 고유 식별자 */
    id: string;
    /** 소속 세션 ID */
    sessionId: string;
    /** 메시지 발화자 역할 */
    role: 'user' | 'assistant' | 'system';
    /** 메시지 본문 */
    content: string;
    /** 메시지 생성 일시 (ISO 8601) */
    timestamp: string;
    /** 응답 생성에 사용된 모델명 */
    model?: string;
    /** AI의 사고 과정 */
    thinking?: string;
    /** 생각 요약 헤드라인 — summary role 모델 생성 (재열람 타임라인용) */
    reasoningSummary?: string;
    /** 웹검색 출처(F19.4, 156) — 본문 [N] 인용 미리보기 */
    sources?: import('../tools/web-search/types').SearchSourceRef[];
    /** 사용자 메시지에 붙인 이미지(225) — 같은 출처 경로(소유자·관리자만 받는다, routes/chat-message-images). 없으면 필드 없음 */
    images?: string[];
    /** assistant 답변의 생성 소요 시간(ms, 저장된 response_time_ms) — 다시 연 대화의 "모델 · 9.2초". 저장값이 없거나 0 이면 필드 없음 */
    responseTimeMs?: number;
    /**
     * assistant 답의 스트림 messageId(WS done 이벤트와 같은 값, 저장 열 client_message_id) — 피드백(👍/👎) 키.
     * 키 없이 저장된 답(REST · OpenAI 호환 경로 · 분기로 복사한 답 등)과 user 행에는 없다
     */
    clientMessageId?: string;
    /** 요청한 사용자가 이 답에 남긴 마지막 👍/👎(시안 D10) — 이력 조회에만, 로그인 사용자 · 키가 있는 답만 */
    feedback?: 'thumbs_up' | 'thumbs_down';
    /** 이 답이 한 웹 검색 횟수(시안 D12, 228) — 생성 중 search_count 와 같은 값. 검색이 없었거나 이 기능 이전의 답은 필드 없음 */
    searchCount?: number;
    /** 끝까지 받지 못하고 중단된 답(241) — 본문은 그때까지 받은 글(없으면 빈 글). 끝난 답에는 필드 없음 */
    interrupted?: true;
}

/**
 * 메시지 저장 시 추가 옵션
 * @interface MessageOptions
 */
export interface MessageOptions {
    /** 사용된 모델명 */
    model?: string;
    /** AI 사고 과정 텍스트 */
    thinking?: string;
    /** 생각 요약 헤드라인 — summary role 모델 생성 (재열람 타임라인용) */
    reasoningSummary?: string;
    /** 사용된 토큰 수 */
    tokensUsed?: number;
    /** 응답 생성 시간 (밀리초) */
    responseTime?: number;
    /** 이 응답을 담당한 에이전트 id (AGENTS 맵 키). 자가개선 루프의 피드백 귀속에 쓰인다. */
    agentId?: string;
    /** WS/REST 가 클라이언트에 발급한 message id — 피드백 신호를 이 행에 되짚기 위한 조인 키. */
    clientMessageId?: string;
    /** 같은 clientMessageId 를 가진 앞 행에서 열쇠를 떼고 이 행을 새로 남긴다. 없으면 앞 행을 두고 저장하지 않는다(멱등) */
    replacesMessageKey?: boolean;
    /** 웹검색 출처(F19.4, 156) */
    sources?: import('../tools/web-search/types').SearchSourceRef[];
    /** 이 답이 한 웹 검색 횟수(D12, 228) — 없거나 0 이면 NULL 로 저장 */
    searchCount?: number;
    /** 중단된 답(241)이면 중단된 때 — 이 시각으로 저장해 뒤이은 요청의 사용자 메시지보다 앞에 놓는다 */
    interruptedAt?: Date;
}

// Internal row types for PostgreSQL mapping
export interface SessionRow {
    id: string;
    user_id: string | null;
    anon_session_id: string | null;
    title: string;
    created_at: string;
    updated_at: string;
    metadata: Record<string, unknown> | null;
    /** 157 — 적용 전 DB 에는 없다 */
    folder_id?: string | null;
    tags?: string[] | null;
    /** 227 — 적용 전 DB 에는 없다 */
    pinned_at?: string | Date | null;
}

/**
 * 세션 메타 (메시지 미포함) — 소유권 검증 / metadata 응답 전용.
 * DB 의 NULL 을 undefined 로 바꾸지 않는다: 소유자 비교(`user_id === userId`) 의
 * 기존 의미를 그대로 유지하기 위함.
 */
export interface SessionMeta {
    /** 낙관적 잠금 버전(140) */
    version?: number;
    userId: string | null;
    anonSessionId: string | null;
    title: string | null;
    metadata: Record<string, unknown> | null;
}

export interface MessageRow {
    id: number;
    session_id: string;
    role: string;
    content: string;
    model: string | null;
    agent_id: string | null;
    thinking: string | null;
    reasoning_summary: string | null;
    tokens: number | null;
    response_time_ms: number | null;
    created_at: string;
    /** 156 — 적용 전 DB 에는 없다 */
    sources?: unknown;
    /** 225 — 첨부 이미지 메타(data/message-image-refs). 적용 전 DB 에는 없다 */
    images?: unknown;
    /** 099 — assistant 행은 WS messageId, user 행은 clientRequestId */
    client_message_id?: string | null;
    /** 228 — 적용 전 DB 에는 없다 */
    search_count?: number | null;
    /** 241 — 적용 전 DB 에는 없다 */
    interrupted?: boolean | null;
}

/**
 * PostgreSQL MessageRow -> ConversationMessage 변환
 */
export function rowToMessage(row: MessageRow): ConversationMessage {
    return {
        id: String(row.id),
        sessionId: row.session_id,
        role: row.role as 'user' | 'assistant' | 'system',
        content: row.content,
        timestamp: row.created_at,
        model: row.model || undefined,
        thinking: row.thinking || undefined,
        reasoningSummary: row.reasoning_summary || undefined,
        ...(Array.isArray(row.sources) && row.sources.length > 0 ? { sources: row.sources as import('../tools/web-search/types').SearchSourceRef[] } : {}),
        ...imagesField(row),
        ...responseTimeField(row),
        // 피드백 키는 답에만 — user 행의 값은 요청 멱등 키(clientRequestId)라 내보내지 않는다
        ...(row.role === 'assistant' && row.client_message_id ? { clientMessageId: row.client_message_id } : {}),
        ...(row.role === 'assistant' && typeof row.search_count === 'number' && row.search_count > 0 ? { searchCount: row.search_count } : {}),
        ...(row.role === 'assistant' && row.interrupted === true ? { interrupted: true as const } : {}),
    };
}

/** 저장된 답변 소요 시간 — 양의 정수일 때만 싣는다(저장 경로가 0·없음을 NULL 로 넣는다: conversation-messages addMessage) */
function responseTimeField(row: MessageRow): { responseTimeMs?: number } {
    const ms = row.response_time_ms == null ? NaN : Number(row.response_time_ms);
    return Number.isInteger(ms) && ms > 0 ? { responseTimeMs: ms } : {};
}

/** 저장된 첨부 이미지 → 같은 출처 경로(225). 없으면 필드를 싣지 않는다 */
function imagesField(row: MessageRow): { images?: string[] } {
    const images = row.images == null ? undefined : messageImageUrls(row.session_id, row.id, row.images);
    return images ? { images } : {};
}

/**
 * PostgreSQL SessionRow -> ConversationSession 변환
 */
export function rowToSession(row: SessionRow, messages: ConversationMessage[]): ConversationSession {
    return {
        id: row.id,
        userId: row.user_id || undefined,
        anonSessionId: row.anon_session_id || undefined,
        title: row.title,
        created_at: row.created_at,
        updated_at: row.updated_at,
        metadata: row.metadata || undefined,
        ...(row.folder_id !== undefined ? { folderId: row.folder_id } : {}),
        ...(Array.isArray(row.tags) ? { tags: row.tags } : {}),
        ...(row.pinned_at !== undefined ? { pinnedAt: row.pinned_at == null ? null : new Date(row.pinned_at).toISOString() } : {}),
        messages
    };
}

