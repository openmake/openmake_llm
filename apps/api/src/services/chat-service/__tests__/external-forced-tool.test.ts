/**
 * 첫 턴 강제 도구(명시적 검색 등)의 외부 경로 보장 — 재현 시험(external-empty-tool-turn-repro)의 ① 을 해결한다.
 * - named tool_choice 는 모델 프로필 `namedToolChoice`(실측 지원 근거)가 있는 경로 + enforce 에서만 실제로 싣는다.
 * - enforce: 강제 도구를 부르지 않고 끝나면(본문만·빈 응답) 그 본문을 내보내지 않고 내부 전환 1회, 전환이 막혀 있으면 명시적 실패.
 *   검색어는 모델의 도구 호출 인자 그대로(서버가 만들지 않는다), 실행은 기존 도구 배치(권한·취소·원장)를 지난다.
 * - 폴백 시도는 앞 시도가 이미 실행한 강제 도구를 다시 강제하지 않는다(같은 검색 중복 0).
 * - off·observe 는 종전 동작(observe 는 기록만).
 * 가짜 LLM 서버 + 실제 어댑터·SDK. 공급자 이름은 쓰지 않는다 — 지원 근거는 시험 안에서 env 프로필로만 준다.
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
import { forcedToolForAttempt } from '../external-tool-routing';
import { OpenAICompatProvider } from '../../../providers/openai-compat-provider';
import { compatSendableToolChoice } from '../../../providers/openai-compat-tool-wire';
import type { ResolvedProvider } from '../../../providers/provider-router';
import type { ChatStreamOptions } from '../../../providers/i-provider';
import type { ToolDefinition } from '../../../llm/types';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../../__tests__/utils/llm-fixture-server';
import { resetProviderRejectionsForTest } from '../../../llm/execution-policy';
import { resetToolEvidenceForTest } from '../../external-tool-evidence';
import { resetModelProfileCache } from '../../../config/model-profiles';
import { EXTERNAL_CHAT_FALLBACK } from '../../../config/runtime-limits';

const SEARCH = 'web_search';
const searchDef = { type: 'function', function: { name: SEARCH, description: '웹 검색', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } } as ToolDefinition;
/** 명시적 검색 요청(기존 의도 패턴이 첫 턴 web_search 강제로 잇는다) */
const ASK = '인터넷에서 오늘 일정 검색해 줘';
const MODEL_QUERY = '모델이 고른 검색어';
const EXT = 'ext-a';
const MODEL = 'big-model';

let external: LlmFixture;
let local: LlmFixture;
let externalReply: (i: number) => FixtureReply;
let localReply: (i: number) => FixtureReply;

const text = (t: string): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant', content: t }), sseChunk({}, { finish_reason: 'stop' })] });
const emptyStop: FixtureReply = { kind: 'stream', chunks: [sseChunk({ role: 'assistant' }), sseChunk({}, { finish_reason: 'stop' })] };
const searchCall = (id: string): FixtureReply => ({
    kind: 'stream',
    chunks: [
        sseChunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: SEARCH, arguments: JSON.stringify({ query: MODEL_QUERY }) } }] }),
        sseChunk({}, { finish_reason: 'tool_calls' }),
    ],
});

const provider = (fixture: LlmFixture, providerId: string) => new OpenAICompatProvider({
    providerId, apiKey: 'fixture-user-key', baseUrl: 'https://unused.example/v1',
    gateway: { url: fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'fixture-master', modelPrefix: providerId },
});
/** 로컬 시도가 어댑터에 넘긴 옵션(강제 여부 확인용) */
let localOpts: ChatStreamOptions[] = [];
function localResolved(): ResolvedProvider {
    const p = provider(local, 'local-llm');
    const orig = p.streamChat.bind(p);
    p.streamChat = (opts, cb) => { localOpts.push(opts); return orig(opts, cb); };
    return { providerId: 'local-llm', modelId: 'qwen-test', fullId: 'local-llm:qwen-test', provider: p } as unknown as ResolvedProvider;
}

function run(abortSignal?: AbortSignal) {
    const tokens: string[] = [];
    const events: Array<{ type: string; metadata?: Record<string, unknown> }> = [];
    const deps = {
        currentUserContext: { userId: '3', role: 'user' },
        allowedTools: [searchDef],
        providerRouter: { resolve: jest.fn(async () => localResolved()), getExternalKeysRepo: () => undefined },
        onSystemEvent: (e: { type: string; metadata?: Record<string, unknown> }) => { events.push(e); },
    } as never;
    const req = { message: ASK, userId: '3', userRole: 'user' as const, clientRequestId: 'req-forced', ...(abortSignal ? { abortSignal } : {}) };
    const resolved = { providerId: EXT, modelId: MODEL, fullId: `${EXT}:${MODEL}`, provider: provider(external, EXT) } as unknown as ResolvedProvider;
    const out = streamFromExternalProvider(deps, resolved, req as never, (t) => { if (t) tokens.push(t); });
    return { out, tokens, events };
}

const history = require('../../../utils/harness-history') as typeof import('../../../utils/harness-history');
let historySpy: jest.SpyInstance;
const routes = () => historySpy.mock.calls.filter((c) => c[0] === 'tool_route').map((c) => (c[1] as { route: Record<string, unknown> }).route);
const searchCalls = () => executeTool.mock.calls.filter((c) => c[0] === SEARCH || (c[0] as { name?: string })?.name === SEARCH);

const ENV_KEYS = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK', 'LLM_MODEL_PROFILES_JSON'] as const;
const saved: Record<string, string | undefined> = {};
/** 지원 근거(실측했다고 가정한 프로필) — 시험 안에서만 */
const declareNamedSupport = () => { process.env.LLM_MODEL_PROFILES_JSON = JSON.stringify({ [`${EXT}:${MODEL}`]: { namedToolChoice: true } }); resetModelProfileCache(); };

beforeAll(async () => {
    external = await startLlmFixture((i) => externalReply(i));
    local = await startLlmFixture((i) => localReply(i));
});
afterAll(async () => { await external.close(); await local.close(); });
beforeEach(() => {
    for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    resetModelProfileCache();
    resetProviderRejectionsForTest();
    resetToolEvidenceForTest();
    external.requests.length = 0;
    local.requests.length = 0;
    localOpts = [];
    localReply = (i) => (i === 0 ? searchCall('call_local_1') : text('로컬 답'));
    executeTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: '검색 결과' }] });
    historySpy = jest.spyOn(history, 'historyEvent');
});
afterEach(() => {
    historySpy.mockRestore();
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    resetModelProfileCache();
});

describe('어댑터 — 지원 근거 있는 경로에만 named tool_choice', () => {
    const forcedOpts = (extra: Partial<ChatStreamOptions> = {}): ChatStreamOptions => ({
        messages: [{ role: 'user', content: 'q' }], modelId: MODEL, tools: [searchDef], tool_choice: { type: 'function', function: { name: SEARCH } }, ...extra,
    });

    it('규칙표: sendToolChoice·named·실린 도구·프로필 근거가 모두 있을 때만', () => {
        expect(compatSendableToolChoice(EXT, forcedOpts({ sendToolChoice: true }))).toBeUndefined(); // 프로필 근거 없음
        declareNamedSupport();
        expect(compatSendableToolChoice(EXT, forcedOpts({ sendToolChoice: true }))).toEqual({ type: 'function', function: { name: SEARCH } });
        expect(compatSendableToolChoice(EXT, forcedOpts())).toBeUndefined(); // sendToolChoice 없음(off·observe)
        expect(compatSendableToolChoice(EXT, forcedOpts({ sendToolChoice: true, tool_choice: 'required' }))).toBeUndefined(); // 문자열 값은 근거 없음
        expect(compatSendableToolChoice(EXT, forcedOpts({ sendToolChoice: true, tool_choice: { type: 'function', function: { name: 'not_sent' } } }))).toBeUndefined();
        expect(compatSendableToolChoice('ext-b', forcedOpts({ sendToolChoice: true }))).toBeUndefined(); // 다른 공급사 경로
        expect(compatSendableToolChoice(EXT, forcedOpts({ sendToolChoice: true, modelId: 'other-model' }))).toBeUndefined();
    });

    it('실제 요청: 근거가 있으면 named tool_choice 가 실리고(도구 이름 인코딩도 같게), 판정 범위의 선택 방식도 named', async () => {
        declareNamedSupport();
        externalReply = () => searchCall('c1');
        const nsTool = { type: 'function', function: { name: 'srv::search', description: 'x', parameters: { type: 'object', properties: {} } } } as ToolDefinition;
        const p = provider(external, EXT);
        await p.streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: MODEL, tools: [nsTool], tool_choice: { type: 'function', function: { name: 'srv::search' } }, sendToolChoice: true }, {});
        const body = external.requests[0] as { tools: Array<{ function: { name: string } }>; tool_choice?: { function: { name: string } } };
        expect(body.tool_choice).toEqual({ type: 'function', function: { name: body.tools[0].function.name } });
        expect(p.describeToolWire({ tools: [nsTool], tool_choice: { type: 'function', function: { name: 'srv::search' } }, sendToolChoice: true, modelId: MODEL }).choice).toBe('named');
        expect(p.describeToolWire({ tools: [nsTool], tool_choice: { type: 'function', function: { name: 'srv::search' } }, modelId: MODEL }).choice).toBe('implicit-auto');
    });

    it('폴백 시도의 강제 해제는 enforce 에서 앞 시도의 같은 도구 결과가 있을 때만', () => {
        const carried = [{ role: 'assistant' }, { role: 'tool', tool_name: SEARCH }];
        expect(forcedToolForAttempt(SEARCH, carried)).toBe(SEARCH); // off
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        expect(forcedToolForAttempt(SEARCH, carried)).toBe(SEARCH);
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        expect(forcedToolForAttempt(SEARCH, carried)).toBeUndefined();
        expect(forcedToolForAttempt(SEARCH, [{ role: 'tool', tool_name: 'other' }])).toBe(SEARCH);
        expect(forcedToolForAttempt(undefined, carried)).toBeUndefined();
    });
});

describe('off·observe — 종전 동작', () => {
    it.each(['off', 'observe'])('%s: 근거가 있어도 tool_choice 를 싣지 않고, 본문 답은 그대로 흘러 끝난다(전환 0·검색 0)', async (policy) => {
        if (policy !== 'off') process.env.EXTERNAL_TOOL_POLICY = policy;
        declareNamedSupport();
        externalReply = () => text('검색 없이 쓴 답');
        const r = run();
        await expect(r.out).resolves.toContain('검색 없이 쓴 답');
        expect(r.tokens.join('')).toContain('검색 없이 쓴 답');
        expect(external.requests).toHaveLength(1);
        expect(external.requests[0]).not.toHaveProperty('tool_choice');
        expect(local.requests).toHaveLength(0);
        expect(searchCalls()).toHaveLength(0);
        expect(routes()).toEqual(policy === 'observe'
            ? [expect.objectContaining({ path: 'chat', reason: 'forced_tool_missing', requirement: 'required', outcome: 'observed', switches: 0 })]
            : []);
    });
});

describe('enforce — 강제 도구 1회 실행 보장 또는 명시적 실패', () => {
    beforeEach(() => { process.env.EXTERNAL_TOOL_POLICY = 'enforce'; });

    it('근거 있는 경로: named tool_choice 로 외부 모델이 검색을 1회 부르고(모델이 고른 검색어), 그 결과로 답한다', async () => {
        declareNamedSupport();
        externalReply = (i) => (i === 0 ? searchCall('c1') : text('검색으로 쓴 답'));
        const r = run();
        await expect(r.out).resolves.toContain('검색으로 쓴 답');
        expect(external.requests[0].tool_choice).toEqual({ type: 'function', function: { name: SEARCH } });
        expect(external.requests[1]).not.toHaveProperty('tool_choice'); // 둘째 턴부터는 강제하지 않는다
        expect(searchCalls()).toHaveLength(1);
        expect(JSON.stringify(searchCalls()[0])).toContain(MODEL_QUERY);
        expect(local.requests).toHaveLength(0);
        expect(r.events).toHaveLength(0);
    });

    it('근거 없는 경로: tool_choice 없이 보내고, 본문만 오면 그 본문을 내보내지 않고 내부로 1회 전환해 검색을 1회 실행한다', async () => {
        externalReply = () => text('검색 없이 쓴 답');
        const r = run();
        await expect(r.out).resolves.toContain('로컬 답');
        expect(external.requests).toHaveLength(1);
        expect(external.requests[0]).not.toHaveProperty('tool_choice');
        expect(r.tokens.join('')).not.toContain('검색 없이 쓴 답'); // 붙잡은 본문은 버린다
        expect(localOpts[0].tool_choice).toEqual({ type: 'function', function: { name: SEARCH } }); // 내부 시도는 다시 강제(아직 실행 전)
        expect(searchCalls()).toHaveLength(1);
        expect(r.events).toEqual([expect.objectContaining({ type: 'model_fallback', metadata: expect.objectContaining({ toolRouteReason: 'forced_tool_missing' }) })]);
        expect(routes()).toEqual([expect.objectContaining({ reason: 'forced_tool_missing', requirement: 'required', outcome: 'switched', switches: 1, served: expect.stringMatching(/^local-llm:/) })]);
    });

    it('빈 응답도 미호출이다 — 도구를 뺀 재질문(검색 없음)으로 넘어가지 않고 내부 전환', async () => {
        externalReply = () => emptyStop;
        const r = run();
        await expect(r.out).resolves.toContain('로컬 답');
        expect(external.requests).toHaveLength(1);
        expect(searchCalls()).toHaveLength(1);
    });

    it('전환이 막혀 있으면 명시적 실패 — 본문 노출 0·검색 0', async () => {
        const flags = EXTERNAL_CHAT_FALLBACK as { ENABLED: boolean };
        flags.ENABLED = false;
        try {
            externalReply = () => text('검색 없이 쓴 답');
            const r = run();
            await expect(r.out).rejects.toMatchObject({ name: 'ExternalToolRouteError', code: 'NOT_SUPPORTED', reason: 'forced_tool_missing', message: expect.stringContaining(SEARCH) });
            expect(r.tokens).toHaveLength(0);
            expect(local.requests).toHaveLength(0);
            expect(searchCalls()).toHaveLength(0);
            expect(routes()).toEqual([expect.objectContaining({ reason: 'forced_tool_missing', outcome: 'blocked', switches: 0 })]);
        } finally {
            flags.ENABLED = true;
        }
    });

    it('중복 0: 외부가 검색을 실행한 뒤 실패해 폴백하면, 내부 시도는 다시 강제하지 않고 앞 결과로 이어 답한다', async () => {
        declareNamedSupport();
        externalReply = (i) => (i === 0 ? searchCall('c1') : { kind: 'error', status: 503 });
        localReply = () => text('이어 쓴 로컬 답');
        const r = run();
        await expect(r.out).resolves.toContain('이어 쓴 로컬 답');
        expect(searchCalls()).toHaveLength(1);
        expect(localOpts[0].tool_choice).toBeUndefined();
        const localMessages = local.requests[0].messages as Array<{ role: string; tool_call_id?: string }>;
        expect(localMessages.some((m) => m.role === 'tool' && m.tool_call_id === 'c1')).toBe(true);
    });

    it('사용자 중단은 미호출로 보지 않는다 — 전환·실패 표식 없이 기존 중단 처리', async () => {
        const ac = new AbortController();
        externalReply = () => ({ kind: 'hang' });
        const r = run(ac.signal);
        setTimeout(() => ac.abort(), 50);
        await expect(r.out).rejects.toBeDefined();
        expect(local.requests).toHaveLength(0);
        expect(searchCalls()).toHaveLength(0);
        expect(routes().filter((x) => x.reason === 'forced_tool_missing')).toHaveLength(0);
    });
});
