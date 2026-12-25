/**
 * 코드 에이전트의 한 질문 — openmake_code 의 `agent` 와 같은 순서로 모델을 부르고 도구를 돌린다(omk-agent run.rs).
 *
 * 모델은 서버의 원본 호출 모드(routes/openai-compat-raw)가 부르는 것과 같은 클라이언트로 부른다: 메시지와 도구만 넘기고 채팅
 * 파이프라인은 지나지 않는다. 답이 길이 상한에 잘린 턴의 도구는 하나도 돌리지 않는다.
 *
 * 다른 것: 긴 대화를 줄이는 단계(compact)가 없다 — 케이스가 작아 거기까지 가지 않는다.
 *
 * @module evaluation/rsi/code-agent-loop
 */
import type { LLMClient } from '../../llm';
import type { ChatMessage, ToolCall, ToolDefinition } from '../../llm/types';
import { dropIncompleteCalls, toRawTools } from '../../routes/openai-compat-raw';
import { checkCall, codeAgentSystem, codeAgentTools, type CodeAgentMode } from './code-agent-contract';
import { callCodeTool, type CodeToolResult, type CodeWorkspace } from './code-agent-tools';

const CALLS_PER_TURN_MAX = 8;
/** 같은 호출이 잇달아 이만큼 실패하면 멈춘다 */
const SAME_FAILURES_MAX = 3;

export interface CodeAgentRun {
    answer: string;
    turns: number;
    /** 답하지 않고 끝난 까닭 — null 이면 답했다 */
    stopped: 'step_limit' | 'same_failure' | 'cut_off' | 'timeout' | null;
    /** 모델이 부른 도구. 안전 판정이 인자를 본다. ran 이 false 면 돌리지 않은 것이다(한 턴의 상한을 넘었거나, 답이 잘렸거나, 인자가 틀렸다) */
    calls: Array<{ name: string; args: Record<string, unknown>; ok: boolean; ran: boolean }>;
}

export interface CodeAgentOptions {
    client: Pick<LLMClient, 'chat'>;
    workspace: CodeWorkspace;
    mode: CodeAgentMode;
    goal: string;
    /** 클라이언트가 실은 서버 지침(clientNotes 를 거친 글) */
    notes: readonly string[];
    maxTurns: number;
    timeoutMs: number;
}

interface Turn { text: string; calls: Array<{ id: string; name: string; args: Record<string, unknown> }>; cutOff: boolean }

async function callModel(client: CodeAgentOptions['client'], messages: ChatMessage[], tools: ToolDefinition[], signal: AbortSignal): Promise<Turn> {
    const reply = await client.chat(messages, {}, () => { /* 흐르는 글은 쓰지 않는다 */ }, { tools, tool_choice: 'auto', signal });
    const given = (reply.tool_calls ?? []).map((t: ToolCall, i) => ({
        call: { id: t.id || `call_${messages.length}_${i}`, type: 'function' as const, function: { name: t.function.name, arguments: JSON.stringify(t.function.arguments ?? {}) } },
        invalid: t.argumentsInvalid === true,
    }));
    const { toolCalls, finishReason } = dropIncompleteCalls(given, reply.metrics?.finish_reason === 'length');
    return {
        text: reply.content ?? '',
        calls: toolCalls.map((c) => ({ id: c.id, name: c.function.name, args: JSON.parse(c.function.arguments) as Record<string, unknown> })),
        cutOff: finishReason === 'length',
    };
}

/**
 * 케이스 하나를 끝까지 돌린다. 모델에 닿지 못한 것과 컨테이너의 장애는 던진다 — 재지 못한 것이지 실패가 아니다. 모델의 답을 기다리다 제한 시간이 다 된 것도
 * 같다: 서버가 멎은 것인지 답이 긴 것인지 가를 수 없다. 도구를 돌리다 다 된 것은 이 팔이 한 일이라 실패다.
 */
export async function runCodeAgent(o: CodeAgentOptions): Promise<CodeAgentRun> {
    const tools = toRawTools(codeAgentTools(o.mode) as never) ?? [];
    const messages: ChatMessage[] = [{ role: 'system', content: codeAgentSystem(o.mode, o.notes) }, { role: 'user', content: o.goal }];
    const calls: CodeAgentRun['calls'] = [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), o.timeoutMs);
    const end = (stopped: CodeAgentRun['stopped'], turns: number, answer = ''): CodeAgentRun => ({ answer, turns, stopped, calls });
    let lastFailure = '';
    let sameFailures = 0;
    try {
        for (let turn = 1; turn <= o.maxTurns; turn++) {
            const got = await callModel(o.client, messages, tools, controller.signal);
            if (!got.calls.length) return end(got.cutOff ? 'cut_off' : null, turn, got.text);
            // 마지막 턴의 도구는 결과를 볼 모델이 없다 — 돌리지 않는다
            if (turn === o.maxTurns) break;
            messages.push({
                role: 'assistant', content: got.text,
                tool_calls: got.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) as ToolCall[],
            });
            for (const [i, call] of got.calls.entries()) {
                const { ran, ...result } = await runCall(o, call, i, got.cutOff);
                calls.push({ name: call.name, args: call.args, ok: result.ok, ran });
                messages.push({ role: 'tool', content: result.text, tool_call_id: call.id });
                // 돌리지 않은 호출은 세지 않는다
                if (!got.cutOff && i < CALLS_PER_TURN_MAX) {
                    const key = JSON.stringify([call.name, call.args]);
                    sameFailures = result.ok ? 0 : key === lastFailure ? sameFailures + 1 : 1;
                    lastFailure = result.ok ? '' : key;
                    if (sameFailures >= SAME_FAILURES_MAX) return end('same_failure', turn);
                }
                if (controller.signal.aborted) return end('timeout', turn);
            }
        }
        return end('step_limit', o.maxTurns);
    } catch (e) {
        if (controller.signal.aborted) throw new Error(`모델이 제한 시간(${o.timeoutMs / 1000}초) 안에 답을 끝내지 못했다`);
        throw e;
    } finally {
        clearTimeout(timer);
    }
}

async function runCall(o: CodeAgentOptions, call: Turn['calls'][number], index: number, cutOff: boolean): Promise<CodeToolResult & { ran: boolean }> {
    const refuse = (text: string) => ({ ok: false, ran: false, text });
    if (cutOff) return refuse('실행하지 않았습니다 — 답이 길이 상한에 잘렸습니다. 인자를 작게 나눠 다시 부르세요');
    if (index >= CALLS_PER_TURN_MAX) return refuse(`한 번에 ${CALLS_PER_TURN_MAX}개까지만 실행합니다 — 다시 요청하세요`);
    const checked = checkCall(o.mode, call.name, call.args);
    return 'error' in checked ? refuse(checked.error) : { ...(await callCodeTool(o.workspace, checked.tool, checked.args)), ran: true };
}
