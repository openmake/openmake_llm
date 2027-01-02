/**
 * ============================================================
 * LLM API Types - vLLM/LiteLLM (OpenAI-compatible) 타입 정의
 * ============================================================
 *
 * OpenAI 호환 HTTP API 통신에 사용되는 TypeScript 타입을 정의합니다.
 * usage 필드는 OpenAI 표준 명명(prompt_tokens/completion_tokens)을 사용합니다.
 *
 * @module llm/types
 */


/**
 * LLM 클라이언트 기본 설정 (vLLM/LiteLLM proxy 또는 OpenAI 호환 endpoint)
 * @interface LLMConfig
 */
import type { ReasoningEffort } from '../config/reasoning-effort';
export interface LLMConfig {
    /** 서버에서 선택한 역할 게이트웨이. apiKey는 공급사 인증 및 스로틀에 계속 사용한다. */
    gateway?: import('../providers/openai-compat-provider').GatewayRouteOptions;
    /** LLM 서버 기본 URL (예: http://localhost:4000 — LiteLLM proxy) */
    baseUrl: string;
    /** API 키 (vLLM `--api-key`, LiteLLM master key). 미설정 시 'sk-no-key' */
    apiKey?: string;
    /** 사용할 기본 모델 alias (LiteLLM model name) */
    model: string;
    /** HTTP 요청 타임아웃 (밀리초) */
    timeout: number;
    /** OpenAI SDK 자체 재시도 횟수 (미지정=SDK 기본 2). 외부 스로틀 클라이언트는 0 — 429 는 external-throttle 이, 타임아웃은 재시도하지 않는다 */
    maxRetries?: number;
    /** 요청 사용자 ID — per-user 토큰 쿼터 enforcement 용 (미설정 시 enforcement skip) */
    userId?: string;
    /**
     * 호출별 usage 관측 훅 — role 해석된 외부 endpoint 클라이언트의 사용량 귀속용
     * (BYOK → external_provider_usage, 서버 키 → server_external_key_usage).
     * 예외는 client 가 삼킨다 (관측 실패가 호출을 죽이지 않음).
     * costUsdMicros: 공급자가 응답 usage 에 준 확정 비용(UsageMetrics.cost_usd_micros) — 없으면 undefined(원장이 단가로 매긴다).
     */
    onUsage?: (usage: { model: string; promptTokens: number; completionTokens: number; costUsdMicros?: number }) => void;
    /**
     * 로컬 토큰 쿼터 면제 (외부 BYOK provider 전용).
     *
     * 정책(2026-07-26 결정): `LLM_HOURLY/WEEKLY_TOKEN_LIMIT` 는 **로컬 vLLM 용량을
     * 보호하기 위한 것**이다. 외부 provider 는 사용자 본인 키·본인 과금으로 돌아가고
     * 서버 GPU 를 쓰지 않으므로 쿼터 대상이 아니다. 면제 시 검사(checkUserQuota)와
     * 로컬 누적(recordUserUsage·전역 tracker)을 모두 건너뛰되, **BYOK 비용 귀속
     * (onUsage → external_provider_usage)은 그대로 수행**한다.
     *
     * 채팅 경로(chat-service/external-provider)는 애초에 LLMClient 를 우회하므로
     * 이미 면제 상태이며, 이 플래그가 role 경로를 같은 정책으로 맞춘다.
     */
    quotaExempt?: boolean;
    /**
     * 외부 추론 클라이언트의 provider id (role·capability 해석기가 채운다). 있으면 요청 조립이 외부 규칙을 따른다 —
     * vLLM/Qwen 템플릿 변수(`chat_template_kwargs`)를 보내지 않고, 모델 프로필은 `<provider>:<model>` 키로 찾는다(reasoning-adapter).
     */
    providerId?: string;
    /** 원장(cost_ledger) 귀속 컨텍스트 — feature·sessionId·agentId (F25 PR-1). 미지정이면 requestId 만 */
    costContext?: { feature?: string; sessionId?: string | null; agentId?: string | null };
}

/**
 * LLM 응답 사용량 메트릭 (OpenAI usage 명명 규약)
 *
 * @interface UsageMetrics
 */
export interface UsageMetrics {
    /** 입력(프롬프트) 토큰 수 */
    prompt_tokens?: number;
    /** 출력(생성) 토큰 수 */
    completion_tokens?: number;
    /**
     * 입력 토큰 중 서버의 프롬프트 캐시에서 읽은 양(llm/cached-prompt-tokens).
     * undefined 는 서버가 값을 주지 않았다는 뜻이다 — 적중 0 과 구분한다.
     */
    cached_prompt_tokens?: number;
    /**
     * 호출 비용 (USD micros — 1 USD = 1,000,000 micros).
     * OpenRouter 가 응답에 포함시키는 직접 cost — 카탈로그 fallback 보다 정확.
     * cost 미제공 provider 는 undefined.
     */
    cost_usd_micros?: number;
    /**
     * vLLM/OpenAI 응답 finish_reason — "stop" | "length" | "tool_calls" | "content_filter" 등.
     * "length" 가 발생하면 max_tokens 한도에서 절단 — reasoning 모델은 본문 미생성 위험.
     */
    finish_reason?: string;
    /** 앱이 상한으로 끝낸 호출의 까닭 — finish_reason 은 length 다(llm/call-limits) */
    ended_by?: 'time_limit' | 'repetition';
    /** 상류가 사용량을 주기 전에 상한이 끝낸 호출의 출력 어림 — 실측이 아니다. 수치 기록에만 쓴다 */
    estimated_output_tokens?: number;
    /**
     * 컨텍스트 창에 맞추려고 요청 사본에서 잘라낸 오래된 메시지 수(model-pool) — 잘라냈을 때만 있다.
     * 호출자의 대화 원본은 그대로라, 호출자가 알아야 기록하거나 대응할 수 있다.
     */
    context_dropped_messages?: number;
}

/**
 * 모델 추론 파라미터 옵션
 *
 * LLM의 생성 동작을 제어하는 파라미터입니다.
 * temperature, top_p/top_k 샘플링, 반복 패널티, 컨텍스트 윈도우 크기 등을 설정합니다.
 *
 * @interface ModelOptions
 */
export interface ModelOptions {
    /** 생성 온도 (0~2, 높을수록 창의적) */
    temperature?: number;
    /** 누적 확률 기반 샘플링 임계값 (0~1) */
    top_p?: number;
    /** 상위 K개 토큰에서만 샘플링 */
    top_k?: number;
    /** 반복 패널티 (1.0 = 패널티 없음, 높을수록 반복 억제) */
    repeat_penalty?: number;
    /** 컨텍스트 윈도우 크기 (토큰 수) */
    num_ctx?: number;
    /** 최대 생성 토큰 수 */
    num_predict?: number;
    /** 생성 중단 토큰 (단일 문자열 또는 배열) */
    stop?: string | string[];
    /** 반복 패널티 적용 범위 — 최근 N개 토큰 (-1이면 num_ctx 전체) */
    repeat_last_n?: number;
    /** Mirostat 샘플링 모드 (0=비활성, 1=v1, 2=v2) */
    mirostat?: number;
    /** Mirostat 목표 엔트로피 (tau) */
    mirostat_tau?: number;
    /** Mirostat 학습률 (eta) */
    mirostat_eta?: number;
    /** 최소 확률 임계값 (min_p 샘플링, 0~1, top_p 대안) */
    min_p?: number;
    /** 난수 시드 (재현 가능한 출력용, 0=랜덤) */
    seed?: number;
    /**
     * OpenAI presence_penalty — 이미 등장한 토큰 재출현 억제 (-2.0 ~ 2.0, 양수 일수록 다양성 ↑).
     * 반복 응답 방지용 (일부 모델 카드 권장 ~1.5). vLLM/OpenAI native param.
     */
    presence_penalty?: number;
    /**
     * OpenAI frequency_penalty — 토큰 출현 빈도 비례 억제 (-2.0 ~ 2.0). vLLM/OpenAI native param.
     */
    frequency_penalty?: number;
}

// ============================================
// Tool Calling / Thinking / Format Types
// ============================================

/**
 * 도구(Tool) 정의 — LLM이 호출할 수 있는 함수의 스키마
 *
 * OpenAI Tool Calling 호환 형식을 따릅니다.
 * Agent Loop에서 도구 목록을 LLM에 전달할 때 사용합니다.
 *
 * @interface ToolDefinition
 */
export interface ToolDefinition {
    /** 도구 타입 (현재 'function'만 지원) */
    type: 'function';
    /** 함수 스키마 정의 */
    function: {
        /** 함수 이름 (LLM이 호출 시 사용하는 식별자) */
        name: string;
        /** 함수 설명 (LLM이 도구 선택 시 참조) */
        description: string;
        /** 함수 파라미터 JSON Schema */
        parameters: {
            /** 파라미터 최상위 타입 (항상 'object') */
            type: 'object';
            /** 개별 파라미터 정의 (이름 -> 타입/설명/열거값) */
            properties: Record<string, {
                type: string;
                description?: string;
                enum?: string[];
            }>;
            /** 필수 파라미터 이름 목록 */
            required?: string[];
        };
        /**
         * OpenAI `strict` — vLLM(0.27+, `VLLM_ENFORCE_STRICT_TOOL_CALLING` 기본 on)은 strict 도구가
         * 하나라도 있으면 `tool_choice:auto` 에서도 xgrammar 구조화 태그로 호출 문법·인자 스키마를
         * 강제한다. 로컬 wire 에서만 채운다(`llm/tool-strict.ts`) — 외부 provider 변환은 이 필드를 읽지 않는다.
         */
        strict?: boolean;
    };
}

/**
 * LLM이 반환하는 도구 호출 요청
 *
 * LLM 응답에 포함되며, Agent Loop가 이를 파싱하여 실제 함수를 실행합니다.
 *
 * @interface ToolCall
 */
export interface ToolCall {
    /** 호출 타입 (현재 'function'만 지원) */
    type: 'function';
    /**
     * vLLM/OpenAI 가 발급한 tool_call 식별자 (예: 'call_abc123').
     * Multi-turn 시 직후 tool 응답 메시지의 tool_call_id 와 정확히 일치해야 함.
     * Mismatch 시 vLLM hermes/granite 등의 chat_template 렌더링이 깨지거나 spec 위반.
     */
    id?: string;
    /**
     * 인자 JSON 이 깨져(출력 절단 등) arguments 가 {} 로 강등된 호출 — 그럴 때만 true.
     * 요청으로 내보낼 때는 싣지 않는다. 에이전트 작업은 이 호출을 실행하지 않고 오류 결과를 돌려준다.
     */
    argumentsInvalid?: boolean;
    /**
     * OpenAI 호환 응답이 tool_call 에 실어 준 불투명 값(예: Google 의 Gemini 3 thought signature
     * `{ google: { thought_signature } }`). 다음 요청의 assistant.tool_calls 에 그대로 되돌려야 2턴째가 400 나지 않는다.
     * 해석·로그 금지. 응답에 없으면 키도 없다.
     */
    extra_content?: Record<string, unknown>;
    /** 호출할 함수 정보 */
    function: {
        /** 스트리밍 시 도구 호출 인덱스 (순서 식별용) */
        index?: number;
        /** 호출할 함수 이름 */
        name: string;
        /** 함수에 전달할 인자 (파싱된 JSON 객체) */
        arguments: Record<string, unknown>;
    };
}

/**
 * Thinking(추론 과정 표시) 옵션
 *
 * - `boolean`: true면 활성화, false면 비활성화
 * - `'low'|'medium'|'high'`: 추론 깊이 수준 지정
 *
 * @type ThinkOption
 */
export type ThinkOption = boolean | ReasoningEffort;

/**
 * 구조화된 출력 형식 옵션
 *
 * - `'json'`: JSON 형식 강제
 * - `object`: JSON Schema로 출력 구조 지정
 *
 * @type FormatOption
 */
export type FormatOption = 'json' | {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    /**
     * OpenAI strict json_schema 규격 — strict 모드는 모든 object 에 이 값이 false 여야 하고
     * required 가 모든 property 를 나열해야 한다. 누락 시 OpenAI 계열에서 스키마가 강제되지
     * 않는다(실측 2026-08-24). vLLM guided decoding 은 더 관대해 이 위반이 드러나지 않았다.
     */
    additionalProperties?: boolean;
};

// ============================================
// Web Search Types (llm/web-search-adapter)
// ============================================

/**
 * 개별 웹 검색 결과 항목
 * @interface WebSearchResult
 */
export interface WebSearchResult {
    /** 검색 결과 페이지 제목 */
    title: string;
    /** 검색 결과 URL */
    url: string;
    /** 검색 결과 본문 요약 */
    content: string;
}

/**
 * 웹 검색 응답
 * @interface WebSearchResponse
 */
export interface WebSearchResponse {
    /** 검색 결과 목록 */
    results: WebSearchResult[];
    /** 검색 실패 시 에러 메시지 */
    error?: string;
}

/**
 * 웹 페이지 가져오기 응답
 * @interface WebFetchResponse
 */
export interface WebFetchResponse {
    /** 페이지 제목 */
    title: string;
    /** 페이지 본문 콘텐츠 (텍스트) */
    content: string;
    /** 페이지 내 발견된 링크 목록 */
    links: string[];
}

// ============================================
// Chat Message Types (Enhanced)
// ============================================

/**
 * 채팅 메시지 — 시스템/사용자/어시스턴트/도구 역할의 대화 메시지
 *
 * Multi-turn 대화, Tool Calling, Vision, Thinking 등 모든 기능을 지원하는
 * 통합 메시지 인터페이스입니다.
 *
 * @interface ChatMessage
 */
export interface ChatMessage {
    /** 메시지 역할 (system: 시스템 지시, user: 사용자 입력, assistant: AI 응답, tool: 도구 실행 결과) */
    role: 'system' | 'user' | 'assistant' | 'tool';
    /** 메시지 본문 텍스트 */
    content: string;
    /** Base64 인코딩된 이미지 배열 (Vision 모델 입력용) */
    images?: string[];
    /** Thinking(추론 과정) 텍스트 — reasoning 모델의 사고 채널 */
    thinking?: string;
    /** LLM이 요청한 도구 호출 목록 (assistant 역할에서만 사용) */
    tool_calls?: ToolCall[];
    /**
     * OpenRouter 가 assistant 응답에 실어 준 추론 블록(`reasoning_details` — 암호화·요약 추론 등, assistant 에서만).
     * 다음 요청의 같은 assistant 메시지에 그대로 되돌려야 추론이 이어진다(#1657). 해석·로그 금지. 응답에 없으면 키도 없다.
     * 요청으로 내보내는 것은 대상 공급자가 openrouter 일 때뿐이다 — 로컬 폴백·다른 공급자에는 싣지 않는다.
     */
    reasoning_details?: unknown[];
    /** 도구 실행 결과의 출처 도구 이름 (tool 역할에서만 사용, 디버깅·로깅용) */
    tool_name?: string;
    /**
     * 직전 assistant.tool_calls[].id 를 echo back (tool 역할 메시지 필수 필드).
     * OpenAI/vLLM spec: 누락 또는 mismatch 시 multi-turn tool calling 깨짐.
     * 외부 클라이언트(request-handler.ts:608) 가 history 로 보내올 수도 있음.
     */
    tool_call_id?: string;
    /** 도구가 사용자에게 그대로 보이라고 한 조각(`MCPToolResult.answer`) — 모델에는 보내지 않는다. 에이전트 작업이 결과 끝에 붙인다 */
    toolAnswers?: string[];
}

/**
 * 채팅 요청 — LLMClient.chat 입력 (stream-parser 가 OpenAI Chat Completions 요청으로 변환)
 * @interface ChatRequest
 */
export interface ChatRequest {
    /** 에이전트 턴에서만 본문 전체가 Hermes JSON 호출이면 복구한다. 업스트림에 보내지 않는다. */
    recoverAgentHermes?: boolean;
    /** API 전송 모델명에만 적용한다. 프로필·비용·이력에는 원래 모델명을 쓴다. */
    gatewayPrefix?: string;
    /** 사용할 모델 이름 */
    model: string;
    /** 대화 메시지 히스토리 */
    messages: ChatMessage[];
    /** 스트리밍 모드 활성화 여부 */
    stream?: boolean;
    /** 모델 추론 옵션 */
    options?: ModelOptions;
    /** Thinking(추론 과정 표시) 활성화 옵션 */
    think?: ThinkOption;
    /** 구조화된 출력 형식 */
    format?: FormatOption;
    /** 사용 가능한 도구 정의 목록 (Tool Calling용) */
    tools?: ToolDefinition[];
    /**
     * vLLM `--enable-auto-tool-choice` 와 함께 동작하는 도구 호출 제어.
     * - 'auto'    : 모델이 호출 시점 자율 결정
     * - 'none'    : 도구 호출 금지 (호출 layer 가 tools 자체를 빼서 처리)
     * - 'required': 반드시 1개 이상의 tool_call 반환
     * - 객체      : 특정 함수 강제 호출
     */
    tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
    /** 모델 메모리 유지 시간 (기본값: '5m', '-1'=영구, '0'=즉시 해제) */
    keep_alive?: string | number;
    /** 출력 토큰의 로그 확률 반환 여부 */
    logprobs?: boolean;
    /** logprobs 활성화 시 각 토큰 위치에서 반환할 상위 토큰 수 */
    top_logprobs?: number;
    /** 요청을 받을 공급자(LLMConfig.providerId, 로컬이면 없음) — 공급자 전용 필드(reasoning_details)를 실을지 정한다(#1657). 요청 본문에는 넣지 않는다 */
    providerId?: string;
}

/**
 * 모델 상세 정보 — /api/tags 및 /api/show 응답에 포함
 * @interface ModelDetails
 */
export interface ModelDetails {
    /** 부모 모델 이름 */
    parent_model?: string;
    /** 모델 파일 형식 */
    format?: string;
    /** 모델 패밀리 (예: llama, gemma) */
    family?: string;
    /** 모델 패밀리 목록 */
    families?: string[];
    /** 파라미터 크기 (예: '120B') */
    parameter_size?: string;
    /** 양자화 수준 (예: 'Q4_0') */
    quantization_level?: string;
}

/**
 * 모델 메타데이터 정보 — /api/tags 응답의 개별 모델 항목
 * @interface ModelInfo
 */
export interface ModelInfo {
    /** 모델 이름 (예: gemini-3-flash-preview:cloud) */
    name: string;
    /** 모델 식별자 (name과 동일하거나 다를 수 있음) */
    model?: string;
    /** 마지막 수정 시각 (ISO 8601) */
    modified_at: string;
    /** 모델 파일 크기 (바이트) */
    size: number;
    /** 모델 파일 해시 다이제스트 */
    digest: string;
    /** 모델 상세 정보 (패밀리, 양자화 수준 등) */
    details?: ModelDetails;
    /** 클라우드 원본 모델명 (cloud 모델 전용) */
    remote_model?: string;
    /** 클라우드 호스트 URL (cloud 모델 전용) */
    remote_host?: string;
}

/**
 * 모델 목록 응답 — LLMClient.listModels 가 LiteLLM /v1/models 를 이 공통 형식으로 변환
 * @interface ListModelsResponse
 */
export interface ListModelsResponse {
    /** 사용 가능한 모델 목록 */
    models: ModelInfo[];
}

// ============================================
// Model Inspection Types (show / ps)
// ============================================

/**
 * 모델 상세 조회 응답 (LLMClient.showModel)
 * @interface ShowModelResponse
 */
export interface ShowModelResponse {
    /** 모델 라이선스 정보 */
    license?: string;
    /** Modelfile 내용 */
    modelfile?: string;
    /** 모델 파라미터 설정 */
    parameters?: string;
    /** 프롬프트 템플릿 */
    template?: string;
    /** 모델 상세 정보 */
    details?: ModelDetails;
    /** 아키텍처 레벨 모델 정보 */
    model_info?: Record<string, unknown>;
    /** 마지막 수정 시각 */
    modified_at?: string;
    /** 모델 지원 기능 목록 (예: ['completion', 'vision']) */
    capabilities?: string[];
}

// (구 Model Presets re-export 및 GPT-OSS/Gemini 헬퍼 함수 블록은 호출처 0건으로
//  제거됨 — 2026-08-22. 프리셋 정의는 config/llm-parameters.ts 가 SoT.)
