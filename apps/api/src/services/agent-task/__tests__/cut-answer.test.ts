/**
 * 도중에 끊긴 답 — 무응답 감시·호출 상한·시간 예산이 끊은 답을 끝난 답으로 받지 않는다.
 *
 * SDK 는 본문 도중의 중단을 오류 없이 끝낸다. 종전에는 그래서 받은 데까지의 글이 최종 답이 되고(다시 묻지 않음), OAuth 역할 모델은 잘린
 * 도구 호출이 빈 인자로 실행됐다. chat 을 흉내 낸 시험은 "끊으면 던진다" 를 가정해 이것을 보지 못했다 — 여기서는 진짜 클라이언트를 가짜 서버에 붙인다.
 */
jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return { ...actual, AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, FINAL_TURN_MIN_MS: 500, TURN_CALL_TIMEOUT_RETRY_MAX: 1, TURN_RETRY_BACKOFF_MS: 1, TURN_STREAM_IDLE_MS: 300 } };
});
jest.mock('../../../runtime-ports/tool-runtime', () => ({ ...jest.requireActual('../../../runtime-ports/tool-runtime'), getToolRuntime: () => ({}) }));

import { sseChunk, startLlmFixture, type FixtureReply, type LlmFixture } from '../../../__tests__/utils/llm-fixture-server';
import { createClient, type LLMClient } from '../../../llm';
import { estimateTokens } from '../../../llm/model-pool';
import { ChatGPTOAuthProvider } from '../../../providers/chatgpt-oauth/provider';
import { createProviderRoleClient } from '../../../providers/chatgpt-oauth/role-client';
import { chatTurnWithRoleFallback, TurnCallCapExceeded, type AgentRoleState } from '../role-client';
import { runSubagent } from '../subagent';
import { AgentTaskTurnTimeout, callAgentTurnWithBudget } from '../turn-call';
import { callAgentTurnWithContext } from '../turn-context';
import { TurnFinalizeNeeded } from '../types';
import { estimateConversationTokens, estimateToolSchemaTokens } from '../context-estimate';

const TOOLS = [{ type: 'function' as const, function: { name: 'write_file', description: '파일 쓰기', parameters: { type: 'object' as const, properties: {} } } }];
const IDLE = { firstChunkMs: 400, gapMs: 400 };

/** 요청 순서대로 돌려줄 답 — 마지막 것은 되풀이한다. */
let replies: FixtureReply[] = [];
let fixture: LlmFixture;
beforeAll(async () => { fixture = await startLlmFixture((i) => replies[Math.min(i, replies.length - 1)]); });
afterAll(() => fixture.close());
beforeEach(() => { fixture.requests.length = 0; });

const stalled = (...chunks: Record<string, unknown>[]): FixtureReply => ({ kind: 'stream', chunks, stall: true });
const whole = (...chunks: Record<string, unknown>[]): FixtureReply => ({ kind: 'stream', chunks });
/** 내부 모델 — Chat Completions */
const chat = {
    text: (content: string) => sseChunk({ content }),
    cutCall: sseChunk({ tool_calls: [{ index: 0, id: 'c', function: { name: 'write_file', arguments: '{"path":"a' } }] }),
    stop: sseChunk({}, { finish_reason: 'stop' }),
    calls: sseChunk({}, { finish_reason: 'tool_calls' }),
};
/** OAuth 모델 — Responses */
const oauth = {
    text: (delta: string) => ({ type: 'response.output_text.delta', delta }),
    cutCall: [
        { type: 'response.output_item.added', item: { type: 'function_call', id: 'i', call_id: 'c', name: 'write_file', arguments: '' } },
        { type: 'response.function_call_arguments.delta', item_id: 'i', delta: '{"path":"a' },
    ],
    done: { type: 'response.completed', response: { usage: { input_tokens: 3, output_tokens: 3 } } },
};

const oauthClient = (): LLMClient => createProviderRoleClient({
    modelId: 'm',
    provider: new ChatGPTOAuthProvider({
        session: { accessToken: 'a', refreshToken: 'r', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
        transportFactory: () => ({ baseURL: fixture.baseURL, fetch: globalThis.fetch }),
    }),
});
const internalState = (): AgentRoleState => ({ client: createClient({ model: 'm', baseUrl: fixture.baseURL.replace(/\/v1$/, '') }), external: false, fallbackDone: true });
const oauthState = (): AgentRoleState => ({ client: oauthClient(), external: true, fallbackDone: false, externalFullId: 'chatgpt:m' });
const params = (signal = new AbortController().signal) => ({ conversation: [{ role: 'user' as const, content: '보고서를 만들어 줘' }], tools: TOOLS, signal, taskId: 't', userId: 'u' });

describe('chatTurnWithRoleFallback — 도중에 끊긴 답', () => {
    it.each([
        ['글', stalled(chat.text('앞부분만'))],
        ['글과 잘린 도구 호출', stalled(chat.text('만들게요.'), chat.cutCall)],
        ['도구를 부르며 끝났지만 연결이 붙잡힌 답', stalled(chat.text('만들게요.'), chat.cutCall, chat.calls)],
    ])('내부 모델이 %s 뒤에 멎으면 다시 묻는다', async (_name, first) => {
        replies = [first, whole(chat.text('온전한 답'), chat.stop)];
        const onRetry = jest.fn();
        const out = await chatTurnWithRoleFallback(internalState(), { ...params(), idle: IDLE, onRetry });
        expect(out.content).toBe('온전한 답');
        expect(fixture.requests).toHaveLength(2);
        expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('응답 없음') }));
    });

    it('끝 이유까지 왔으면 연결이 붙잡혀 있어도 그 답을 쓴다', async () => {
        replies = [stalled(chat.text('온전한 답'), chat.stop)];
        const out = await chatTurnWithRoleFallback(internalState(), { ...params(), idle: IDLE });
        expect(out.content).toBe('온전한 답');
        expect(fixture.requests).toHaveLength(1);
    });

    it.each([
        ['글', stalled(oauth.text('앞부분만'))],
        ['글과 잘린 도구 호출', stalled(oauth.text('만들게요.'), ...oauth.cutCall)],
    ])('OAuth 모델의 답이 %s 에서 호출 상한에 끊기면 다시 묻는다', async (_name, first) => {
        replies = [first, whole(oauth.text('온전한 답'), oauth.done)];
        const out = await chatTurnWithRoleFallback(oauthState(), { ...params(), callTimeoutMs: 500 });
        expect(out.content).toBe('온전한 답');
        expect(out.tool_calls).toBeUndefined();
        expect(fixture.requests).toHaveLength(2);
    });

    it('OAuth 모델도 끝까지 왔으면 연결이 붙잡혀 있어도 그 답을 쓴다 — 도구를 부르며 끝난 답은 다시 묻는다', async () => {
        replies = [stalled(oauth.text('온전한 답'), oauth.done)];
        expect((await chatTurnWithRoleFallback(oauthState(), { ...params(), callTimeoutMs: 500 })).content).toBe('온전한 답');
        expect(fixture.requests).toHaveLength(1);
        fixture.requests.length = 0;
        replies = [stalled(oauth.text('만들게요.'), ...oauth.cutCall, oauth.done), whole(oauth.text('온전한 답'), oauth.done)];
        expect((await chatTurnWithRoleFallback(oauthState(), { ...params(), callTimeoutMs: 500 })).content).toBe('온전한 답');
        expect(fixture.requests).toHaveLength(2);
    });

    it('OAuth 모델이 거듭 상한에 끊기면 앞부분을 답으로 받지 않고 상한 초과로 끝난다', async () => {
        replies = [stalled(oauth.text('앞부분만'))];
        await expect(chatTurnWithRoleFallback(oauthState(), { ...params(), callTimeoutMs: 400 })).rejects.toBeInstanceOf(TurnCallCapExceeded);
        expect(fixture.requests).toHaveLength(2);
    });

    it('사용자가 취소한 답은 다시 묻지 않고 던진다', async () => {
        replies = [stalled(chat.text('앞부분만'))];
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 300);
        await expect(chatTurnWithRoleFallback(internalState(), { ...params(controller.signal), idle: { firstChunkMs: 5_000, gapMs: 5_000 } }))
            .rejects.toMatchObject({ name: 'AbortError' });
        expect(fixture.requests).toHaveLength(1);
    });
});

describe('끊긴 시도가 쓴 토큰', () => {
    const drop = (...chunks: Record<string, unknown>[]): FixtureReply => ({ kind: 'stream', chunks, dropAfter: chunks.length });
    const ok = whole(chat.text('온전한 답'), chat.stop);

    it.each([
        ['글에서 멎은 내부 모델', internalState, stalled(chat.text('앞부'), chat.text('분만')), { text: '앞부분만', chunks: 2 }],
        ['도구 호출을 쓰다 멎은 내부 모델', internalState, stalled(chat.cutCall), { chunks: 1 }],
        ['글을 보내다 연결이 끊긴 내부 모델', internalState, drop(chat.text('앞부'), chat.text('분만')), { chunks: 2 }],
        ['도구 호출을 쓰다 멎은 OAuth 모델', oauthState, stalled(oauth.text('만들게요.'), ...oauth.cutCall), { text: '만들게요.write_file{"path":"a', chunks: 0 }],
        ['글을 보내다 연결이 끊긴 OAuth 모델', oauthState, drop(oauth.text('만들게요.'), ...oauth.cutCall), { text: '만들게요.write_file{"path":"a', chunks: 0 }],
    ])('%s 의 시도를 한 번 알리고 다시 묻는다', async (_name, state, first, expected) => {
        replies = [first, state === internalState ? ok : whole(oauth.text('온전한 답'), oauth.done)];
        const onCutAttempt = jest.fn(() => undefined);
        const out = await chatTurnWithRoleFallback(state(), { ...params(), ...(state === internalState ? { idle: IDLE } : { callTimeoutMs: 500 }), onCutAttempt });
        expect(out.content).toBe('온전한 답');
        expect(onCutAttempt.mock.calls).toEqual([[expect.objectContaining(expected)]]);
    });

    it('아무것도 오지 않은 시도는 알리지 않는다 — 모델이 일을 시작했는지 알 수 없다', async () => {
        replies = [stalled(), { kind: 'error', status: 503 }, ok];
        const onCutAttempt = jest.fn(() => undefined);
        await chatTurnWithRoleFallback(internalState(), { ...params(), idle: IDLE, onCutAttempt });
        expect(fixture.requests).toHaveLength(3);
        fixture.requests.length = 0;
        replies = [{ kind: 'error', status: 503 }, whole(oauth.text('온전한 답'), oauth.done)];
        await chatTurnWithRoleFallback(oauthState(), { ...params(), callTimeoutMs: 5_000, onCutAttempt });
        expect(fixture.requests).toHaveLength(2);
        expect(onCutAttempt).not.toHaveBeenCalled();
    });

    it('그만두라고 하면 다시 묻지 않고 받은 오류로 끝낸다', async () => {
        replies = [stalled(chat.text('앞부분만')), ok];
        await expect(chatTurnWithRoleFallback(internalState(), { ...params(), idle: IDLE, onCutAttempt: () => new TurnFinalizeNeeded() })).rejects.toBeInstanceOf(TurnFinalizeNeeded);
        expect(fixture.requests).toHaveLength(1);
    });

    it('사용자가 취소했으면 예산이 다했어도 취소로 끝낸다', async () => {
        replies = [stalled(chat.text('앞부분만'))];
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 300);
        await expect(chatTurnWithRoleFallback(internalState(), { ...params(controller.signal), idle: { firstChunkMs: 5_000, gapMs: 5_000 }, onCutAttempt: () => new TurnFinalizeNeeded() }))
            .rejects.toMatchObject({ name: 'AbortError' });
    });

    const turn = (onLostTokens: (n: number) => Error | undefined) => callAgentTurnWithContext({
        ...params(), roleState: internalState(), totalTimeoutMs: 20_000, elapsedActiveMs: 0, finalTurn: false, turn: 0, onLostTokens,
    });
    const sent = estimateConversationTokens(params().conversation) + estimateToolSchemaTokens(TOOLS);

    it('보낸 입력의 어림에 받은 출력을 더한다', async () => {
        replies = [stalled(chat.text('가'.repeat(500))), stalled(chat.text('a'), chat.text('b'), chat.text('c')), ok];
        const lost = jest.fn(() => undefined);
        expect((await turn(lost)).result.content).toBe('온전한 답');
        expect(lost.mock.calls).toEqual([[Math.ceil(sent) + estimateTokens('가'.repeat(500))], [Math.ceil(sent) + 3]]);
    });

    it('서버가 사용량을 준 답은 그 수를 쓴다', async () => {
        replies = [stalled(chat.cutCall, sseChunk({}, { finish_reason: 'tool_calls', usage: { prompt_tokens: 4_000, completion_tokens: 70 } })), ok];
        const lost = jest.fn(() => undefined);
        await turn(lost);
        expect(lost.mock.calls).toEqual([[4_070]]);
    });
});

describe('callAgentTurnWithBudget — 시간 예산이 마무리 턴을 끊었을 때', () => {
    it('받은 데까지를 끝난 답이 아니라 시간 초과의 부분 본문으로 넘긴다', async () => {
        replies = [stalled(chat.text('보고서 앞부분'))];
        const err = await callAgentTurnWithBudget({ ...params(), roleState: internalState(), totalTimeoutMs: 500, elapsedActiveMs: 0, finalTurn: true })
            .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(AgentTaskTurnTimeout);
        expect((err as AgentTaskTurnTimeout).partialContent).toBe('보고서 앞부분');
    });
});

describe('runSubagent — 상위 작업이 도중에 끊었을 때', () => {
    const run = async (hooks: Record<string, unknown>): Promise<string> => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 300);
        return runSubagent({
            client: oauthClient(), personaPrompt: 'persona', subgoal: '하위 목표', tools: TOOLS, userCtx: { userId: '3' }, taskId: 'task-1',
            sandboxCfg: { approvalPolicy: 'none', approvalTimeoutMs: 0 }, signal: controller.signal, ...hooks,
        } as never);
    };

    it('OAuth 모델의 받은 데까지를 끝난 결과로 돌려주지 않는다', async () => {
        replies = [stalled(oauth.text('만들게요.'), ...oauth.cutCall)];
        const onExit = jest.fn();
        expect(await run({ onExit })).toMatch(/^Error: /);
        expect(onExit.mock.calls).toEqual([['error']]);
    });

    it.each([
        ['상위 작업이 끊은 답', stalled(oauth.text('만들게요.'), ...oauth.cutCall)],
        ['연결이 끊긴 답', { kind: 'stream', chunks: [oauth.text('만들게요.'), ...oauth.cutCall], dropAfter: 3 } as FixtureReply],
    ])('%s 이 쓴 토큰을 부모의 예산에 넣는다', async (_name, reply) => {
        replies = [reply];
        const onTokens = jest.fn();
        await run({ onTokens });
        // 보낸 입력(시스템 글·과제·도구)과 받은 데까지의 글
        expect(onTokens).toHaveBeenCalledTimes(1);
        expect(onTokens.mock.calls[0][0]).toBeGreaterThan(estimateToolSchemaTokens(TOOLS) + estimateTokens('하위 목표') + estimateTokens('만들게요.write_file{"path":"a'));
    });

    it('아무것도 받지 못한 시도는 세지 않는다', async () => {
        replies = [stalled()];
        const onTokens = jest.fn();
        expect(await run({ onTokens })).toMatch(/^Error: /);
        expect(onTokens).not.toHaveBeenCalled();
    });
});
