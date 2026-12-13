/**
 * 재현 시험(현재 동작 고정) — 2026-12-13 운영 단계 적용 관찰 두 가지:
 *  ① 필수 도구 미호출: 강제 검색 턴에서 외부 모델이 도구를 부르지 않고 본문으로 답했다.
 *  ② 빈 응답: 도구가 실린 첫 호출마다 확정된 빈 stop — 기본 동작은 도구를 뺀 재질문으로 답을 받는다.
 * 가짜 LLM 서버에 실제 어댑터·SDK 를 붙인다. 공급자 이름은 쓰지 않는다.
 * 첫 턴 **강제** 도구의 보장(enforce)은 external-forced-tool 시험이 맡는다. 여기 사례(정책 off, 강제가 아닌 필수 도구,
 * sendToolChoice 없는 어댑터 호출)는 그 개선 뒤에도 의도적으로 그대로인 동작이다.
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
import type { ToolDefinition } from '../../../llm/types';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../../__tests__/utils/llm-fixture-server';
import { resetProviderRejectionsForTest } from '../../../llm/execution-policy';
import { resetToolEvidenceForTest, toolEvidenceSize } from '../../external-tool-evidence';

const TOOL = 'lookup_fact';
const toolDef = { type: 'function', function: { name: TOOL, description: '사실을 찾는다', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } } };
const AUTO_SIG = '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set';

let external: LlmFixture;
let local: LlmFixture;
let externalReply: (i: number) => FixtureReply;

const text = (t: string): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant', content: t }), sseChunk({}, { finish_reason: 'stop' })] });
const emptyStop: FixtureReply = { kind: 'stream', chunks: [sseChunk({ role: 'assistant' }), sseChunk({}, { finish_reason: 'stop' })] };

const provider = (fixture: LlmFixture, providerId: string) => new OpenAICompatProvider({
    providerId, apiKey: 'fixture-user-key', baseUrl: 'https://unused.example/v1',
    gateway: { url: fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'fixture-master', modelPrefix: providerId },
});
const resolved = (providerId: string, modelId: string, fixture: LlmFixture) =>
    ({ providerId, modelId, fullId: `${providerId}:${modelId}`, provider: provider(fixture, providerId) }) as unknown as ResolvedProvider;

function run() {
    const events: Array<{ type: string }> = [];
    const deps = {
        currentUserContext: { userId: '3', role: 'user' },
        allowedTools: [toolDef],
        skillRequiredToolNames: [TOOL], // 구조적으로 필수인 도구 턴(requirement=required)
        providerRouter: { resolve: jest.fn(async () => resolved('local-llm', 'qwen-test', local)), getExternalKeysRepo: () => undefined },
        onSystemEvent: (e: { type: string }) => { events.push(e); },
    } as never;
    const req = { message: '이 사실을 찾아 줘', userId: '3', userRole: 'user' as const, clientRequestId: 'req-repro' };
    return { out: streamFromExternalProvider(deps, resolved('ext-a', 'big-model', external), req as never, () => undefined), events };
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

describe('① 필수 도구 미호출', () => {
    it('어댑터: sendToolChoice 없이(정책 off·observe) 첫 턴 도구를 강제(named tool_choice)해도 외부 OpenAI 호환 요청에는 tool_choice 가 실리지 않는다', async () => {
        externalReply = () => text('본문 답');
        const p = provider(external, 'ext-a');
        await p.streamChat(
            { messages: [{ role: 'user', content: 'q' }], modelId: 'big-model', tools: [toolDef as ToolDefinition], tool_choice: { type: 'function', function: { name: TOOL } } },
            { onToken: () => undefined },
        );
        expect(external.requests[0].tools).toEqual(expect.arrayContaining([expect.objectContaining({ function: expect.objectContaining({ name: TOOL }) })]));
        expect(external.requests[0]).not.toHaveProperty('tool_choice'); // 실제 전송은 implicit-auto — 강제는 앱 안에서만 존재
        expect(p.describeToolWire({ tools: [toolDef as ToolDefinition], tool_choice: { type: 'function', function: { name: TOOL } } }).choice).toBe('implicit-auto');
    });

    it.each(['off', 'enforce'])('루프(%s): 필수 도구 턴에 모델이 도구 없이 본문으로 답하면 그대로 끝난다 — 도구 실행 0회·판정 0건·전환 0회', async (policy) => {
        if (policy !== 'off') { process.env.EXTERNAL_TOOL_POLICY = policy; process.env.EXTERNAL_EMPTY_FALLBACK = 'true'; }
        externalReply = () => text('도구 없이 쓴 답');
        const r = run();
        await expect(r.out).resolves.toContain('도구 없이 쓴 답');
        expect(external.requests).toHaveLength(1);
        expect(executeTool).not.toHaveBeenCalled();
        expect(local.requests).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(0);
        expect(r.events.filter((e) => e.type === 'model_fallback')).toHaveLength(0);
    });
});

describe('② 도구가 실린 호출의 빈 응답', () => {
    it('기본(off): 확정된 빈 stop 이면 도구를 뺀 재질문 1회로 답을 받는다 — 필수 도구는 끝내 실행되지 않는다', async () => {
        externalReply = (i) => (i === 0 ? emptyStop : text('재질문 답'));
        const r = run();
        await expect(r.out).resolves.toContain('재질문 답');
        expect(external.requests).toHaveLength(2);
        expect(external.requests[0].tools).toBeDefined();
        expect(external.requests[1].tools).toBeUndefined(); // 두 번째 호출은 도구 없음 + 본문 강제 지시
        const last = (external.requests[1].messages as Array<{ role: string }>).at(-1);
        expect(last?.role).toBe('user');
        expect(executeTool).not.toHaveBeenCalled();
        expect(local.requests).toHaveLength(0);
    });

    it('가설 대조: 200 SSE 본문에 담긴 자동 도구 선택 오류는 상태 코드가 없어 미지원으로 판정·캐시하지 않는다(사유 유실 경로)', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        externalReply = () => ({ kind: 'stream', chunks: [{ error: { message: AUTO_SIG, type: 'BadRequestError', code: 400 } }] });
        const r = run();
        // 끝나는 모습(관찰 고정): 도구 판정이 아니라 일반 실패로 보고 기존 로컬 폴백 규칙을 탄다 — 화면 안내는 "응답하지 않아" 쪽
        await expect(r.out).resolves.toContain('로컬응답');
        expect(external.requests).toHaveLength(1);
        expect(local.requests).toHaveLength(1);
        expect(toolEvidenceSize()).toBe(0);
        expect(r.events.map((e) => e.type)).toEqual(['model_fallback']);
    });
});
