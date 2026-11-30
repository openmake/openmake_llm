/**
 * 요청이 도구 호출 하나로 정해진 턴 — 모델을 부르지 않고 도구를 실행하고, 도구가 낸 답변 조각이 곧 답이다.
 * 실패하면 모델이 이어받는다.
 */
const mockExecuteTool = jest.fn();
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool: mockExecuteTool, normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }) }),
}));
jest.mock('../chat-approval', () => ({
    ...jest.requireActual('../chat-approval'),
    resolveChatApprovalPolicy: async () => 'none',
}));

import { INSTALL_TOOL_NAME } from '../../../config/install';
import type { ResolvedProvider } from '../../../providers/provider-router';
import type { ChatMessage } from '../../../llm';
import { streamFromExternalProvider } from '../external-fallback';

const ADDRESS = 'https://github.com/microsoft/playwright-mcp';
const ANSWER = '**pw** 설치를 준비했습니다.\n\n[설치 확인](/install/p1)';
const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {} } } });

interface Call { messages: ChatMessage[]; tools?: Array<{ function: { name: string } }>; tool_choice?: unknown }

async function chat(message: string, o: { toolCalling?: boolean; replies?: string[]; abortSignal?: AbortSignal } = {}) {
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
                calls.push(opts);
                const content = replies.shift() ?? '';
                cb.onToken?.(content);
                return { content, usage: {}, finishReason: 'stop' };
            },
        },
    } as unknown as ResolvedProvider;
    const userContext = { userId: 'u1', role: 'user', language: 'ko' };
    const deps = {
        currentUserContext: userContext, allowedTools: [tool(INSTALL_TOOL_NAME)],
        providerRouter: { resolve: jest.fn(), getExternalKeysRepo: () => undefined },
    } as never;
    const req = { message, userId: 'u1', userRole: 'user' as const, userLanguagePreference: 'ko', ...(o.abortSignal ? { abortSignal: o.abortSignal } : {}) };
    const content = await streamFromExternalProvider(deps, resolved, req as never, (t) => { tokens.push(t); });
    return { content, calls, streamed: tokens.join(''), userContext };
}

beforeEach(() => mockExecuteTool.mockReset());

it('도구가 답변을 내면 모델을 부르지 않고 그것으로 끝난다', async () => {
    mockExecuteTool.mockResolvedValue({ content: [{ type: 'text', text: '계획을 만들었습니다' }], answer: ANSWER });
    const r = await chat(`${ADDRESS} 설치해줘`);
    expect(r.calls).toHaveLength(0);
    expect(r.content).toBe(ANSWER);
    expect(r.streamed).toBe(ANSWER);
    expect(mockExecuteTool).toHaveBeenCalledTimes(1);
    expect(mockExecuteTool).toHaveBeenCalledWith(INSTALL_TOOL_NAME, { address: ADDRESS }, r.userContext);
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

it('다른 요청이 섞이면 모델이 첫 턴에 도구를 부르고, 답변 조각은 끝에 붙는다', async () => {
    mockExecuteTool.mockResolvedValue({ content: [{ type: 'text', text: '계획을 만들었습니다' }], answer: ANSWER });
    const calls: Call[] = [];
    let turn = 0;
    const resolved = {
        providerId: 'local-llm', modelId: 'm', fullId: 'local-llm:m',
        provider: {
            id: 'local-llm', sdkType: 'local-llm', displayName: 'local-llm',
            getCapabilities: () => ({ streaming: true, toolCalling: true, vision: true, thinking: false }),
            listModels: async () => [], validateCredentials: async () => ({ ok: true }),
            streamChat: async (opts: Call, cb: { onToken?: (t: string) => void }) => {
                calls.push(opts);
                if (turn++ === 0) return { content: '', toolCalls: [{ id: 'c1', name: INSTALL_TOOL_NAME, args: { address: ADDRESS } }], usage: {}, finishReason: 'tool_calls' };
                cb.onToken?.('준비했어요.');
                return { content: '준비했어요.', usage: {}, finishReason: 'stop' };
            },
        },
    } as unknown as ResolvedProvider;
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user' }, allowedTools: [tool(INSTALL_TOOL_NAME)],
        providerRouter: { resolve: jest.fn(), getExternalKeysRepo: () => undefined },
    } as never;
    const tokens: string[] = [];
    const content = await streamFromExternalProvider(deps, resolved, { message: `${ADDRESS} 설치해줘 그리고 캡처 하나 찍어줘`, userId: 'u1', userRole: 'user' } as never, (t) => { tokens.push(t); });
    expect(calls[0].tool_choice).toEqual({ type: 'function', function: { name: INSTALL_TOOL_NAME } });
    expect(content).toBe(`준비했어요.\n\n${ANSWER}`);
    expect(tokens.join('')).toBe(content);
    // 답변 조각은 모델에게 가지 않는다
    expect(JSON.stringify(calls[1].messages)).not.toContain('/install/p1');
});

it('끊긴 요청은 도구를 실행하지 않고 끝난다', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(chat(`${ADDRESS} 설치해줘`, { abortSignal: ac.signal })).rejects.toThrow('ABORTED');
    expect(mockExecuteTool).not.toHaveBeenCalled();
});
