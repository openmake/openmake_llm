/**
 * 모델 폴백 뒤 도구 이중 실행(하네스 C2) — 가짜 LLM 서버 두 대(외부·로컬)에 실제 어댑터·SDK 를 붙여 리뷰 표를 그대로 재현한다.
 * 외부 모델이 부작용 도구를 부른 뒤 본문 전에 503 → 로컬 폴백. 종전에는 폴백이 처음부터 다시 돌아 같은 도구가 두 번 실행됐다.
 * 도구 실행은 tool-runtime 대역(CLAUDE.md #2141), 승인 정책은 none.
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

// 표 밖 내장 도구 = external 등급(부작용 있음). 외부 MCP 이름(`server::tool`)은 정책 none 에서 바닥 거절돼 실행되지 않는다
const WRITE = 'save_note';
const toolDef = { type: 'function', function: { name: WRITE, description: '메모를 쓴다', parameters: { type: 'object', properties: { path: { type: 'string' } } } } };

let external: LlmFixture;
let local: LlmFixture;
let externalReply: (i: number) => FixtureReply;
let localReply: (i: number) => FixtureReply;

const toolCallReply = (id: string, args: Record<string, unknown>): FixtureReply => ({
    kind: 'stream',
    chunks: [
        sseChunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: WRITE, arguments: JSON.stringify(args) } }] }),
        sseChunk({}, { finish_reason: 'tool_calls' }),
    ],
});
const textReply = (text: string): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant', content: text }), sseChunk({}, { finish_reason: 'stop' })] });

function resolved(providerId: string, modelId: string, fixture: LlmFixture): ResolvedProvider {
    return {
        providerId, modelId, fullId: `${providerId}:${modelId}`,
        provider: new OpenAICompatProvider({
            providerId, apiKey: 'user-key', baseUrl: 'https://unused.example/v1',
            gateway: { url: fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'gateway-master', modelPrefix: providerId },
        }),
    } as unknown as ResolvedProvider;
}

function run() {
    const tokens: string[] = [];
    const deps = {
        currentUserContext: { userId: '3', role: 'user' },
        allowedTools: [toolDef],
        providerRouter: { resolve: jest.fn(async () => resolved('local-llm', 'qwen-test', local)), getExternalKeysRepo: () => undefined },
        onSystemEvent: () => undefined,
    } as never;
    const req = { message: '메모 a.txt 를 써 줘', userId: '3', userRole: 'user' as const, onServedModel: () => undefined };
    const out = streamFromExternalProvider(deps, resolved('hasa', 'big-model', external), req as never, (t) => { if (t) tokens.push(t); });
    return { out, tokens };
}

type WireMessage = { role: string; content?: string; tool_call_id?: string; tool_calls?: Array<{ id: string; function: { name: string } }> };
const wireMessages = (body: Record<string, unknown>): WireMessage[] => body.messages as WireMessage[];

beforeAll(async () => {
    external = await startLlmFixture((i) => externalReply(i));
    local = await startLlmFixture((i) => localReply(i));
});
afterAll(async () => { await external.close(); await local.close(); });
beforeEach(() => {
    external.requests.length = 0;
    local.requests.length = 0;
    executeTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: '저장함: a.txt' }] });
});

describe('외부 모델이 도구 호출 뒤 본문 전에 503 → 로컬 폴백 (C2)', () => {
    it('로컬이 같은 호출을 다시 부르면 실행하지 않고 앞 결과를 쓴다 — 실행 1회', async () => {
        externalReply = (i) => (i === 0 ? toolCallReply('call_ext_1', { path: 'a.txt' }) : { kind: 'error', status: 503 });
        localReply = (i) => (i === 0 ? toolCallReply('call_loc_1', { path: 'a.txt' }) : textReply('a.txt 에 저장했습니다'));
        const r = run();
        await expect(r.out).resolves.toContain('a.txt 에 저장했습니다');
        expect(executeTool).toHaveBeenCalledTimes(1);
        // 로컬의 두 번째 요청에 앞 결과가 그대로 들어갔다
        const toolResult = wireMessages(local.requests[1]).find((m) => m.role === 'tool' && m.tool_call_id === 'call_loc_1');
        expect(toolResult?.content).toContain('저장함: a.txt');
    });

    it('로컬의 첫 요청에 앞 시도의 도구 턴(assistant tool_calls + 결과)이 이어 붙는다 — 끝난 동작을 보고 바로 답한다', async () => {
        externalReply = (i) => (i === 0 ? toolCallReply('call_ext_1', { path: 'a.txt' }) : { kind: 'error', status: 503 });
        localReply = () => textReply('이미 저장됐습니다');
        const r = run();
        await expect(r.out).resolves.toContain('이미 저장됐습니다');
        expect(executeTool).toHaveBeenCalledTimes(1);
        const msgs = wireMessages(local.requests[0]);
        const assistant = msgs.find((m) => m.role === 'assistant' && m.tool_calls?.length);
        expect(assistant?.tool_calls?.[0]).toMatchObject({ id: 'call_ext_1', function: { name: WRITE } });
        expect(msgs.find((m) => m.role === 'tool')).toMatchObject({ tool_call_id: 'call_ext_1' });
        expect(msgs[msgs.length - 1].role).toBe('tool'); // 대화 끝 = 앞 시도의 도구 결과
    });

    it('로컬이 인자를 바꿔 부르면 다른 호출이라 실행한다', async () => {
        externalReply = (i) => (i === 0 ? toolCallReply('call_ext_1', { path: 'a.txt' }) : { kind: 'error', status: 503 });
        localReply = (i) => (i === 0 ? toolCallReply('call_loc_1', { path: 'b.txt' }) : textReply('b.txt 도 저장'));
        await expect(run().out).resolves.toContain('b.txt 도 저장');
        expect(executeTool).toHaveBeenCalledTimes(2);
    });
});
// 결과 불명(실행 중 예외로 폴백)은 fallback-tool-ledger.test.ts 의 배치 단위 시험 — 일반 도구 예외는 external-tool-exec 가 결과 문구로 바꿔 폴백까지 가지 않는다.

describe('폴백이 없는 경우는 종전 그대로', () => {
    it('한 시도 안에서 같은 호출을 두 턴에 부르면 두 번 실행한다(쓰고 다시 쓰기)', async () => {
        externalReply = (i) => (i === 0 ? toolCallReply('c1', { path: 'a.txt' }) : i === 1 ? toolCallReply('c2', { path: 'a.txt' }) : textReply('끝'));
        await expect(run().out).resolves.toContain('끝');
        expect(executeTool).toHaveBeenCalledTimes(2);
        expect(local.requests).toHaveLength(0);
    });

    it('도구 없이 503 이면 로컬은 종전처럼 처음부터 — 이어 붙일 도구 턴이 없다', async () => {
        externalReply = () => ({ kind: 'error', status: 503 });
        localReply = () => textReply('로컬응답');
        await expect(run().out).resolves.toContain('로컬응답');
        expect(executeTool).not.toHaveBeenCalled();
        expect(wireMessages(local.requests[0]).some((m) => m.role === 'tool')).toBe(false);
    });
});
