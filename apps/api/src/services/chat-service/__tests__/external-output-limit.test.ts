/**
 * 길이로 끝난 답 — 채팅은 받은 글과 끝난 까닭을 보이고 저장할 답에 넣는다. 다시 묻지 않고, 쓰다 만 도구 호출은 실행하지 않는다.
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

import { streamFromExternalProvider } from '../external-fallback';
import { OpenAICompatProvider } from '../../../providers/openai-compat-provider';
import type { ResolvedProvider } from '../../../providers/provider-router';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../../__tests__/utils/llm-fixture-server';
import { extractedArtifactInfos } from '../../../llm/artifact-parser';
import { MODEL_CALL_LIMITS } from '../../../config/runtime-limits-model-call';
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

function run(extra: Record<string, unknown> = {}) {
    let shown = '';
    const deps = {
        currentUserContext: { userId: '3', role: 'user' },
        allowedTools: [toolDef],
        skillRequiredToolNames: [TOOL], // 구조적으로 필수인 도구 턴(requirement=required)
        providerRouter: { resolve: jest.fn(async () => resolved('local-llm', 'qwen-test', local)), getExternalKeysRepo: () => undefined },
    } as never;
    const req = { message: '이 사실을 찾아 줘', userId: '3', userRole: 'user' as const, clientRequestId: 'req-repro', ...extra };
    return { out: streamFromExternalProvider(deps, resolved('ext-a', 'big-model', external), req as never, (t: string) => { shown += t; }), shown: () => shown };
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

const DEFAULTS = { ...MODEL_CALL_LIMITS };
afterEach(() => { Object.assign(MODEL_CALL_LIMITS, DEFAULTS); });
const length = sseChunk({}, { finish_reason: 'length' });
const toolCall = (args: string) => sseChunk({ tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: TOOL, arguments: args } }] });
const content = (t: string) => sseChunk({ role: 'assistant', content: t });
const reply = (...chunks: Record<string, unknown>[]): FixtureReply => ({ kind: 'stream', chunks });
const NOTICE = /답이 길이 상한에 닿아 여기서 끝났습니다/;

it('받은 글 뒤에 까닭이 붙고, 보인 글과 저장할 답이 같다', async () => {
    externalReply = () => reply(content('앞부분'), length);
    const r = run();
    const out = await r.out;
    expect(out).toMatch(/^앞부분\n\n답이 길이 상한에/);
    expect(r.shown()).toBe(out);
    expect(external.requests).toHaveLength(1);
});

it.each([['인자가 깨진', '{"q":"앞'], ['인자가 비어 있는', '']])('%s 호출은 실행하지 않고 다시 묻지도 않는다', async (_name, args) => {
    externalReply = () => reply(content('찾아볼게요'), toolCall(args), length);
    const out = await run().out;
    expect(executeTool).not.toHaveBeenCalled();
    expect(external.requests).toHaveLength(1);
    expect(out).toMatch(NOTICE);
});

it('여러 호출을 함께 쓰다 끝나면 이름만 온 앞의 호출도 실행하지 않는다', async () => {
    const at = (index: number, args: string) => sseChunk({ tool_calls: [{ index, id: `c${index}`, type: 'function', function: { name: TOOL, arguments: args } }] });
    externalReply = (i) => (i === 0 ? reply(at(0, ''), at(1, '{"q":"둘째"}'), length) : text('찾은 답'));
    expect(await run().out).toBe('찾은 답');
    expect(executeTool.mock.calls.map((c) => JSON.stringify(c)).join()).toContain('둘째');
    expect(executeTool).toHaveBeenCalledTimes(1);
});

it('도구 차례를 다 쓴 뒤의 마지막 답이 길이로 끝나도 까닭을 알린다', async () => {
    let asked = 0;
    externalReply = () => {
        asked += 1;
        const last = JSON.stringify(external.requests.at(-1) ?? '').includes('도구 호출 한도에 도달');
        return last ? reply(content('<artifact id="a" kind="code" lang="python" title="t">\nprint(1)'), length) : reply(toolCall(`{"q":"${asked}"}`), sseChunk({}, { finish_reason: 'tool_calls' }));
    };
    const r = run();
    const out = await r.out;
    expect(asked).toBeGreaterThan(2);
    expect(out).toContain('print(1)\n</artifact>\n\n답이 길이');
    expect(r.shown()).toBe(out);
});

it('API 가 부르면 글은 받은 그대로 두고 까닭만 넘긴다', async () => {
    externalReply = () => reply(content('{"a": [1, 2'), length);
    const onAnswerLimited = jest.fn();
    expect(await run({ limitNotice: false, onAnswerLimited }).out).toBe('{"a": [1, 2');
    expect(onAnswerLimited.mock.calls).toEqual([['length']]);
});

it('API 의 답이 본문 없이 길이로 끝나면 안내 없이 비운 채 까닭만 넘긴다', async () => {
    externalReply = () => reply(sseChunk({ role: 'assistant' }), length);
    const onAnswerLimited = jest.fn();
    const r = run({ limitNotice: false, onAnswerLimited });
    expect([await r.out, r.shown()]).toEqual(['', '']);
    expect(onAnswerLimited.mock.calls).toEqual([['length']]);
    expect(external.requests).toHaveLength(1);
});

it('길이로 끝난 답에 닫히지 않은 추론이 남으면 저장할 답에서 빼고 까닭을 알린다', async () => {
    externalReply = () => reply(content('앞 답\n<think>아직 생각하는'), length);
    expect(await run().out).toMatch(/^앞 답\n\n답이 길이 상한에/);
});

it('본문 없이 끝나도 다시 묻지 않고 까닭을 보인다', async () => {
    externalReply = () => reply(sseChunk({ role: 'assistant' }), length);
    const out = await run().out;
    expect([external.requests.length, local.requests.length]).toEqual([1, 0]);
    expect(out).toMatch(new RegExp(`^${NOTICE.source}`));
});

it('다 쓴 호출은 길이로 끝났어도 실행한다', async () => {
    externalReply = (i) => (i === 0 ? reply(toolCall('{"q":"x"}'), length) : text('찾은 답'));
    const out = await run().out;
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(out).toBe('찾은 답');
});

it.each([
    ['산출물', '<artifact id="a" kind="code" lang="python" title="t">\nprint(1)', '\n</artifact>\n\n답이 길이'],
    ['코드 블록', '이렇게 씁니다.\n```python\nprint(1)', '\n```\n\n답이 길이'],
    ['긴 울타리의 코드 블록', '````md\n```\n안쪽\n```', '\n````\n\n답이 길이'],
    ['닫힌 코드 블록', '```\n하나\n```\n끝', '끝\n\n답이 길이'],
    ['긴 코드 블록 뒤의 산출물', `\`\`\`python\n${'x = 1\n'.repeat(20)}\`\`\`\n<artifact id="a" kind="code" lang="python" title="t">\nprint(1)`, 'print(1)\n</artifact>\n\n답이 길이 상한에'],
    ['코드로 적은 산출물 태그', '태그는 `<artifact id="a" kind="code">` 입니다', '입니다\n\n답이 길이'],
])('쓰다 만 블록은 닫고 알린다: %s', async (_name, body, tail) => {
    externalReply = () => reply(content(body), length);
    const r = run();
    const out = await r.out;
    expect(out).toContain(tail);
    expect(out?.startsWith(body)).toBe(true);
    expect(r.shown()).toBe(out);
    const cut = tail.includes('</artifact>');
    expect(out?.includes('위 산출물은 완성되지 않았습니다.')).toBe(cut);
    if (cut) expect(extractedArtifactInfos(out ?? '').map((a) => a.title)).toContain('t');
});

it('우리가 시간으로 끝낸 답은 시간이라고 알린다', async () => {
    MODEL_CALL_LIMITS.MAX_MS = 300;
    externalReply = () => ({ kind: 'stream', chunks: [content('앞부분')], stall: true });
    expect(await run().out).toMatch(/^앞부분\n\n답이 시간 상한에/);
});

it('보통으로 끝난 답에는 붙지 않는다', async () => {
    externalReply = () => text('답');
    expect(await run().out).toBe('답');
});
