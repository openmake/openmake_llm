/**
 * OpenAI 호환 어댑터의 실제 도구 요청 모양(외부 하네스 P1) — 판정이 "보낸 것" 을 잘못 알면 일반 400 을 도구 오류로 오인한다.
 * 이 어댑터는 tool_choice 를 싣지 않으므로 도구가 있으면 implicit-auto, 키는 지문으로만 남는다.
 * 상류 finish_reason 원문과 버린 도구 조각도 결과에 실린다(빈 응답 전환 판정 재료).
 */
import { OpenAICompatProvider } from '../openai-compat-provider';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../__tests__/utils/llm-fixture-server';
import { CHAT_COMPLETIONS_PATH } from '../../llm/external-tool-policy';
import type { ToolDefinition } from '../../llm';

const tool = { type: 'function', function: { name: 'echo_probe', description: 'x', parameters: { type: 'object', properties: {} } } } as ToolDefinition;

describe('describeToolWire', () => {
    const direct = new OpenAICompatProvider({ providerId: 'ext-a', apiKey: 'secret-key-a', baseUrl: 'https://api.example.com/v1' });

    it('도구가 있으면 implicit-auto — 호출자가 tool_choice 를 줘도 이 어댑터는 싣지 않는다', () => {
        expect(direct.describeToolWire({ tools: [tool] })).toMatchObject({ toolCount: 1, choice: 'implicit-auto', via: 'direct', endpoint: 'https://api.example.com/v1', pathVersion: CHAT_COMPLETIONS_PATH });
        expect(direct.describeToolWire({ tools: [tool], tool_choice: { type: 'function', function: { name: 'echo_probe' } } }).choice).toBe('implicit-auto');
        expect(direct.describeToolWire({ tools: [] })).toMatchObject({ toolCount: 0, choice: 'none' });
    });

    it('키 원문은 남지 않고, 키가 다르면 지문이 다르다', () => {
        const wire = direct.describeToolWire({ tools: [tool] });
        expect(JSON.stringify(wire)).not.toContain('secret-key-a');
        const other = new OpenAICompatProvider({ providerId: 'ext-a', apiKey: 'secret-key-b', baseUrl: 'https://api.example.com/v1' });
        expect(other.describeToolWire({ tools: [tool] }).keyRef).not.toBe(wire.keyRef);
    });

    it('게이트웨이 경유는 다른 경로로 구분한다', () => {
        const gw = new OpenAICompatProvider({ providerId: 'ext-a', apiKey: 'secret-key-a', baseUrl: 'https://api.example.com/v1', gateway: { url: 'http://gateway.example', masterKey: 'm', modelPrefix: 'ext-a' } });
        const wire = gw.describeToolWire({ tools: [tool] });
        expect(wire.via).toBe('gateway');
        expect(wire.endpoint).not.toBe('https://api.example.com/v1');
        expect(JSON.stringify(wire)).not.toContain('"m"');
    });
});

describe('streamChat 결과의 상류 종료 사유·버린 조각', () => {
    let fixture: LlmFixture;
    let reply: FixtureReply;
    beforeAll(async () => { fixture = await startLlmFixture(() => reply); });
    afterAll(async () => { await fixture.close(); });

    const provider = () => new OpenAICompatProvider({
        providerId: 'ext-a', apiKey: 'k', baseUrl: 'https://unused.example/v1',
        gateway: { url: fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'gm', modelPrefix: 'ext-a' },
    });

    it('length 로 끝난 빈 응답은 finishReason 은 stop 이어도 upstreamFinishReason 이 length 다', async () => {
        reply = { kind: 'stream', chunks: [sseChunk({ role: 'assistant' }), sseChunk({}, { finish_reason: 'length' })] };
        const r = await provider().streamChat({ modelId: 'm', messages: [{ role: 'user', content: 'hi' }] }, {});
        expect(r.upstreamFinishReason).toBe('length');
        expect(r.droppedToolFragment).toBeUndefined();
    });

    it('끝 이유 없이 스트림이 끝나면 endedEarly 로 알린다', async () => {
        const ask = () => provider().streamChat({ modelId: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [tool] }, {});
        const opened = sseChunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'echo_probe', arguments: '' } }] });
        reply = { kind: 'stream', chunks: [opened] };
        expect((await ask()).endedEarly).toBe(true);
        reply = { kind: 'stream', chunks: [opened, sseChunk({}, { finish_reason: 'tool_calls' })] };
        expect((await ask()).endedEarly).toBeUndefined();
    });

    it('깨진 도구 인자는 droppedToolFragment 로 알린다', async () => {
        reply = { kind: 'stream', chunks: [
            sseChunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'echo_probe', arguments: '{"text": ' } }] }),
            sseChunk({}, { finish_reason: 'tool_calls' }),
        ] };
        const r = await provider().streamChat({ modelId: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [tool] }, {});
        expect(r.droppedToolFragment).toBe(true);
        expect(r.upstreamFinishReason).toBe('tool_calls');
    });
});
