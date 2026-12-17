/**
 * 글로 새어 나온 도구 호출(`<tool_call><function=…>`)도 wire 이름에서 원래 이름으로 되돌린다 — stream-parser 의 안전망 경로.
 * 모델은 tools 에서 본 이름(코덱으로 바꾼 `a__b`)을 글로 쓰므로, 구조화 호출과 같은 코덱으로 되돌려야 dispatch 가 그 도구를 찾는다.
 */
import OpenAI from 'openai';
import { ToolNameCodec } from '../../providers/tool-name-codec';
import { streamChat, nonStreamChat } from '../stream-parser';
import type { ChatRequest } from '../types';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../__tests__/utils/llm-fixture-server';

const MCP = 'agentic-qe-fleet-original::security_scan_comprehensive';
const WIRE = 'agentic-qe-fleet-original__security_scan_comprehensive';
const LEAKED = `<tool_call>\n<function=${WIRE}>\n<parameter=target>\nrepo\n</parameter>\n</function>\n</tool_call>`;
const NO_THINK = { chat_template_kwargs: { enable_thinking: false } };

let fixture: LlmFixture;
let reply: () => FixtureReply;
beforeAll(async () => { fixture = await startLlmFixture(() => reply()); });
afterAll(async () => { await fixture.close(); });

const client = () => new OpenAI({ baseURL: fixture.baseURL, apiKey: 'test', maxRetries: 0 });
const request = (): ChatRequest => ({
    model: 'fixture', messages: [{ role: 'user', content: '점검' }],
    tools: [{ type: 'function', function: { name: MCP, description: '', parameters: { type: 'object', properties: {} } } }],
});

describe('글로 새어 나온 도구 호출의 이름 복원', () => {
    it('스트림: 본문의 <function=wire 이름> 을 원래 이름으로 승격한다', async () => {
        reply = () => ({ kind: 'stream', chunks: [sseChunk({ content: LEAKED }, { finish_reason: 'stop' })] });
        const r = await streamChat(client(), request(), () => undefined, NO_THINK);
        expect(r.tool_calls?.map((c) => c.function.name)).toEqual([MCP]);
    });

    it('비스트림: 같은 규칙', async () => {
        reply = () => ({ kind: 'json', body: { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: LEAKED } }] } });
        const r = await nonStreamChat(client(), request(), NO_THINK);
        expect(r.tool_calls?.map((c) => c.function.name)).toEqual([MCP]);
    });

    it('보내지 않은 이름은 그대로 둔다(추측해 바꾸지 않는다)', async () => {
        reply = () => ({ kind: 'stream', chunks: [sseChunk({ content: '<tool_call>\n<function=other__tool>\n</function>\n</tool_call>' }, { finish_reason: 'stop' })] });
        const r = await streamChat(client(), request(), () => undefined, NO_THINK);
        expect(r.tool_calls?.map((c) => c.function.name)).toEqual(['other__tool']);
    });
});

it.each([true, false])('도구 없이 이력만 보낸 요청의 이름 매핑을 본문 복구에 남긴다 (stream=%s)', async (stream) => {
    const content = '<invoke name="team_a__lookup"></invoke>';
    const req: ChatRequest = {
        model: 'fixture',
        messages: [
            { role: 'assistant', content: '', tool_calls: [{ id: 'x', type: 'function', function: { name: 'team_a::lookup', arguments: {} } }] },
            { role: 'tool', tool_call_id: 'x', content: 'ok' },
        ],
    };
    reply = () => stream
        ? { kind: 'stream', chunks: [sseChunk({ content }, { finish_reason: 'stop' })] }
        : { kind: 'json', body: { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] } };
    const result = stream ? await streamChat(client(), req, () => undefined, NO_THINK) : await nonStreamChat(client(), req, NO_THINK);
    expect(result.content).toBe(content);
    expect(ToolNameCodec.restoreFor(result, 'team_a__lookup')).toBe('team_a::lookup');
    expect(JSON.stringify(result)).not.toContain('team_a::lookup');
});

const hermes = (name: string) => `<tool_call>{"name":"${name}","arguments":{"q":"한글"}}</tool_call>`;

it.each([true, false])('에이전트 턴의 Hermes JSON 호출도 실제 요청 이름으로 복구한다 (stream=%s)', async (stream) => {
    const content = hermes(WIRE);
    reply = () => stream
        ? { kind: 'stream', chunks: [sseChunk({ content: content.slice(0, 4) }), sseChunk({ content: content.slice(4) }, { finish_reason: 'stop' })] }
        : { kind: 'json', body: { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] } };
    const req = { ...request(), recoverAgentHermes: true };
    const result = stream ? await streamChat(client(), req, () => undefined, NO_THINK) : await nonStreamChat(client(), req, NO_THINK);
    expect(result.tool_calls).toMatchObject([{ function: { name: MCP, arguments: { q: '한글' } } }]);
    expect(result.content).toBe('');
});

it.each([
    [false, hermes(WIRE)], [true, hermes('other__tool')], [true, '예시 ' + hermes(WIRE)],
    [true, hermes(WIRE).slice(0, -1)], [true, hermes(WIRE).replace('{"q":"한글"}', '[]')],
] as const)('일반 대화·미등록 이름·예시·불완전한 호출은 승격하지 않는다 (%s, %s)', async (recoverAgentHermes, content) => {
    reply = () => ({ kind: 'json', body: { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] } });
    const result = await nonStreamChat(client(), { ...request(), recoverAgentHermes }, NO_THINK);
    expect(result.tool_calls).toBeUndefined();
});
