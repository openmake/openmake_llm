/**
 * ============================================================
 * IProvider - LLM Provider 추상화 인터페이스
 * ============================================================
 *
 * vLLM (LocalLLMProvider) / Anthropic / OpenAI-compatible 등 서로 다른 SDK를 단일
 * 추상 계층으로 묶기 위한 인터페이스 정의. 이후 어댑터(LocalLLMProvider, AnthropicProvider,
 * OpenAICompatProvider)들이 이 인터페이스를 구현하며, 라우터/ChatService 는
 * 'provider:model' fullId 만 알면 동일한 호출 규약으로 모든 모델을 사용할 수
 * 있게 된다.
 *
 * @module providers/i-provider
 */

import type { ChatMessage, ToolDefinition, UsageMetrics } from '../llm';
import type { ReasoningEffort } from '../config/reasoning-effort';

/**
 * 어댑터가 사용하는 SDK 종류 — 디버깅/관측 목적의 메타 정보.
 *
 * - `local-llm`: 로컬 vLLM/LiteLLM 진입점 (OpenAI 호환)
 * - `anthropic`: Anthropic SDK
 * - `openai-compatible`: OpenAI Chat Completions 호환 endpoint
 *   (Groq, OpenRouter, Together, vLLM 등)
 */
/**
 * SDK 타입 식별자 — provider 의 native SDK 종류.
 * 로컬 vLLM/LiteLLM 진입점은 canonical 'local-llm'. (외부 키 DB CHECK 는
 * 외부 키 테이블은 'openai-compatible' 만 담으며 로컬 provider 는 저장되지 않는다.)
 */
export type SdkType = 'local-llm' | 'openai-compatible';

/**
 * 모델별 지원 능력 플래그
 */
export interface ProviderCapabilities {
    /** 토큰 단위 스트리밍 응답 지원 */
    streaming: boolean;
    /** Tool / Function calling 지원 */
    toolCalling: boolean;
    /** 이미지 입력(Vision) 지원 */
    vision: boolean;
    /** 추론 과정 노출(Thinking / extended thinking) 지원 */
    thinking: boolean;
}

/**
 * Provider 가 노출하는 모델 메타데이터
 */
export interface ProviderModel {
    /** Provider 내부 모델 식별자 (예: 'gemma4:e4b', 'claude-sonnet-4-5') */
    id: string;
    /** Router 레벨의 'provider:model' 통합 식별자 */
    fullId: string;
    /** UI 노출용 표시 이름 */
    displayName: string;
    /** 컨텍스트 윈도우 길이 (토큰) — provider 가 알려 주지 않으면 없다 */
    contextWindow?: number;
    /** 최대 출력 토큰 */
    outputLimit: number;
    /** 모델별 지원 능력 */
    capabilities: ProviderCapabilities;
    /**
     * capabilities 가 provider 응답이 아니라 모델 ID 휴리스틱(inferCapabilitiesFromModelId)으로
     * 추정된 값이면 true. 라이브 카탈로그 캐시에 함께 저장되어, 실행 시 capability 해석이
     * 추정값을 "provider 가 보고한 값"으로 오신뢰하지 않게 한다(2026-09-03 B.AI 실측 —
     * 추정 vision/thinking=false 가 config 실측값을 가려 이미지 요청 거절·추론 비활성).
     * undefined 는 레거시 캐시 행 — 추정으로 간주한다.
     */
    capabilitiesInferred?: boolean;
    /** 1M 토큰당 USD 단가 (선택, cloud provider 전용) */
    pricing?: { input: number; output: number };
    /**
     * 무료 모델 여부 (OpenRouter 등에서 ":free" suffix 또는 pricing 0/0 인 모델).
     * UI 정렬·배지에 사용. backend listOpenRouterModels 가 채움 — 다른 provider 는 undefined.
     */
    isFree?: boolean;
}

/**
 * 스트리밍 채팅 콜백 — 토큰/툴호출/사용량 등 도착 이벤트별 핸들러
 */
export interface ChatStreamCallbacks {
    /** 일반 응답 토큰 수신 */
    onToken?: (token: string) => void;
    /** Thinking 토큰 수신 (thinking 모델 전용) */
    onThinking?: (token: string) => void;
    /** 추론의 흔적이 처음 보였을 때 — 공급자가 본문에서 추론 태그를 떼어 낼 때도 알린다 */
    onReasoning?: () => void;
    /** 이 응답의 첫 툴 호출 조각이 도착했다 — 인자가 다 오기 전에 부른다(호출당 0~1회) */
    onToolCallStart?: () => void;
    /** 툴 호출 요청 수신 (tool calling 모델 전용) */
    onToolCall?: (call: { id: string; name: string; args: unknown; extra_content?: Record<string, unknown> }) => void;
    /** 최종 사용량 메트릭 수신 (스트림 종료 시 1회) */
    onUsage?: (usage: UsageMetrics) => void;
}

/**
 * OpenRouter provider 라우팅 preference (OpenRouter 만의 확장 필드).
 *
 * OpenRouter 의 `provider` body 옵션 — 동일 모델 ID 에 대해 어느 underlying
 * provider 로 라우팅할지 제어. 다른 OpenAI-compat endpoint 는 무시.
 *
 * @see https://openrouter.ai/docs/features/provider-routing
 */
export interface OpenRouterProviderRouting {
    /** 라우팅 정렬 기준 — 'price' (cheapest first) | 'throughput' | 'latency' */
    sort?: 'price' | 'throughput' | 'latency';
    /** Zero Data Retention 모드 — 저장 안 하는 provider 만 사용 */
    zdr?: boolean;
    /** allowlist — 명시된 provider 만 사용 (예: ['openai', 'anthropic']) */
    allow?: string[];
    /** denylist — 명시된 provider 제외 (예: ['together']) */
    ignore?: string[];
}

/**
 * 스트리밍 채팅 요청 옵션
 */
export interface ChatStreamOptions {
    /** 대화 메시지 히스토리 */
    messages: ChatMessage[];
    /** Provider 내부 모델 식별자 (fullId 의 model 부분) */
    modelId: string;
    /** 샘플링 온도 (0~2) */
    temperature?: number;
    /** 최대 출력 토큰 */
    maxTokens?: number;
    /**
     * Thinking 활성화 — boolean, 추론 강도('low'|'medium'|'high'|'xhigh'), 또는 토큰 budget 객체.
     * 강도 문자열은 로컬(vLLM) 경로에서 reasoning_effort 로 전달되며, 모델이 받지 않는 값은
     * config/reasoning-effort 가 인접 지원값으로 정규화한다.
     */
    thinking?: boolean | ReasoningEffort | { budget: number };
    /** 사용 가능한 도구 목록 */
    tools?: ToolDefinition[];
    /**
     * 응답 포맷 강제 (OpenAI `response_format` 원본 형태). 구조화 답변 경로에서 json_schema 를
     * 넘겨 스키마를 **모델에 강제**한다 — 프롬프트만으로는 required 필드가 누락된다(실측:
     * chatgpt:gpt-5.6-luna 가 intent·sections 를 빠뜨려 검증 2회 실패 → degrade).
     * 지원하지 않는 provider 는 400 을 낼 수 있으나, answer-composer 가 포맷 없이 1회 재시도한다.
     */
    responseFormat?: Record<string, unknown>;
    /** 도구 선택 강제 — 특정 도구를 반드시 호출하게 하거나(function) 도구 사용을 강제/차단. vLLM tool_choice 시맨틱. */
    tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
    /**
     * OpenAI 호환 어댑터에 named tool_choice 를 실제로 실으라는 표시(외부 도구 정책 enforce 의 첫 턴 강제만 켠다).
     * 그 어댑터는 이 값이 true 이고 모델 프로필 `namedToolChoice` 가 지원을 확정한 경우에만 싣는다 — 그 밖엔 종전대로 싣지 않는다.
     * 로컬 어댑터는 이 값과 무관하게 tool_choice 를 싣는다(종전).
     */
    sendToolChoice?: boolean;
    /** 호출 취소 신호 (사용자 중단/타임아웃) */
    abortSignal?: AbortSignal;
    /**
     * OpenRouter provider 라우팅 옵션 (OpenRouter 호출 시만 사용 — 타 endpoint 는 무시).
     * 미지정 시 OpenRouter 기본 라우팅 (mixture).
     */
    providerRouting?: OpenRouterProviderRouting;
}

/**
 * 스트리밍 채팅 최종 결과 (스트림 종료 시 반환)
 */
export interface ChatStreamResult {
    /** 누적된 응답 본문 */
    content: string;
    /** 누적된 thinking 텍스트 (선택) */
    thinking?: string;
    /**
     * 발생한 툴 호출 목록 (선택). extra_content 는 OpenAI 호환 응답이 준 불투명 값(Gemini 3 thought signature 등) —
     * 다음 턴 assistant.tool_calls 에 그대로 되돌린다(ChatMessage ToolCall.extra_content).
     * argumentsInvalid 는 인자 JSON 이 깨져(출력 절단 등) args 가 {} 로 강등된 호출에만 true(ChatMessage ToolCall 과 같은 뜻).
     */
    toolCalls?: Array<{ id: string; name: string; args: unknown; argumentsInvalid?: boolean; extra_content?: Record<string, unknown> }>;
    /** OpenRouter 추론 블록(delta.reasoning_details 를 받은 순서대로 이어 붙인 것) — 다음 턴 assistant 메시지에 그대로 되돌린다(ChatMessage.reasoning_details) */
    reasoningDetails?: unknown[];
    /** 사용량 메트릭 */
    usage: UsageMetrics;
    /** 종료 사유 — 'stop' 정상, 'length' 토큰 한도, 'tool_calls' 툴 호출 대기, 'aborted' 사용자 중단, 'error' 오류 */
    finishReason: 'stop' | 'length' | 'tool_calls' | 'aborted' | 'error';
    /** 상류가 마지막으로 준 finish_reason 원문(있을 때만) — finishReason 은 어댑터가 계산한 값이라 length·거절도 stop 으로 보일 수 있다(외부 하네스 P1) */
    upstreamFinishReason?: string;
    /** 상류가 끝났다고 하지 않은 채 스트림이 끝났다 — 온 것까지만 믿을 수 있다 */
    endedEarly?: boolean;
    /** 어댑터가 버린 도구 조각(파싱 실패한 텍스트 도구 호출·깨진 인자)이 있었다 — 빈 응답 전환 대상에서 뺀다 */
    droppedToolFragment?: boolean;
    /** 도중에 끊긴 답의 도구 호출 조각 원문 — 부르는 쪽이 그 호출을 버리며 쓴 토큰을 어림할 때만 쓴다 */
    cutToolText?: string;
}

/** 어댑터가 실제로 보낼 도구 요청의 모양과 판정 범위 조각(비밀 없음) — 외부 도구 판정(llm/external-tool-policy)용 */
export interface ProviderToolWire {
    toolCount: number;
    /** 실제 전송 방식 — tool_choice 를 싣지 않는 어댑터는 도구가 있으면 implicit-auto */
    choice: import('../llm/external-tool-policy').ToolChoiceMode;
    /** 키 지문(버전 또는 프로세스 전용 HMAC)·엔드포인트·경로·직결 여부 — 주인(owner)·fullId·stream 은 호출자가 채운다 */
    keyRef: string | null;
    endpoint: string;
    pathVersion: string;
    via: 'direct' | 'gateway';
}

/**
 * Provider 어댑터 인터페이스 — 모든 LLM 제공자 어댑터가 구현해야 할 표준 계약
 */
export interface IProvider {
    /** Provider 식별자 (예: 'local-llm', 'openrouter', 'nvidia') — fullId 의 prefix 와 일치 */
    readonly id: string;
    /** 사용 SDK 타입 */
    readonly sdkType: SdkType;
    /** UI 노출용 표시 이름 */
    readonly displayName: string;

    /**
     * 특정 모델의 지원 능력 조회
     * @param modelId provider 내부 모델 식별자
     */
    getCapabilities(modelId: string): ProviderCapabilities;

    /**
     * provider 가 제공하는 모델 목록 조회
     */
    listModels(): Promise<ProviderModel[]>;

    /**
     * 인증 정보 검증 — API 키 유효성, 호스트 도달 가능성, 응답 지연 측정
     * @returns 성공 시 ok=true, 실패 시 ok=false 와 에러 메시지
     */
    validateCredentials(): Promise<{ ok: boolean; error?: string; latencyMs?: number }>;

    /**
     * 스트리밍 채팅 호출 — callbacks 를 통해 토큰을 실시간 전달하고,
     * 스트림 종료 시 누적 결과를 Promise 로 반환
     */
    streamChat(opts: ChatStreamOptions, callbacks: ChatStreamCallbacks): Promise<ChatStreamResult>;

    /**
     * (선택) 이 옵션으로 streamChat 을 부르면 실제로 어떤 도구 요청이 나가는가 — 외부 도구 판정이 쓴다(외부 하네스 P1).
     * 구현하지 않은 어댑터는 판정 대상이 아니다(기존 동작 그대로).
     */
    describeToolWire?(opts: Pick<ChatStreamOptions, 'tools' | 'tool_choice'> & Partial<Pick<ChatStreamOptions, 'modelId' | 'sendToolChoice'>>): ProviderToolWire;
}

/**
 * 'provider:model' fullId 파싱.
 * 첫 콜론 기준 분리, 이후 콜론은 모두 model id 에 포함 (모델 태그 호환).
 * provider id alias/normalize 없음 — 입력 그대로 반환됩니다.
 *
 * @example
 *   parseFullModelId('local-llm:qwen3.6-35b-a3b') → { providerId: 'local-llm', modelId: 'qwen3.6-35b-a3b' }
 *   parseFullModelId('openrouter:anthropic/claude-opus-4.5') → { providerId: 'openrouter', modelId: 'anthropic/claude-opus-4.5' }
 *
 * @throws Error if format is invalid
 */
export function parseFullModelId(fullId: string): { providerId: string; modelId: string } {
    const idx = fullId.indexOf(':');
    if (idx <= 0 || idx === fullId.length - 1) {
        throw new Error(`Invalid model id format: ${fullId} (expected 'provider:model')`);
    }
    const providerId = fullId.slice(0, idx);
    const modelId = fullId.slice(idx + 1);
    return { providerId, modelId };
}

/**
 * provider id 와 model id 를 결합하여 router 레벨 fullId 생성.
 */
export function buildFullModelId(providerId: string, modelId: string): string {
    return `${providerId}:${modelId}`;
}
