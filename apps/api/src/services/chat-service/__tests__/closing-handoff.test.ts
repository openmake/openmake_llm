/**
 * 시간·횟수로 도구를 끄는 턴 — 위임 도구가 있던 턴이면 그것만은 남기고, 맡기라는 말을 넣는다.
 * 채팅에서는 문서 파일을 만들 수 없는데 맡길 길까지 끄면 "시간이 초과돼 만들지 못했다, 짧게 다시 보내 달라"로 끝났다(운영 2026-12-26).
 */
const mockRunOrchestrationTool = jest.fn();
jest.mock('../orchestration-dispatch', () => ({
    ...jest.requireActual('../orchestration-dispatch'),
    runOrchestrationTool: (p: unknown) => mockRunOrchestrationTool(p),
}));
const mockExecuteTool = jest.fn();
jest.mock('../../../runtime-ports/tool-runtime', () => {
    const actual = jest.requireActual('../../../runtime-ports/tool-runtime');
    return { ...actual, getToolRuntime: () => ({ ...actual.getToolRuntime(), executeTool: mockExecuteTool, normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }) }) };
});

import type { ChatMessage } from '../../../llm';
import { AGENT_LOOP_LIMITS, LOOP_DETECTION } from '../../../config/runtime-limits';
import { CLOSING_HANDOFF_NUDGE } from '../../../prompts/chat-delegate-task';
import type { ResolvedProvider } from '../../../providers/provider-router';
import type { ChatMessageRequest } from '../../chat-service-types';
import { DELEGATE_AGENT_TASK_TOOL_NAME as DELEGATE } from '../orchestration-dispatch';
import { streamFromExternalProvider } from '../external-fallback';

/** 위임 도구가 보이지만 서버가 확정하지는 않는 요청(확정은 웹소켓 처리부가 req.delegation 으로 싣는다) */
const FILE_REQUEST = '이 자료를 정리해서 엑셀 파일로 만들어줘';
const GOAL = '자료를 정리한 엑셀 파일';
const FINAL = '모은 정보로 쓴 답변입니다.';
const CLOSED = /추가 도구 호출 없이|더 검색하지 말고/;

interface Seen { messages: ChatMessage[]; tools: string[]; thinking: unknown }
type Call = { name: string; args: Record<string, unknown> };
/** 턴마다 모델이 하는 일 — 도구 호출 목록이나 글. 정하지 않은 턴은 글로 끝낸다 */
type Step = Call[] | string;

const search = (n: number): Call => ({ name: 'lookup', args: { query: `검색어 ${n}` } });
const tool = (name: string) => ({ type: 'function' as const, function: { name, description: '', parameters: { type: 'object', properties: {} } } });

let skew = 0;
const realNow = Date.now.bind(Date);

async function chat(steps: readonly Step[], req: Partial<ChatMessageRequest> = {}, chatTools = ['lookup', 'open_page', 'calc']) {
    const seen: Seen[] = [];
    const tokens: string[] = [];
    const resolved = {
        providerId: 'local-llm', modelId: 'm', fullId: 'local-llm:m',
        provider: {
            id: 'local-llm', sdkType: 'local-llm', displayName: 'local-llm',
            getCapabilities: () => ({ streaming: true, toolCalling: true, vision: true, thinking: true }),
            listModels: async () => [], validateCredentials: async () => ({ ok: true }),
            streamChat: async (opts: { messages: ChatMessage[]; thinking?: unknown; tools?: Array<{ function: { name: string } }> }, cb: { onToken?: (t: string) => void }) => {
                const step = steps[seen.length] ?? FINAL;
                seen.push({ messages: [...opts.messages], tools: (opts.tools ?? []).map((t) => t.function.name), thinking: opts.thinking });
                if (typeof step !== 'string') return { content: '', toolCalls: step.map((c, i) => ({ id: `c${seen.length}_${i}`, ...c })), usage: {}, finishReason: 'tool_calls' };
                cb.onToken?.(step);
                return { content: step, usage: {}, finishReason: 'stop' };
            },
        },
    } as unknown as ResolvedProvider;
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user', language: 'ko' }, allowedTools: chatTools.map(tool),
        providerRouter: { resolve: jest.fn(), getExternalKeysRepo: () => undefined },
    } as never;
    const answer = await streamFromExternalProvider(
        deps, resolved, { message: FILE_REQUEST, userId: 'u1', userRole: 'user', taskCards: true, history: [], ...req } as never, (t) => { if (t) tokens.push(t); }, {},
    );
    return { seen, answer, streamed: tokens.join('') };
}
const last = (s: Seen): string => String(s.messages[s.messages.length - 1].content);
const delegateCall: Call = { name: DELEGATE, args: { goal: GOAL } };

const sandbox = process.env.TASK_SANDBOX_ENABLED;
beforeEach(() => {
    process.env.TASK_SANDBOX_ENABLED = 'true'; // 파일을 만들 샌드박스가 있는 서버에서만 위임 도구가 보인다
    skew = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    mockRunOrchestrationTool.mockReset().mockResolvedValue(JSON.stringify({ task_id: 'task-1', status: 'started', needs_approval: true, attachments: { files: [] } }));
    mockExecuteTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: '결과' }] });
});
afterEach(() => {
    jest.restoreAllMocks();
    if (sandbox === undefined) delete process.env.TASK_SANDBOX_ENABLED;
    else process.env.TASK_SANDBOX_ENABLED = sandbox;
});

const tooSlow = (): void => { mockExecuteTool.mockImplementation(async () => { skew += AGENT_LOOP_LIMITS.MAX_WALL_CLOCK_MS + 1_000; return { content: [{ type: 'text', text: '결과' }] }; }); };
const spread = ['lookup', 'open_page', 'calc'];
/** 턴 상한까지 도구만 부른다 — 이름과 인자를 바꿔 반복 가드에 걸리지 않게 한다 */
const everyTurn: Step[] = Array.from({ length: AGENT_LOOP_LIMITS.MAX_TURNS }, (_, i) => [{ name: spread[i % spread.length], args: { query: `검색어 ${i}` } }]);

describe('시간·횟수로 도구를 끄는 턴에 위임 도구를 남긴다', () => {
    const causes: Array<{ cause: string; before: Step[]; prepare?: () => void }> = [
        { cause: '시간 예산을 넘김', before: [[search(1)]], prepare: tooSlow },
        { cause: '턴을 다 씀', before: everyTurn },
        { cause: '같은 도구를 되풀이함', before: Array.from({ length: LOOP_DETECTION.SAME_TOOL_BREAK_AT }, (_, i) => [search(i)]) },
        { cause: '같은 호출을 되풀이함', before: Array.from({ length: LOOP_DETECTION.SAME_CALL_WARN_AT }, () => [{ name: 'lookup', args: { query: '같음' } }]) },
    ];

    it.each(causes)('$cause — 다음 호출에는 위임 도구만 싣고, 모델이 맡기면 맡긴 답변으로 끝난다', async ({ before, prepare }) => {
        prepare?.();
        const { seen, answer, streamed } = await chat([...before, [delegateCall]]);
        const closing = seen[before.length];
        expect(seen[0].tools).toEqual(expect.arrayContaining(['lookup', DELEGATE]));
        expect(closing.tools).toEqual([DELEGATE]);
        expect(last(closing)).toBe(CLOSING_HANDOFF_NUDGE);
        expect(seen).toHaveLength(before.length + 1);
        expect(mockRunOrchestrationTool).toHaveBeenCalledTimes(1);
        expect(mockRunOrchestrationTool.mock.calls[0][0]).toMatchObject({ name: DELEGATE, args: { goal: GOAL } });
        expect(answer).toContain('task-1');
        expect(streamed).toBe(answer);
    });

    it.each(causes)('$cause — 위임 도구가 없는 턴은 종전대로 도구 없이 답을 쓰게 한다', async ({ before, prepare }) => {
        prepare?.();
        const { seen, answer } = await chat(before, { message: '요즘 환율이 어떤지 알아봐' });
        const closing = seen[before.length];
        expect(seen[0].tools).not.toContain(DELEGATE);
        expect(closing.tools).toEqual([]);
        expect(last(closing)).toMatch(CLOSED);
        expect(seen).toHaveLength(before.length + 1);
        expect(answer).toBe(FINAL);
    });

    it('맡길 일이 아니라고 보고 글로 답하면 거기서 끝난다', async () => {
        tooSlow();
        const { seen, answer } = await chat([[search(1)], FINAL]);
        expect(seen).toHaveLength(2);
        expect(answer).toBe(FINAL);
        expect(mockRunOrchestrationTool).not.toHaveBeenCalled();
    });

    it.each(causes)('$cause — 맡기지 못하면 다시 권하지 않고, 도구 없이 까닭을 설명하게 한다', async ({ before, prepare }) => {
        prepare?.();
        mockRunOrchestrationTool.mockResolvedValue('Error: 진행 중인 작업이 너무 많습니다');
        const { seen, answer } = await chat([...before, [delegateCall]]);
        expect(mockRunOrchestrationTool).toHaveBeenCalledTimes(1);
        expect(seen).toHaveLength(before.length + 2);
        expect(seen[seen.length - 1].tools).toEqual([]);
        expect(seen[seen.length - 1].messages.some((m) => m.role === 'tool' && String(m.content).includes('진행 중인 작업이 너무 많습니다'))).toBe(true);
        expect(seen.flatMap((s) => s.messages.filter((m) => m.content === CLOSING_HANDOFF_NUDGE)).length).toBe(2); // 한 번 넣은 것이 뒤 호출에도 실린다
        expect(answer).toBe(FINAL);
    });

    it.each(causes)('$cause — 추론을 켠 대화라도 맡기는 호출과 그 뒤의 설명은 추론을 끄고 부른다', async ({ before, prepare }) => {
        prepare?.();
        mockRunOrchestrationTool.mockResolvedValue('Error: 진행 중인 작업이 너무 많습니다');
        const { seen } = await chat([...before, [delegateCall]], { thinkingMode: true, thinkingLevel: 'high' });
        expect(seen.map((s) => s.thinking)).toEqual([...before.map(() => 'high'), false, false]);
    });

    it.each(causes)('$cause — 위임 도구가 없는 턴의 마지막 답은 종전대로 고른 추론 강도로 쓴다', async ({ before, prepare }) => {
        prepare?.();
        const { seen } = await chat(before, { message: '요즘 환율이 어떤지 알아봐', thinkingMode: true, thinkingLevel: 'high' });
        expect(seen.map((s) => s.thinking)).toEqual([...before.map(() => 'high'), 'high']);
    });

    it('앞에서 이미 맡겨 봤다가 실패했으면 남기지 않는다', async () => {
        tooSlow();
        mockRunOrchestrationTool.mockResolvedValue('Error: 진행 중인 작업이 너무 많습니다');
        const { seen } = await chat([[delegateCall, search(1)]]);
        expect(seen[1].tools).toEqual([]);
        expect(last(seen[1])).toMatch(CLOSED);
    });

    it('마지막 턴에 빈 답이 온 것은 시간·횟수로 끈 것이 아니다 — 종전대로 더 돌지 않고 안내문으로 끝낸다', async () => {
        const { seen, answer } = await chat([...everyTurn.slice(0, -1), '']);
        expect(seen).toHaveLength(AGENT_LOOP_LIMITS.MAX_TURNS);
        expect(answer).not.toBe(FINAL);
        expect(mockRunOrchestrationTool).not.toHaveBeenCalled();
    });

    it('남긴 도구 말고 다른 도구를 부르면 실행하지 않는다', async () => {
        tooSlow();
        const { seen, answer } = await chat([[search(1)], [search(2), delegateCall]]);
        expect(mockExecuteTool).toHaveBeenCalledTimes(1);
        expect(mockRunOrchestrationTool).toHaveBeenCalledTimes(1);
        expect(seen).toHaveLength(2);
        expect(answer).toContain('task-1');
    });

    it('승인 방식은 사용자가 고른 그대로 넘기고, 모델이 쓴 목표라고 알린다 — 넘겼다고 자동 승인이 되지 않는다', async () => {
        tooSlow();
        await chat([[search(1)], [delegateCall]], { taskApprovalPolicy: 'manual' as never });
        expect(mockRunOrchestrationTool.mock.calls[0][0].approval).toEqual({ chosen: 'manual', typedGoal: false });
        mockRunOrchestrationTool.mockClear();
        await chat([[search(1)], [delegateCall]]);
        expect(mockRunOrchestrationTool.mock.calls[0][0].approval).toBeUndefined();
    });
});

describe('넣는 말', () => {
    it('사용자에게 옮기면 안 되는 "시간 초과" 를 사실로 말하지 않고, 짧게 다시 보내라는 조언을 막는다', () => {
        expect(CLOSING_HANDOFF_NUDGE).toContain(DELEGATE);
        expect(CLOSING_HANDOFF_NUDGE).toMatch(/pptx.*xlsx.*docx.*pdf/);
        expect(CLOSING_HANDOFF_NUDGE).toMatch(/"시간이 초과됐다"거나 "짧게 다시 보내 달라"고 답하지 마세요\.$/);
    });
});
