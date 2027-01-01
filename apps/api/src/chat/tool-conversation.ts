/**
 * OpenAI 호환 요청의 도구 대화 — 도구를 스스로 실행하는 클라이언트가 보낸 대화를 차례·id·인자까지 그대로 모델에 넘기기 위한 공용 조각.
 *
 * 기본 모드(chat/external-tool-calling)와 원본 호출 모드(routes/openai-compat-raw)가 함께 쓴다.
 *
 * @module chat/tool-conversation
 */
import { createHash } from 'crypto';
import type { ModelOptions, ToolCall, UsageMetrics } from '../llm/types';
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
    /** 마지막 사용자 글의 열쇠. 사용자 글이 없으면 null */
    questionKey: string | null;
    /** 이 요청이 결과를 가져온 도구 호출의 열쇠(issuedCallsKey). 결과를 가져오지 않았으면 null. 클라이언트의 말이라 서버가 내준 호출인지 확인해서 쓴다 */
    answeredCallsKey: string | null;
    /** 클라이언트가 준 생성 설정. 주지 않은 값은 키도 없다 */
    options?: Pick<ModelOptions, 'temperature' | 'num_predict' | 'top_p' | 'stop'>;
}

/**
 * 질문의 열쇠 — 그 질문까지의 사용자 글과, 마지막 글의 원문(그림 포함)으로 정한다. 같은 질문을 도구 결과로 이어 가는 동안 같다.
 * 시스템 글·답·도구 결과는 넣지 않는다 — 차례마다 바뀌거나 클라이언트가 줄여 보낼 수 있다.
 */
export function toolQuestionKey(earlierQuestions: readonly string[], lastContent: unknown): string {
    return `v1q:${createHash('sha256').update(JSON.stringify([earlierQuestions, lastContent])).digest('hex').slice(0, 40)}`;
}

/**
 * 한 질문에 답하며 서버가 내준 도구 호출 묶음의 열쇠. 그 답의 행에 적어 두고(client_message_id), 결과를 가져온 요청이 오면 견주고 지운다.
 * 인자는 넣지 않는다 — 클라이언트가 JSON 을 다시 써서 보낼 수 있다.
 */
export function issuedCallsKey(questionKey: string, calls: ReadonlyArray<{ id?: string; function: { name: string } }>): string {
    return `v1c:${createHash('sha256').update(JSON.stringify([questionKey, calls.map((c) => [c.id ?? '', c.function.name])])).digest('hex').slice(0, 40)}`;
}

/** 마지막 사용자 글 뒤의 차례가 마지막 도구 호출 묶음의 결과를 모두 가져왔으면 그 열쇠 */
export function answeredCallsKey(
    questionKey: string, turns: ReadonlyArray<{ role: string; tool_calls?: ChatHistoryEntry['tool_calls']; tool_call_id?: string }>,
): string | null {
    const at = turns.map((t) => t.role === 'assistant' && !!t.tool_calls?.length).lastIndexOf(true);
    const calls = turns[at]?.tool_calls ?? [];
    const answered = new Set(turns.slice(at + 1).map((t) => (t.role === 'tool' ? t.tool_call_id : undefined)));
    return calls.length > 0 && calls.every((c) => !!c.id && answered.has(c.id)) ? issuedCallsKey(questionKey, calls) : null;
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

/** 로컬 모델의 턴이 도중에 끝났는가 — 상한에 닿았거나, 상류가 끝 이유를 주지 않은 채 스트림이 끝났다 */
export const isCutTurn = (metrics?: UsageMetrics): boolean => !metrics?.finish_reason || metrics.finish_reason === 'length';

/**
 * PURE: 출력이 잘려 인자가 불완전한 호출을 뺀다. 어댑터는 깨진 인자를 `{}` 로 바꿔 주므로 그대로 내보내면 클라이언트가 빈 인자로 실행한다.
 * 도중에 끝난 턴(출력 상한에 닿았거나, 상류가 끝났다고 하지 않은 채 스트림이 끝남)의 빈 인자 호출은 차례와 상관없이 인자가 오기 전에 잘린 것으로 본다(인자 없는 호출과 구분할 수 없어 안전한 쪽).
 * 하나라도 빠졌으면 상류가 다른 사유를 줬어도 finish 는 length 다 — 도구 호출이 완성됐다는 tool_calls 로 끝내지 않는다.
 */
export function dropIncompleteCalls(
    calls: Array<{ call: OpenAIToolCall; invalid: boolean }>, isCut: boolean,
): { toolCalls: OpenAIToolCall[]; finishReason: 'length' | 'tool_calls' | 'stop' } {
    const complete = calls.filter(({ call, invalid }) => !invalid && !(isCut && call.function.arguments === '{}'));
    const cut = isCut || complete.length < calls.length;
    return { toolCalls: complete.map(({ call }) => call), finishReason: cut ? 'length' : complete.length > 0 ? 'tool_calls' : 'stop' };
}
