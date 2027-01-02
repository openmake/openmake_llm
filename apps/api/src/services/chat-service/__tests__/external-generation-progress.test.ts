/**
 * 채팅의 모델 호출이 만드는 중 알림에 이어져 있는지 — 도구 인자를 받는 동안과 도구 차례를 다 쓴 뒤의 마지막 답. 인자는 알림에 싣지 않는다.
 */
const executeTool = jest.fn();
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool, normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }) }),
}));
jest.mock('../../tool-result-truncation-recorder', () => ({ recordToolResultTruncation: jest.fn() }));
jest.mock('../chat-approval', () => ({
    ...jest.requireActual('../chat-approval'),
    resolveChatApprovalPolicy: async () => 'none',
    hasChatApprovalChannel: () => true,
}));
jest.mock('../model-capabilities', () => ({
    ...jest.requireActual('../model-capabilities'),
    resolveModelCapabilities: async () => ({ caps: { toolCalling: true, vision: false, thinking: false }, source: 'catalog' }),
}));

jest.mock('../../../config/runtime-limits-thinking', () => ({ ...jest.requireActual('../../../config/runtime-limits-thinking'), GENERATION_PROGRESS_QUIET_MS: 0 }));

import { streamFromExternalProvider } from '../external-fallback';
import { OpenAICompatProvider } from '../../../providers/openai-compat-provider';
import type { ResolvedProvider } from '../../../providers/provider-router';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../../__tests__/utils/llm-fixture-server';
import { resetProviderRejectionsForTest } from '../../../llm/execution-policy';
import { resetToolEvidenceForTest } from '../../external-tool-evidence';

const TOOL = 'lookup_fact';
const toolDef = { type: 'function', function: { name: TOOL, description: '사실을 찾는다', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } } };

let external: LlmFixture;
let local: LlmFixture;
let externalReply: (i: number) => FixtureReply;

const text = (t: string): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant', content: t }), sseChunk({}, { finish_reason: 'stop' })] });

const provider = (fixture: LlmFixture, providerId: string) => new OpenAICompatProvider({
    providerId, apiKey: 'fixture-user-key', baseUrl: 'https://unused.example/v1',
    gateway: { url: fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'fixture-master', modelPrefix: providerId },
});
const resolved = (providerId: string, modelId: string, fixture: LlmFixture) =>
    ({ providerId, modelId, fullId: `${providerId}:${modelId}`, provider: provider(fixture, providerId) }) as unknown as ResolvedProvider;

function run(extra: Record<string, unknown> = {}, notify?: (e: unknown) => void) {
    let shown = '';
    const events: unknown[] = [];
    const deps = {
        onSystemEvent: notify ?? ((e: unknown) => events.push(e)),
        currentUserContext: { userId: '3', role: 'user' },
        allowedTools: [toolDef],
        skillRequiredToolNames: [TOOL], // 구조적으로 필수인 도구 턴(requirement=required)
        providerRouter: { resolve: jest.fn(async () => resolved('local-llm', 'qwen-test', local)), getExternalKeysRepo: () => undefined },
    } as never;
    const req = { message: '이 사실을 찾아 줘', userId: '3', userRole: 'user' as const, clientRequestId: 'req-repro', ...extra };
    return { out: streamFromExternalProvider(deps, resolved('ext-a', 'big-model', external), req as never, (t: string) => { shown += t; }), shown: () => shown, events };
}

const ENV_KEYS = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK'] as const;
const saved: Record<string, string | undefined> = {};
beforeAll(async () => {
    external = await startLlmFixture((i) => externalReply(i));
    local = await startLlmFixture(() => text('로컬응답'));
});
afterAll(async () => { await external.close(); await local.close(); });
beforeEach(() => {
    for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    resetProviderRejectionsForTest();
    resetToolEvidenceForTest();
    external.requests.length = 0;
    local.requests.length = 0;
    executeTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'fact' }] });
});
afterEach(() => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

const toolCall = (args: string) => sseChunk({ tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: TOOL, arguments: args } }] });
const more = (args: string) => sseChunk({ tool_calls: [{ index: 0, function: { arguments: args } }] });
const called = sseChunk({}, { finish_reason: 'tool_calls' });
const progress = (making: string) => ({ type: 'generation_progress', message: '', metadata: { making } });

it('도구 인자를 받는 동안 도구 호출을 만드는 중이라고 알리고, 인자는 싣지 않는다', async () => {
    externalReply = (i) => (i === 0 ? { kind: 'stream', chunks: [toolCall('{"q":'), more('"비밀 낱말"'), more('}'), called] } : text('찾은 답'));
    const r = run();
    expect(await r.out).toBe('찾은 답');
    expect(r.events).toContainEqual(progress('tool'));
    expect(JSON.stringify(r.events)).not.toContain('비밀');
});

it('알림을 보내지 못해도 도구 호출과 답은 이어진다', async () => {
    externalReply = (i) => (i === 0 ? { kind: 'stream', chunks: [toolCall('{"q":'), more('"낱말"'), more('}'), called] } : text('찾은 답'));
    const notify = jest.fn(() => { throw new Error('socket closed'); });
    expect(await run({}, notify).out).toBe('찾은 답');
    expect(notify).toHaveBeenCalled();
    expect(executeTool.mock.calls[0][1]).toEqual({ q: '낱말' });
    expect(external.requests).toHaveLength(2);
});

it('도구 차례를 다 쓴 뒤의 마지막 답도 알린다', async () => {
    let asked = 0;
    let before = -1;
    const r = run();
    externalReply = () => {
        asked += 1;
        if (!JSON.stringify(external.requests.at(-1) ?? '').includes('도구 호출 한도에 도달')) return { kind: 'stream', chunks: [toolCall(`{"q":"${asked}"}`), called] };
        before = r.events.length;
        return { kind: 'stream', chunks: [sseChunk({ role: 'assistant' }), sseChunk({ content: '마지막 답' }), sseChunk({}, { finish_reason: 'stop' })] };
    };
    expect(await r.out).toContain('마지막 답');
    expect(before).toBeGreaterThan(0);
    expect(r.events.slice(before)).toContainEqual(progress('answer'));
});
