/**
 * `/api/v1/chat/completions` 기본 모드의 도구 대화 계약 — 도구를 스스로 실행하는 클라이언트의 대화가 모델까지 온전히 간다.
 *
 * 실제 라우터 → processChat → 실제 LLM 클라이언트 → 가짜 업스트림이 **받은 본문**으로 판정한다. 대화 저장만 대역이다.
 * 공개 문구는 swagger/openai-compat-raw-doc 의 tool conversation 항목.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import type { ClusterManager } from '../../cluster/manager';
import { ChatRequestHandler } from '../../chat/request-handler';
import { resetConfig } from '../../config/env';
import { createClient } from '../../llm';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../utils/llm-fixture-server';

const MODEL = 'tool-conversation-model';

jest.mock('../../chat/profile-resolver', () => ({
    ...jest.requireActual('../../chat/profile-resolver'),
    listAvailableModels: () => [{ id: 'tool-conversation-model' }],
}));
jest.mock('../../data/repositories/oaicompat-session-repo', () => ({
    OpenAICompatSessionRepository: jest.fn().mockImplementation(() => ({
        findByKeyForUser: async () => 'session-1', findByKeyForAnon: async () => 'session-1', tagKey: jest.fn(),
    })),
}));
const mockEnsureSession = jest.fn(async (..._a: unknown[]) => 'session-1');
const mockSaveUser = jest.fn(async (..._a: unknown[]) => undefined);
const mockSaveAssistant = jest.fn(async (..._a: unknown[]) => 'm1');
jest.mock('../../chat/request-persistence', () => ({
    ensureSession: (...a: unknown[]) => mockEnsureSession(...a),
    saveUserMessage: (...a: unknown[]) => mockSaveUser(...a),
    saveAssistantMessage: (...a: unknown[]) => mockSaveAssistant(...a),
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

import openaiCompatRouter, { setClusterManager } from '../../routes/openai-compat.routes';

/** 1×1 PNG */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PARAMETERS = {
    type: 'object',
    properties: {
        path: { type: 'string' },
        limit: { type: ['integer', 'null'], minimum: 1 },
        edits: { type: 'array', items: { type: 'object', properties: { line: { type: 'integer' } }, required: ['line'], additionalProperties: false } },
    },
    required: ['path'],
    additionalProperties: false,
};
const TOOLS = [{ type: 'function', function: { name: 'list', description: '폴더를 본다', parameters: PARAMETERS } }];

type Message = Record<string, unknown>;
const call = (id: string, args: string) => ({ id, type: 'function', function: { name: 'list', arguments: args } });
/** 지난 질문 하나(도구 차례 포함)와 새 질문 하나 */
const START: Message[] = [
    { role: 'system', content: '클라이언트의 지시' },
    { role: 'user', content: '폴더를 봐' },
    { role: 'assistant', content: null, tool_calls: [call('call_old', '{"path":"."}')] },
    { role: 'tool', tool_call_id: 'call_old', content: 'a.txt' },
    { role: 'assistant', content: 'a.txt 가 있습니다' },
    { role: 'user', content: '게임을 만들어' },
];
const steps = (n: number): Message[] => Array.from({ length: n }, (_, i) => [
    { role: 'assistant', content: i === 0 ? '먼저 볼게요' : '', tool_calls: [call(`call_${i}`, `{"path":"d${i}"}`)] },
    { role: 'tool', tool_call_id: `call_${i}`, content: `결과 ${i}` },
]).flat();

const textReply = (): FixtureReply => ({ kind: 'stream', chunks: [
    sseChunk({ content: '다 했습니다' }, { finish_reason: 'stop', usage: { prompt_tokens: 7, completion_tokens: 2 } }),
] });

let reply: () => FixtureReply = textReply;
let fixture: LlmFixture;
const originalBaseUrl = process.env.LLM_BASE_URL;

beforeAll(async () => {
    fixture = await startLlmFixture(() => reply());
    process.env.LLM_BASE_URL = fixture.baseURL;
    resetConfig();
    setClusterManager({
        getBestNode: () => ({ id: 'n1' }),
        createScopedClient: (_node: string, model: string) => createClient({ baseUrl: fixture.baseURL, model }),
    } as unknown as ClusterManager);
});
afterAll(async () => {
    if (originalBaseUrl === undefined) delete process.env.LLM_BASE_URL; else process.env.LLM_BASE_URL = originalBaseUrl;
    resetConfig();
    await fixture.close();
});
beforeEach(() => {
    reply = textReply;
    fixture.requests.length = 0;
    [mockEnsureSession, mockSaveUser, mockSaveAssistant].forEach((m) => m.mockClear());
});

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
const send = (body: Message) => request(app()).post('/api/v1/chat/completions').send({ model: MODEL, tools: TOOLS, ...body });
const upstream = () => {
    expect(fixture.requests).toHaveLength(1);
    return fixture.requests[0] as { messages: Message[]; tools?: Array<{ function: Message }> } & Message;
};

describe('도구 대화 — 모델이 받는 대화', () => {
    it.each([[0, 6], [1, 8], [2, 10], [3, 12]])('도구 차례 %i번이면 메시지 %i개가 차례·id·인자까지 그대로 간다', async (n, count) => {
        const messages = [...START, ...steps(n)];
        const res = await send({ messages, stream: true });

        expect(res.status).toBe(200);
        const [system, ...rest] = upstream().messages;
        expect(rest).toHaveLength(count - 1);
        // 서버의 시스템 글이 앞, 클라이언트의 시스템 글이 그 뒤 — 시스템 글은 하나다
        expect(system.role).toBe('system');
        expect(system.content).toMatch(/[\s\S]+\n\n클라이언트의 지시$/);
        expect(rest).toEqual(messages.slice(1).map((m) => ({ ...m, content: m.content ?? '' })));
        expect(upstream().messages.at(-1)).toEqual(n === 0 ? { role: 'user', content: '게임을 만들어' } : { role: 'tool', tool_call_id: `call_${n - 1}`, content: `결과 ${n - 1}` });
    });

    it('비스트리밍도 같다', async () => {
        const res = await send({ messages: [...START, ...steps(2)] });
        expect(upstream().messages).toHaveLength(10);
        expect(res.body.choices[0]).toMatchObject({ finish_reason: 'stop', message: { content: '다 했습니다' } });
    });

    it('도구 정의 없이 도구 결과만 들어 있어도 같은 길로 간다', async () => {
        await send({ tools: undefined, messages: [...START, ...steps(1)], stream: true });
        expect(upstream().messages).toHaveLength(8);
        expect(upstream()).not.toHaveProperty('tools');
    });

    it('사용자 글이 없는 대화에 사용자 글을 만들어 넣지 않는다', async () => {
        await send({ messages: [START[0], ...steps(1)], stream: true });
        expect(upstream().messages.map((m) => m.role)).toEqual(['system', 'assistant', 'tool']);
        expect(mockSaveUser).not.toHaveBeenCalled();
    });

    it('인자가 깨진 지난 호출이 있어도 대화는 간다', async () => {
        const res = await send({ messages: [START[1], { role: 'assistant', content: '', tool_calls: [call('bad', '{"path":')] }, { role: 'tool', tool_call_id: 'bad', content: '오류' }], stream: true });
        expect(res.text).not.toContain('"error"');
        expect(upstream().messages[2]).toMatchObject({ tool_calls: [{ id: 'bad', function: { arguments: '{}' } }] });
    });

    it('사용자 글의 그림은 남는다 — 지난 글과 마지막 글 모두', async () => {
        const image = { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } };
        const withImage = (text: string) => ({ role: 'user', content: [{ type: 'text', text }, image] });
        await send({ messages: [withImage('이 그림'), ...steps(1), withImage('이것도'), ...steps(1)], stream: true });
        const users = upstream().messages.filter((m) => m.role === 'user');
        expect(users.map((m) => m.content)).toEqual([[{ type: 'text', text: '이 그림' }, image], [{ type: 'text', text: '이것도' }, image]]);
        expect(upstream().messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user', 'assistant', 'tool']);
    });
});

describe('도구 대화 — 도구 정의와 생성 설정', () => {
    it('인자 정의를 안쪽까지 그대로 보낸다', async () => {
        await send({ messages: START, stream: true });
        expect(upstream().tools?.[0].function).toMatchObject({ name: 'list', parameters: PARAMETERS });
    });

    it('준 설정을 보내고, 주지 않으면 서버의 값을 쓴다', async () => {
        await send({ messages: START, stream: true, temperature: 0, max_tokens: 777 });
        expect(upstream()).toMatchObject({ temperature: 0, max_tokens: 777 });
        fixture.requests.length = 0;
        await send({ messages: START, stream: true });
        expect(upstream()).not.toHaveProperty('max_tokens', 777);
        expect(upstream().temperature).toBeGreaterThan(0);
    });
});

describe('도구 대화 — 잘린 출력', () => {
    const cut = (args: string): FixtureReply => ({ kind: 'stream', chunks: [
        sseChunk({ tool_calls: [{ index: 0, id: 'x', type: 'function', function: { name: 'list', arguments: '{"path":"a"}' } }] }),
        sseChunk({ tool_calls: [{ index: 1, id: 'y', type: 'function', function: { name: 'list', arguments: args } }] },
            { finish_reason: 'length', usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    ] });

    it('잘린 호출은 빼고 length 로 끝낸다 — 스트리밍', async () => {
        reply = () => cut('{"path":');
        const res = await send({ messages: START, stream: true });
        expect(res.text.match(/"arguments":/g)).toHaveLength(1);
        expect(res.text).toContain('"finish_reason":"length"');
        expect(res.text).not.toContain('"finish_reason":"tool_calls"');
    });

    it('잘린 호출은 빼고 length 로 끝낸다 — 비스트리밍', async () => {
        reply = () => cut('{"path":');
        const { body } = await send({ messages: START });
        expect(body.choices[0].finish_reason).toBe('length');
        expect(body.choices[0].message.tool_calls).toHaveLength(1);
    });

    it('도구를 부르지 않고 글만 잘려도 length 다', async () => {
        reply = () => ({ kind: 'stream', chunks: [sseChunk({ reasoning_content: '생각' }), sseChunk({ content: '여기까' }, { finish_reason: 'length', usage: { prompt_tokens: 1, completion_tokens: 1 } })] });
        const { body } = await send({ messages: START });
        expect(body.choices[0]).toMatchObject({ finish_reason: 'length', message: { content: '여기까' } });
    });
});

describe('도구 대화 — 저장', () => {
    it('새 질문은 한 번만 저장하고, 그 질문을 잇는 도구 차례에서는 저장하지 않는다', async () => {
        for (const n of [0, 1, 2, 3]) await send({ messages: [...START, ...steps(n)], stream: true });
        expect(mockSaveUser).toHaveBeenCalledTimes(1);
        expect(mockSaveUser.mock.calls[0][2]).toBe('게임을 만들어');
        // 답은 차례마다 저장한다
        expect(mockSaveAssistant).toHaveBeenCalledTimes(4);

        await send({ messages: [...START, ...steps(1), { role: 'assistant', content: '됐습니다' }, { role: 'user', content: '다음 질문' }], stream: true });
        expect(mockSaveUser).toHaveBeenCalledTimes(2);
        expect(mockSaveUser.mock.calls[1][2]).toBe('다음 질문');
    });

    it('질문 뒤에 시스템 글만 붙은 요청은 새 질문이다', async () => {
        await send({ messages: [...START, { role: 'system', content: '덧붙인 지시' }], stream: true });
        expect(mockSaveUser).toHaveBeenCalledTimes(1);
        expect(upstream().messages[0].content).toContain('덧붙인 지시');
    });
});

describe('도구가 없는 기본 요청은 그대로다', () => {
    it('그림이 든 요청 — 마지막 질문과 그림을 채팅 파이프라인에 넘기고 도구 대화로 표시하지 않는다', async () => {
        const spy = jest.spyOn(ChatRequestHandler, 'processChat').mockResolvedValue({ response: '그림이네요', sessionId: 'session-1', model: MODEL } as never);
        try {
            const res = await send({ tools: undefined, temperature: 0.2, messages: [
                { role: 'user', content: [{ type: 'text', text: '첫 그림' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } }] },
                { role: 'assistant', content: '네' },
                { role: 'user', content: [{ type: 'text', text: '이 그림은?' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } }] },
            ] });
            expect(res.body.choices[0].message.content).toBe('그림이네요');
            const params = spy.mock.calls[0][0];
            expect(params).toMatchObject({
                message: '이 그림은?', images: [PNG],
                history: [{ role: 'user', content: '첫 그림', images: [PNG] }, { role: 'assistant', content: '네' }],
            });
            expect(params).not.toHaveProperty('toolConversation');
            expect(params.tools).toBeUndefined();
        } finally { spy.mockRestore(); }
    });
});
