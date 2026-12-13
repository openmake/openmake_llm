/**
 * 외부 도구 판정(하네스 P1) 합성 400 격리 시험 — 채팅 경로.
 *
 * 운영(v1.178.0)에서 enforce / EXTERNAL_EMPTY_FALLBACK=false 의 실제 동작은 확인된 적이 없다(스테이징 키 무효·운영 키 복사 금지).
 * 여기서는 "자동 도구 선택을 켜지 않은 upstream" 대역(요청 모양으로 400 을 정한다)을 127.0.0.1 에 띄우고, 운영과 같은 게이트웨이 경유
 * OpenAICompatProvider → openai SDK → HTTP 400 → 판정(external-tool-routing) → 전환(external-fallback) 전 구간을 지나가게 한다.
 * 판정 함수만 부르는 단위 시험(llm/__tests__/external-tool-policy)과 겹치지 않게, 단언은 실제로 오간 HTTP 요청과 이력·도구 실행 횟수로 한다.
 *
 * 채팅 어댑터는 항상 스트리밍이고, 모델 프로필에 named 지원 근거(namedToolChoice)가 없으면 tool_choice 를 싣지 않는다(첫 턴 강제도) —
 * 이 시험은 근거를 선언하지 않으므로 도구가 실린 채팅 요청은 upstream 에서 늘 자동 선택이다.
 */
const executeTool = jest.fn();
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool, normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }) }),
}));
// 운영에서는 검색 add-on 이 web_search 를 읽기 등급으로 기여한다 — add-on 을 올리지 않는 이 시험에서는 그 기여만 흉내 낸다(save_note 는 등급표에 없어 부작용)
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
import { OpenAICompatProvider } from '../../../providers/openai-compat-provider';
import type { ResolvedProvider } from '../../../providers/provider-router';
import { resetProviderRejectionsForTest } from '../../../llm/execution-policy';
import { resetToolEvidenceForTest, toolEvidenceSize } from '../../external-tool-evidence';
import { getConfig } from '../../../config/env';
import {
    startAutoToolChoiceUpstream, badRequestBody, textReply, toolCallReply,
    AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE, OTHER_TOOL_400_MESSAGE, HTTP_BAD_REQUEST, type AutoToolChoiceUpstream, type RejectionForm,
} from '../../../__tests__/utils/auto-tool-choice-upstream';

const history = require('../../../utils/harness-history') as typeof import('../../../utils/harness-history');

const EXT = 'ext-synth';
const EXT_MODEL = 'big-model';
const SEARCH = 'web_search';
const SAVE = 'save_note';
const fn = (name: string, props: Record<string, unknown>) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: props } } });
const allowedTools = [fn(SEARCH, { query: { type: 'string' } }), fn(SAVE, { path: { type: 'string' } })];
/** 명시적 웹 검색 요청 — 첫 턴 web_search 강제 → 필수 도구 턴(운영 12:23:31 전환 건과 같은 종류) */
const SEARCH_ASK = '오늘 서울 날씨를 웹에서 검색해 줘';
/** 검색·스킬 의도가 없는 말 — 도구는 실리지만 필수는 아니다(선택적) */
const PLAIN_ASK = '메모를 잘 정리하는 요령을 알려 줘';
const SAVE_ASK = '메모 a.txt 를 써 줘';

let external: AutoToolChoiceUpstream;
let local: AutoToolChoiceUpstream;

function resolved(providerId: string, modelId: string, upstream: AutoToolChoiceUpstream): ResolvedProvider {
    return {
        providerId, modelId, fullId: `${providerId}:${modelId}`,
        // 운영과 같이 외부 provider 는 게이트웨이를 거친다 — 사용자 키는 x-api-key, 게이트웨이 키는 Authorization
        provider: new OpenAICompatProvider({
            providerId, apiKey: 'user-key', baseUrl: 'https://unused.example/v1',
            gateway: { url: upstream.fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'gateway-master', modelPrefix: providerId },
        }),
    } as unknown as ResolvedProvider;
}

type Event = { type: string; message?: string; metadata?: Record<string, unknown> };
function chat(message: string, opts: { userId?: string; skillRequired?: string[] } = {}) {
    const events: Event[] = [];
    const served: string[] = [];
    const userId = opts.userId ?? '3';
    const deps = {
        currentUserContext: { userId, role: 'user' },
        allowedTools,
        ...(opts.skillRequired ? { skillRequiredToolNames: opts.skillRequired } : {}),
        providerRouter: { resolve: jest.fn(async () => resolved('local-llm', 'local-model', local)), getExternalKeysRepo: () => undefined },
        onSystemEvent: (e: Event) => { events.push(e); },
    } as never;
    const req = { message, userId, userRole: 'user' as const, clientRequestId: `req-${userId}-${message.length}`, onServedModel: (m: string) => served.push(m) };
    const out = streamFromExternalProvider(deps, resolved(EXT, EXT_MODEL, external), req as never, () => undefined);
    return { out, events, served };
}

let historySpy: jest.SpyInstance;
const routes = () => historySpy.mock.calls.filter((c) => c[0] === 'tool_route').map((c) => (c[1] as { route: Record<string, unknown> }).route);
const fallbacks = () => historySpy.mock.calls.filter((c) => c[0] === 'model_fallback');
const localFullId = () => `local-llm:${getConfig().llmDefaultModel}`;
const toolNames = (body: Record<string, unknown>) => ((body.tools as Array<{ function: { name: string } }> | undefined) ?? []).map((t) => t.function.name);

const ENV_KEYS = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK'] as const;
const saved: Record<string, string | undefined> = {};
const policy = (mode: string | undefined, emptyFallback: 'true' | 'false' = 'false') => {
    if (mode === undefined) delete process.env.EXTERNAL_TOOL_POLICY; else process.env.EXTERNAL_TOOL_POLICY = mode;
    process.env.EXTERNAL_EMPTY_FALLBACK = emptyFallback;
};

beforeAll(async () => {
    external = await startAutoToolChoiceUpstream();
    local = await startAutoToolChoiceUpstream();
});
afterAll(async () => { await external.close(); await local.close(); });
beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    resetProviderRejectionsForTest();
    resetToolEvidenceForTest();
    external.reset({ mode: 'reject', reply: () => textReply('외부 답') });
    // 로컬 모델은 자동 도구 선택을 켜 둔 서버다
    local.reset({ mode: 'accept', reply: () => textReply('로컬 답') });
    executeTool.mockReset().mockImplementation(async (name: string) => ({ content: [{ type: 'text', text: `${name} 결과` }] }));
    historySpy = jest.spyOn(history, 'historyEvent');
});
afterEach(() => {
    historySpy.mockRestore();
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

describe('1. enforce / false — 필수 도구 턴(명시적 검색)이 자동 도구 선택 400 을 받으면', () => {
    beforeEach(() => policy('enforce'));

    it.each<[string, RejectionForm]>([
        ['upstream 원문', 'direct'],
        ['게이트웨이가 감싼 문구', 'gateway-wrapped'],
    ])('%s: 로컬로 정확히 1회 전환하고 외부를 다시 부르지 않는다', async (_label, form) => {
        external.rejection = badRequestBody(AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE, form);
        local.reply = (n) => (n === 0 ? toolCallReply('call_l1', SEARCH, { query: '서울 날씨' }) : textReply('로컬 답'));
        const r = chat(SEARCH_ASK);
        await expect(r.out).resolves.toContain('로컬 답');

        // 외부: 도구를 실은 스트리밍 요청 1건, tool_choice 없음(첫 턴 강제도 싣지 않는다) → 400. 재호출 0
        expect(external.shapes).toEqual([{ stream: true, toolCount: expect.any(Number), toolChoice: undefined, rejected: true }]);
        expect(toolNames(external.fixture.requests[0])).toEqual(expect.arrayContaining([SEARCH, SAVE]));
        // 로컬: 같은 도구로 이어 받아 검색 1회 → 답
        expect(local.shapes).toHaveLength(2);
        expect(toolNames(local.fixture.requests[0])).toEqual(expect.arrayContaining([SEARCH, SAVE]));
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(executeTool.mock.calls[0][0]).toBe(SEARCH);

        // 채팅은 게이트웨이 경유(운영과 같다) — 기록에 전송 경로가 남는다
        expect(routes()).toEqual([{
            path: 'chat', requested: `${EXT}:${EXT_MODEL}`, served: localFullId(), reason: 'tool_unsupported',
            requirement: 'required', via: 'gateway', switches: 1, outcome: 'switched', latencyMs: expect.any(Number),
        }]);
        expect(fallbacks()).toHaveLength(1);
        expect(r.events.map((e) => e.type)).toEqual(['model_fallback']);
        expect(r.events[0].metadata).toMatchObject({ from: `${EXT}:${EXT_MODEL}`, to: localFullId(), code: 'UPSTREAM_ERROR' });
        expect(r.served).toHaveLength(1);
        expect(toolEvidenceSize()).toBe(1);
    });

    it('같은 사용자의 다음 필수 턴은 보내기 전에 로컬로 간다 — 외부 요청 0건', async () => {
        await chat(SEARCH_ASK).out;
        external.reset({ mode: 'reject' });
        local.reset({ mode: 'accept', reply: () => textReply('로컬 답') });
        historySpy.mockClear();

        await expect(chat(SEARCH_ASK).out).resolves.toContain('로컬 답');
        expect(external.shapes).toHaveLength(0);
        expect(local.shapes).toHaveLength(1);
        expect(routes()).toEqual([expect.objectContaining({ reason: 'tool_unsupported', requirement: 'required', switches: 1, outcome: 'switched' })]);
    });
});

describe('2. 중복 실행 0건 — 전환 전후로 같은 부작용 호출을 두 번 실행하지 않는다', () => {
    beforeEach(() => policy('enforce'));

    it('외부가 부작용 도구를 실행한 뒤 400 → 로컬이 같은 호출을 다시 내도 실행기는 1회, 앞 결과를 이어 받는다', async () => {
        // 게이트웨이가 자동 도구 선택을 켠 배포와 끈 배포 사이를 오간 경우 — 첫 도구 요청만 받아들여진다
        external.acceptFirstToolRequests = 1;
        external.reply = () => toolCallReply('call_e1', SAVE, { path: 'a.txt' });
        local.reply = (n) => (n === 0 ? toolCallReply('call_l9', SAVE, { path: 'a.txt' }) : textReply('이어서 답함'));
        const r = chat(SAVE_ASK, { skillRequired: [SAVE] });
        await expect(r.out).resolves.toContain('이어서 답함');

        expect(external.shapes.map((s) => s.rejected)).toEqual([false, true]);
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(executeTool.mock.calls[0][0]).toBe(SAVE);
        // 로컬의 첫 요청은 외부가 끝낸 도구 턴(call_e1)을 이어 받았고, 같은 호출(call_l9)의 결과는 실행 없이 앞 결과다
        type Wire = { role: string; tool_call_id?: string; content?: string };
        const first = local.fixture.requests[0].messages as Wire[];
        expect(first.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual(['call_e1']);
        const second = local.fixture.requests[1].messages as Wire[];
        const reused = second.find((m) => m.role === 'tool' && m.tool_call_id === 'call_l9');
        expect(reused?.content).toContain(`${SAVE} 결과`);
        expect(routes()).toEqual([expect.objectContaining({ requirement: 'required', switches: 1, outcome: 'switched', reason: 'tool_unsupported' })]);
    });
});

describe('3. enforce / false — 선택적 도구 턴의 같은 400', () => {
    beforeEach(() => policy('enforce'));

    it('같은 외부 모델로 도구 없이 한 번 다시 부른다(내부 전환 아님) — 외부 2회·로컬 0회', async () => {
        external.reply = () => textReply('도구 없이 답함');
        const r = chat(PLAIN_ASK);
        await expect(r.out).resolves.toContain('도구 없이 답함');

        expect(external.shapes).toEqual([
            { stream: true, toolCount: expect.any(Number), toolChoice: undefined, rejected: true },
            { stream: true, toolCount: 0, toolChoice: undefined, rejected: false },
        ]);
        expect(external.shapes[0].toolCount).toBeGreaterThan(0);
        expect(local.shapes).toHaveLength(0);
        expect(executeTool).not.toHaveBeenCalled();
        expect(r.events).toHaveLength(0);
        expect(routes()).toEqual([{
            path: 'chat', via: 'gateway', requested: `${EXT}:${EXT_MODEL}`, reason: 'tool_unsupported', requirement: 'optional', switches: 0, outcome: 'text-only', latencyMs: expect.any(Number),
        }]);
    });

    it('다음 선택적 턴은 보내기 전에 도구를 뺀다 — 외부 1회, 400 은 다시 나지 않는다', async () => {
        await chat(PLAIN_ASK).out;
        external.reset({ mode: 'reject', reply: () => textReply('두 번째 답') });
        historySpy.mockClear();

        await expect(chat(PLAIN_ASK).out).resolves.toContain('두 번째 답');
        expect(external.shapes).toEqual([{ stream: true, toolCount: 0, toolChoice: undefined, rejected: false }]);
        expect(routes()).toEqual([expect.objectContaining({ requirement: 'optional', switches: 0, outcome: 'text-only' })]);
    });
});

describe('5. 대조군', () => {
    it('observe: 기록만 하고 원래 400 을 그대로 돌려준다 — 외부 1회·로컬 0회', async () => {
        policy('observe');
        const r = chat(SEARCH_ASK);
        await expect(r.out).rejects.toMatchObject({ status: HTTP_BAD_REQUEST, code: 'UPSTREAM_ERROR' });
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(0);
        expect(r.events).toHaveLength(0);
        expect(routes()).toEqual([expect.objectContaining({ path: 'chat', via: 'gateway', reason: 'tool_unsupported', requirement: 'required', switches: 0, outcome: 'observed' })]);
        expect(toolEvidenceSize()).toBe(1);
    });

    it('off(키 없음): 기록도 판정 저장도 없이 원래 400', async () => {
        policy(undefined);
        const r = chat(SEARCH_ASK);
        await expect(r.out).rejects.toMatchObject({ status: HTTP_BAD_REQUEST });
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(0);
    });

    it('enforce 라도 문구가 다른 도구 요청 400 은 전환 0회·기록 0건', async () => {
        policy('enforce');
        external.rejection = badRequestBody(OTHER_TOOL_400_MESSAGE);
        const r = chat(SEARCH_ASK);
        await expect(r.out).rejects.toMatchObject({ status: HTTP_BAD_REQUEST });
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toHaveLength(0);
        expect(fallbacks()).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(0);
    });
});

describe('6. 400 이 아닌 확정된 빈 stop(운영 채팅에서 관측된 증상)과 구분', () => {
    beforeEach(() => { external.mode = 'empty-stop'; external.reply = () => textReply('재질문 답'); });

    it('enforce / EXTERNAL_EMPTY_FALLBACK=false, 명시적 필수 턴: 전환도 도구 끈 재질문도 없이 명시적 실패 — 필수 도구 미실행 성공 0, 일반 폴백 0', async () => {
        policy('enforce', 'false');
        const r = chat(SEARCH_ASK);
        await expect(r.out).rejects.toMatchObject({ name: 'ExternalToolRouteError', code: 'NOT_SUPPORTED', reason: 'forced_tool_missing' });
        expect(external.shapes).toEqual([{ stream: true, toolCount: expect.any(Number), toolChoice: undefined, rejected: false }]);
        expect(local.shapes).toHaveLength(0); // 채팅 폴백 스위치가 켜져 있어도 내부로 가지 않는다
        expect(executeTool).not.toHaveBeenCalled();
        expect(r.events).toHaveLength(0);
        expect(routes()).toEqual([expect.objectContaining({ reason: 'forced_tool_missing', requirement: 'required', switches: 0, outcome: 'blocked' })]);
        expect(toolEvidenceSize()).toBe(0); // 빈 응답은 미지원 근거가 아니다
    });

    it('enforce / EXTERNAL_EMPTY_FALLBACK=false, 선택 턴: 기존 재질문(도구 끈 턴) 1회 그대로 — 판정 기록 0건', async () => {
        policy('enforce', 'false');
        const r = chat(PLAIN_ASK);
        await expect(r.out).resolves.toContain('재질문 답');
        expect(external.shapes).toEqual([
            { stream: true, toolCount: expect.any(Number), toolChoice: undefined, rejected: false },
            { stream: true, toolCount: 0, toolChoice: undefined, rejected: false },
        ]);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toHaveLength(0);
    });

    it.each([['observe'], ['off']])('%s, 명시적 필수 턴: 기존 재질문(도구 끈 턴) 1회 그대로 — 실패·전환 없음(observe 는 enforce 였다면의 사유로 기록만 1건)', async (mode) => {
        policy(mode === 'off' ? undefined : mode, 'false');
        const r = chat(SEARCH_ASK);
        await expect(r.out).resolves.toContain('재질문 답');
        expect(external.shapes).toHaveLength(2);
        expect(external.shapes[1].toolCount).toBe(0);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toEqual(mode === 'observe'
            ? [expect.objectContaining({ reason: 'forced_tool_missing', requirement: 'required', switches: 0, outcome: 'observed' })]
            : []);
    });

    it('대조: EXTERNAL_EMPTY_FALLBACK=true 면 같은 빈 stop 이 empty_tool_turn 으로 전환된다(tool_unsupported 와 다른 사유)', async () => {
        policy('enforce', 'true');
        const r = chat(SEARCH_ASK);
        await expect(r.out).resolves.toContain('로컬 답');
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(1);
        expect(routes()).toEqual([expect.objectContaining({ reason: 'empty_tool_turn', requirement: 'required', switches: 1, outcome: 'switched' })]);
    });
});
