/**
 * observe 의 빈 응답 관찰 — 도구를 실은 턴이 빈 응답으로 끝나 enforce 였다면 전환·중단했을 턴에 같은 사유로 observed 1건과
 * [ToolRoute] 로그 1줄을 남긴다(운영 observe 실측: 강제 검색 턴의 빈 stop 은 도구 끈 재질문으로 답했지만 기록이 0건이었다).
 * - 같은 입력을 off·observe·enforce 로 돌려 본다: observe 의 호출 수·보낸 메시지·답은 off 와 같고, 기록 사유는 enforce 와 같다.
 * - EXTERNAL_EMPTY_FALLBACK 값에 따라 enforce 의 사유가 달라지므로(false=강제 턴 명시적 실패, true=전환) observe 도 그 값으로 판정한다.
 * - 한 시도에 기록은 하나 — 강제 턴의 확정된 빈 stop 에 empty_tool_turn 과 forced_tool_missing 이 함께 남지 않는다.
 * - enforce 에서도 판정 대상이 아닌 빈 응답(선택 턴의 정상 재질문, 강제가 아닌 필수 턴의 추론 전용 등)은 기록하지 않는다.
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
/** 실제로 남는 로그 줄(이력 JSON 포함)을 모은다 — 기록 여부를 historyEvent 호출이 아니라 출력으로 본다 */
const logs: string[] = [];
jest.mock('../../../utils/logger', () => ({
    ...jest.requireActual('../../../utils/logger'),
    createLogger: (category: string) => ({
        info: (m: string) => { logs.push(`[${category}] ${m}`); },
        warn: (m: string) => { logs.push(`[${category}] ${m}`); },
        debug: () => undefined,
        error: () => undefined,
    }),
}));

import { streamFromExternalProvider } from '../external-fallback';
import { OpenAICompatProvider } from '../../../providers/openai-compat-provider';
import type { ResolvedProvider } from '../../../providers/provider-router';
import type { ToolDefinition } from '../../../llm/types';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../../__tests__/utils/llm-fixture-server';
import { resetProviderRejectionsForTest } from '../../../llm/execution-policy';
import { resetToolEvidenceForTest } from '../../external-tool-evidence';
import { EXTERNAL_CHAT_FALLBACK } from '../../../config/runtime-limits';
import { badRequestBody, AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE } from '../../../__tests__/utils/auto-tool-choice-upstream';

const SEARCH = 'web_search';
const SAVE = 'save_note';
const searchDef = { type: 'function', function: { name: SEARCH, description: '웹 검색', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } } as ToolDefinition;
const saveDef = { type: 'function', function: { name: SAVE, description: '메모 저장', parameters: { type: 'object', properties: { path: { type: 'string' } } } } } as ToolDefinition;
/** 명시적 검색 요청 — 첫 턴 web_search 강제(필수 턴) */
const ASK = '인터넷에서 오늘 일정 검색해 줘';
/** 검색·스킬 의도가 없는 말 — 도구는 실리지만 강제·필수가 아니다(선택 턴). 스킬 필수 도구를 주면 강제 없는 필수 턴 */
const PLAIN_ASK = '메모를 잘 정리하는 요령을 알려 줘';
const EXT = 'ext-a';
const MODEL = 'big-model';

let external: LlmFixture;
let local: LlmFixture;
let externalReply: (body: Record<string, unknown>) => FixtureReply;

const text = (t: string): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant', content: t }), sseChunk({}, { finish_reason: 'stop' })] });
const empty = (finish = 'stop'): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant' }), sseChunk({}, { finish_reason: finish })] });
const reasoningOnly: FixtureReply = { kind: 'stream', chunks: [sseChunk({ role: 'assistant', reasoning_content: '생각만 함' }), sseChunk({}, { finish_reason: 'stop' })] };
/** 도구가 실린 호출만 빈 응답 — 도구 끈 재질문에는 답한다(운영 관측과 같은 모양) */
const emptyWhenTools = (reply: FixtureReply) => (body: Record<string, unknown>): FixtureReply => (body.tools ? reply : text('재질문 답'));

const provider = (fixture: LlmFixture, providerId: string) => new OpenAICompatProvider({
    providerId, apiKey: 'fixture-user-key', baseUrl: 'https://unused.example/v1',
    gateway: { url: fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'fixture-master', modelPrefix: providerId },
});

type Mode = 'off' | 'observe' | 'enforce';
type Route = { reason: string; outcome: string; requirement?: string; decision?: string; switches: number };
/** enforce 기록의 결과 → 같은 턴의 observe decision(라우터 판정) */
const DECISION_OF: Record<string, string> = { switched: 'local', blocked: 'blocked', 'text-only': 'text-only' };
interface RunResult {
    /** 끝난 모습 — 답 본문 또는 던진 오류의 이름·사유 */
    end: { answer: string } | { error: string; reason?: string };
    tokens: string[];
    /** 외부로 실제 보낸 요청(시스템 프롬프트 제외) — 호출 수·도구·메시지 비교용 */
    sent: Array<{ tools: string[]; tool_choice: unknown; messages: unknown[] }>;
    localCalls: number;
    routes: Route[];
    /** observe 판정 로그 줄([ToolRoute] … 관찰(observe)) */
    observeLines: string[];
}

async function runOnce(mode: Mode, emptyFallback: 'true' | 'false', message: string, skillRequired: boolean): Promise<RunResult> {
    if (mode === 'off') delete process.env.EXTERNAL_TOOL_POLICY; else process.env.EXTERNAL_TOOL_POLICY = mode;
    process.env.EXTERNAL_EMPTY_FALLBACK = emptyFallback;
    resetProviderRejectionsForTest();
    resetToolEvidenceForTest();
    external.requests.length = 0;
    local.requests.length = 0;
    logs.length = 0;
    const tokens: string[] = [];
    const localResolved = { providerId: 'local-llm', modelId: 'qwen-test', fullId: 'local-llm:qwen-test', provider: provider(local, 'local-llm') } as unknown as ResolvedProvider;
    const deps = {
        currentUserContext: { userId: '3', role: 'user' },
        allowedTools: [searchDef, saveDef],
        ...(skillRequired ? { skillRequiredToolNames: [SAVE] } : {}),
        providerRouter: { resolve: jest.fn(async () => localResolved), getExternalKeysRepo: () => undefined },
        onSystemEvent: () => undefined,
    } as never;
    const req = { message, userId: '3', userRole: 'user' as const, clientRequestId: 'req-observe-empty' };
    const resolved = { providerId: EXT, modelId: MODEL, fullId: `${EXT}:${MODEL}`, provider: provider(external, EXT) } as unknown as ResolvedProvider;
    let end: RunResult['end'];
    try {
        end = { answer: await streamFromExternalProvider(deps, resolved, req as never, (t) => { if (t) tokens.push(t); }) };
    } catch (err) {
        end = { error: (err as Error).name, reason: (err as { reason?: string }).reason };
    }
    const records = logs.filter((l) => l.startsWith('[HarnessHistory] ')).map((l) => JSON.parse(l.slice('[HarnessHistory] '.length)) as { stage: string; route?: Route });
    return {
        end,
        tokens,
        sent: external.requests.map((b) => ({
            tools: ((b.tools as Array<{ function: { name: string } }> | undefined) ?? []).map((t) => t.function.name),
            tool_choice: b.tool_choice,
            messages: ((b.messages as Array<{ role: string }>) ?? []).filter((m) => m.role !== 'system'),
        })),
        localCalls: local.requests.length,
        routes: records.filter((r) => r.stage === 'tool_route').map((r) => r.route!),
        observeLines: logs.filter((l) => l.includes('[ToolRoute]') && l.includes('관찰(observe)')),
    };
}

const ENV_KEYS = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK', 'LLM_MODEL_PROFILES_JSON'] as const;
const saved: Record<string, string | undefined> = {};
beforeAll(async () => {
    external = await startLlmFixture((_i, body) => externalReply(body));
    local = await startLlmFixture(() => text('로컬 답'));
});
afterAll(async () => { await external.close(); await local.close(); });
beforeEach(() => {
    for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    executeTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: '검색 결과' }] });
});
afterEach(() => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

type Pair = [reason: string, outcome: string];
/** [이름, 말, 스킬 필수, 외부 응답, enforce 기록(EXTERNAL_EMPTY_FALLBACK=false), enforce 기록(=true)] — enforce 기록은 종전 동작 그대로의 기대값 */
const CASES: Array<[string, string, boolean, (body: Record<string, unknown>) => FixtureReply, Pair[], Pair[]]> = [
    ['강제 턴의 확정된 빈 stop', ASK, false, emptyWhenTools(empty()), [['forced_tool_missing', 'blocked']], [['empty_tool_turn', 'switched']]],
    ['강제 턴의 확정되지 않은 빈 턴(length)', ASK, false, emptyWhenTools(empty('length')), [['forced_tool_missing', 'blocked']], [['forced_tool_missing', 'switched']]],
    ['강제 턴의 추론 전용 빈 턴', ASK, false, emptyWhenTools(reasoningOnly), [['forced_tool_missing', 'blocked']], [['forced_tool_missing', 'switched']]],
    ['강제 없는 필수 턴의 확정된 빈 stop', PLAIN_ASK, true, emptyWhenTools(empty()), [], [['empty_tool_turn', 'switched']]],
    ['강제 없는 필수 턴의 추론 전용 빈 턴', PLAIN_ASK, true, emptyWhenTools(reasoningOnly), [], []],
    ['선택 턴의 빈 stop 연속 2회(재질문 뒤에도 빈 stop)', PLAIN_ASK, false, () => empty(), [], [['empty_tool_turn', 'switched']]],
    ['선택 턴의 빈 stop 1회(정상 재질문으로 답함)', PLAIN_ASK, false, emptyWhenTools(empty()), [], []],
];

describe('observe — 도구를 실은 턴의 빈 응답을 enforce 였다면의 사유로 1건(동작 무변화)', () => {
    describe.each(['false', 'true'] as const)('EXTERNAL_EMPTY_FALLBACK=%s', (flag) => {
        it.each(CASES)('%s', async (_label, message, skill, reply, enforceFalse, enforceTrue) => {
            externalReply = reply;
            const off = await runOnce('off', flag, message, skill);
            const observed = await runOnce('observe', flag, message, skill);
            const enforced = await runOnce('enforce', flag, message, skill);

            // 동작 무변화: 답·흘린 글자·외부 호출 수·보낸 도구와 메시지·내부 호출 수가 off 와 같다
            expect(observed.end).toEqual(off.end);
            expect(observed.tokens).toEqual(off.tokens);
            expect(observed.sent).toEqual(off.sent);
            expect(observed.localCalls).toBe(off.localCalls);
            expect(off.localCalls).toBe(0);
            // off 는 기록·로그 0
            expect(off.routes).toEqual([]);
            expect(off.observeLines).toEqual([]);
            // enforce 는 종전 그대로
            expect(enforced.routes.map((r) => [r.reason, r.outcome])).toEqual(flag === 'true' ? enforceTrue : enforceFalse);
            // observe 는 enforce 와 같은 사유로 observed, decision 은 enforce 가 실제로 한 일 — 시도당 최대 1건, 로그도 1줄
            const expected = enforced.routes.map((r) => [r.reason, 'observed', DECISION_OF[r.outcome]]);
            expect(observed.routes.map((r) => [r.reason, r.outcome, r.decision])).toEqual(expected);
            expect(observed.routes.every((r) => r.switches === 0 && r.requirement === enforced.routes[0]?.requirement)).toBe(true);
            expect(observed.observeLines).toHaveLength(expected.length);
        });
    });

    it('채팅 전환이 막힌 배포: enforce 는 빈 응답 전환 대신 강제 턴 명시적 실패 — observe 도 같은 사유(forced_tool_missing) 1건', async () => {
        const flags = EXTERNAL_CHAT_FALLBACK as { ENABLED: boolean };
        flags.ENABLED = false;
        try {
            externalReply = emptyWhenTools(empty());
            const off = await runOnce('off', 'true', ASK, false);
            const observed = await runOnce('observe', 'true', ASK, false);
            const enforced = await runOnce('enforce', 'true', ASK, false);
            expect(enforced.routes.map((r) => [r.reason, r.outcome])).toEqual([['forced_tool_missing', 'blocked']]);
            expect(observed.routes.map((r) => [r.reason, r.outcome, r.decision])).toEqual([['forced_tool_missing', 'observed', 'blocked']]);
            expect(observed.end).toEqual(off.end);
            expect(observed.sent).toEqual(off.sent);
            expect(observed.observeLines).toEqual([expect.stringContaining('enforce 였다면 blocked')]);
        } finally {
            flags.ENABLED = true;
        }
    });

    it('기록·로그에는 모델 ID·사유·결과만 — 요청 원문·검색어·키는 남지 않는다', async () => {
        externalReply = emptyWhenTools(empty());
        const observed = await runOnce('observe', 'false', ASK, false);
        expect(observed.routes).toEqual([expect.objectContaining({ path: 'chat', requested: `${EXT}:${MODEL}`, reason: 'forced_tool_missing', requirement: 'required', decision: 'blocked', outcome: 'observed', switches: 0 })]);
        expect(observed.observeLines).toEqual([expect.stringContaining(`${EXT}:${MODEL} 첫 턴 강제 도구(${SEARCH}) 빈 턴 — enforce 였다면 blocked 관찰(observe)`)]);
        const raw = JSON.stringify(observed.routes) + observed.observeLines.join('\n');
        for (const secret of [ASK, 'fixture-user-key', 'fixture-master']) expect(raw).not.toContain(secret);
    });
});

describe('observed 의 decision — enforce 였다면의 라우터 판정(같은 사유도 실패·전환이 갈린다)', () => {
    const triple = (r: RunResult) => r.routes.map((x) => [x.reason, x.outcome, x.decision]);
    const asObserved = (enforced: RunResult) => enforced.routes.map((x) => [x.reason, 'observed', DECISION_OF[x.outcome]]);

    it.each([
        ['본문으로 답함(enforce 는 그 본문 없이 전환)', () => text('검색 없이 쓴 답'), 'local'],
        ['빈 턴(enforce 는 명시적 실패)', emptyWhenTools(empty()), 'blocked'],
    ] as const)('EXTERNAL_EMPTY_FALLBACK=false 강제 검색 턴 — %s: forced_tool_missing / decision=%s', async (_label, reply, decision) => {
        externalReply = reply;
        const observed = await runOnce('observe', 'false', ASK, false);
        const enforced = await runOnce('enforce', 'false', ASK, false);
        expect(triple(observed)).toEqual([['forced_tool_missing', 'observed', decision]]);
        expect(triple(observed)).toEqual(asObserved(enforced));
    });

    it.each([
        ['선택 턴', PLAIN_ASK, false, true, 'text-only'],
        ['강제 검색 턴(필수)', ASK, false, true, 'local'],
        ['스킬 필수 턴', PLAIN_ASK, true, true, 'local'],
        ['강제 검색 턴, 채팅 전환이 막힌 배포', ASK, false, false, 'blocked'],
    ] as const)('자동 도구 선택 400 — %s: tool_unsupported / decision=%s', async (_label, message, skill, allowLocal, decision) => {
        const flags = EXTERNAL_CHAT_FALLBACK as { ENABLED: boolean };
        flags.ENABLED = allowLocal;
        try {
            externalReply = (body) => (body.tools ? { kind: 'error', status: 400, body: badRequestBody(AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE) } : text('도구 없이 쓴 답'));
            const observed = await runOnce('observe', 'false', message, skill);
            const enforced = await runOnce('enforce', 'false', message, skill);
            expect(triple(observed)).toEqual([['tool_unsupported', 'observed', decision]]);
            expect(triple(observed)).toEqual(asObserved(enforced));
        } finally {
            flags.ENABLED = true;
        }
    });
});
