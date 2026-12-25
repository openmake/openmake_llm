/**
 * 게이트웨이(LiteLLM 1.114.2)가 실제로 돌려주는 usage 로 캐시 적중분을 가르는지 본다 — 값은 가짜 상류를 붙여 받은 그대로다(null 포함, 관계없는 필드만 뺌).
 * 적중분이 입력에 든 응답만 읽어야 한다. 밖에서 센 값을 읽으면 작업의 토큰 예산이 새 입력까지 깎아 준다.
 * 일반 응답과 스트림은 모양이 다르고 읽는 자리도 셋이라(서버 모델의 두 길, 외부 모델) 모두 지나가 본다.
 */
import OpenAI from 'openai';
import { OpenAICompatProvider } from '../../providers/openai-compat-provider';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../__tests__/utils/llm-fixture-server';
import { nonStreamChat, streamChat } from '../stream-parser';

const none = { audio_tokens: null, image_tokens: null, video_tokens: null, initial_prompt_tokens: null };
const anthropic = { ...none, cache_write_tokens: 0, cache_creation_tokens: 0 };
const SHAPES: Array<[string, number | undefined, Record<string, unknown>]> = [
    ['vLLM — 입력에 든 적중분', 80, { prompt_tokens: 100, prompt_tokens_details: { ...none, cached_tokens: 80, text_tokens: null } }],
    ['Anthropic 을 직접 부름 — 적중분을 입력에 더하고 새 입력을 text_tokens 로 적는다', 80,
        { prompt_tokens: 100, prompt_tokens_details: { ...anthropic, cached_tokens: 80, text_tokens: 20 }, cache_creation_input_tokens: 0, cache_read_input_tokens: 80 }],
    ['Anthropic 을 직접 부름 — 모두 적중해 새 입력이 0', 80,
        { prompt_tokens: 80, prompt_tokens_details: { ...anthropic, cached_tokens: 80, text_tokens: 0 }, cache_creation_input_tokens: 0, cache_read_input_tokens: 80 }],
    ['OpenAI 호환 상류가 cache_read_input_tokens 를 줌 — 옮겨 적기만 하고 입력에 더하지 않는다', undefined,
        { prompt_tokens: 100, prompt_tokens_details: { ...none, cached_tokens: 80, text_tokens: null }, cache_read_input_tokens: 80 }],
];

let fixture: LlmFixture;
let reply: () => FixtureReply;
const messages = [{ role: 'user' as const, content: '안녕' }];
const client = () => new OpenAI({ baseURL: fixture.baseURL, apiKey: 'test', maxRetries: 0 });

beforeAll(async () => { fixture = await startLlmFixture(() => reply()); });
afterAll(async () => { await fixture.close(); });

describe.each(SHAPES)('%s', (_name, cached, shape) => {
    const usage = { completion_tokens: 1, ...shape };
    const stream = (): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ content: '답' }, { finish_reason: 'stop' }), { ...sseChunk({}), choices: [], usage }] });

    it('서버 모델의 일반 응답', async () => {
        reply = () => ({ kind: 'json', body: { choices: [{ message: { content: '답' }, finish_reason: 'stop' }], usage } });
        expect((await nonStreamChat(client(), { model: 'm', messages })).metrics?.cached_prompt_tokens).toBe(cached);
    });

    it('서버 모델의 스트림', async () => {
        reply = stream;
        expect((await streamChat(client(), { model: 'm', messages }, () => undefined)).metrics?.cached_prompt_tokens).toBe(cached);
    });

    it('외부 모델의 스트림', async () => {
        reply = stream;
        const provider = new OpenAICompatProvider({
            providerId: 'ext', apiKey: 'test', baseUrl: 'https://ext.example.com/v1',
            gateway: { url: fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'test', modelPrefix: 'ext' },
        });
        expect((await provider.streamChat({ messages, modelId: 'm' }, {})).usage?.cached_prompt_tokens).toBe(cached);
    });
});
