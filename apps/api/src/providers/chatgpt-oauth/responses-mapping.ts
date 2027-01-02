/**
 * ============================================================
 * Responses API 매핑 — ChatMessage ↔ OpenAI Responses 변환
 * ============================================================
 *
 * Codex 백엔드(chatgpt.com/backend-api/codex)는 Chat Completions 가 아닌
 * **Responses API 전용**이다. 이 모듈은 IProvider 계약(ChatMessage/ToolDefinition/
 * ChatStreamCallbacks)과 Responses 요청/스트리밍 이벤트 사이의 순수 변환만 담당한다
 * (네트워크·SDK 의존 없음 — 단위 테스트 대상).
 *
 * @module providers/chatgpt-oauth/responses-mapping
 */
import { limitMetrics, type CallEnd } from '../../llm/call-limits';
import type { DeltaChannel } from '../../llm/stream-delta';
import type { ChatMessage, ToolDefinition, UsageMetrics } from '../../llm';
import type { ChatStreamCallbacks, ChatStreamResult } from '../i-provider';
import { inferImageMime } from '../../utils/image-mime';

/* ── 도구 이름 정규화 ──────────────────────────────────────── */

// ToolNameCodec 은 provider 중립 모듈로 이전했다(openai-compat 경로와 공유, 2026-09-06).
// Codex 가 "Chat Completions 보다 엄격하다" 던 종전 전제는 NVIDIA NIM 실측으로 반증됐다 —
// OpenAI 함수 이름 규약을 그대로 검증하는 Chat Completions 호환 endpoint 가 있다.
import { ToolNameCodec } from '../tool-name-codec';
import { readCachedPromptTokens } from '../../llm/cached-prompt-tokens';
export { ToolNameCodec };

/* ── 요청 변환 ─────────────────────────────────────────────── */

type ResponsesContentPart =
    | { type: 'input_text'; text: string }
    | { type: 'input_image'; image_url: string; detail: 'auto' }
    | { type: 'output_text'; text: string };

type ResponsesInputItem =
    | { type: 'message'; role: 'user' | 'assistant'; content: ResponsesContentPart[] }
    | { type: 'function_call'; call_id: string; name: string; arguments: string }
    | { type: 'function_call_output'; call_id: string; output: string };

interface ResponsesRequestParts {
    /** system 메시지 병합 — Responses 의 instructions 파라미터로 전달 */
    instructions?: string;
    input: ResponsesInputItem[];
}

/**
 * ChatMessage 히스토리 → Responses input 배열.
 * - system → instructions 로 분리 병합 (Codex 는 message role 대신 instructions 사용)
 * - user images → input_image 파트 (dataURL)
 * - assistant tool_calls → function_call 아이템
 * - tool 결과 → function_call_output 아이템
 */
export function toResponsesInput(
    messages: ChatMessage[],
    codec?: ToolNameCodec,
): ResponsesRequestParts {
    const systemParts: string[] = [];
    const input: ResponsesInputItem[] = [];

    for (const [idx, msg] of messages.entries()) {
        if (msg.role === 'system') {
            if (msg.content) systemParts.push(msg.content);
            continue;
        }

        if (msg.role === 'tool') {
            input.push({
                type: 'function_call_output',
                call_id: msg.tool_call_id ?? msg.tool_name ?? `tool_${idx}`,
                output: msg.content ?? '',
            });
            continue;
        }

        if (msg.role === 'assistant') {
            if (msg.content) {
                input.push({
                    type: 'message',
                    role: 'assistant',
                    content: [{ type: 'output_text', text: msg.content }],
                });
            }
            for (const [i, tc] of (msg.tool_calls ?? []).entries()) {
                input.push({
                    type: 'function_call',
                    call_id: tc.id ?? `call_${tc.function.name}_${i}`,
                    // 히스토리의 도구 이름도 tools 정의와 같은 정규화를 거쳐야 매칭된다
                    name: codec ? codec.register(tc.function.name) : tc.function.name,
                    arguments: JSON.stringify(tc.function.arguments ?? {}),
                });
            }
            continue;
        }

        // user
        const parts: ResponsesContentPart[] = [];
        if (msg.content) parts.push({ type: 'input_text', text: msg.content });
        for (const img of msg.images ?? []) {
            const url = img.startsWith('data:')
                ? img
                : `data:${inferImageMime(img)};base64,${img}`;
            parts.push({ type: 'input_image', image_url: url, detail: 'auto' });
        }
        if (parts.length > 0) {
            input.push({ type: 'message', role: 'user', content: parts });
        }
    }

    return {
        ...(systemParts.length > 0 ? { instructions: systemParts.join('\n\n') } : {}),
        input,
    };
}

/**
 * ToolDefinition (Chat Completions nested) → Responses flat function 스키마.
 * codec 전달 시 Codex 허용 패턴으로 이름을 정규화한다.
 */
export function toResponsesTools(
    tools: ToolDefinition[],
    codec?: ToolNameCodec,
): Array<{
    type: 'function';
    name: string;
    description: string;
    parameters: unknown;
    strict: false;
}> {
    return tools.map((t) => ({
        type: 'function' as const,
        name: codec ? codec.register(t.function.name) : t.function.name,
        description: t.function.description,
        parameters: t.function.parameters,
        strict: false as const,
    }));
}

/** tool_choice — Chat Completions 형식 → Responses 형식 */
export function toResponsesToolChoice(
    choice: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } },
    codec?: ToolNameCodec,
): 'auto' | 'none' | 'required' | { type: 'function'; name: string } {
    if (typeof choice === 'string') return choice;
    return {
        type: 'function',
        name: codec ? codec.register(choice.function.name) : choice.function.name,
    };
}

/* ── 스트리밍 이벤트 수집 ──────────────────────────────────── */

/** PURE: 이벤트 하나가 나른 글 — 통로마다 */
export function eventParts(event: ResponsesStreamEvent): Partial<Record<DeltaChannel, string>> {
    if (typeof event.delta !== 'string') return {};
    return { [event.type.includes('reasoning') ? 'reasoning' : event.type.includes('function_call') ? 'tool' : 'content']: event.delta };
}

/** Responses SSE 이벤트 중 본 모듈이 소비하는 최소 형태 */
export interface ResponsesStreamEvent {
    type: string;
    delta?: string;
    item_id?: string;
    item?: {
        type?: string;
        id?: string;
        call_id?: string;
        name?: string;
        arguments?: string;
    };
    response?: {
        status?: string;
        incomplete_details?: { reason?: string } | null;
        usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } | null };
        error?: { message?: string } | null;
    };
}

/**
 * Responses 스트리밍 이벤트를 ChatStreamResult 로 누적하는 수집기.
 * 이벤트 스키마: OpenAI Responses API streaming events.
 */
export class ResponsesStreamCollector {
    private content = '';
    private thinking = '';
    private readonly toolBuffers = new Map<
        string,
        { callId: string; name: string; jsonBuffer: string; done: boolean }
    >();
    private usage: UsageMetrics = {};
    private finishReason: ChatStreamResult['finishReason'] = 'stop';
    private failure: string | null = null;
    /** 답의 끝을 알리는 이벤트를 받았는가 */
    private ended = false;

    /** 도구 이름 정규화 코덱 — 응답의 tool call 이름을 원래 이름으로 되돌린다 */
    constructor(private readonly codec?: ToolNameCodec) {}

    handleEvent(event: ResponsesStreamEvent, callbacks: ChatStreamCallbacks): void {
        switch (event.type) {
            case 'response.output_text.delta': {
                if (event.delta) {
                    this.content += event.delta;
                    callbacks.onToken?.(event.delta);
                }
                return;
            }
            case 'response.reasoning_summary_text.delta':
            case 'response.reasoning_text.delta': {
                if (event.delta) {
                    this.thinking += event.delta;
                    callbacks.onThinking?.(event.delta);
                }
                return;
            }
            case 'response.output_item.added': {
                const item = event.item;
                if (item?.type === 'function_call' && item.id) {
                    if (this.toolBuffers.size === 0) callbacks.onToolCallStart?.();
                    this.toolBuffers.set(item.id, {
                        callId: item.call_id ?? item.id,
                        name: item.name ?? '',
                        jsonBuffer: item.arguments ?? '',
                        done: false,
                    });
                }
                return;
            }
            case 'response.function_call_arguments.delta': {
                const buf = event.item_id ? this.toolBuffers.get(event.item_id) : undefined;
                if (buf && event.delta) buf.jsonBuffer += event.delta;
                return;
            }
            case 'response.output_item.done': {
                const item = event.item;
                if (item?.type === 'function_call') {
                    const key = item.id ?? '';
                    const buf = this.toolBuffers.get(key) ?? {
                        callId: item.call_id ?? key,
                        name: item.name ?? '',
                        jsonBuffer: '',
                        done: false,
                    };
                    // done 이벤트의 완성 arguments 가 있으면 델타 누적보다 우선
                    if (item.arguments) buf.jsonBuffer = item.arguments;
                    if (item.name) buf.name = item.name;
                    if (item.call_id) buf.callId = item.call_id;
                    buf.done = true;
                    this.toolBuffers.set(key || buf.callId, buf);
                }
                return;
            }
            case 'response.completed':
            case 'response.incomplete': {
                this.ended = true;
                const usage = event.response?.usage;
                const cached = readCachedPromptTokens(usage);
                this.usage = {
                    prompt_tokens: usage?.input_tokens || undefined,
                    completion_tokens: usage?.output_tokens || undefined,
                    ...(cached !== undefined ? { cached_prompt_tokens: cached } : {}),
                };
                if (event.response?.incomplete_details?.reason === 'max_output_tokens') {
                    this.finishReason = 'length';
                }
                callbacks.onUsage?.(this.usage);
                return;
            }
            case 'response.failed':
            case 'error': {
                this.failure =
                    event.response?.error?.message ?? 'Responses 스트림 실패 (원인 미상)';
                return;
            }
            default:
                return; // 알 수 없는 이벤트는 무시 (스키마 전방 호환)
        }
    }

    /** 스트림 실패 이벤트 발생 여부 — 발생 시 메시지 반환 */
    getFailure(): string | null {
        return this.failure;
    }

    private toolText(): string {
        return [...this.toolBuffers.values()].map((buf) => buf.name + buf.jsonBuffer).join('');
    }

    /** 지금까지 받은 글·추론·도구 호출 조각 — 도중에 실패한 호출이 쓴 토큰을 어림할 때 쓴다 */
    receivedText(): string {
        return this.thinking + this.content + this.toolText();
    }

    /**
     * finishReason 은 도구 호출이나 중단이 있으면 길이 상한을 가리고, 중단이면 답이 다 왔는지도 가린다. 이 API 에는 finish_reason 이 없어
     * 그 둘만 다른 어댑터와 같은 이름으로 싣는다. 정상 종료는 싣지 않는다 — 끝 이유를 아는 모델에만 켜지는 동작이 따라 켜진다.
     */
    private upstreamEnd(aborted: boolean, calledTools: boolean): { upstreamFinishReason?: string } {
        if (this.finishReason === 'length') return { upstreamFinishReason: 'length' };
        return aborted && this.ended ? { upstreamFinishReason: calledTools ? 'tool_calls' : 'stop' } : {};
    }

    /** limited — 상한이 끝낸 답(llm/call-limits). 쓰다 만 도구 호출을 버리고 길이로 끝난 답으로 돌려준다 */
    finalize(callbacks: ChatStreamCallbacks, aborted: boolean, limited?: { by: CallEnd; tokens: number }): ChatStreamResult {
        if (limited && !this.ended) {
            const usage = limitMetrics(this.usage, limited.by, limited.tokens);
            callbacks.onUsage?.(usage);
            return { content: this.content, ...(this.thinking ? { thinking: this.thinking } : {}), usage, finishReason: 'length' };
        }
        const toolCalls: NonNullable<ChatStreamResult['toolCalls']> = [];
        for (const buf of this.toolBuffers.values()) {
            let args: unknown = {};
            let invalid = this.finishReason === 'length' && !buf.done; // 길이로 끝났으면 완료가 확인된 호출만 쓴다 — 인자가 읽혀도 더 올 것이 있었다
            try {
                args = buf.jsonBuffer ? JSON.parse(buf.jsonBuffer) : {};
            } catch {
                // 파싱 실패 시 {} 강등 — openai-compat-provider 와 동일 정책
                invalid = true;
            }
            const call = {
                id: buf.callId,
                // 정규화된 이름 → 원래 이름 복원 (도구 dispatch 는 원래 이름 기준)
                name: this.codec ? this.codec.restore(buf.name) : buf.name,
                args,
                ...(invalid && { argumentsInvalid: true }),
            };
            toolCalls.push(call);
            callbacks.onToolCall?.(call);
        }

        return {
            content: this.content,
            ...(this.thinking ? { thinking: this.thinking } : {}),
            ...(toolCalls.length > 0 ? { toolCalls } : {}),
            usage: this.usage,
            ...(aborted && toolCalls.length > 0 && { cutToolText: this.toolText() }),
            finishReason: aborted
                ? 'aborted'
                : toolCalls.length > 0
                    ? 'tool_calls'
                    : this.finishReason,
            ...this.upstreamEnd(aborted, toolCalls.length > 0),
            ...(!this.ended && { endedEarly: true }),
        };
    }
}
