/**
 * LLMClient 경계의 도구 이름 코덱 — 에이전트 작업·서브에이전트·로컬 채팅이 부르는 `LLMClient.chat` 도 `server::tool` 을 그대로 보내지 않는다.
 *
 * 배경(2026-12-17 운영 라이브): 사용자 MCP 서버가 연결된 계정으로 에이전트 작업을 돌리자 첫 모델 호출이
 * `Function at index 1 has an invalid name "agentic-qe-fleet-original::security_scan_comprehensive"` 400 으로 실패했다(로컬 모델, LiteLLM 경유).
 * 채팅의 외부 provider 경로(openai-compat-provider)는 providers/tool-name-codec 으로 이름을 바꿔 보내지만, LLMClient(llm/stream-parser)는
 * 도구 정의를 그대로 보냈다. 이 시험은 실제 openai SDK·stream-parser 를 지나 가짜 업스트림(이름 규약 검증)까지 간다 —
 * 로컬·게이트웨이 경유 외부·외부 직결 세 클라이언트, 스트림·비스트림, tool_choice 지정, 이력의 assistant.tool_calls 를 함께 본다.
 */
import type * as ClientModule from '../client';
import type * as LocalProviderModule from '../../providers/local-llm-provider';
import type { ChatMessage, ToolDefinition } from '../types';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../__tests__/utils/llm-fixture-server';

jest.mock('../model-pool', () => ({ selectModelByCapacityExact: async () => ({ model: 'm', source: 'manual' }), estimateTokens: () => 1, estimateMessageTokens: () => 1 }));
jest.mock('../user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: async () => undefined }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: jest.fn(), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: async () => ({ rows: [] }) }) }));

const { createClient } = require('../client') as typeof ClientModule;
const { LocalLLMProvider } = require('../../providers/local-llm-provider') as typeof LocalProviderModule;

/** 운영에서 400 을 낸 이름 그대로 */
const MCP = 'agentic-qe-fleet-original::security_scan_comprehensive';
const WIRE = 'agentic-qe-fleet-original__security_scan_comprehensive';
/** 업스트림 검증(운영 오류 문구 그대로) — 영숫자·밑줄·대시·점, 64자 */
const UPSTREAM_NAME = /^[a-zA-Z0-9_.-]{1,64}$/;

type WireBody = {
    stream?: boolean;
    tools?: Array<{ function: { name: string } }>;
    tool_choice?: unknown;
    messages?: Array<{ role: string; name?: string; tool_call_id?: string; tool_calls?: Array<{ id: string; function: { name: string } }> }>;
};

/** 요청이 보낸 모든 함수 이름 — tools · 지정 tool_choice · 이력의 assistant.tool_calls · 메시지 name 필드 */
function sentNames(b: WireBody): string[] {
    const choice = b.tool_choice as { function?: { name?: string } } | undefined;
    return [
        ...(b.tools ?? []).map((t) => t.function.name),
        ...(choice?.function?.name ? [choice.function.name] : []),
        ...(b.messages ?? []).flatMap((m) => (m.tool_calls ?? []).map((tc) => tc.function.name)),
        ...(b.messages ?? []).flatMap((m) => (m.name ? [m.name] : [])),
    ];
}

/** 규약 밖 이름이 있으면 운영과 같은 400, 아니면 받은 tools 중 MCP 도구(받은 이름 그대로)를 부른다 */
function upstream(_i: number, raw: Record<string, unknown>): FixtureReply {
    const body = raw as WireBody;
    const names = sentNames(body);
    const bad = names.findIndex((n) => !UPSTREAM_NAME.test(n));
    if (bad >= 0) {
        return { kind: 'error', status: 400, body: { error: { message: `Validation: Function at index ${bad} has an invalid name "${names[bad]}". Only a-z, A-Z, 0-9, underscores, dashes, and dots are allowed.`, type: 'invalid_request_error' } } };
    }
    const target = (body.tools ?? []).map((t) => t.function.name).find((n) => n.startsWith('agentic-qe'));
    if (!target) {
        const msg = { role: 'assistant', content: '도구 없음' };
        return body.stream
            ? { kind: 'stream', chunks: [sseChunk({ content: msg.content }, { finish_reason: 'stop' })] }
            : { kind: 'json', body: { choices: [{ index: 0, finish_reason: 'stop', message: msg }] } };
    }
    if (body.stream) {
        return { kind: 'stream', chunks: [
            sseChunk({ tool_calls: [{ index: 0, id: 'call_new', type: 'function', function: { name: target, arguments: '{"target":' } }] }),
            sseChunk({ tool_calls: [{ index: 0, function: { arguments: '"repo"}' } }] }, { finish_reason: 'tool_calls', usage: { prompt_tokens: 3, completion_tokens: 2 } }),
        ] };
    }
    return { kind: 'json', body: { choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: '', tool_calls: [
        { id: 'call_new', type: 'function', function: { name: target, arguments: '{"target":"repo"}' } },
    ] } }], usage: { prompt_tokens: 3, completion_tokens: 2 } } };
}

let fixture: LlmFixture;
beforeAll(async () => { fixture = await startLlmFixture(upstream); });
afterAll(async () => { await fixture.close(); });
beforeEach(() => { fixture.requests.length = 0; });

const root = () => fixture.baseURL.replace(/\/v1$/, '');
/** 에이전트 작업의 역할 해석(model-role-resolver)이 만드는 세 모양 — 모두 createClient 를 거친다 */
const clients: Array<[string, () => ClientModule.LLMClient]> = [
    ['로컬 모델', () => createClient({ baseUrl: fixture.baseURL, model: 'qwen3.8-flash-next', userId: 'u1' })],
    ['게이트웨이 경유 외부 모델', () => createClient({
        baseUrl: 'http://127.0.0.1:9/unused', apiKey: 'fixture-user', model: 'vendor/model', userId: 'u1', providerId: 'nvidia',
        quotaExempt: true, gateway: { url: root(), modelPrefix: 'nvidia', masterKey: 'fixture-master' },
    })],
    ['외부 직결', () => createClient({ baseUrl: fixture.baseURL, apiKey: 'fixture-user', model: 'vendor/model', userId: 'u1', providerId: 'nvidia', quotaExempt: true })],
];

const tool = (name: string): ToolDefinition => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });
const tools = (): ToolDefinition[] => [tool('bash'), tool(MCP)];
/** 앞 턴에서 이미 MCP 도구를 부른 대화 — 이력도 같은 규칙으로 나가야 한다 */
const history = (): ChatMessage[] => [
    { role: 'system', content: '작업 지시' },
    { role: 'user', content: '보안 점검' },
    { role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'call_prev', function: { name: MCP, arguments: { target: 'a' } } }] },
    { role: 'tool', content: '결과', tool_call_id: 'call_prev', tool_name: MCP },
];

describe.each(clients)('LLMClient.chat 도구 이름 — %s', (_label, make) => {
    it.each([['스트림', true], ['비스트림', false]])('%s: 보내는 이름이 규약에 맞고 받은 호출은 원래 이름으로 돌아온다(tool_choice 지정·이력 포함)', async (_mode, stream) => {
        const sentTools = tools();
        const conversation = history();
        const result = await make().chat(conversation, undefined, stream ? () => undefined : undefined, {
            think: false, tools: sentTools, tool_choice: { type: 'function', function: { name: MCP } },
        });

        expect(result.tool_calls).toEqual([{ type: 'function', id: 'call_new', function: { name: MCP, arguments: { target: 'repo' } } }]);
        expect(fixture.requests).toHaveLength(1);
        const wire = fixture.requests[0] as WireBody;
        expect(sentNames(wire).every((n) => UPSTREAM_NAME.test(n))).toBe(true);
        expect(wire.tools?.map((t) => t.function.name)).toEqual(['bash', WIRE]);
        expect(wire.tool_choice).toEqual({ type: 'function', function: { name: WIRE } });
        const assistant = wire.messages?.find((m) => m.role === 'assistant');
        expect(assistant?.tool_calls?.[0]).toMatchObject({ id: 'call_prev', function: { name: WIRE } });
        // wire 의 tool 메시지는 tool_call_id 로만 짝을 맞춘다 — 이름 필드가 없다
        const toolMsg = wire.messages?.find((m) => m.role === 'tool');
        expect(toolMsg).toMatchObject({ tool_call_id: 'call_prev' });
        expect(toolMsg).not.toHaveProperty('name');
        // 내부 이름은 바꾸지 않는다 — 넘긴 도구·대화 객체는 그대로
        expect(sentTools[1].function.name).toBe(MCP);
        expect(conversation[2].tool_calls?.[0].function.name).toBe(MCP);
    });
});

describe('LLMClient.chat 도구 이름 — 그 밖의 경우', () => {
    it('tool_choice 가 문자열(auto)이면 그대로 싣고, 규약 안의 이름은 바꾸지 않는다', async () => {
        await clients[0][1]().chat(history(), undefined, undefined, { think: false, tools: tools(), tool_choice: 'auto' });
        const wire = fixture.requests[0] as WireBody;
        expect(wire.tool_choice).toBe('auto');
        expect(wire.tools?.[0].function.name).toBe('bash');
    });

    it('도구 없이 부르면 tools·tool_choice 를 싣지 않는다(종전과 같다)', async () => {
        const r = await clients[0][1]().chat([{ role: 'user', content: 'hi' }], undefined, undefined, { think: false, tools: [], tool_choice: 'auto' });
        expect(r.tool_calls).toBeUndefined();
        const wire = fixture.requests[0] as WireBody;
        expect(wire).not.toHaveProperty('tools');
        expect(wire).not.toHaveProperty('tool_choice');
    });

    it('로컬 채팅 경로(LocalLLMProvider → LLMClient)도 한 번만 바꿔 보내고 원래 이름을 돌려준다', async () => {
        const provider = new LocalLLMProvider(clients[0][1]());
        const out = await provider.streamChat({ modelId: 'qwen3.8-flash-next', messages: history(), tools: tools(), thinking: false }, {});
        expect(out.toolCalls?.map((c) => c.name)).toEqual([MCP]);
        const wire = fixture.requests[0] as WireBody;
        expect(wire.tools?.map((t) => t.function.name)).toEqual(['bash', WIRE]);
    });
});
