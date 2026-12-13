/**
 * 서버 사전 검색과 첫 턴 web_search 강제 — 검색 실행 보장과 중복 방지.
 * v1.181.0 운영 관찰: 서버 사전 검색이 결과를 실어 보냈는데 모델이 web_search 를 다시 부르지 않으면 forced_tool_missing 으로 찍혔다.
 * - 충족: 같은 요청의 말로 서버가 검색해 결과 1건 이상을 첫 턴 입력에 실제로 실었고 강제가 검색 의도에서 왔을 때만.
 * - enforce: 충족하면 그 시도(폴백 시도 포함)는 web_search 를 다시 강제하지 않는다(named 지원 경로 포함). 필수 판정도 강제 몫을 뺀다.
 *   충족하지 않으면(결과 0건·근거 없음·다른 요청·전달 안 됨) 종전대로 강제 — 1회 실행 또는 명시적 실패.
 * - observe: 요청은 그대로, 충족한 턴을 미호출로 기록하지 않는다. off: 아무것도 하지 않는다.
 * 가짜 LLM 서버 + 실제 어댑터·SDK. 공급자 이름은 쓰지 않는다.
 */
const executeTool = jest.fn();
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool, normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }) }),
}));
jest.mock('../../../addon-host/contributions', () => ({ ...jest.requireActual('../../../addon-host/contributions'), contributedToolRisk: () => ({ web_search: 'read' }) }));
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
import { createChatToolRouter, forcedToolForAttempt } from '../external-tool-routing';
import { OpenAICompatProvider } from '../../../providers/openai-compat-provider';
import type { ResolvedProvider } from '../../../providers/provider-router';
import type { ChatStreamOptions } from '../../../providers/i-provider';
import type { ToolDefinition } from '../../../llm/types';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../../__tests__/utils/llm-fixture-server';
import { resetProviderRejectionsForTest } from '../../../llm/execution-policy';
import { resetToolEvidenceForTest } from '../../external-tool-evidence';
import { resetModelProfileCache } from '../../../config/model-profiles';
import { EXTERNAL_CHAT_FALLBACK } from '../../../config/runtime-limits';
import { badRequestBody, AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE } from '../../../__tests__/utils/auto-tool-choice-upstream';
import { preSearchMessageDigest, type PreSearchEvidence } from '../../../tools/web-search/pre-search-evidence';

const SEARCH = 'web_search';
const searchDef = { type: 'function', function: { name: SEARCH, description: '웹 검색', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } } as ToolDefinition;
/** 명시적 검색 요청 — 기존 의도 패턴이 첫 턴 web_search 강제로 잇는다(필수 턴) */
const ASK = '인터넷에서 오늘 일정 검색해 줘';
const OTHER_ASK = '인터넷에서 내일 날씨 검색해 줘';
/** 서버가 실은 검색 결과 블록(형식은 buildWebSearchContext 와 같은 꼴) */
const BLOCK = '\n\n## 🔍 웹 검색 결과 (시험)\n[출처 1] 오늘 일정 — https://news.example/a\n';
const EXT = 'ext-a';
const MODEL = 'big-model';

let external: LlmFixture;
let local: LlmFixture;
let externalReply: (i: number, body: Record<string, unknown>) => FixtureReply;
let localReply: (i: number) => FixtureReply;

const text = (t: string): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant', content: t }), sseChunk({}, { finish_reason: 'stop' })] });
const emptyStop: FixtureReply = { kind: 'stream', chunks: [sseChunk({ role: 'assistant' }), sseChunk({}, { finish_reason: 'stop' })] };
const searchCall = (id: string): FixtureReply => ({
    kind: 'stream',
    chunks: [
        sseChunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: SEARCH, arguments: JSON.stringify({ query: '모델이 고른 검색어' }) } }] }),
        sseChunk({}, { finish_reason: 'tool_calls' }),
    ],
});
const evidenceFor = (message: string, over: Partial<PreSearchEvidence> = {}): PreSearchEvidence => ({ messageDigest: preSearchMessageDigest(message), block: BLOCK, resultCount: 1, ...over });
const sentText = (body: Record<string, unknown>) => JSON.stringify(body.messages ?? []);

const provider = (fixture: LlmFixture, providerId: string) => new OpenAICompatProvider({
    providerId, apiKey: 'fixture-user-key', baseUrl: 'https://unused.example/v1',
    gateway: { url: fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'fixture-master', modelPrefix: providerId },
});
let localOpts: ChatStreamOptions[] = [];
function localResolved(): ResolvedProvider {
    const p = provider(local, 'local-llm');
    const orig = p.streamChat.bind(p);
    p.streamChat = (opts, cb) => { localOpts.push(opts); return orig(opts, cb); };
    return { providerId: 'local-llm', modelId: 'qwen-test', fullId: 'local-llm:qwen-test', provider: p } as unknown as ResolvedProvider;
}
const extResolved = () => ({ providerId: EXT, modelId: MODEL, fullId: `${EXT}:${MODEL}`, provider: provider(external, EXT) } as unknown as ResolvedProvider);

interface RunOpts { message?: string; webSearchContext?: string; preSearch?: PreSearchEvidence; ctx?: Record<string, unknown> }
function run(o: RunOpts = {}) {
    const tokens: string[] = [];
    const events: Array<{ type: string; metadata?: Record<string, unknown> }> = [];
    const deps = {
        currentUserContext: { userId: '3', role: 'user' },
        allowedTools: [searchDef],
        providerRouter: { resolve: jest.fn(async () => localResolved()), getExternalKeysRepo: () => undefined },
        onSystemEvent: (e: { type: string; metadata?: Record<string, unknown> }) => { events.push(e); },
    } as never;
    const req = {
        message: o.message ?? ASK, userId: '3', userRole: 'user' as const, clientRequestId: 'req-pre-search',
        ...(o.webSearchContext ? { webSearchContext: o.webSearchContext } : {}),
        ...(o.preSearch ? { preSearch: o.preSearch } : {}),
    };
    const out = streamFromExternalProvider(deps, extResolved(), req as never, (t) => { if (t) tokens.push(t); }, (o.ctx ?? {}) as never);
    return { out, tokens, events };
}
/** 충족: 같은 말의 근거 + 그 블록이 첫 턴 입력에 실린다(직접 경로 — 시스템 프롬프트에 블록이 실린다) */
const covered = () => run({ webSearchContext: BLOCK, preSearch: evidenceFor(ASK) });

const history = require('../../../utils/harness-history') as typeof import('../../../utils/harness-history');
let historySpy: jest.SpyInstance;
const routes = () => historySpy.mock.calls.filter((c) => c[0] === 'tool_route').map((c) => (c[1] as { route: Record<string, unknown> }).route);
const searchCalls = () => executeTool.mock.calls.filter((c) => c[0] === SEARCH || (c[0] as { name?: string })?.name === SEARCH);

const ENV_KEYS = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK', 'LLM_MODEL_PROFILES_JSON'] as const;
const saved: Record<string, string | undefined> = {};
/** 지원 근거(실측했다고 가정한 프로필) — 시험 안에서만 */
const declareNamedSupport = () => { process.env.LLM_MODEL_PROFILES_JSON = JSON.stringify({ [`${EXT}:${MODEL}`]: { namedToolChoice: true } }); resetModelProfileCache(); };

beforeAll(async () => {
    external = await startLlmFixture((i, body) => externalReply(i, body));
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

describe('규칙 — 충족한 시도는 다시 강제하지 않고(enforce), 강제 턴의 미호출·빈 턴을 미실행으로 보지 않는다', () => {
    it.each([
        ['enforce', undefined],
        ['observe', SEARCH],
        ['off', SEARCH],
    ] as const)('%s: 충족한 시도의 강제 도구 → %s (off·observe 는 요청을 바꾸지 않는다)', (policy, expected) => {
        if (policy !== 'off') process.env.EXTERNAL_TOOL_POLICY = policy;
        expect(forcedToolForAttempt(SEARCH, [], true)).toBe(expected);
        expect(forcedToolForAttempt(SEARCH, [], false)).toBe(SEARCH);
    });

    it('가드: 충족이면 본문만 온 턴도 미호출이 아니고, 빈 턴은 기존 재질문(null) — observe 기록 0', () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        const guard = createChatToolRouter({ resolved: extResolved(), userId: '3', requirement: 'optional', allowLocal: true, requestId: 'r', preSearchCovered: true }).forcedTurn(SEARCH, [searchDef], () => undefined)!;
        expect(guard.settle({ content: '사전 검색으로 쓴 답', toolCalls: [], usage: {}, finishReason: 'stop' } as never)).toBeNull();
        expect(guard.afterEmpty(false)).toBeNull();
        expect(routes()).toHaveLength(0);
    });
});

describe('observe·off — 요청은 그대로, 사전 검색이 충족한 강제 턴은 미호출로 기록하지 않는다(v1.181.0 재현)', () => {
    it('observe: 결과를 실은 사전 검색 + 모델 web_search 0 → forced_tool_missing 기록 0, 본문 그대로', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        externalReply = () => text('사전 검색으로 쓴 답');
        const r = covered();
        await expect(r.out).resolves.toContain('사전 검색으로 쓴 답');
        expect(r.tokens.join('')).toContain('사전 검색으로 쓴 답');
        expect(sentText(external.requests[0])).toContain('news.example/a'); // 결과가 모델 입력에 실렸다
        expect(external.requests).toHaveLength(1);
        expect(local.requests).toHaveLength(0);
        expect(searchCalls()).toHaveLength(0);
        expect(routes()).toHaveLength(0);
    });

    it.each(['observe', 'off'] as const)('%s: 요청 본문은 근거가 없을 때와 같다 — 근거 없는 턴의 기록은 종전대로', async (policy) => {
        if (policy !== 'off') process.env.EXTERNAL_TOOL_POLICY = policy;
        externalReply = () => text('답');
        await covered().out;
        await run({ webSearchContext: BLOCK }).out; // 서버 근거 없음(클라이언트가 보낸 같은 글)
        const [withEvidence, without] = external.requests;
        expect(withEvidence.tools).toEqual(without.tools);
        expect(withEvidence.tool_choice).toEqual(without.tool_choice);
        expect(withEvidence.messages).toEqual(without.messages);
        const missing = routes().filter((x) => x.reason === 'forced_tool_missing');
        expect(missing).toHaveLength(policy === 'observe' ? 1 : 0); // 근거 없는 두 번째 요청만(종전 기록)
    });

    it('observe: 충족한 강제 턴의 빈 stop 은 기존 재질문 1회 — 미호출 기록 0', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        process.env.EXTERNAL_EMPTY_FALLBACK = 'false';
        externalReply = (_i, body) => (body.tools ? emptyStop : text('재질문 답'));
        const r = covered();
        await expect(r.out).resolves.toContain('재질문 답');
        expect(external.requests).toHaveLength(2);
        expect(routes()).toHaveLength(0);
    });
});

describe('enforce — 유효한 사전 검색은 재사용, 근거 없는 필수 검색은 1회 실행 또는 명시적 실패', () => {
    beforeEach(() => { process.env.EXTERNAL_TOOL_POLICY = 'enforce'; });

    it('named 지원 경로라도 충족했으면 tool_choice 를 싣지 않는다 — 도구는 그대로, 본문 그대로, 전환·추가 검색 0', async () => {
        declareNamedSupport();
        externalReply = () => text('사전 검색으로 쓴 답');
        const r = covered();
        await expect(r.out).resolves.toContain('사전 검색으로 쓴 답');
        expect(external.requests).toHaveLength(1);
        expect(external.requests[0]).not.toHaveProperty('tool_choice');
        expect(external.requests[0].tools).toEqual(expect.arrayContaining([expect.objectContaining({ function: expect.objectContaining({ name: SEARCH }) })]));
        expect(r.tokens.join('')).toContain('사전 검색으로 쓴 답'); // 붙잡지 않는다
        expect(local.requests).toHaveLength(0);
        expect(searchCalls()).toHaveLength(0);
        expect(routes()).toHaveLength(0);
        expect(r.events).toHaveLength(0);
    });

    it('전환 중 이중 검색 0 — 외부가 503 으로 실패해 내부로 넘어가도 내부 시도는 다시 강제하지 않는다(결과는 내부 입력에도 실린다)', async () => {
        declareNamedSupport();
        externalReply = () => ({ kind: 'error', status: 503 });
        localReply = () => text('로컬 답');
        const r = covered();
        await expect(r.out).resolves.toContain('로컬 답');
        expect(localOpts).toHaveLength(1);
        expect(localOpts[0].tool_choice).toBeUndefined();
        expect(sentText(local.requests[0])).toContain('news.example/a');
        expect(searchCalls()).toHaveLength(0);
    });

    it('재시도 중 이중 검색 0 — 자동 도구 선택 400 은 필수가 아니므로 같은 모델로 도구 없이 한 번 다시(내부 전환·검색 0)', async () => {
        externalReply = (_i, body) => (body.tools ? { kind: 'error', status: 400, body: badRequestBody(AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE) } : text('도구 없이 쓴 답'));
        const r = covered();
        await expect(r.out).resolves.toContain('도구 없이 쓴 답');
        expect(external.requests).toHaveLength(2);
        expect(external.requests[1]).not.toHaveProperty('tools');
        expect(local.requests).toHaveLength(0);
        expect(searchCalls()).toHaveLength(0);
        expect(routes()).toEqual([expect.objectContaining({ reason: 'tool_unsupported', requirement: 'optional', outcome: 'text-only' })]);
    });

    it.each<[string, RunOpts, boolean]>([
        ['결과 0건 근거', { webSearchContext: BLOCK, preSearch: evidenceFor(ASK, { resultCount: 0 }) }, true],
        ['서버 근거 없음(클라이언트가 보낸 같은 글)', { webSearchContext: BLOCK }, true],
        ['다른 요청(다른 말)의 근거', { webSearchContext: BLOCK, preSearch: evidenceFor(OTHER_ASK) }, true],
        ['모델 입력에 실리지 않은 근거', { webSearchContext: BLOCK, preSearch: evidenceFor(ASK), ctx: { enhancedMessage: ASK } }, false],
    ])('%s → 종전대로 강제: 본문만 오면 그 본문 없이 내부로 1회 전환해 검색 1회', async (_name, opts, deliveredToModel) => {
        externalReply = () => text('검색 없이 쓴 답');
        const r = run(opts);
        await expect(r.out).resolves.toContain('로컬 답');
        expect(sentText(external.requests[0]).includes('news.example/a')).toBe(deliveredToModel);
        expect(r.tokens.join('')).not.toContain('검색 없이 쓴 답');
        expect(localOpts[0].tool_choice).toEqual({ type: 'function', function: { name: SEARCH } });
        expect(searchCalls()).toHaveLength(1);
        expect(routes()).toEqual([expect.objectContaining({ reason: 'forced_tool_missing', requirement: 'required', outcome: 'switched' })]);
    });

    it('결과 0건 사전 검색을 성공으로 치지 않는다 — 전환이 막혀 있으면 명시적 실패(본문 노출 0·검색 0)', async () => {
        const flags = EXTERNAL_CHAT_FALLBACK as { ENABLED: boolean };
        flags.ENABLED = false;
        try {
            externalReply = () => text('검색 없이 쓴 답');
            const r = run({ webSearchContext: '\n\n## ⚠️ 검색 결과 없음\n', preSearch: evidenceFor(ASK, { resultCount: 0 }) });
            await expect(r.out).rejects.toMatchObject({ name: 'ExternalToolRouteError', code: 'NOT_SUPPORTED', reason: 'forced_tool_missing' });
            expect(r.tokens).toHaveLength(0);
            expect(local.requests).toHaveLength(0);
            expect(searchCalls()).toHaveLength(0);
            expect(routes()).toEqual([expect.objectContaining({ reason: 'forced_tool_missing', outcome: 'blocked', switches: 0 })]);
        } finally {
            flags.ENABLED = true;
        }
    });

    it('다른 요청의 근거 재사용 0 — 앞 요청이 충족한 근거를 다음 요청(다른 말)에 붙여도 그 요청은 강제한다', async () => {
        declareNamedSupport();
        const first = evidenceFor(ASK);
        externalReply = (_i, body) => (body.tool_choice ? searchCall('c_next') : text('답'));
        localReply = () => text('로컬 답');
        await run({ webSearchContext: BLOCK, preSearch: first }).out;
        expect(external.requests[0]).not.toHaveProperty('tool_choice');
        await run({ message: OTHER_ASK, webSearchContext: BLOCK, preSearch: first }).out;
        expect(external.requests[1].tool_choice).toEqual({ type: 'function', function: { name: SEARCH } });
        expect(searchCalls()).toHaveLength(1); // 두 번째 요청의 강제 검색만
    });
});
