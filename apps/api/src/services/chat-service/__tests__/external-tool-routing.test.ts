/**
 * 채팅 경로의 외부 도구 판정·전환(하네스 P1 작업 3) — 가짜 LLM 서버 두 대(외부·로컬)에 실제 어댑터·SDK 를 붙여 본다.
 * 공급자 이름은 쓰지 않는다(특정 공급자 하드코딩 금지) — 판정은 오류 본문의 문구와 실제 전송 방식만 본다.
 * R8(빈 stop 전환)·R9(전환 제외)·R10(부작용 1회)·R11(요청 격리) + R13(off·observe·전환 비활성) 일부.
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
import { resetProviderRejectionsForTest } from '../../../llm/execution-policy';
import { resetToolEvidenceForTest, toolEvidenceSize } from '../../external-tool-evidence';
import { EXTERNAL_CHAT_FALLBACK } from '../../../config/runtime-limits';

const TOOL = 'save_note';
const toolDef = { type: 'function', function: { name: TOOL, description: '메모를 쓴다', parameters: { type: 'object', properties: { path: { type: 'string' } } } } };
const EXT = 'ext-a';
const AUTO_400 = { error: { message: '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set', type: 'BadRequestError', code: 400 } };
const VISION_400 = { error: { message: 'image input is not supported by this model', type: 'BadRequestError', code: 400 } };

let external: LlmFixture;
let local: LlmFixture;
let externalReply: (i: number) => FixtureReply;
let localReply: (i: number) => FixtureReply;

const text = (t: string): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant', content: t }), sseChunk({}, { finish_reason: 'stop' })] });
const empty = (finish = 'stop'): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant' }), sseChunk({}, { finish_reason: finish })] });
const toolCall = (id: string, path = 'a.txt'): FixtureReply => ({
    kind: 'stream',
    chunks: [
        sseChunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: TOOL, arguments: JSON.stringify({ path }) } }] }),
        sseChunk({}, { finish_reason: 'tool_calls' }),
    ],
});
const err400 = (body: Record<string, unknown>): FixtureReply => ({ kind: 'error', status: 400, body });

function resolved(providerId: string, modelId: string, fixture: LlmFixture): ResolvedProvider {
    return {
        providerId, modelId, fullId: `${providerId}:${modelId}`,
        provider: new OpenAICompatProvider({
            providerId, apiKey: 'user-key', baseUrl: 'https://unused.example/v1',
            gateway: { url: fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'gateway-master', modelPrefix: providerId },
        }),
    } as unknown as ResolvedProvider;
}

function run(opts: { required?: boolean; userId?: string; abortSignal?: AbortSignal } = {}) {
    const tokens: string[] = [];
    const events: Array<{ type: string; message?: string; metadata?: Record<string, unknown> }> = [];
    const served: string[] = [];
    const userId = opts.userId ?? '3';
    const deps = {
        currentUserContext: { userId, role: 'user' },
        allowedTools: [toolDef],
        ...(opts.required ? { skillRequiredToolNames: [TOOL] } : {}),
        providerRouter: { resolve: jest.fn(async () => resolved('local-llm', 'qwen-test', local)), getExternalKeysRepo: () => undefined },
        onSystemEvent: (e: { type: string; message?: string; metadata?: Record<string, unknown> }) => { events.push(e); },
    } as never;
    const req = { message: '메모 a.txt 를 써 줘', userId, userRole: 'user' as const, clientRequestId: `req-${userId}`, onServedModel: (m: string) => served.push(m), ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}) };
    const out = streamFromExternalProvider(deps, resolved(EXT, 'big-model', external), req as never, (t) => { if (t) tokens.push(t); });
    return { out, tokens, events, served };
}

type Wire = { role: string; tool_call_id?: string };
const sentTools = (body: Record<string, unknown>) => body.tools as unknown[] | undefined;

const ENV_KEYS = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK'] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
    external = await startLlmFixture((i) => externalReply(i));
    local = await startLlmFixture((i) => localReply(i));
});
afterAll(async () => { await external.close(); await local.close(); });
beforeEach(() => {
    for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    resetProviderRejectionsForTest();
    resetToolEvidenceForTest();
    external.requests.length = 0;
    local.requests.length = 0;
    localReply = () => text('로컬응답');
    executeTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: '저장함: a.txt' }] });
});
afterEach(() => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe('R13 — off·observe 는 기존 호출 순서, 전환 비활성은 내부 대체 금지', () => {
    it('off(기본): 자동 도구 선택 400 은 기존대로 오류 — 로컬 0회, 판정 기록 0건', async () => {
        externalReply = () => err400(AUTO_400);
        const r = run({ required: true });
        await expect(r.out).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', status: 400 });
        expect(external.requests).toHaveLength(1);
        expect(local.requests).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(0);
        expect(r.events).toHaveLength(0);
    });

    it('observe: 판정만 기록하고 요청 흐름은 off 와 같다', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        externalReply = () => err400(AUTO_400);
        const r = run({ required: true });
        await expect(r.out).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', status: 400 });
        expect(external.requests).toHaveLength(1);
        expect(local.requests).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(1);
        // 기록이 있어도 observe 는 다음 요청을 바꾸지 않는다 — 도구를 그대로 보낸다
        externalReply = () => text('외부응답');
        await expect(run({ required: true }).out).resolves.toContain('외부응답');
        expect(sentTools(external.requests[1])).toEqual(expect.arrayContaining([toolDef]));
    });

    it('enforce 라도 채팅 전환을 끄면 필수 도구 거절을 내부로 대체하지 않는다', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        const flags = EXTERNAL_CHAT_FALLBACK as { ENABLED: boolean };
        flags.ENABLED = false;
        try {
            externalReply = () => err400(AUTO_400);
            const r = run({ required: true });
            await expect(r.out).rejects.toMatchObject({ status: 400 });
            expect(local.requests).toHaveLength(0);
            expect(r.events).toHaveLength(0);
        } finally { flags.ENABLED = true; }
    });
});

describe('enforce — 자동 도구 선택 거절', () => {
    beforeEach(() => { process.env.EXTERNAL_TOOL_POLICY = 'enforce'; });

    it('선택적 도구: 같은 모델로 tools·tool_choice 없이 한 번 다시 — 로컬 0회', async () => {
        externalReply = (i) => (i === 0 ? err400(AUTO_400) : text('도구 없이 답함'));
        const r = run();
        await expect(r.out).resolves.toContain('도구 없이 답함');
        expect(external.requests).toHaveLength(2);
        expect(sentTools(external.requests[0])).toEqual(expect.arrayContaining([toolDef]));
        expect(sentTools(external.requests[1])).toBeUndefined();
        expect(external.requests[1].tool_choice).toBeUndefined();
        expect(local.requests).toHaveLength(0);
        expect(r.events).toHaveLength(0);
    });

    it('필수 도구: 로컬로 한 번 전환해 도구를 1회 실행하고, 실제 모델과 사유를 1회 알린다', async () => {
        externalReply = () => err400(AUTO_400);
        localReply = (i) => (i === 0 ? toolCall('call_l1') : text('로컬이 저장함'));
        const r = run({ required: true });
        await expect(r.out).resolves.toContain('로컬이 저장함');
        expect(external.requests).toHaveLength(1);
        expect(local.requests).toHaveLength(2);
        expect(sentTools(local.requests[0])).toEqual(expect.arrayContaining([toolDef]));
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(r.events.map((e) => e.type)).toEqual(['model_fallback']);
        expect(r.events[0].metadata).toMatchObject({ toolRouteReason: 'tool_unsupported', from: `${EXT}:big-model`, to: expect.stringContaining('local-llm:') });
        expect(r.events[0].message).toContain('도구');
        expect(r.served).toHaveLength(1);
    });

    it('확인된 미지원은 보내기 전에 정한다 — 필수는 외부 0회·로컬 1회, 선택적은 도구 없이 1회', async () => {
        externalReply = () => err400(AUTO_400);
        await run({ required: true }).out;
        external.requests.length = 0;
        local.requests.length = 0;

        const req = run({ required: true });
        await expect(req.out).resolves.toContain('로컬응답');
        expect(external.requests).toHaveLength(0);
        expect(local.requests).toHaveLength(1);

        externalReply = () => text('외부 텍스트');
        const opt = run();
        await expect(opt.out).resolves.toContain('외부 텍스트');
        expect(external.requests).toHaveLength(1);
        expect(sentTools(external.requests[0])).toBeUndefined();
    });

    it('판정은 사용자(키 주인) 범위로만 재사용한다 — 다른 사용자는 도구를 그대로 보낸다', async () => {
        externalReply = () => err400(AUTO_400);
        await run({ required: true, userId: '3' }).out;
        external.requests.length = 0;
        externalReply = () => text('B 의 외부응답');
        await expect(run({ required: true, userId: '4' }).out).resolves.toContain('B 의 외부응답');
        expect(external.requests).toHaveLength(1);
        expect(sentTools(external.requests[0])).toEqual(expect.arrayContaining([toolDef]));
    });

    it('일반 400(비전 등)은 도구 오류가 아니다 — 전환 0회·판정 기록 0건', async () => {
        externalReply = () => err400(VISION_400);
        const r = run({ required: true });
        await expect(r.out).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', status: 400 });
        expect(external.requests).toHaveLength(1);
        expect(local.requests).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(0);
    });

    it('R10: 외부가 부작용 도구를 실행한 뒤 거절되면 로컬은 같은 호출을 다시 실행하지 않고 끝난 도구 턴을 이어 받는다', async () => {
        externalReply = (i) => (i === 0 ? toolCall('call_e1') : err400(AUTO_400));
        localReply = (i) => (i === 0 ? toolCall('call_l9') : text('이어서 답함')); // 다른 ID 로 같은 호출
        const r = run({ required: true });
        await expect(r.out).resolves.toContain('이어서 답함');
        expect(executeTool).toHaveBeenCalledTimes(1);
        const carried = (local.requests[0].messages as Wire[]).filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
        expect(carried).toEqual(['call_e1']);
    });
});

describe('R8·R9 — 확정된 빈 stop 전환(enforce + EXTERNAL_EMPTY_FALLBACK)', () => {
    beforeEach(() => { process.env.EXTERNAL_TOOL_POLICY = 'enforce'; process.env.EXTERNAL_EMPTY_FALLBACK = 'true'; });

    it('필수 도구를 쓰기 전 빈 stop: 기존 재질문 없이 내부 전환 1회', async () => {
        externalReply = () => empty();
        const r = run({ required: true });
        await expect(r.out).resolves.toContain('로컬응답');
        expect(external.requests).toHaveLength(1);
        expect(local.requests).toHaveLength(1);
        expect(r.events[0].metadata?.toolRouteReason).toBe('empty_tool_turn');
        expect(r.events.map((e) => e.type)).toEqual(['model_fallback']);
    });

    it('선택적 도구의 빈 stop 연속 2회: 기존 재질문 1회 뒤에 전환 최대 1회', async () => {
        externalReply = () => empty();
        const r = run();
        await expect(r.out).resolves.toContain('로컬응답');
        expect(external.requests).toHaveLength(2);
        expect(sentTools(external.requests[1])).toBeUndefined(); // 재질문은 도구를 끈 턴
        expect(local.requests).toHaveLength(1);
    });

    it('정상 도구 호출만 반환하면 전환 없이 도구를 1회 실행한다', async () => {
        externalReply = (i) => (i === 0 ? toolCall('call_ok') : text('외부 완료'));
        const r = run({ required: true });
        await expect(r.out).resolves.toContain('외부 완료');
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(local.requests).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(1); // 지원 관찰
    });

    it.each([
        ['길이 제한(length)', (): FixtureReply => empty('length')],
        ['추론 전용', (): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant', reasoning_content: '생각만 함' }), sseChunk({}, { finish_reason: 'stop' })] })],
        ['종료 사유 미상', (): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant' })] })],
    ])('%s 는 신규 전환 대상이 아니다 — 기존 재질문·안내문으로 끝난다', async (_label, reply) => {
        externalReply = () => reply();
        const r = run({ required: true });
        await r.out;
        expect(local.requests).toHaveLength(0);
        expect(r.events).toHaveLength(0);
    });

    it('필수 도구를 이미 실행한 뒤의 빈 stop 은 기존 재질문으로 처리한다(부작용 뒤 전환 금지)', async () => {
        externalReply = (i) => (i === 0 ? toolCall('call_once') : i === 1 ? empty() : text('재질문 답'));
        const r = run({ required: true });
        await expect(r.out).resolves.toContain('재질문 답');
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(local.requests).toHaveLength(0);
    });

    it('글자를 내보낸 뒤 끊기면 전환하지 않는다(중복 출력 0)', async () => {
        externalReply = () => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant', content: '외부 일부' }), sseChunk({ content: ' 더' })], dropAfter: 1 });
        const r = run({ required: true });
        await expect(r.out).rejects.toBeDefined();
        expect(r.tokens.join('')).toBe('외부 일부');
        expect(local.requests).toHaveLength(0);
    });

    it('EXTERNAL_EMPTY_FALLBACK 없이 enforce 만이면 빈 stop 은 기존 처리 그대로', async () => {
        delete process.env.EXTERNAL_EMPTY_FALLBACK;
        externalReply = () => empty();
        const r = run({ required: true });
        await r.out;
        expect(external.requests).toHaveLength(2);
        expect(local.requests).toHaveLength(0);
    });
});

describe('R11 — 동시 요청 격리', () => {
    beforeEach(() => { process.env.EXTERNAL_TOOL_POLICY = 'enforce'; });

    it('두 요청 중 하나를 취소해도 다른 요청의 전환·실제 모델 통지는 그 요청에만 일어난다', async () => {
        externalReply = () => err400(AUTO_400);
        const ac = new AbortController();
        ac.abort();
        const cancelled = run({ required: true, userId: '5', abortSignal: ac.signal });
        const live = run({ required: true, userId: '6' });
        const [c, l] = await Promise.allSettled([cancelled.out, live.out]);
        expect(c.status).toBe('rejected');
        expect(l).toMatchObject({ status: 'fulfilled', value: expect.stringContaining('로컬응답') });
        expect(cancelled.served).toHaveLength(0);
        expect(cancelled.events).toHaveLength(0);
        expect(live.served).toHaveLength(1);
        expect(local.requests).toHaveLength(1);
    });
});

describe('필수 여부(toolRequirementOf)·모델 사용 불가 기록 제외', () => {
    const { toolRequirementOf } = jest.requireActual('../external-tool-plan') as typeof import('../external-tool-plan');
    const { markModelUnusableFireAndForget } = jest.requireActual('../external-model-availability') as typeof import('../external-model-availability');
    const { ExternalToolRouteError } = jest.requireActual('../../../llm/external-tool-policy') as typeof import('../../../llm/external-tool-policy');
    const t = (name: string) => ({ type: 'function', function: { name, description: '', parameters: {} } }) as never;

    it('도구 목록 길이만으로 required 로 보지 않는다 — 첫 턴 강제·노출된 스킬 필수 도구만 required', () => {
        expect(toolRequirementOf({ tools: [], presetOnly: false, presetCount: 0 })).toBe('none');
        expect(toolRequirementOf({ tools: [t('a'), t('b'), t('c')], presetOnly: false, presetCount: 0 })).toBe('optional');
        expect(toolRequirementOf({ tools: [t('a')], forcedFirstTurnToolName: 'a', presetOnly: false, presetCount: 0 })).toBe('required');
        expect(toolRequirementOf({ tools: [t('a')], skillRequiredToolNames: ['a'], presetOnly: false, presetCount: 0 })).toBe('required');
        expect(toolRequirementOf({ tools: [t('a')], skillRequiredToolNames: ['gone'], presetOnly: false, presetCount: 0 })).toBe('optional');
    });

    it('서버가 먼저 실행해 끝내는 preset 턴은 모델의 도구 요구가 아니다', () => {
        expect(toolRequirementOf({ tools: [t('a')], forcedFirstTurnToolName: 'a', presetOnly: true, presetCount: 1 })).toBe('none');
    });

    it('도구 경로 오류는 텍스트가 되는 모델을 사용 불가로 기록하지 않는다', () => {
        const mark = jest.fn().mockResolvedValue(undefined);
        const deps = { providerRouter: { getExternalKeysRepo: () => ({ markModelAvailability: mark }) } } as never;
        const res = { providerId: EXT, modelId: 'big-model', fullId: `${EXT}:big-model` } as never;
        markModelUnusableFireAndForget(deps, 'u1', res, 'NOT_SUPPORTED', new ExternalToolRouteError('tool_unsupported', 'x', 'local'));
        expect(mark).not.toHaveBeenCalled();
        markModelUnusableFireAndForget(deps, 'u1', res, 'NOT_SUPPORTED', new Error('대조: 진짜 미지원'));
        expect(mark).toHaveBeenCalledTimes(1);
    });
});

describe('이력(harness-history tool_route) — 모델 ID·사유·횟수·결과만', () => {
    const history = require('../../../utils/harness-history') as typeof import('../../../utils/harness-history');
    let spy: jest.SpyInstance;
    beforeEach(() => { spy = jest.spyOn(history, 'historyEvent'); });
    afterEach(() => spy.mockRestore());
    const routes = () => spy.mock.calls.filter((c) => c[0] === 'tool_route').map((c) => (c[1] as { route: Record<string, unknown> }).route);

    it('observe 는 observed, 선택적 재시도는 text-only, 필수 전환은 switched(실제 모델 포함)', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        externalReply = () => err400(AUTO_400);
        await run({ required: true }).out.catch(() => undefined);
        expect(routes()).toEqual([expect.objectContaining({ path: 'chat', via: 'gateway', outcome: 'observed', reason: 'tool_unsupported', switches: 0 })]);

        spy.mockClear();
        resetToolEvidenceForTest();
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        externalReply = (i) => (i === 0 ? err400(AUTO_400) : text('t'));
        external.requests.length = 0;
        await run().out;
        expect(routes()).toEqual([expect.objectContaining({ outcome: 'text-only', requirement: 'optional' })]);

        spy.mockClear();
        resetToolEvidenceForTest();
        externalReply = () => err400(AUTO_400);
        await run({ required: true }).out;
        const [r] = routes();
        expect(r).toMatchObject({ outcome: 'switched', via: 'gateway', requested: `${EXT}:big-model`, served: expect.stringContaining('local-llm:'), switches: 1, requirement: 'required' });
        expect(JSON.stringify(spy.mock.calls)).not.toMatch(/user-key|메모 a\.txt/);
    });
});

describe('외부 사용량 기록 — 보내기 전 전환은 외부 호출이 아니다', () => {
    const exec = require('../external-tool-exec') as typeof import('../external-tool-exec');
    let spy: jest.SpyInstance;
    beforeEach(() => { spy = jest.spyOn(exec, 'recordExternalUsageFireAndForget').mockImplementation(() => undefined); process.env.EXTERNAL_TOOL_POLICY = 'enforce'; });
    afterEach(() => spy.mockRestore());
    const externalRows = () => spy.mock.calls.filter((c) => (c[1] as { resolved: { providerId: string } }).resolved.providerId === EXT);

    it('실호출 거절은 외부 사용량(오류)을 남기고, 다음 요청의 보내기 전 전환은 남기지 않는다', async () => {
        externalReply = () => err400(AUTO_400);
        await run({ required: true }).out;
        expect(externalRows()).toHaveLength(1);
        spy.mockClear();
        await run({ required: true }).out;
        expect(external.requests).toHaveLength(1); // 두 번째 요청은 외부로 가지 않았다
        expect(externalRows()).toHaveLength(0);
    });
});
