/**
 * `/api/v1/chat/completions` 원본 호출 모드(`X-OpenMake-Raw: 1`)의 공개 계약 — swagger/openai-compat-raw-doc 에 적은 보장을 고정한다.
 *
 * 자체 도구 루프를 도는 클라이언트(openmake_code 의 omk-agent)가 이 모드에 기댄다. 핸들러의 변환 함수만 보면 라우트 배선이나
 * LLMClient·provider 의 요청 조립이 바뀌어도 모르므로, 실제 라우터 → 실제 클라이언트 → 가짜 업스트림이 **받은 본문**으로 판정한다.
 *
 * 문서에 "Current limits" 로 적은 것은 보장이 아니라 고정하지 않는다 — 고쳐도 이 시험은 통과해야 한다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import type { ClusterManager } from '../../cluster/manager';
import { ChatRequestHandler } from '../../chat/request-handler';
import { resetConfig } from '../../config/env';
import type * as CompatProviderModule from '../../providers/openai-compat-provider';
import { specPaths } from '../../swagger/spec-core';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../utils/llm-fixture-server';

const LOCAL_MODEL = 'raw-contract-model';
const EXTERNAL_MODEL = 'nvidia:vendor/model';

jest.mock('../../chat/profile-resolver', () => ({
    ...jest.requireActual('../../chat/profile-resolver'),
    listAvailableModels: () => [{ id: 'raw-contract-model' }],
}));
const mockSessionLookup = jest.fn();
jest.mock('../../data/repositories/oaicompat-session-repo', () => ({
    OpenAICompatSessionRepository: jest.fn().mockImplementation(() => ({
        findByKeyForUser: mockSessionLookup, findByKeyForAnon: mockSessionLookup, tagKey: jest.fn(),
    })),
}));
jest.mock('../../data/repositories/external-keys-repo', () => ({
    ExternalKeysRepository: jest.fn().mockImplementation(() => ({
        getByUserAndProvider: async () => ({ providerId: 'nvidia', authMethod: 'api_key' }),
        decryptKey: async () => 'fixture-user-key',
    })),
}));
jest.mock('../../llm/user-quota', () => ({
    ...jest.requireActual('../../llm/user-quota'),
    assertUserQuotaAvailable: async () => undefined,
    reserveUserQuota: async () => null,
    settleUserQuota: async () => undefined,
}));
jest.mock('../../llm/request-metrics', () => ({ recordLlmRequestMetric: jest.fn(), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({
    ...jest.requireActual('../../services/cost/cost-ledger-service'), recordLlmCost: jest.fn(async () => 0),
}));
jest.mock('../../data/models/unified-database', () => ({
    ...jest.requireActual('../../data/models/unified-database'), getPool: () => ({ query: async () => ({ rows: [] }) }),
}));

let mockGatewayUrl = '';
jest.mock('../../providers/provider-router', () => ({
    ...jest.requireActual('../../providers/provider-router'),
    createExternalProviderInstance: () => {
        const { OpenAICompatProvider } = jest.requireActual<typeof CompatProviderModule>('../../providers/openai-compat-provider');
        return new OpenAICompatProvider({
            providerId: 'nvidia', apiKey: 'fixture-user-key', baseUrl: 'http://127.0.0.1:9/unused',
            gateway: { url: mockGatewayUrl, masterKey: 'fixture-master', modelPrefix: 'nvidia' },
        });
    },
}));

import openaiCompatRouter, { setClusterManager } from '../../routes/openai-compat.routes';

/** 도구 결과로 끝나는 대화 — 기본 모드의 같은 보장은 openai-compat-tool-conversation.routes.test 가 고정한다 */
const TOOL_LOOP_MESSAGES = [
    { role: 'system', content: '클라이언트의 시스템 프롬프트' },
    { role: 'user', content: 'a.txt 와 b.txt 를 읽어' },
    {
        role: 'assistant', content: '읽어 보겠습니다', tool_calls: [
            { id: 'call_a', type: 'function', function: { name: 'read', arguments: '{"path":"a.txt"}' } },
            { id: 'call_b', type: 'function', function: { name: 'read', arguments: '{"path":"b.txt"}' } },
        ],
    },
    { role: 'tool', tool_call_id: 'call_b', content: '내용 B' },
    { role: 'tool', tool_call_id: 'call_a', content: '내용 A' },
];

const READ_FUNCTION = {
    name: 'read',
    description: '파일을 읽는다',
    parameters: {
        type: 'object',
        properties: {
            path: { type: 'string', description: '상대 경로' },
            mode: { type: 'string', enum: ['text', 'lines'] },
            limit: { type: ['integer', 'null'], minimum: 1 },
            level: { type: 'integer', enum: [1, 2] },
            edits: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: { line: { type: 'integer' }, range: { $ref: '#/$defs/range' } },
                    required: ['line'],
                    additionalProperties: false,
                },
            },
        },
        required: ['path'],
        additionalProperties: false,
        $defs: { range: { type: 'object', properties: { from: { type: 'integer' }, to: { type: 'integer' } } } },
    },
};
const TOOLS = [{ type: 'function', function: READ_FUNCTION }];

/** 운영 vLLM(`--reasoning-parser`)처럼 추론은 별도 필드로 먼저 온다 — raw 응답에는 실리지 않는다 */
const REASONING = '속으로 하는 생각';
const reasoningChunk = () => sseChunk({ reasoning_content: REASONING });
const textReply = (): FixtureReply => ({ kind: 'stream', chunks: [
    reasoningChunk(),
    sseChunk({ content: '안' }),
    sseChunk({ content: '녕' }, { finish_reason: 'stop', usage: { prompt_tokens: 7, completion_tokens: 2 } }),
] });
/** 업스트림은 도구 호출 둘을 조각내어 보낸다 — 인자도 중간에서 끊긴다 */
const toolReply = (): FixtureReply => ({ kind: 'stream', chunks: [
    reasoningChunk(),
    sseChunk({ content: '확인' }),
    sseChunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"path":' } }] }),
    sseChunk({ tool_calls: [{ index: 0, function: { arguments: '"a.txt"}' } }] }),
    sseChunk({ tool_calls: [{ index: 1, id: 'call_2', type: 'function', function: { name: 'read', arguments: '{"path":"b.txt"}' } }] },
        { finish_reason: 'tool_calls', usage: { prompt_tokens: 10, completion_tokens: 5 } }),
] });

let reply: () => FixtureReply = textReply;
let fixture: LlmFixture;
let processChat: jest.SpyInstance;
const originalBaseUrl = process.env.LLM_BASE_URL;

beforeAll(async () => {
    fixture = await startLlmFixture(() => reply());
    mockGatewayUrl = fixture.baseURL.replace(/\/v1$/, '');
    process.env.LLM_BASE_URL = fixture.baseURL;
    resetConfig();
    setClusterManager({} as unknown as ClusterManager);
});
afterAll(async () => {
    if (originalBaseUrl === undefined) delete process.env.LLM_BASE_URL; else process.env.LLM_BASE_URL = originalBaseUrl;
    resetConfig();
    await fixture.close();
});
beforeEach(() => {
    reply = textReply;
    fixture.requests.length = 0;
    mockSessionLookup.mockReset();
    processChat = jest.spyOn(ChatRequestHandler, 'processChat').mockRejectedValue(new Error('raw 모드가 채팅 파이프라인을 불렀다'));
});
afterEach(() => { processChat.mockRestore(); });

function app() {
    const a = express();
    a.use(express.json());
    a.use((req: Request, _res: Response, next: NextFunction) => {
        (req as unknown as { apiKeyRecord: { user_id: number } }).apiKeyRecord = { user_id: 11 };
        next();
    });
    a.use('/api/v1', openaiCompatRouter);
    return a;
}
const send = (body: Record<string, unknown>) => request(app())
    .post('/api/v1/chat/completions').set('X-OpenMake-Raw', '1').send(body);

type Chunk = {
    choices: Array<{ delta: { role?: string; content?: string; tool_calls?: Array<Record<string, unknown>> }; finish_reason: string | null }>;
    usage?: Record<string, number>;
    error?: { message: string };
};
const sseData = (text: string): string[] => text.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice('data: '.length));
const sseChunks = (text: string): Chunk[] => sseData(text).filter((d) => d !== '[DONE]').map((d) => JSON.parse(d) as Chunk);

describe.each([['로컬 모델', LOCAL_MODEL], ['외부 provider 모델', EXTERNAL_MODEL]])('raw 모드 계약 — %s', (_label, model) => {
    it('메시지를 더하거나 빼지 않고 순서·role·tool_call_id 그대로 모델에 보낸다', async () => {
        const res = await send({ model, messages: TOOL_LOOP_MESSAGES, tools: TOOLS });
        expect(res.status).toBe(200);
        expect(fixture.requests).toHaveLength(1);
        expect(fixture.requests[0].messages).toEqual(TOOL_LOOP_MESSAGES);
    });

    it('채팅 파이프라인·서버 세션을 거치지 않고, tools 를 주지 않으면 도구를 붙이지 않는다', async () => {
        const res = await send({ model, messages: [{ role: 'user', content: '안녕' }] });
        expect(res.status).toBe(200);
        expect(res.body.choices[0].message.content).toBe('안녕');
        expect(processChat).not.toHaveBeenCalled();
        expect(mockSessionLookup).not.toHaveBeenCalled();
        expect(fixture.requests[0].messages).toEqual([{ role: 'user', content: '안녕' }]);
        expect(fixture.requests[0].tools).toBeUndefined();
    });

    it('tools 의 이름·설명과 인자 JSON Schema 전체를 중첩까지 그대로 전달한다', async () => {
        await send({ model, messages: TOOL_LOOP_MESSAGES, tools: TOOLS });
        expect(fixture.requests[0].tools).toHaveLength(1);
        const sent = (fixture.requests[0].tools as typeof TOOLS)[0].function;
        expect(sent).toMatchObject({ name: 'read', description: READ_FUNCTION.description });
        expect(sent.parameters).toEqual(READ_FUNCTION.parameters);
    });

    it('스트리밍: role → 본문 → 완성된 tool_calls 한 조각 → finish_reason·usage → [DONE]', async () => {
        reply = toolReply;
        const res = await send({ model, messages: TOOL_LOOP_MESSAGES, tools: TOOLS, stream: true });
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/event-stream/);
        expect(sseData(res.text).at(-1)).toBe('[DONE]');

        const chunks = sseChunks(res.text);
        expect(chunks[0].choices[0].delta).toEqual({ role: 'assistant' });
        expect(chunks.map((c) => c.choices[0].delta.content ?? '').join('')).toBe('확인');
        expect(res.text).not.toContain(REASONING);

        const withTools = chunks.filter((c) => c.choices[0].delta.tool_calls);
        expect(withTools).toHaveLength(1);
        expect(withTools[0].choices[0].delta.tool_calls).toEqual([
            { index: 0, id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"path":"a.txt"}' } },
            { index: 1, id: 'call_2', type: 'function', function: { name: 'read', arguments: '{"path":"b.txt"}' } },
        ]);

        const last = chunks[chunks.length - 1];
        expect(chunks.indexOf(withTools[0])).toBe(chunks.length - 2);
        expect(last.choices[0]).toMatchObject({ delta: {}, finish_reason: 'tool_calls' });
        expect(last.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
        expect(chunks.slice(0, -1).every((c) => c.choices[0].finish_reason === null)).toBe(true);
    });

    it('스트리밍 도중 실패는 finish_reason 없이 error 이벤트 → [DONE], 비스트리밍 실패는 502', async () => {
        reply = () => ({ kind: 'error', status: 400, body: { error: { message: 'bad request', type: 'invalid_request_error' } } });
        const streamed = await send({ model, messages: TOOL_LOOP_MESSAGES, stream: true });
        const data = sseData(streamed.text);
        expect(data.at(-1)).toBe('[DONE]');
        expect((JSON.parse(data.at(-2)!) as Chunk).error?.message).toBeTruthy();
        expect(streamed.text).not.toMatch(/"finish_reason":"/);

        const plain = await send({ model, messages: TOOL_LOOP_MESSAGES });
        expect(plain.status).toBe(502);
        expect(plain.body.error.code).toBe('raw_upstream_failed');
        expect(processChat).not.toHaveBeenCalled();
    });
});

describe.each([['로컬 모델', LOCAL_MODEL], ['외부 provider 모델', EXTERNAL_MODEL]])('raw 모드 계약 — 잘린 출력 — %s', (_label, model) => {
    const toolDelta = (index: number, args: string) => sseChunk({ tool_calls: [{ index, id: `call_${index}`, type: 'function', function: { name: 'read', arguments: args } }] });
    const cutReply = (finish: string, ...args: string[]) => (): FixtureReply => ({ kind: 'stream', chunks: [
        reasoningChunk(), ...args.map((a, i) => toolDelta(i, a)), sseChunk({}, { finish_reason: finish }),
    ] });
    const both = async () => {
        const body = { model, messages: TOOL_LOOP_MESSAGES, tools: TOOLS };
        const chunks = sseChunks((await send({ ...body, stream: true })).text);
        const plain = (await send(body)).body.choices[0];
        return {
            streamed: { ids: chunks.flatMap((c) => c.choices[0].delta.tool_calls ?? []).map((c) => c.id), finish: chunks.at(-1)!.choices[0].finish_reason },
            plain: { ids: (plain.message.tool_calls ?? []).map((c: { id: string }) => c.id), finish: plain.finish_reason },
        };
    };
    const expectBoth = async (ids: string[], finish: string) => {
        const r = await both();
        expect(r).toEqual({ streamed: { ids, finish }, plain: { ids, finish } });
    };

    it('인자가 잘린 호출은 내보내지 않고 length 로 끝낸다', async () => {
        reply = cutReply('length', '{"path":"a');
        await expectBoth([], 'length');
    });
    it('잘리기 전에 완성된 호출은 남긴다', async () => {
        reply = cutReply('length', '{"path":"a.txt"}', '{"path":"b');
        await expectBoth(['call_0'], 'length');
    });
    it('상류가 tool_calls 로 끝냈다고 해도 인자가 깨졌으면 length 다', async () => {
        reply = cutReply('tool_calls', '{"path":"a');
        await expectBoth([], 'length');
    });
    it('인자가 오기 전에 상한에 닿은 마지막 호출도 뺀다', async () => {
        reply = cutReply('length', '{"path":"a.txt"}', '');
        await expectBoth(['call_0'], 'length');
    });
    it('인자 없는 정상 호출은 그대로 tool_calls 다', async () => {
        reply = cutReply('tool_calls', '');
        await expectBoth(['call_0'], 'tool_calls');
    });
    it('도구 없이 본문만 잘려도 length 다', async () => {
        reply = () => ({ kind: 'stream', chunks: [reasoningChunk(), sseChunk({ content: '잘린 본' }, { finish_reason: 'length' })] });
        await expectBoth([], 'length');
    });
});

describe('스트리밍 tool_calls 의 index', () => {
    const calls = ['call_1', 'call_2'].map((id) => ({ id, type: 'function' as const, function: { name: 'read', arguments: '{}' } }));

    it('기본 모드 스트리밍도 항목마다 index 를 싣는다', async () => {
        processChat.mockResolvedValue({ response: '', sessionId: 's', tool_calls: calls, finish_reason: 'tool_calls' });
        const res = await request(app()).post('/api/v1/chat/completions')
            .send({ model: LOCAL_MODEL, messages: [{ role: 'user', content: 'x' }], tools: TOOLS, stream: true });
        const chunk = sseChunks(res.text).find((c) => c.choices[0].delta.tool_calls);
        expect(chunk?.choices[0].delta.tool_calls).toEqual([{ index: 0, ...calls[0] }, { index: 1, ...calls[1] }]);
    });

    it('비스트리밍 응답의 tool_calls 에는 index 가 없다', async () => {
        reply = toolReply;
        const res = await send({ model: LOCAL_MODEL, messages: TOOL_LOOP_MESSAGES, tools: TOOLS });
        expect(res.body.choices[0].message.tool_calls[0]).not.toHaveProperty('index');
    });
});

describe('raw 모드 계약 — tool_choice·문서', () => {
    it.each([['auto'], ['none'], ['required'], [{ type: 'function', function: { name: 'read' } }]])(
        '로컬 모델에는 tool_choice 를 그대로 보낸다: %j', async (toolChoice) => {
            await send({ model: LOCAL_MODEL, messages: TOOL_LOOP_MESSAGES, tools: TOOLS, tool_choice: toolChoice });
            expect(fixture.requests[0].tool_choice).toEqual(toolChoice);
        },
    );

    it('로컬 모델의 strict 는 클라이언트가 준 값이 우선한다', async () => {
        await send({ model: LOCAL_MODEL, messages: TOOL_LOOP_MESSAGES, tools: [{ type: 'function', function: { ...READ_FUNCTION, strict: false } }] });
        expect(fixture.requests[0].tools).toMatchObject([{ function: { strict: false } }]);
    });

    it('인자 정의가 없는 도구는 빈 객체 스키마로 보낸다', async () => {
        await send({ model: LOCAL_MODEL, messages: TOOL_LOOP_MESSAGES, tools: [{ type: 'function', function: { name: 'now' } }] });
        expect(fixture.requests[0].tools).toMatchObject([{ function: { name: 'now', parameters: { type: 'object', properties: {} } } }]);
    });

    it('도구가 없는 원본 호출은 대화와 설정을 그대로 보내고, 도구에 관한 것을 더하지 않는다', async () => {
        const messages = [{ role: 'system', content: 's' }, { role: 'user', content: '질문' }, { role: 'assistant', content: '답' }, { role: 'user', content: '다시' }];
        const res = await send({ model: LOCAL_MODEL, messages, max_tokens: 50, temperature: 0.5, top_p: 0.9, stop: 'END' });
        expect(res.status).toBe(200);
        expect(fixture.requests[0]).toMatchObject({ messages, max_tokens: 50, temperature: 0.5, top_p: 0.9, stop: 'END' });
        expect(Object.keys(fixture.requests[0])).not.toEqual(expect.arrayContaining(['tools']));
        for (const none of [{}, { max_tokens: null, temperature: null, top_p: null, stop: null }]) {
            expect((await send({ model: LOCAL_MODEL, messages, ...none })).status).toBe(200);
        }
        expect((await send({ model: LOCAL_MODEL, messages, max_tokens: '50' })).status).toBe(400);
    });

    it.each<[string, unknown, string]>([
        ['JSON 글', '{"path":"a"}', '{"path":"a"}'], ['객체', { path: 'a' }, '{"path":"a"}'], ['깨진 글', '{"path":', '{}'], ['없음', undefined, '{}'],
    ])('지난 호출의 인자 — %s', async (_name, args, sent) => {
        const calls = [{ id: 'c1', type: 'function', function: { name: 'read', arguments: args } }];
        const messages = [{ role: 'user', content: '봐' }, { role: 'assistant', content: '', tool_calls: calls }, { role: 'tool', tool_call_id: 'c1', content: 'r' }];
        expect((await send({ model: LOCAL_MODEL, messages })).status).toBe(200);
        const past = (fixture.requests[0].messages as Array<{ tool_calls?: Array<{ id: string; function: { arguments: string } }> }>)[1].tool_calls![0];
        expect([past.id, past.function.arguments]).toEqual(['c1', sent]);
    });

    it('기본 모드도 도구의 인자 정의를 같은 것으로 넘긴다', async () => {
        processChat.mockResolvedValue({ response: 'ok', sessionId: 's' });
        await request(app()).post('/api/v1/chat/completions').send({ model: LOCAL_MODEL, messages: [{ role: 'user', content: 'x' }], tools: TOOLS });
        expect(processChat.mock.calls[0][0].tools[0].function.parameters).toEqual(READ_FUNCTION.parameters);
    });

    it('swagger 에 헤더·보장이 있고, 문서의 스트리밍 예시는 실제 조각과 같은 키를 쓴다', async () => {
        const op = specPaths['/api/v1/chat/completions'].post;
        expect(op.parameters).toEqual([expect.objectContaining({ name: 'X-OpenMake-Raw', in: 'header', required: false })]);
        expect(op.description).toContain('Raw mode');
        expect(op.description).toContain('tool_call_id');

        const example = op.responses['200'].description.split('```\n')[1].replace(/\n```$/, '');
        const documented = sseChunks(example);
        reply = toolReply;
        const actual = sseChunks((await send({ model: LOCAL_MODEL, messages: TOOL_LOOP_MESSAGES, tools: TOOLS, stream: true })).text);
        const documentedCall = documented.find((c) => c.choices[0].delta.tool_calls)!.choices[0].delta.tool_calls![0];
        const actualCall = actual.find((c) => c.choices[0].delta.tool_calls)!.choices[0].delta.tool_calls![0];
        expect(Object.keys(actualCall)).toEqual(expect.arrayContaining(Object.keys(documentedCall)));
        expect(sseData(example).at(-1)).toBe('[DONE]');
    });
});
