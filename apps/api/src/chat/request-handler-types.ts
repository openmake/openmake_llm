/**
 * ============================================================
 * ChatRequestHandler 타입 정의
 * ============================================================
 * request-handler.ts 에서 분리한 인터페이스 모음 (파일 크기 가드 — 로직/타입 분리).
 * 타입 전용 모듈 — `import type` 로만 참조되어 런타임 의존성/순환 없음.
 *
 * @module chat/request-handler-types
 */

import type { ExecutionPlan } from './profile-resolver';
import type { ChatHistoryEntry, ToolConversation } from './tool-conversation';
import type { ClusterManager } from '../cluster/manager';
import type { SystemEventCallback } from '../services/chat-service-types';
import type { ToolDefinition } from '../llm';
import type { TaskSandboxApprovalPolicy } from '../config/task-sandbox';
import type { ExternalProviderDeps } from '../services/chat-service/external-provider-types';

/**
 * 사용자 컨텍스트 — Express req 또는 WebSocket 연결에서 추출
 */
export interface ChatUserContext {
    /** 인증된 사용자 ID (DB FK 호환 — null이면 비로그인) */
    authenticatedUserId: string | null;
    /** 비로그인 세션 식별자 */
    anonSessionId?: string;
    /** 사용자 역할 */
    userRole: 'admin' | 'user' | 'guest';
    /**
     * 메모리/추적용 사용자 ID.
     * 인증 사용자 ID만 채워지며, 익명 식별자는 anonSessionId에만 보관한다.
     * 호출처는 표시용 fallback만 사용한다(예: `userContext.userId ?? 'guest'`).
     */
    userId?: string;
}

/**
 * ExecutionPlan 해석 결과 — 모델 해석 + 클라이언트 생성에 필요한 정보
 */
export interface ExecutionPlanResult {
    /** 해석된 ExecutionPlan */
    plan: ExecutionPlan;
    /** 노드 선택에 사용할 실제 엔진 모델 */
    engineModel: string;
}

/**
 * processChat() 호출 파라미터
 */
export interface ChatRequestParams {
    /** 사용자 메시지 */
    message: string;
    /** 모델명 (모델 ID) */
    model?: string;
    /** 특정 노드 지정 */
    nodeId?: string;
    /** 대화 이력 */
    history?: ChatHistoryEntry[];
    /** 도구를 스스로 실행하는 클라이언트의 대화 — 있으면 단일 턴 도구 경로로 답한다(tools 가 비어 있어도) */
    toolConversation?: ToolConversation;
    /** 이미지 데이터 */
    images?: string[];
    /** 기존 세션 ID */
    sessionId?: string;
    /** 웹 검색 컨텍스트 */
    webSearchContext?: string;
    /** 사전 주입 웹 검색이 이 턴에 보인 결과 주소 — 서버가 검색한 경로(WS)만 채운다(ChatMessageRequest.injectedSearchResultUrls) */
    injectedSearchResultUrls?: string[];
    /** 서버 사전 검색 근거 — 서버가 검색한 경로(WS)만 채운다(ChatMessageRequest.preSearch). 클라이언트 본문에서 받지 않는다 */
    preSearch?: import('../tools/web-search/pre-search-evidence').PreSearchEvidence;
    /** 첨부 파일 컨텍스트 (텍스트 파일 내용/바이너리 메타 — transient, DB 미저장) */
    fileContext?: string;
    /** 이 턴 시작 때 이미 붙은 출처 수 — 도구 출처 번호의 기준(UserContext.sourceNumberBase) */
    sourceNumberBase?: number;
    /** 턴 통합(add-on)이 이 턴에 붙이는 시스템 프롬프트 조각 — WS 와 REST(chat/rest-turn-context)가 collectTurnContexts 로 계산해 넘긴다 */
    turnSystemPromptPart?: string;
    /** 오디오·영상·이미지 첨부 원본(base64) — 멀티모달 오케스트레이터 executor 입력 */
    mediaFiles?: import('../services/chat-service-types').MediaFileInput[];
    /** 이번 턴 첨부 원본 — delegate_agent_task 가 작업 공간 uploads/ 로 넘긴다(services/chat-service/turn-attachments) */
    attachments?: import('../services/chat-service-types').ChatTurnAttachments;
    /** 켜진 채팅 모드 — add-on id → true. 일반 채팅 대신 그 모드가 턴을 가져간다(chat-modes.ts) */
    modes?: Record<string, boolean>;
    /** 이미지 생성 모드 — ON 이면 메시지를 프롬프트로 이미지를 직접 생성 */
    imageMode?: boolean;
    /** 아티팩트 모드 — ON 이면 <artifact> 산출물 생성 유도 */
    artifactMode?: boolean;
    /** 사고 모드 */
    thinkingMode?: boolean;
    /** 사고 수준 */
    thinkingLevel?: 'low' | 'medium' | 'high';
    /**
     * 응답 스타일 (Phase A 2026-05-26): 'concise' | 'default' | 'verbose'.
     * system prompt prepend 으로 작동. Custom Instructions 와 독립.
     */
    style?: import('./style').Style;
    /**
     * 사용자 정의 Custom Agent id (Phase 2 mainstream gap closure 2026-05-26).
     * 명시 시 18 산업 agent 자동 라우팅 우회 + agent.system_prompt 적용.
     */
    userAgentId?: string;
    /** 클라이언트 표면 — 'ios' 면 좁은 화면용 답변 형식 지시 추가 (2026-08-18) */
    client?: 'ios';
    /** 클라이언트가 채팅 도구 승인 카드를 그린다(W3 S3, WS approvalCards) — 아니면 승인이 필요한 호출은 기다리지 않고 거절된다 */
    approvalCards?: boolean;
    /** 클라이언트가 맡긴 에이전트 작업의 카드를 그린다(WS taskCards) — 아니면 맡긴 턴도 종전대로 모델이 답한다 */
    taskCards?: boolean;
    /** 작성창에서 사용자가 고른 에이전트 작업 승인 모드(WS taskApprovalPolicy) — 고른 적 없으면 없음(서버 기본값) */
    taskApprovalPolicy?: TaskSandboxApprovalPolicy;
    /** 위임이 확정된 턴 — 카드를 그리는 웹 채팅만 싣는다(sockets/ws-chat-handler). 못 맡기면 message-pipeline 이 미룬 사전 작업을 하고 일반 경로로 간다 */
    delegation?: import('../services/chat-service/confirmed-delegation').TurnDelegation;
    /**
     * 메시지 본문을 conversation_messages 에 저장할지 여부.
     * undefined/true → 저장 (기본). false → 본문 저장 스킵, audit log 만 기록.
     * settings.html saveHistoryToggle 과 연결.
     */
    saveHistory?: boolean;
    /**
     * 저장된 장기 메모리(user_memories)를 이 대화의 system 컨텍스트에 주입할지 여부.
     * undefined/true → 주입 (기본). false → 메모리 블록 미주입 (privacy 제어).
     * (구 "자동 추출" 의미는 memory-extractor 폐기(2026-05-19)로 무효 — 현재는 주입 게이트.)
     */
    memoryLearning?: boolean;
    /** 구조화된 출력 형식 ('json' 또는 JSON Schema 객체 — OpenAI response_format 호환) */
    format?: import('../llm').FormatOption;
    /** 사용자가 활성화한 MCP 도구 목록 (키: 도구명, 값: 활성화 여부) */
    enabledTools?: Record<string, boolean>;
    /** 통합(add-on)별 외부 컨텍스트 참조 — add-on id → 참조. 예: 컴포저에서 고정한 노트북. LLM 전용 채널에만 쓰인다(대화 저장 미포함) */
    contextRefs?: Record<string, { id: string; title: string }>;
    /** OpenAI 호환 도구 정의 배열 (외부 Tool Calling용) */
    tools?: ToolDefinition[];
    /** 도구 호출 제어 ("auto"|"none"|"required"|{type:"function",function:{name:string}}) */
    tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
    /** 사용자 컨텍스트 */
    userContext: ChatUserContext;
    /** API Key 인증 요청 시 키 ID */
    apiKeyId?: string;
    /** 이 호출 경로가 작업 게이트 제안(ChatResult.taskSuggestion)을 클라이언트에 실어 보낸다 — 웹소켓·v1 비스트리밍만 true. 미지정은 제안 없음 */
    taskSuggestionDeliverable?: boolean;
    /** 슬래시 확장 **전** 원문 — 언어 감지용(확장문은 스킬 본문 언어가 질문 언어를 덮는다). 미전달 시 message 사용 */
    originalMessage?: string;
    /** 호출자가 이미 확장한 `/이름` 이 가리킨 것의 id — 여기서 확장한 것과 합쳐 이 턴의 도구 문맥(UserContext.userInvokedIds)으로 넘긴다 */
    userInvokedIds?: readonly string[];
    /** 사용자가 설정에서 선택한 선호 언어 (language-policy userPreference) */
    userLanguagePreference?: string;
    /** 기기 GPS 현재 위치 (옵트인, 턴 단위) — system 컨텍스트 결정적 주입용 */
    userLocation?: { lat: number; lng: number };
    /** 클러스터 매니저 */
    clusterManager: ClusterManager;
    /** 요청 중단 시그널 */
    abortSignal?: AbortSignal;
    /** false 면 길이로 끝난 답에 안내를 붙이지 않는다 — finish_reason 으로만 알린다(OpenAI 호환 API) */
    limitNotice?: false;
    /**
     * 클라이언트에 발급한 message id (WS 스트리밍 상관용 UUID).
     * assistant 메시지 행에 함께 저장돼 이후 피드백 신호를 그 응답에 되짚는 조인 키가 된다
     * (자가개선 F2 귀속). 미전달이면 귀속 없이 기존과 동일하게 동작한다.
     */
    clientMessageId?: string;
    /** 클라이언트 발급 멱등 키(140) — user 행 client_message_id */
    clientRequestId?: string;
    /**
     * 세션 확보·사용자 메시지 저장이 성공한 직후(모델·도구 실행 전) 1회 호출 — 확보한 세션 id.
     * WS 는 이 시점에 새 세션을 알려, 응답 완료 전에 중단돼도 다음 요청이 같은 세션을 잇게 한다.
     */
    onSessionReady?: (sessionId: string) => void;
    /** 스트리밍 토큰 콜백 */
    onToken: (token: string) => void;
    /** Thinking 토큰 콜백 (추론 과정 실시간 전달) */
    onThinking?: (thinking: string) => void;
    /** 생각 요약 헤드라인 (중간·최종) — thinking-summarizer 발행, WS thinking_summary 로 전달 */
    onThinkingSummary?: (summary: string) => void;
    /** 에이전트 선택 콜백 */
    onAgentSelected?: (agent: { type: string; name: string; nameEn?: string; emoji?: string; phase?: string; reason?: string; confidence?: number }) => void;
    /**
     * 실제 응답 모델 콜백 — provider gate·쿼터 강등으로 확정될 때, 외부→로컬 폴백으로 바뀔 때 호출된다.
     * 값은 응답 model 과 같은 형식(servedModelLabel). 같은 값이 여러 번 올 수 있으니 수신자가 거른다.
     */
    onServedModel?: (model: string) => void;
    /** 사용자 서버 띄우기 — 내부 전용 턴이 아니라고 정해진 뒤 파이프라인이 부른다. 주지 않으면(REST·Discord) 띄우지 않는다. */
    startUserServers?: () => Promise<void>;
    /** 채팅 모드 진행 콜백 — (모드 id, 진행 상황). 모양은 그 모드가 정한다 */
    onModeProgress?: (modeId: string, progress: unknown) => void;
    /** 스킬 활성화 콜백 - 에이전트에 주입된 스킬 이름 목록 */
    onSkillsActivated?: (skillNames: string[]) => void;
    /** 시스템 이벤트 콜백 - 자동 토론 활성화 등 메타 알림 (UI에서 토스트로 표시) */
    onSystemEvent?: SystemEventCallback;
    /**
     * MCP tool 호출이 resource content 를 반환했을 때 호출되는 콜백.
     * frontend 인라인 카드 UI (예: skill-draft) 렌더링을 트리거.
     */
    onMcpToolResult?: (event: { toolName: string; resources: Array<{ uri: string; mimeType?: string; text?: string }>; sources?: import('../tools/web-search/types').SearchSourceRef[]; /** 도구 호출 요약 — 채팅의 도구 카드(거절된 호출이면 denied·deniedReason) */ summary?: import('../services/chat-service/tool-call-notice').ToolCallSummary; /** 이 호출로 불러와 쓰기 시작한 스킬 이름 — "스킬 활성화" 표시 */ activatedSkills?: string[] }) => void;
    /**
     * MCP tool 호출이 시작될 때 호출되는 콜백.
     * frontend "🔍 {도구} 실행 중" 진행 표시를 트리거 ("생각 중..." 멈춤 혼선 해소).
     */
    onMcpToolStart?: (event: { toolName: string }) => void;
    /** 채팅 도구 승인 대기 시작(W3 S3) — ws-chat-handler 가 `chat_approval_pending` 으로 emit. args 는 가린 사본 */
    onChatApprovalPending?: ExternalProviderDeps['chatApprovalPendingCallback'];
    /** 채팅 도구 승인 결정(W3 S3) — ws-chat-handler 가 `chat_approval_decided` 로 emit */
    onChatApprovalDecided?: ExternalProviderDeps['chatApprovalDecidedCallback'];
    /**
     * Phase 3.4 (2026-05-26) 메시지 편집 분기:
     * 새 session 생성 시 부모 session 추적 (conversation_sessions.metadata.parentSessionId).
     * 분기된 대화의 "원본으로 돌아가기" 기능 + 사이드바 그룹화 등에 활용.
     */
    branchFromSessionId?: string;
    branchFromMessageId?: string;
}

/**
 * OpenAI 호환 tool_call 응답 형식
 * @interface OpenAIToolCall
 */
export interface OpenAIToolCall {
    /** 도구 호출 고유 ID (예: "call_abc123") */
    id: string;
    /** 호출 타입 (현재 "function"만 지원) */
    type: 'function';
    /** 호출할 함수 정보 */
    function: {
        /** 함수 이름 */
        name: string;
        /** 함수 인자 (JSON 문자열) */
        arguments: string;
    };
}

/**
 * 경로 분기 측정 메타 — TTFB 단일 라인 로그용.
 * #1 fast-path 우회, #2 agent 병렬화, #5 사전 요약 캐시 효과 분리 측정.
 */
export interface RoutingMeta {
    /** fast-path 매칭 (인사·단답형) */
    fastPath: boolean;
    /** agent LLM 라우팅 우회 (fast-path 또는 API Key) */
    agentBypass: boolean;
    /** 사전 요약 캐시 히트 (inline summarize 우회) */
    summaryCacheHit: boolean;
}

/**
 * processChat() 결과
 */
export interface ChatResult {
    /** AI 응답 전문 */
    response: string;
    /** 사용된 세션 ID */
    sessionId: string;
    /** 외부 노출용 모델명 */
    model: string;
    /** 해석된 ExecutionPlan */
    executionPlan: ExecutionPlan;
    /** 응답 소요 시간 (ms) */
    responseTime: number;
    /** OpenAI 호환 도구 호출 목록 (tools 요청 시에만 포함) */
    tool_calls?: OpenAIToolCall[];
    /** 응답 종료 사유 ("stop": 정상 완료, "tool_calls": 도구 호출 대기, "length": 출력 상한에서 잘림) */
    finish_reason?: 'stop' | 'tool_calls' | 'length';
    /** 모델이 알려 준 토큰 수 — 도구 대화에서만 채운다 */
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    /** 경로 분기 측정 메타 (TTFB 분석용, 일반 채팅 응답에만 포함) */
    routingMeta?: RoutingMeta;
    /**
     * 작업 게이트 제안 — 이 요청은 여러 단계의 작업(agent-task)으로 처리하는 편이 낫다는 판정.
     * CHAT_TASK_GATE_MODE=on 이고 확률이 기준 이상일 때만 실린다 (chat/task-gate-session.ts).
     */
    taskSuggestion?: { pTrue: number };
    /**
     * Artifacts (2026-05-26): 응답에서 추출된 artifact 목록.
     * - 명시적 `<artifact>` 태그 → 그대로 변환
     * - Fallback: 긴 (≥15줄) code fence → 자동 artifact 변환 (Qwen instruction-follow 실패 대응)
     * ws-handler 가 done 직전 WS 이벤트로 발행 → 클라이언트 패널 자동 오픈.
     * `rewritten` = 서버가 저장 전에 본문을 고쳐(인용 → 출처 링크, chat/artifact-citations) 스트리밍된 본문과 다르다 —
     * ws-handler 가 이미 스트리밍한 아티팩트라도 저장본으로 다시 보낸다. 내부 신호라 REST·OpenAI 호환 응답에는 싣지 않는다.
     */
    artifacts?: Array<{ id: string; kind: string; title: string; lang: string | null; version: number; content: string; rewritten?: true }>;
    /** 이번 턴에 delegate_agent_task 로 위임한 백그라운드 작업 — REST 응답 message.agent_tasks (없으면 생략) */
    agentTasks?: Array<{ id: string; goal: string; status: 'created' | 'duplicate' }>;
}
