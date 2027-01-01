/**
 * OpenAI 호환 요청의 도구 대화 — 도구를 스스로 실행하는 클라이언트가 보낸 대화를 차례·id·인자까지 그대로 모델에 넘기기 위한 공용 조각.
 *
 * 기본 모드(chat/external-tool-calling)와 원본 호출 모드(routes/openai-compat-raw)가 함께 쓴다.
 *
 * @module chat/tool-conversation
 */
import type { ModelOptions, ToolCall } from '../llm/types';
import type { OpenAIToolCall } from './request-handler-types';

/** 이력 한 줄 — 도구 대화가 아니면 도구 필드가 없다 */
export interface ChatHistoryEntry {
    role: string;
    content: string;
    images?: string[];
    tool_calls?: Array<{ id?: string; type: string; function: { name: string; arguments: string } }>;
    tool_call_id?: string;
}

/** 도구 대화일 때만 채운다. `history` 에는 마지막 사용자 글만 빠져 있고 그 뒤의 도구 차례까지 들어 있다. */
export interface ToolConversation {
    /** 마지막 사용자 글이 들어갈 `history` 안의 자리. 사용자 글이 없는 대화면 null — 만들어 넣지 않는다 */
    userAt: number | null;
    /** 마지막 사용자 글에 이미 답하는 중이다(뒤에 assistant·tool 이 있다) — 새로 저장할 사용자 글이 없다 */
    continuing: boolean;
    /** 클라이언트가 준 생성 설정. 주지 않은 값은 키도 없다 */
    options?: Pick<ModelOptions, 'temperature' | 'num_predict' | 'top_p' | 'stop'>;
}

/** 인자 JSON 이 깨졌거나 객체가 아니면 빈 인자로 보낸다 — 한 줄 때문에 대화 전체를 거절하지 않는다 */
function parseArguments(raw: unknown): Record<string, unknown> {
    let value = raw;
    if (typeof raw === 'string') {
        try { value = JSON.parse(raw) as unknown; } catch { return {}; }
    }
    return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

/** 클라이언트가 보낸 assistant.tool_calls → 내부 형식. id 는 짝이 되는 tool 결과가 가리키므로 그대로 둔다 */
export function toHistoryToolCalls(calls: NonNullable<ChatHistoryEntry['tool_calls']>): ToolCall[] {
    return calls.map((c) => ({
        ...(c.id ? { id: c.id } : {}),
        type: 'function',
        function: { name: c.function.name, arguments: parseArguments(c.function.arguments) },
    }));
}

/**
 * PURE: 출력이 잘려 인자가 불완전한 호출을 뺀다. 어댑터는 깨진 인자를 `{}` 로 바꿔 주므로 그대로 내보내면 클라이언트가 빈 인자로 실행한다.
 * 출력 상한에 닿은 턴의 **마지막** 호출이 빈 인자면 인자가 오기 전에 잘린 것으로 본다(인자 없는 호출과 구분할 수 없어 안전한 쪽).
 * 하나라도 빠졌으면 상류가 다른 사유를 줬어도 finish 는 length 다 — 도구 호출이 완성됐다는 tool_calls 로 끝내지 않는다.
 */
export function dropIncompleteCalls(
    calls: Array<{ call: OpenAIToolCall; invalid: boolean }>, hitLimit: boolean,
): { toolCalls: OpenAIToolCall[]; finishReason: 'length' | 'tool_calls' | 'stop' } {
    const complete = calls.filter(({ call, invalid }, i) =>
        !invalid && !(hitLimit && i === calls.length - 1 && call.function.arguments === '{}'));
    const cut = hitLimit || complete.length < calls.length;
    return { toolCalls: complete.map(({ call }) => call), finishReason: cut ? 'length' : complete.length > 0 ? 'tool_calls' : 'stop' };
}
