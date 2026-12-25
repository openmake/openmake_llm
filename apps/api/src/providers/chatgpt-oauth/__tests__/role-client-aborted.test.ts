/**
 * ProviderRoleClient — 도중에 끊긴 답을 다른 클라이언트(llm/stream-parser)와 같이 `aborted` 로 알린다.
 *
 * 종전에는 provider 의 `finishReason: 'aborted'` 를 버려, 받은 데까지의 글이 끝난 답과 같아 보이고 잘린 도구 호출이 빈 인자의 호출로
 * 나갔다. 진짜 provider 와 SDK 를 거친다 — SDK 는 본문 도중의 중단을 오류 없이 끝낸다.
 */
import { throttleExternalClient } from '../../../llm/external-throttle';
import { startLlmFixture, type LlmFixture } from '../../../__tests__/utils/llm-fixture-server';
import { ChatGPTOAuthProvider } from '../provider';
import { createProviderRoleClient } from '../role-client';

const TEXT = { type: 'response.output_text.delta', delta: '만들게요.' };
const CALL = { type: 'response.output_item.added', item: { type: 'function_call', id: 'i', call_id: 'c', name: 'write_file', arguments: '' } };
const ARGS = { type: 'response.function_call_arguments.delta', item_id: 'i', delta: '{"path":"a' };
const REST = { type: 'response.function_call_arguments.delta', item_id: 'i', delta: '.md"}' };
const DONE = { type: 'response.completed', response: { usage: { input_tokens: 3, output_tokens: 4 } } };

let fixture: LlmFixture;
let chunks: Record<string, unknown>[] = [];
let stall = false;
beforeAll(async () => { fixture = await startLlmFixture(() => ({ kind: 'stream', chunks, ...(stall && { stall: true }) })); });
afterAll(() => fixture.close());

/** 글을 받으면 끊는다(cut) — 상류는 보낸 뒤 붙잡고 있다. */
async function ask(sent: Record<string, unknown>[], cut: boolean) {
    chunks = sent;
    stall = cut;
    const controller = new AbortController();
    const onUsage = jest.fn();
    const provider = new ChatGPTOAuthProvider({
        session: { accessToken: 'a', refreshToken: 'r', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
        transportFactory: () => ({ baseURL: fixture.baseURL, fetch: globalThis.fetch }),
    });
    // 역할 경로가 쓰는 것과 같이 스로틀 프록시로 감싼다
    const client = throttleExternalClient(createProviderRoleClient({ provider, modelId: 'm', onUsage }), 'chatgpt');
    const reply = await client.chat([{ role: 'user', content: '파일을 만들어 줘' }], undefined, (token) => {
        if (cut && token) setTimeout(() => controller.abort(), 50); // 뒤따르는 도구 조각이 닿은 뒤에 끊는다
    }, { signal: controller.signal });
    return { reply, onUsage };
}

describe('ProviderRoleClient — 도중에 끊긴 답', () => {
    it('받은 글과 함께 aborted 를 싣는다', async () => {
        const { reply, onUsage } = await ask([TEXT], true);
        expect(reply).toMatchObject({ role: 'assistant', content: '만들게요.', aborted: true });
        expect(onUsage).not.toHaveBeenCalled();
    });

    it('잘린 도구 호출은 빈 인자의 호출로 내보내지 않는다', async () => {
        const { reply } = await ask([TEXT, CALL, ARGS], true);
        expect(reply.aborted).toBe(true);
        expect(reply.content).toBe('만들게요.');
        expect(reply).not.toHaveProperty('tool_calls');
    });

    it('다 받은 뒤에 끊긴 답은 끝 이유로 알린다 — 부르는 쪽이 버리고 다시 묻지 않게', async () => {
        const { reply, onUsage } = await ask([TEXT, DONE], true);
        expect(reply).toMatchObject({ content: '만들게요.', aborted: true, metrics: { prompt_tokens: 3, completion_tokens: 4, finish_reason: 'stop' } });
        expect(onUsage).toHaveBeenCalledTimes(1);
        expect((await ask([TEXT], true)).reply.metrics).not.toHaveProperty('finish_reason');
    });

    it('도구를 부르며 끝난 답이면 그것도 알린다 — 호출은 다른 클라이언트처럼 버렸으므로 온전하지 않다', async () => {
        const { reply } = await ask([TEXT, CALL, ARGS, REST, DONE], true);
        expect(reply).not.toHaveProperty('tool_calls');
        expect(reply.metrics?.finish_reason).toBe('tool_calls');
    });

    it('끝까지 온 답에는 표시가 없고 도구 호출·사용량은 그대로다', async () => {
        const { reply, onUsage } = await ask([TEXT, CALL, ARGS, REST, DONE], false);
        expect(reply).not.toHaveProperty('aborted');
        expect(reply.tool_calls).toEqual([{ id: 'c', type: 'function', function: { name: 'write_file', arguments: { path: 'a.md' } } }]);
        expect(onUsage).toHaveBeenCalledWith({ model: 'm', promptTokens: 3, completionTokens: 4 });
    });
});

describe('ProviderRoleClient — 길이 상한에 잘린 답', () => {
    const LIMIT = { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 3, output_tokens: 4 } } };

    it('글만 쓰다 잘렸으면 finish_reason 으로 알리고, 사용량은 그대로다', async () => {
        const { reply, onUsage } = await ask([TEXT, LIMIT], false);
        expect(reply).toMatchObject({ content: '만들게요.', metrics: { prompt_tokens: 3, completion_tokens: 4, finish_reason: 'length' } });
        expect(reply).not.toHaveProperty('aborted');
        expect(onUsage).toHaveBeenCalledWith({ model: 'm', promptTokens: 3, completionTokens: 4 });
    });

    it.each([['인자가 중간에서', [ARGS]], ['인자가 오기 전에', []]])('도구를 부르다 %s 잘렸으면 그 호출에 표시하고, 상한도 알린다', async (_how, args) => {
        const { reply } = await ask([TEXT, CALL, ...args, LIMIT], false);
        expect(reply.tool_calls).toEqual([{ id: 'c', type: 'function', argumentsInvalid: true, function: { name: 'write_file', arguments: {} } }]);
        expect(reply.metrics?.finish_reason).toBe('length');
    });

    it('상한에 닿지 않아도 인자 JSON 이 깨졌으면 표시한다', async () => {
        const { reply } = await ask([CALL, ARGS, DONE], false);
        expect(reply.tool_calls?.[0]).toMatchObject({ argumentsInvalid: true, function: { arguments: {} } });
        expect(reply.metrics).not.toHaveProperty('finish_reason');
    });

    it('정상으로 끝난 답에는 끝 이유도 표시도 싣지 않는다 — 전과 같다', async () => {
        const { reply } = await ask([TEXT, CALL, ARGS, REST, DONE], false);
        expect(reply.metrics).toEqual({ prompt_tokens: 3, completion_tokens: 4 });
        expect(reply.tool_calls?.[0]).not.toHaveProperty('argumentsInvalid');
    });
});
