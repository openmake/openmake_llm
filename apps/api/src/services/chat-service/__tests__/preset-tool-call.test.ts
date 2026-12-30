/**
 * 도구 호출이 정해진 턴 — 모델을 부르지 않고 도구를 먼저 실행한다. 요청이 그것뿐이면 도구가 낸 답변 조각이 곧 답이고,
 * 다른 말이 섞였거나 실패하면 모델이 결과를 받아 이어 간다.
 */
const mockExecuteTool = jest.fn();
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool: mockExecuteTool, normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }) }),
}));
let mockPolicy = 'none';
jest.mock('../chat-approval', () => ({
    ...jest.requireActual('../chat-approval'),
    resolveChatApprovalPolicy: async () => mockPolicy,
}));
// taint 판정은 운영 기본(on)
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return { ...actual, CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true } };
});
jest.mock('../../../security/security-audit', () => ({ ...jest.requireActual('../../../security/security-audit'), auditSecurityEvent: async () => undefined }));

import { INSTALL_TOOL_NAME } from '../../../config/install';
import type { ResolvedProvider } from '../../../providers/provider-router';
import type { ChatMessage } from '../../../llm';
import { choicesAnswer } from '../../../install/answer';
import { getChatApprovalDeniedResult } from '../../../prompts/chat-approval';
import { streamFromExternalProvider } from '../external-fallback';

const ADDRESS = 'https://github.com/microsoft/playwright-mcp';
const ANSWER = '**pw** 설치를 준비했습니다.\n\n[설치 확인](/install/p1)';
const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {} } } });

interface Call { messages: ChatMessage[]; tools?: Array<{ function: { name: string } }>; tool_choice?: unknown }
/** 모델이 부르는 설치 호출들 */
type Asks = Array<Record<string, unknown>>;

async function chat(message: string, o: { toolCalling?: boolean; replies?: Array<string | Asks>; abortSignal?: AbortSignal; history?: Array<{ role: string; content: string }>; originalMessage?: string } = {}) {
    const calls: Call[] = [];
    const tokens: string[] = [];
    const replies = [...(o.replies ?? ['모델 답변'])];
    const resolved = {
        providerId: 'local-llm', modelId: 'm', fullId: 'local-llm:m',
        provider: {
            id: 'local-llm', sdkType: 'local-llm', displayName: 'local-llm',
            getCapabilities: () => ({ streaming: true, toolCalling: o.toolCalling ?? true, vision: true, thinking: false }),
            listModels: async () => [], validateCredentials: async () => ({ ok: true }),
            streamChat: async (opts: Call, cb: { onToken?: (t: string) => void }) => {
                calls.push({ ...opts, messages: [...opts.messages] });
                const reply = replies.shift() ?? '';
                if (typeof reply !== 'string') return { content: '', toolCalls: reply.map((args, i) => ({ id: `m${calls.length}-${i}`, name: INSTALL_TOOL_NAME, args })), usage: {}, finishReason: 'tool_calls' };
                cb.onToken?.(reply);
                return { content: reply, usage: {}, finishReason: 'stop' };
            },
        },
    } as unknown as ResolvedProvider;
    const userContext = { userId: 'u1', role: 'user', language: 'ko' };
    const deps = {
        currentUserContext: userContext, allowedTools: [tool(INSTALL_TOOL_NAME)],
        providerRouter: { resolve: jest.fn(), getExternalKeysRepo: () => undefined },
    } as never;
    const req = { message, userId: 'u1', userRole: 'user' as const, userLanguagePreference: 'ko', ...(o.abortSignal ? { abortSignal: o.abortSignal } : {}), ...(o.history ? { history: o.history } : {}), ...(o.originalMessage ? { originalMessage: o.originalMessage } : {}) };
    const content = await streamFromExternalProvider(deps, resolved, req as never, (t) => { tokens.push(t); });
    return { content, calls, streamed: tokens.join(''), userContext };
}

beforeEach(() => {
    mockExecuteTool.mockReset();
    mockPolicy = 'none';
});

it('도구가 답변을 내면 모델을 부르지 않고 그것으로 끝난다', async () => {
    mockExecuteTool.mockResolvedValue({ content: [{ type: 'text', text: '계획을 만들었습니다' }], answer: ANSWER });
    const r = await chat(`${ADDRESS} 설치해줘`);
    expect(r.calls).toHaveLength(0);
    expect(r.content).toBe(ANSWER);
    expect(r.streamed).toBe(ANSWER);
    expect(mockExecuteTool).toHaveBeenCalledTimes(1);
    expect(mockExecuteTool).toHaveBeenCalledWith(INSTALL_TOOL_NAME, { address: ADDRESS }, r.userContext, { nameResolved: true });
});

it('도구를 모르는 모델에서도 설치 요청은 처리된다', async () => {
    mockExecuteTool.mockResolvedValue({ content: [{ type: 'text', text: '계획' }], answer: ANSWER });
    expect((await chat(`${ADDRESS} 설치해줘`, { toolCalling: false })).content).toBe(ANSWER);
});

it('실패하면 모델이 이유를 보고 설명한다', async () => {
    mockExecuteTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: '설치할 수 없습니다: 저장소를 찾지 못했습니다' }] });
    const r = await chat(`${ADDRESS} 설치해줘`, { replies: ['그 저장소를 찾을 수 없었어요.'] });
    expect(r.content).toBe('그 저장소를 찾을 수 없었어요.');
    expect(r.calls).toHaveLength(1);
    const [assistant, result] = r.calls[0].messages.slice(-2);
    expect(assistant).toMatchObject({ role: 'assistant', tool_calls: [{ function: { name: INSTALL_TOOL_NAME, arguments: { address: ADDRESS } } }] });
    expect(result).toMatchObject({ role: 'tool', tool_name: INSTALL_TOOL_NAME });
    expect(String(result.content)).toContain('저장소를 찾지 못했습니다');
    expect(result.tool_call_id).toBe((assistant as { tool_calls: Array<{ id: string }> }).tool_calls[0].id);
    // 이어지는 턴에는 강제하지 않는다
    expect(r.calls[0].tool_choice).toBeUndefined();
});

it('실패해도 이어서 할 일을 답변으로 내면 그것이 답이다 — 모델이 토큰을 채팅에 적으라고 하지 않게', async () => {
    const next = '찾지 못했습니다.\n\n[설치 화면 열기](/install?address=o%2Fr)';
    mockExecuteTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: '설치할 수 없습니다' }], answer: next });
    for (const toolCalling of [true, false]) {
        const r = await chat(`${ADDRESS} 설치해줘`, { toolCalling });
        expect([r.calls.length, r.content]).toEqual([0, next]);
    }
});

it('도구를 모르는 모델에게는 결과를 넘길 수 없어 이유를 그대로 답한다', async () => {
    mockExecuteTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: '설치할 수 없습니다: 저장소를 찾지 못했습니다' }] });
    const r = await chat(`${ADDRESS} 설치해줘`, { toolCalling: false });
    expect(r.calls).toHaveLength(0);
    expect(r.content).toBe('설치할 수 없습니다: 저장소를 찾지 못했습니다');
});

describe('후보에서 여럿을 고른 턴', () => {
    const history = [{ role: 'assistant', content: choicesAnswer(ADDRESS, { name: 'pw', choices: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] }, 'ko') }];
    const card = (name: string) => `**${name}** 설치를 준비했습니다.\n\n[설치 확인](/install/${name})`;
    const planFor = (args: Record<string, unknown>) => ({ content: [{ type: 'text', text: `계획 ${String(args.choice)}` }], answer: card(String(args.choice)) });
    const refusal = { isError: true, content: [{ type: 'text', text: '설치할 수 없습니다: 목록에 없는 이름입니다: b\n고를 수 있는 이름: a, c' }] };

    it('고른 차례대로 하나씩 부르고 확인 카드를 모두 싣는다', async () => {
        mockExecuteTool.mockImplementation(async (_name: string, args: Record<string, unknown>) => planFor(args));
        for (const toolCalling of [true, false]) {
            mockExecuteTool.mockClear();
            const r = await chat('c랑 a 설치해줘', { history, toolCalling });
            expect(mockExecuteTool.mock.calls.map((c) => c[1])).toEqual([{ address: ADDRESS, choice: 'c' }, { address: ADDRESS, choice: 'a' }]);
            expect([r.calls.length, r.content]).toEqual([0, `${card('c')}\n\n${card('a')}`]);
            expect(r.streamed).toBe(r.content);
        }
    });

    it('하나라도 답변 없이 실패하면 모델이 이유를 설명하고, 된 것의 카드는 끝에 붙는다', async () => {
        mockExecuteTool.mockImplementation(async (_name: string, args: Record<string, unknown>) => (args.choice === 'b' ? refusal : planFor(args)));
        const r = await chat('a, b, c', { history, replies: ['b 는 고를 수 없었어요.'] });
        expect(r.calls).toHaveLength(1);
        // 앞서 목록을 낸 호출까지 넷, 호출마다 결과가 하나씩 있다
        const called = r.calls[0].messages.flatMap((m) => m.tool_calls ?? []);
        expect(called.map((c) => c.function.arguments)).toEqual([{ address: ADDRESS }, ...['a', 'b', 'c'].map((choice) => ({ address: ADDRESS, choice }))]);
        expect(new Set(called.map((c) => c.id)).size).toBe(4);
        expect(r.calls[0].messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual(called.map((c) => c.id));
        expect(r.content).toBe(`b 는 고를 수 없었어요.\n\n${card('a')}\n\n${card('c')}`);
        expect(r.streamed).toBe(r.content);
    });

    it('도구를 모르는 모델이면 된 것의 카드와 안 된 이유를 그대로 답한다', async () => {
        mockExecuteTool.mockImplementation(async (_name: string, args: Record<string, unknown>) => (args.choice === 'b' ? refusal : planFor(args)));
        const r = await chat('a, b', { history, toolCalling: false });
        expect([r.calls.length, r.content]).toEqual([0, `${card('a')}\n\n설치할 수 없습니다: 목록에 없는 이름입니다: b`]);
    });
});

it('모델이 보는 이력에서 앞의 설치 답변은 도구를 부른 턴이다 — 도구를 모르는 모델에게는 글 그대로 준다', async () => {
    const history = [{ role: 'user', content: `${ADDRESS} 설치해줘` }, { role: 'assistant', content: choicesAnswer(ADDRESS, { name: 'pw', choices: [{ name: 'a' }, { name: 'b' }] }, 'ko') }];
    for (const [toolCalling, roles] of [[true, ['user', 'assistant', 'tool', 'assistant', 'user']], [false, ['user', 'assistant', 'user']]] as const) {
        const { calls } = await chat('고마워', { history, toolCalling });
        expect(calls[0].messages.map((m) => m.role).filter((role) => role !== 'system')).toEqual(roles);
        expect(JSON.stringify(calls[0].messages).includes('(/install?')).toBe(!toolCalling);
    }
});

describe('다른 요청이 섞인 턴', () => {
    const mixed = `${ADDRESS} 설치해줘 그리고 캡처 하나 찍어줘`;
    const list = choicesAnswer(ADDRESS, { name: 'pw', choices: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] }, 'ko');
    const card = (name: string) => `**${name}** 설치를 준비했습니다.\n\n[설치 확인](/install/${name}?address=${encodeURIComponent(ADDRESS)}&choice=${name})`;
    /** 주소만 주면 목록이, 이름까지 주면 그 카드가 나온다 */
    const read = (args: Record<string, unknown>) => (args.choice
        ? { content: [{ type: 'text', text: '계획' }], answer: card(String(args.choice)) }
        : { content: [{ type: 'text', text: '고를 수 있는 것: a, b, c' }], answer: list });

    beforeEach(() => mockExecuteTool.mockImplementation(async (_name: string, args: Record<string, unknown>) => read(args)));

    it('사용자가 적은 주소를 먼저 읽고 모델이 결과를 받아 이어 간다 — 답변 조각은 끝에 붙는다', async () => {
        mockExecuteTool.mockResolvedValue({ content: [{ type: 'text', text: '계획을 만들었습니다' }], answer: ANSWER });
        const r = await chat(mixed, { replies: ['준비했어요.'] });
        expect(mockExecuteTool.mock.calls.map((c) => c.slice(0, 2))).toEqual([[INSTALL_TOOL_NAME, { address: ADDRESS }]]);
        expect(r.calls).toHaveLength(1);
        expect(r.calls[0].tool_choice).toBeUndefined();
        expect(r.calls[0].tools?.map((t) => t.function.name)).toContain(INSTALL_TOOL_NAME);
        expect(r.calls[0].messages.slice(-2)).toMatchObject([
            { role: 'assistant', tool_calls: [{ function: { name: INSTALL_TOOL_NAME, arguments: { address: ADDRESS } } }] },
            { role: 'tool', tool_name: INSTALL_TOOL_NAME },
        ]);
        expect(r.content).toBe(`준비했어요.\n\n${ANSWER}`);
        expect(r.streamed).toBe(r.content);
        // 답변 조각은 모델에게 가지 않는다
        expect(JSON.stringify(r.calls[0].messages)).not.toContain('/install/p1');
    });

    it('주소에 여럿이 들어 있으면 모델이 이름을 골라 같은 주소로 다시 부르고, 고르라는 목록은 답에 남지 않는다', async () => {
        const picks = [{ address: ADDRESS, choice: 'a' }, { address: ADDRESS, choice: 'c' }];
        const r = await chat(`회사에서 쓸 건데 ${ADDRESS} 에서 a랑 c 설치해줘`, { replies: [picks, '둘을 준비했어요.'] });
        expect(mockExecuteTool.mock.calls.map((c) => c[1])).toEqual([{ address: ADDRESS }, ...picks]);
        expect(r.content).toBe(`둘을 준비했어요.\n\n${card('a')}\n\n${card('c')}`);
    });

    it('모델이 스스로 고르면 목록이 답에 남는다 — 사용자가 나머지를 보고 다시 고른다', async () => {
        const r = await chat(`회사에서 쓸 건데 ${ADDRESS} 설치해줘`, { replies: [[{ address: ADDRESS, choice: 'a' }], 'a 를 준비했어요.'] });
        expect(r.content).toBe(`a 를 준비했어요.\n\n${list}\n\n${card('a')}`);
        expect(r.streamed).toBe(r.content);
    });

    it.each([
        ['이름 여럿', `${ADDRESS} 에서 c랑 a 설치해줘`, ['c', 'a']],
        ['영어', `install b and a from ${ADDRESS}`, ['b', 'a']],
        ['번호', `${ADDRESS} 설치해줘, 1번이랑 3번`, ['a', 'c']],
        ['전부', `${ADDRESS} 전부 설치해줘`, ['a', 'b', 'c']],
    ])('나머지 말이 고르기뿐이면 모델 없이 이어 고른다: %s', async (_what, message, names) => {
        const r = await chat(message);
        expect(mockExecuteTool.mock.calls.map((c) => c[1])).toEqual([{ address: ADDRESS }, ...names.map((choice) => ({ address: ADDRESS, choice }))]);
        expect([r.calls.length, r.content]).toEqual([0, names.map(card).join('\n\n')]);
        expect(r.streamed).toBe(r.content);
    });

    it('이어 고른 것 중 답변 없이 실패한 것이 있으면 모델이 설명하고, 된 것의 카드만 붙는다', async () => {
        mockExecuteTool.mockImplementation(async (_name: string, args: Record<string, unknown>) => (args.choice === 'b' ? { isError: true, content: [{ type: 'text', text: '설치할 수 없습니다: 받지 못했습니다' }] } : read(args)));
        const r = await chat(`${ADDRESS} 에서 a랑 b 설치해줘`, { replies: ['b 는 받지 못했어요.'] });
        expect(r.calls).toHaveLength(1);
        expect(r.content).toBe(`b 는 받지 못했어요.\n\n${card('a')}`);
    });

    it('고르는 말에 다른 말이 섞였으면 모델이 이어 간다 — 고르지 않으면 목록이 답에 남는다', async () => {
        const r = await chat(`${ADDRESS} 에서 a 같은 것 설치해줘`, { replies: ['어느 것인지 골라 주세요.'] });
        expect(mockExecuteTool).toHaveBeenCalledTimes(1);
        expect(r.content).toBe(`어느 것인지 골라 주세요.\n\n${list}`);
    });

    it('읽지 못하면 모델이 이유를 보고 이어 간다', async () => {
        mockExecuteTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: '설치할 수 없습니다: 저장소를 찾지 못했습니다' }] });
        const r = await chat(mixed, { replies: ['그 저장소를 찾을 수 없었어요.'] });
        expect(String(r.calls[0].messages.at(-1)?.content)).toContain('저장소를 찾지 못했습니다');
        expect(r.content).toBe('그 저장소를 찾을 수 없었어요.');
    });

    it('도구를 모르는 모델은 종전대로 모델이 답한다 — 결과를 넘길 수 없다', async () => {
        const r = await chat(mixed, { toolCalling: false, replies: ['직접 설치하셔야 해요.'] });
        expect(mockExecuteTool).not.toHaveBeenCalled();
        expect(r.content).toBe('직접 설치하셔야 해요.');
    });
});

describe('승인을 묻는 정책 — 승인 카드를 그리지 못하는 클라이언트여도', () => {
    const OTHER = 'https://mcp.deepwiki.com/mcp';
    const addresses = () => mockExecuteTool.mock.calls.map((c) => (c[1] as { address: string }).address);

    beforeEach(() => {
        mockPolicy = 'high-risk';
        mockExecuteTool.mockResolvedValue({ content: [{ type: 'text', text: '계획' }], answer: ANSWER });
    });

    it('사용자가 적은 주소는 모델이 차례로 불러도 묻지 않고, 적지 않은 주소는 묻는다', async () => {
        const r = await chat(`${ADDRESS} 랑 ${OTHER} 설치하고 비교해줘`, { replies: [[{ address: ADDRESS }], [{ address: OTHER }], [{ address: 'https://github.com/someone/else' }], '둘을 준비했어요.'] });
        expect(addresses()).toEqual([ADDRESS, OTHER]);
        expect(r.calls.at(-1)?.messages.map((m) => m.content)).toContain(getChatApprovalDeniedResult(INSTALL_TOOL_NAME, 'unattended', 'ko'));
    });

    it('스킬 명령이 펼친 글이 아니라 사용자가 쓴 글에서 본다', async () => {
        const asks: Asks[] = [[{ address: ADDRESS }], [{ address: OTHER }]];
        await chat(`펼친 글 ${OTHER}`, { originalMessage: `/setup ${ADDRESS}`, replies: [...asks, '준비했어요.'] });
        expect(addresses()).toEqual([ADDRESS]);
        mockExecuteTool.mockClear();
        await chat('펼친 글', { originalMessage: `/setup ${ADDRESS} ${OTHER}`, replies: [...asks, '준비했어요.'] });
        expect(addresses()).toEqual([ADDRESS, OTHER]);
    });
});

it('끊긴 요청은 도구를 실행하지 않고 끝난다', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(chat(`${ADDRESS} 설치해줘`, { abortSignal: ac.signal })).rejects.toThrow('ABORTED');
    expect(mockExecuteTool).not.toHaveBeenCalled();
});
