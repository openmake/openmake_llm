/**
 * 도중에 끊긴 답 — 무응답 감시·호출 상한·시간 예산이 끊은 답을 끝난 답으로 받지 않는다.
 *
 * SDK 는 본문 도중의 중단을 오류 없이 끝낸다. 종전에는 그래서 받은 데까지의 글이 최종 답이 되고(다시 묻지 않음), OAuth 역할 모델은 잘린
 * 도구 호출이 빈 인자로 실행됐다. chat 을 흉내 낸 시험은 "끊으면 던진다" 를 가정해 이것을 보지 못했다 — 여기서는 진짜 클라이언트를 가짜 서버에 붙인다.
 */
jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return { ...actual, AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, FINAL_TURN_MIN_MS: 500, TURN_CALL_TIMEOUT_RETRY_MAX: 1 } };
});
jest.mock('../../../runtime-ports/tool-runtime', () => ({ ...jest.requireActual('../../../runtime-ports/tool-runtime'), getToolRuntime: () => ({}) }));

import { sseChunk, startLlmFixture, type FixtureReply, type LlmFixture } from '../../../__tests__/utils/llm-fixture-server';
import { createClient, type LLMClient } from '../../../llm';
import { ChatGPTOAuthProvider } from '../../../providers/chatgpt-oauth/provider';
import { createProviderRoleClient } from '../../../providers/chatgpt-oauth/role-client';
import { chatTurnWithRoleFallback, TurnCallCapExceeded, type AgentRoleState } from '../role-client';
import { runSubagent } from '../subagent';
import { AgentTaskTurnTimeout, callAgentTurnWithBudget } from '../turn-call';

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
    it('OAuth 모델의 받은 데까지를 끝난 결과로 돌려주지 않는다', async () => {
        replies = [stalled(oauth.text('만들게요.'), ...oauth.cutCall)];
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 300);
        const onExit = jest.fn();
        const out = await runSubagent({
            client: oauthClient(), personaPrompt: 'persona', subgoal: '하위 목표', tools: TOOLS, userCtx: { userId: '3' }, taskId: 'task-1',
            sandboxCfg: { approvalPolicy: 'none', approvalTimeoutMs: 0 }, signal: controller.signal, onExit,
        } as never);
        expect(out).toMatch(/^Error: /);
        expect(onExit.mock.calls).toEqual([['error']]);
    });
});
