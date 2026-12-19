/**
 * ============================================================
 * Chat Strategy Types - 채팅 전략 패턴 타입 정의
 * ============================================================
 *
 * 특수 모드 전략 2종(Discussion/DeepResearch)의 공통 인터페이스와
 * 컨텍스트 타입을 정의합니다. (구 Direct/AgentLoop/GenerateVerify/Thinking
 * 전략 타입은 2026-07-18 strategy 계층 폐기 2단계로 삭제.)
 *
 * @module services/chat-strategies/types
 */

/**
 * 채팅 전략 공통 컨텍스트
 *
 * 모든 전략이 공유하는 기본 컨텍스트 속성을 정의합니다.
 *
 * @interface ChatContext
 */
export interface ChatContext {
    /** 스트리밍 토큰 콜백 (SSE를 통해 클라이언트에 실시간 전송) */
    onToken: (token: string, thinking?: string) => void;
    /** 요청 중단 시그널 (클라이언트 연결 종료 시 활성화) */
    abortSignal?: AbortSignal;
    /** 중단 상태를 확인하고 'ABORTED' 에러를 throw하는 헬퍼 함수 */
    checkAborted?: () => void;
    /**
     * MCP tool 호출이 resource content 를 반환했을 때 호출되는 콜백.
     * ws-chat-handler 가 frontend 로 `mcp_tool_result` WS 메시지로 emit.
     * 인라인 UI (예: skill-draft card) 표시용. text content 만 있는 호출은 트리거 안 됨.
     */
    onMcpToolResult?: (event: {
        toolName: string;
        resources: Array<{ uri: string; mimeType?: string; text?: string }>;
        /** 웹검색 구조화 출처(F19.4) — 있으면 ws-chat-handler 가 search_sources 로 emit */
        sources?: import('../../tools/web-search/types').SearchSourceRef[];
        /** 도구 호출 요약 — 채팅의 도구 카드(거절된 호출이면 denied·deniedReason) */
        summary?: import('../chat-service/tool-call-notice').ToolCallSummary;
        /** 이 호출로 불러와 쓰기 시작한 스킬 이름 — ws-chat-handler 가 skills_activated 에 합쳐 emit */
        activatedSkills?: string[];
    }) => void;
    /**
     * MCP tool 호출이 시작될 때 호출되는 콜백.
     * ws-chat-handler 가 frontend 로 `mcp_tool_start` WS 메시지로 emit.
     * "🔍 {도구} 실행 중" 진행 표시용 ("생각 중..." 멈춤 혼선 해소).
     */
    onMcpToolStart?: (event: { toolName: string }) => void;
}

/**
 * 채팅 전략 공통 결과
 *
 * 모든 전략이 반환하는 기본 결과 구조를 정의합니다.
 *
 * @interface ChatResult
 */
export interface ChatResult {
    /** 생성된 응답 텍스트 */
    response: string;
    /** 응답 생성 메트릭 (토큰 수, 소요 시간 등) */
    metrics?: Record<string, unknown>;
    /** 전략 실행 성공 여부 */
    succeeded?: boolean;
}

/**
 * 채팅 전략 제네릭 인터페이스
 *
 * 모든 채팅 전략 클래스가 구현해야 하는 인터페이스입니다.
 * 제네릭을 통해 각 전략별 컨텍스트/결과 타입을 타입 안전하게 지정합니다.
 *
 * @interface ChatStrategy
 * @template TContext - 전략별 컨텍스트 타입 (ChatContext 확장)
 * @template TResult - 전략별 결과 타입 (ChatResult 확장)
 */
export interface ChatStrategy<TContext extends ChatContext = ChatContext, TResult extends ChatResult = ChatResult> {
    /**
     * 전략을 실행합니다.
     * @param context - 전략 실행에 필요한 컨텍스트
     * @returns 전략 실행 결과
     */
    execute(context: TContext): Promise<TResult>;
}
