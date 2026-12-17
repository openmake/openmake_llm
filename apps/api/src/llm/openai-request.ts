/**
 * OpenAI 호환 요청 변환 — ChatRequest(messages·tools·format·options) → Chat Completions 요청 필드.
 * stream-parser 에서 분리(파일 크기 가드). 원래 경로(`./stream-parser`)에서도 re-export 된다.
 *
 * @module llm/openai-request
 */
import type {
    ChatMessage,
    ChatRequest,
    ToolDefinition,
    FormatOption,
} from './types';
import { buildImageDataUrl } from '../utils/image-mime';
import { capPromptImages, resolvePromptImageCap } from './prompt-image-cap';
import { LOCAL_PRESERVE_THINKING_ENABLED } from '../config/llm-parameters';
import { createLogger } from '../utils/logger';
import type { ToolNameCodec } from '../providers/tool-name-codec';

const log = createLogger('OpenAIRequest');

/**
 * FormatOption → vLLM/OpenAI response_format 변환.
 * vLLM 지원 타입: json_object | json_schema | structural_tag | text (docs.vllm.ai 2026-03 기준).
 */
export function toResponseFormat(f: FormatOption | undefined): Record<string, unknown> | undefined {
    if (!f) return undefined;
    if (f === 'json') return { type: 'json_object' };
    return {
        type: 'json_schema',
        json_schema: {
            name: 'response',
            schema: {
                type: 'object',
                properties: f.properties,
                ...(f.required && { required: f.required }),
                // strict 모드 필수 — 누락하면 OpenAI 계열이 스키마를 강제하지 않는다(실측 2026-08-24).
                ...(f.additionalProperties !== undefined
                    ? { additionalProperties: f.additionalProperties }
                    : {}),
            },
            strict: true,
        },
    };
}

/** reasoning_details 를 되돌려 보내는 공급자 — 그 밖(로컬·다른 외부)은 모르는 메시지 필드를 거절할 수 있어 싣지 않는다(#1657) */
export const REASONING_DETAILS_PROVIDER = 'openrouter';

/**
 * @param opts.codec 도구 이름 코덱(요청 1회분) — 주면 assistant.tool_calls 의 이름을 tools 와 같은 규칙으로 인코딩한다.
 *   wire 의 tool 메시지는 tool_call_id 만 싣고 이름 필드가 없다.
 */
export function toOpenAIMessages(messages: ChatMessage[], modelId?: string, opts?: { providerId?: string; codec?: ToolNameCodec }): unknown[] {
    const codec = opts?.codec;
    // 로컬 vLLM `--limit-mm-per-prompt` 페어 — history 포함 총량을 상한에 맞춘다(초과 시 400).
    // 상한(프로필 maxPromptImages > 전역, env 명시가 우선)은 resolvePromptImageCap 한 곳에서 정한다.
    const { messages: capped } = capPromptImages(messages, resolvePromptImageCap(modelId));
    return capped.map((m, idx) => {
        if (m.role === 'tool') {
            return {
                role: 'tool',
                content: m.content,
                // 진짜 id 우선 — 직전 assistant.tool_calls[].id 와 일치해야 vLLM/OpenAI spec 준수.
                // fallback 으로 tool_name 또는 tool_${idx} 사용 (외부 입력 history 호환).
                tool_call_id: m.tool_call_id ?? m.tool_name ?? `tool_${idx}`,
            };
        }
        if (m.images && m.images.length > 0 && (m.role === 'user' || m.role === 'system')) {
            const blocks: unknown[] = [];
            if (m.content) blocks.push({ type: 'text', text: m.content });
            for (const img of m.images) {
                // MIME 하드코드 제거 (2026-05-19): magic number 기반 추론으로 통일.
                // 이전 'data:image/png;base64,...' hardcode 가 JPEG/WebP/GIF 첨부 시
                // vLLM Vision payload 부정확 → buildImageDataUrl 공용 helper 사용.
                const url = buildImageDataUrl(img);
                // 2차 방어 — 유입 지점이 data URL 로 바꾸므로 정상 경로에서는 일어나지 않는다
                if (!url) { log.warn('지원하지 않는 이미지 입력 형식을 건너뜀'); continue; }
                blocks.push({ type: 'image_url', image_url: { url } });
            }
            return { role: m.role, content: blocks };
        }
        // 도구 루프 reasoning 보존 — Qwen3.8 template(preserve_thinking) 이 다음 턴에 재주입한다.
        const reasoning = LOCAL_PRESERVE_THINKING_ENABLED && m.role === 'assistant' && m.thinking
            ? { reasoning_content: m.thinking } : {};
        // 응답이 준 추론 블록(OpenRouter reasoning_details)을 그대로 되돌린다 — 대상이 openrouter 이고 값이 있을 때만(#1657).
        const details = opts?.providerId === REASONING_DETAILS_PROVIDER && m.role === 'assistant' && m.reasoning_details?.length
            ? { reasoning_details: m.reasoning_details } : {};
        if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
            return {
                role: 'assistant',
                content: m.content || '',
                ...reasoning,
                ...details,
                tool_calls: m.tool_calls.map((tc, i) => ({
                    // 진짜 id (vLLM 발급) 우선, 누락 시에만 합성 fallback.
                    id: tc.id ?? `call_${tc.function.name}_${i}`,
                    type: 'function' as const,
                    // 응답이 준 불투명 값(Gemini 3 thought signature 등)을 그대로 되돌린다 — 없으면 키도 없다.
                    ...(tc.extra_content && { extra_content: tc.extra_content }),
                    function: {
                        // 이력의 tool_calls 도 요청 방향이라 tools 와 같은 이름으로 내보낸다(대화에는 원래 이름이 남는다).
                        name: codec ? codec.register(tc.function.name) : tc.function.name,
                        arguments: JSON.stringify(tc.function.arguments ?? {}),
                    },
                })),
            };
        }
        return { role: m.role, content: m.content, ...reasoning, ...details };
    });
}

export function toOpenAITools(tools: ToolDefinition[], codec?: ToolNameCodec): unknown[] {
    return tools.map((t) => ({
        type: 'function',
        function: {
            // `server::tool` 등 OpenAI 함수 이름 규약 밖 문자는 이 경계에서만 인코딩한다(providers/tool-name-codec)
            name: codec ? codec.register(t.function.name) : t.function.name,
            description: t.function.description,
            parameters: t.function.parameters,
            ...(t.function.strict !== undefined && { strict: t.function.strict }),
        },
    }));
}

/**
 * wire 요청 하나의 `tools`·`tool_choice` — 코덱에 tools → 지정한 tool_choice 순으로 이름을 등록한다(이력은 그 뒤 toOpenAIMessages 가
 * 같은 코덱으로). providers/openai-compat-provider 와 같은 순서·규칙이다. 도구가 없으면 tool_choice 도 싣지 않는다(종전과 같다).
 * LLMClient 경로의 코덱은 stream-parser 의 요청 하나에 한 번뿐이고, provider 계층(openai-compat·chatgpt-oauth)은 LLMClient 를
 * 거치지 않으므로 한 요청의 이름이 두 번 인코딩되지 않는다.
 */
export function toWireToolFields(request: Pick<ChatRequest, 'tools' | 'tool_choice'>, codec: ToolNameCodec): Record<string, unknown> {
    if (!request.tools) return {};
    const choice = request.tool_choice;
    const tools = toOpenAITools(request.tools, codec);
    const wireChoice = choice && typeof choice === 'object'
        ? { type: 'function' as const, function: { name: codec.register(choice.function.name) } }
        : choice;
    return { tools, ...(wireChoice !== undefined && { tool_choice: wireChoice }) };
}

/**
 * ModelOptions → OpenAI 호환 요청 파라미터.
 *
 * ⚠️ 이름 매핑 주의 (라이브 실측 2026-08-23, LiteLLM 게이트웨이 경유):
 *   - `repeat_penalty`(내부 이름, Ollama 시절 유산)는 vLLM 이 **모르는 필드**라 그대로
 *     보내면 조용히 무시된다. 반복 억제를 켜려면 `repetition_penalty` 로 보내야 한다.
 *     실증: 같은 프롬프트에 repetition_penalty=2.0 은 출력이 바뀌고, repeat_penalty=2.0 은
 *     기본값과 **완전히 동일**했다. 그동안 이 옵션은 매핑 자체가 없어 전송되지도 않았다.
 *   - `top_k`·`repetition_penalty` 는 OpenAI 표준이 아닌 vLLM 확장이다. 운영 게이트웨이는
 *     둘 다 수용(200 확인)하지만, 표준만 받는 백엔드로 바꾸면 400 이 날 수 있다.
 */
export function applyOptionsToRequest(options?: ChatRequest['options']): Record<string, unknown> {
    if (!options) return {};
    const params: Record<string, unknown> = {};
    if (options.temperature !== undefined) params.temperature = options.temperature;
    if (options.top_p !== undefined) params.top_p = options.top_p;
    if (options.top_k !== undefined) params.top_k = options.top_k;
    if (options.num_predict !== undefined) params.max_tokens = options.num_predict;
    if (options.seed !== undefined) params.seed = options.seed;
    if (options.stop !== undefined) params.stop = options.stop;
    // OpenAI/vLLM native penalty 파라미터 (presence_penalty / frequency_penalty).
    if (options.presence_penalty !== undefined) params.presence_penalty = options.presence_penalty;
    if (options.frequency_penalty !== undefined) params.frequency_penalty = options.frequency_penalty;
    // 내부 repeat_penalty → vLLM repetition_penalty (위 주석 참고).
    if (options.repeat_penalty !== undefined) params.repetition_penalty = options.repeat_penalty;
    return params;
}
