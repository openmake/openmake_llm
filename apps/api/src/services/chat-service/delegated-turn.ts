/**
 * 작업을 맡긴 턴의 마무리 — 위임 도구가 작업을 만든 뒤 할 일을 한곳에 모은다.
 *
 *  1. 작업 id 를 요청 컨텍스트에 남긴다(delegated-task-record → REST 응답 agent_tasks).
 *  2. 작업 카드를 그리는 클라이언트면 작업이 시작됐음을 알린다(system_event) — 카드가 있어야 진행·승인·결과 파일이 보인다.
 *  3. 그 클라이언트에는 이 턴의 답변을 정해 준다(prompts/chat-delegated-answer) — 모델에게 이어 쓰게 하지 않는다.
 *     카드가 없는 곳(REST·iOS·디스코드)은 종전대로 모델이 도구 결과를 받아 답한다 — 정해진 안내의 카드·링크가 닿지 않는다.
 *  4. 다음 턴 이력에는 도구를 부른 턴으로 되살린다 — 글로 남기면 모델이 도구 없이 그 모양을 흉내 낸다.
 *
 * @module services/chat-service/delegated-turn
 */
import type { ChatMessage } from '../../llm';
import type { ChatStreamResult } from '../../providers/i-provider';
import { getDelegatedAnswer, splitDelegatedAnswer } from '../../prompts/chat-delegated-answer';
import { DELEGATE_AGENT_TASK_TOOL_NAME } from './orchestration-dispatch';
import { recordDelegatedTask, type DelegatedTaskRecord } from './delegated-task-record';

/** 채팅에서 맡긴 작업이 시작됐다는 메타 이벤트 — 웹 use-chat-socket 이 작업 카드를 만든다 */
export const AGENT_TASK_STARTED_EVENT = 'agent_task_started';

/** 위임 도구 결과(orchestration-dispatch) — 작업이 만들어졌거나 이미 있을 때만 읽힌다 */
interface DelegationResult {
    task_id: string;
    status: string;
    needs_approval?: boolean;
    attachments?: { files?: unknown };
}

function parseDelegation(result: string): DelegationResult | null {
    try {
        const parsed = JSON.parse(result) as DelegationResult | null;
        return parsed && typeof parsed === 'object' && typeof parsed.task_id === 'string' && parsed.task_id ? parsed : null;
    } catch {
        return null; // 'Error: …' — 위임하지 못했다. 모델이 까닭을 설명한다
    }
}

/** 위임 결과를 알리고 이 턴의 답변을 돌려준다. 위임 도구가 아니거나 작업이 만들어지지 않았거나 카드를 못 그리는 클라이언트면 undefined */
export function settleDelegation(p: {
    ctx: { delegatedTasks?: DelegatedTaskRecord[] };
    /** 클라이언트가 작업 카드를 그리는가(WS taskCards) */
    taskCards: boolean;
    /** 사용자가 웹 검색을 켰지만 위임이 확정돼 검색하지 않은 턴인가 — 답변이 알린다 */
    webSearchOn?: boolean;
    /**
     * 작업 목표가 사용자가 친 글 그대로인가(isTypedGoal) — 웹이 카드에 까닭과 "채팅으로 다시 보내기" 를 보인다.
     * 값은 첨부가 없어도 'file'(파일을 만들라는 글) 하나다. 웹은 이 값일 때만 단추를 그리므로 나누려면 웹과 함께 바꾼다.
     */
    typedGoal?: boolean;
    name: string;
    args: Record<string, unknown>;
    result: string;
    lang: string | undefined;
    onSystemEvent?: (event: { type: string; message: string; metadata?: Record<string, unknown> }) => void;
}): string | undefined {
    if (p.name !== DELEGATE_AGENT_TASK_TOOL_NAME) return undefined;
    const made = parseDelegation(p.result);
    if (!made) return undefined;
    recordDelegatedTask(p.ctx, p.name, p.args, p.result);
    if (!p.taskCards) return undefined;
    const goal = String(p.args.goal ?? '').trim();
    p.onSystemEvent?.({ type: AGENT_TASK_STARTED_EVENT, message: '', metadata: { taskId: made.task_id, goal, status: made.status, ...(p.typedGoal ? { autoDelegated: 'file' } : {}) } });
    const files = Array.isArray(made.attachments?.files) ? made.attachments.files.filter((f): f is string => typeof f === 'string') : [];
    return getDelegatedAnswer({ taskId: made.task_id, goal, status: made.status, attachments: files, needsApproval: made.needs_approval !== false, webSearchOn: p.webSearchOn === true }, p.lang);
}

/** 맡긴 턴의 최종 결과 — 모델이 도구를 부르기 전에 쓴 글은 이미 화면에 나갔으므로 앞에 두고, 답변을 잇는다 */
export function delegatedResult(result: ChatStreamResult, answer: string, onToken: (token: string, thinking?: string) => void): ChatStreamResult {
    const before = result.content ?? '';
    const appended = `${before.trim() ? '\n\n' : ''}${answer}`;
    onToken(appended, undefined);
    return { ...result, content: `${before}${appended}`, toolCalls: [], finishReason: 'stop' };
}

/** PURE: 이력의 맡긴 턴 답변을 도구를 부른 턴으로 되살린다. 그 답변이 아니면 null. 도구를 모르는 모델에게는 사실만 한 줄로 준다. */
export function delegatedTurn(p: { answer: string; at: number; asked?: { role: string; content: string }; toolCalling: boolean }): ChatMessage[] | null {
    const split = splitDelegatedAnswer(p.answer);
    if (!split) return null;
    const result = JSON.stringify({ task_id: split.taskId, status: 'delegated' });
    if (!p.toolCalling) return [{ role: 'assistant', content: [split.before, `[agent task] ${result}`].filter(Boolean).join('\n\n') }];
    const id = `call_history_${p.at}_task`;
    return [
        {
            role: 'assistant', content: split.before,
            tool_calls: [{ type: 'function', id, function: { name: DELEGATE_AGENT_TASK_TOOL_NAME, arguments: { goal: p.asked?.role === 'user' ? p.asked.content : '' } } }],
        },
        { role: 'tool', content: result, tool_name: DELEGATE_AGENT_TASK_TOOL_NAME, tool_call_id: id },
    ];
}
