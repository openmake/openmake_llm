/**
 * External Provider — 사용자별 시스템 프롬프트 조각(`userSystemPromptPart`) 연결.
 *
 * WS·REST(SSE)·OpenAI 호환 경로가 모두 거치는 runExternalStream 이 도구 계획 뒤에 조각을 모아 시스템 프롬프트에 싣는가,
 * 훅이 받는 도구 이름이 이 턴에 모델에게 실제로 보내는 도구와 같은가, 게스트는 부르지 않는가.
 */
jest.mock('../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));
jest.mock('../chat/prompt', () => ({ getExternalProviderSystemGuards: () => '[GUARD]' }));
jest.mock('../services/addon/integration-gate', () => ({ integrationGate: async () => ({ allowed: true }) }));

import { streamFromExternalProvider } from '../services/chat-service/external-fallback';
import { __setChatTurnIntegrationsForTest } from '../services/chat-service/turn-integrations';

const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {} } } });

function makeResolved(captured: { system?: string; tools?: string[] }) {
    return {
        providerId: 'local-llm',
        modelId: 'test-model',
        fullId: 'local-llm:test-model',
        provider: {
            getCapabilities: () => ({ vision: false, toolCalling: true }),
            streamChat: jest.fn().mockImplementation(async (opts: { messages: Array<{ role: string; content: string }>; tools?: Array<{ function: { name: string } }> }) => {
                captured.system ??= opts.messages.find((m) => m.role === 'system')?.content;
                captured.tools ??= (opts.tools ?? []).map((t) => t.function.name);
                return { content: 'ok', toolCalls: [], finishReason: 'stop' };
            }),
        },
    } as never;
}

const deps = { currentUserContext: null, allowedTools: [tool('mcp_list_tools'), tool('mcp_call'), tool('web_search')] } as never;
const ctx = { customInstructionsBlock: 'CUSTOM_BLOCK' } as never;

afterEach(() => __setChatTurnIntegrationsForTest(null));

it('도구 계획 뒤에 모아 custom instructions 바로 뒤에 싣고, 훅은 모델에게 보내는 도구 이름을 받는다', async () => {
    const seen: Array<{ userId: string; toolNames: readonly string[] }> = [];
    __setChatTurnIntegrationsForTest([{ id: 'probe', userSystemPromptPart: async (input) => { seen.push(input); return 'USER_PART'; } }]);
    const cap: { system?: string; tools?: string[] } = {};
    await streamFromExternalProvider(deps, makeResolved(cap), { message: '민법 제750조 알려줘', userId: 'u1', history: [] } as never, () => {}, ctx);
    expect(seen).toHaveLength(1);
    expect(seen[0].userId).toBe('u1');
    expect([...seen[0].toolNames].sort()).toEqual([...(cap.tools ?? [])].sort());
    expect(cap.tools).toEqual(expect.arrayContaining(['mcp_list_tools', 'mcp_call']));
    expect(cap.system).toContain('CUSTOM_BLOCK\n\nUSER_PART');
});

it('게스트는 부르지 않는다', async () => {
    const hook = jest.fn(async () => 'USER_PART');
    __setChatTurnIntegrationsForTest([{ id: 'probe', userSystemPromptPart: hook }]);
    const cap: { system?: string } = {};
    await streamFromExternalProvider(deps, makeResolved(cap), { message: '안녕', userId: 'guest', history: [] } as never, () => {}, ctx);
    expect(hook).not.toHaveBeenCalled();
    expect(cap.system).not.toContain('USER_PART');
});
