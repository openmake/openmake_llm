/**
 * ============================================================
 * ChatService 타입 정의 모듈
 * ============================================================
 *
 * ChatService에서 사용되는 모든 인터페이스와 타입을 정의합니다.
 *
 * @module services/chat-service-types
 */
import type { CallEnd } from '../llm/call-limits';
import type { TaskSandboxApprovalPolicy } from '../config/task-sandbox';

/**
 * 시스템 이벤트 (사용자에게 시스템 상태 변경을 알리는 메타 이벤트)
 *
 * UI는 이 이벤트를 별도 알림 영역(토스트, 배너 등)에 표시할 수 있음.
 * 마크다운 본문에 prepend하는 fallback과 달리 본문 렌더링과 분리됨.
 *
 * @interface SystemEvent
 */
export interface SystemEvent {
    /** 이벤트 종류 — 확장 가능 (예: 'info' | 'warning' | 'success') */
    type: string;
    /** 사용자 표시용 메시지 (다국어 처리 완료) */
    message: string;
    /** 이벤트별 추가 데이터 (디버그/UI 분기용) */
    metadata?: Record<string, unknown>;
}

/**
 * 시스템 이벤트 콜백
 * Gemini 권고: 단일 콜백 + type 분기 (확장성 ↑)
 */
export type SystemEventCallback = (event: SystemEvent) => void;

/** 첨부 미디어 원본(base64) — WsAttachedFile 중 audio/video/image 만 추려 담는다 */
export interface MediaFileInput {
    id: string;
    name: string;
    /** MIME (audio/wav 등) */
    type: string;
    /** base64 (dataURL 접두 없음) */
    data: string;
}

/**
 * 이번 턴 첨부를 위임 작업 입력으로 넘기는 형태 — delegate_agent_task 가 작업 생성(input_files·input_images)과
 * 실행(files·images)에 그대로 쓴다. files 는 작업 생성 라우트와 같은 모양(원본 data 보존·extracted 표시),
 * images 는 data:image/ URL.
 */
export interface ChatTurnAttachments {
    files?: import('./agent-task/types').AgentTaskInputFile[];
    images?: string[];
}

/**
 * 채팅 메시지 요청 인터페이스
 *
 * ChatService.processMessage()에 전달되는 요청 객체의 구조를 정의합니다.
 * 사용자 메시지, 대화 이력, 문서/이미지 컨텍스트, 실행 모드 옵션 등을 포함합니다.
 *
 * @interface ChatMessageRequest
 */
export interface ChatMessageRequest {
    /** 답변에 붙는 메시지 id(client_message_id) — 뒤에 오는 좋아요·싫어요를 이 턴에 되짚는다 */
    answerMessageId?: string;
    /** 사용자 입력 메시지 */
    message: string;
    /** 통합(add-on)별 외부 컨텍스트 참조 — add-on id → 참조. 예: 컴포저에서 고정한 노트북. LLM 전용 채널에만 쓰인다(대화 저장 미포함) */
    contextRefs?: Record<string, { id: string; title: string }>;
    /** 이전 대화 히스토리 배열 */
    history?: Array<{ role: string; content: string; images?: string[] }>;
    /** 참조할 업로드 문서 ID */
    docId?: string;
    /** Base64 인코딩된 이미지 데이터 배열 */
    images?: string[];
    /** 웹 검색 결과 컨텍스트 문자열 */
    webSearchContext?: string;
    /**
     * 사전 주입 웹 검색(`buildWebSearchContext`)이 이 턴에 모델에게 보인 결과 주소 — 서버가 검색해 채운다(WS). 클라이언트 본문에서 받지 않는다
     * (REST 의 webSearchContext 는 클라이언트가 보낸 글이라 근거가 아니다). 채팅 승인이 "검색 결과 주소 그대로 읽기" 의 근거로 쓴다(external-tool-batch noteSearchResultUrls).
     */
    injectedSearchResultUrls?: string[];
    /**
     * 서버 사전 검색 근거(결과 1건 이상을 모델 입력에 넣은 경우만) — 서버가 검색해 채운다(WS). 클라이언트 본문에서 받지 않는다.
     * 첫 턴 web_search 강제를 이미 충족했는지 판정하는 데만 쓴다(tools/web-search/pre-search-evidence)
     */
    preSearch?: import('../tools/web-search/pre-search-evidence').PreSearchEvidence;
    /** 첨부 파일 컨텍스트 (텍스트 파일 내용/바이너리 메타 — transient, DB 미저장) */
    fileContext?: string;
    /** 이 턴 시작 때 이미 붙은 출처 수 — 도구 출처 번호의 기준(UserContext.sourceNumberBase) */
    sourceNumberBase?: number;
    /** 턴 통합(add-on)이 이 턴에 붙이는 시스템 프롬프트 조각 — custom instructions 뒤(동적 경계 뒤)에 실린다. 통합이 문구를 소유한다 */
    turnSystemPromptPart?: string;
    /** 오디오·영상·이미지 첨부 원본(base64) — 멀티모달 오케스트레이터 executor 입력. doc-extractor 가 소거하기 전에 WS/REST 가 채운다 */
    mediaFiles?: MediaFileInput[];
    /** 이번 턴 첨부 원본 — delegate_agent_task 가 작업 공간 uploads/ 로 넘긴다(services/chat-service/turn-attachments) */
    attachments?: ChatTurnAttachments;
    /** 켜진 채팅 모드 — add-on id → true. 일반 채팅 대신 그 모드가 턴을 가져간다(chat-modes.ts) */
    modes?: Record<string, boolean>;
    /** 이미지 생성 모드 — ON 이면 메시지를 프롬프트로 이미지를 직접 생성 */
    imageMode?: boolean;
    /** 이 턴의 대화 id(저장 세션) — 오케스트레이터 job 귀속용. REST/WS 모두 request-handler 가 채운다 */
    sessionId?: string;
    /** 아티팩트 모드 — ON 이면 모델이 <artifact> 산출물을 생성하도록 유도 (wantsArtifact 강제) */
    artifactMode?: boolean;
    /** Sequential Thinking 모드 활성화 여부 */
    thinkingMode?: boolean;
    /** Thinking 깊이 수준 */
    thinkingLevel?: 'low' | 'medium' | 'high';
    /**
     * 저장된 장기 메모리(user_memories) 를 system 컨텍스트에 주입할지 여부 (설정 memoryLearning 토글).
     * undefined/true → 주입 (기본). false → 메모리 블록 미주입 (privacy 제어). saveHistory 와 독립.
     * (구 "자동 추출" 의미는 memory-extractor 폐기(2026-05-19)로 무효 — 현재는 주입 게이트.)
     */
    memoryLearning?: boolean;
    /** 요청한 사용자의 ID */
    userId?: string;
    /** API Key 인증 요청 시 키 ID */
    apiKeyId?: string;
    /** 사용자 역할 (접근 권한 결정에 사용) */
    userRole?: 'admin' | 'user' | 'guest';
    /** 사용자가 활성화한 MCP 도구 목록 (키: 도구명, 값: 활성화 여부) */
    enabledTools?: Record<string, boolean>;
    /** 요청 중단 시그널 (SSE 연결 종료 시 사용) */
    abortSignal?: AbortSignal;
    /** false 면 길이로 끝난 답에 안내와 닫는 글을 붙이지 않는다 — API 응답은 finish_reason 으로 알린다 */
    limitNotice?: false;
    /** 답이 길이로 끝났다(llm/call-limits) */
    onAnswerLimited?: (end: CallEnd) => void;
    /**
     * 실제로 답한 모델 통지 — provider gate 해석 직후, 그리고 외부→로컬 폴백이 일어나면
     * 폴백 모델로 다시 호출된다(마지막 호출값이 실제 응답 모델).
     *
     * 파이프라인이 문자열(응답 본문)만 반환해 "요청 모델"과 "응답 모델"을 구분할 방법이
     * 없었고, 그래서 응답·대화기록의 model 이 항상 로컬 기본 모델로 기록됐다.
     */
    onServedModel?: (fullId: string) => void;
    /** 사용자 서버 띄우기 — 내부 전용 턴이 아니라고 정해진 뒤 파이프라인이 부른다(services/chat-service/server-start). 주지 않으면 띄우지 않는다. */
    startUserServers?: () => Promise<void>;
    /** 슬래시 확장 **전** 원문 — 언어 감지용(확장문은 스킬 본문 언어가 질문 언어를 덮는다). 미전달 시 message 사용 */
    originalMessage?: string;
    /** 사용자가 설정에서 선택한 선호 언어 (language-policy userPreference) */
    userLanguagePreference?: string;
    /** 기기 GPS 현재 위치 (옵트인, 턴 단위 — 저장 안 함). system 컨텍스트에 결정적 주입. */
    userLocation?: { lat: number; lng: number };
    /** 구조화된 출력 형식 ('json' 또는 JSON Schema 객체) */
    format?: import('../llm').FormatOption;
    /**
     * 응답 스타일 (Phase A 2026-05-26): 'concise' | 'default' | 'verbose'.
     * 미지정/잘못된 값은 'default' 로 정규화. system prompt prepend 으로 작동.
     * Custom Instructions 와는 독립 (Style 은 per-session, CI 는 영구).
     */
    style?: import('../chat/style').Style;
    /**
     * 사용자 정의 Custom Agent id (Phase 2 mainstream gap closure 2026-05-26).
     * 명시 시 18 산업 agent 자동 라우팅 우회 + agent.system_prompt prepend.
     * claude.ai Projects / ChatGPT Custom GPTs 동등.
     */
    userAgentId?: string;
    /** 이 턴에 사용자가 `/이름` 으로 직접 부른 것의 id — 도구 문맥(UserContext.userInvokedIds)으로 넘긴다 */
    userInvokedIds?: readonly string[];
    /** 클라이언트 발급 요청 id(140) — user 메시지 행의 client_message_id 로 저장돼 재전송 중복을 막는다 */
    clientRequestId?: string;
    /** 클라이언트 표면 — 'ios' 면 좁은 화면용 답변 형식 지시 추가 (2026-08-18) */
    client?: 'ios';
    /** 클라이언트가 채팅 도구 승인 카드를 그린다(W3 S3, WS approvalCards) — 아니면 승인이 필요한 호출은 기다리지 않고 거절된다 */
    approvalCards?: boolean;
    /** 클라이언트가 맡긴 에이전트 작업의 카드를 그린다(WS taskCards) — 아니면 맡긴 턴도 종전대로 모델이 답한다 */
    taskCards?: boolean;
    /** 작성창에서 사용자가 고른 에이전트 작업 승인 모드(WS taskApprovalPolicy) — 고른 적 없으면 없음(서버 기본값) */
    taskApprovalPolicy?: TaskSandboxApprovalPolicy;
    /** 위임이 확정된 턴 — 카드를 그리는 웹 채팅만 싣는다(sockets/ws-chat-handler). 못 맡기면 message-pipeline 이 미룬 사전 작업을 하고 일반 경로로 간다 */
    delegation?: import('./chat-service/confirmed-delegation').TurnDelegation;
    /**
     * 평가 전용 도구 호출 관찰(F26.2, nightly 도구 선택 평가) — 모델이 낸 tool_calls 를 턴마다 통지한다.
     * dryRun 이면 도구를 실행하지 않고 고정 문구를 결과로 돌려준다(비용·부작용 차단). 운영 경로는 설정하지 않는다.
     */
    evalToolObserver?: {
        onToolCalls: (calls: Array<{ name: string; args: Record<string, unknown> }>, turn: number) => void;
        dryRun?: boolean;
    };
}
