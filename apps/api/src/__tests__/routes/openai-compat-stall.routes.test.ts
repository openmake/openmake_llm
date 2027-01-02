/**
 * 밖의 프로그램이 내부 모델을 바로 부를 때 모델이 조용해지면 — 실제 HTTP 상류와 실제 OpenAI SDK 로 본다.
 */
process.env.LLM_STREAM_FIRST_CHUNK_TIMEOUT_MS = '400';
process.env.LLM_STREAM_IDLE_TIMEOUT_MS = '300';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express, { type Request, type Response } from 'express';
import OpenAI from 'openai';

jest.mock('../../llm/user-quota', () => ({ ...jest.requireActual('../../llm/user-quota'), reserveUserQuota: async () => null, settleUserQuota: async () => undefined, assertUserQuotaAvailable: async () => undefined }));
jest.mock('../../llm/request-metrics', () => ({ recordLlmRequestMetric: jest.fn(), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));
jest.mock('../../chat/profile-resolver', () => ({ ...jest.requireActual('../../chat/profile-resolver'), listAvailableModels: () => [{ id: 'm' }] }));
jest.mock('../../data/repositories/oaicompat-session-repo', () => ({
    OpenAICompatSessionRepository: jest.fn().mockImplementation(() => ({ findByKeyForUser: async () => undefined, findByKeyForAnon: async () => undefined, tagKey: async () => undefined })),
}));
/** createClient 는 전역 설정의 주소를 읽는다 — 시험의 상류로 돌린다 */
const upstreamUrl = { current: '' };
jest.mock('../../llm/client', () => {
    const actual = jest.requireActual('../../llm/client');
    return { ...actual, createClient: (config: object) => new actual.LLMClient({ ...config, baseUrl: upstreamUrl.current, timeout: 10_000 }) };
});

import { processExternalToolCalling } from '../../chat/external-tool-calling';
import { ChatRequestHandler } from '../../chat/request-handler';
import type { ClusterManager } from '../../cluster/manager';
import { createClient } from '../../llm/client';
import { ProviderError } from '../../providers/provider-errors';
import { handleRawCompletion } from '../../routes/openai-compat-raw';
import openaiCompatRouter, { setClusterManager } from '../../routes/openai-compat.routes';

const sse = (delta: unknown): string => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`;
const SOME_TEXT = sse({ role: 'assistant', content: '' }) + ['하나 ', '둘 ', '셋'].map((content) => sse({ content })).join('');
let sent = '';
const upstream = createServer((req, res: ServerResponse) => { req.resume(); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); if (sent) res.write(sent); });
const app = express();
app.use(express.json());
app.post('/raw/chat/completions', (req: Request, res: Response) => { void handleRawCompletion(req, res, req.body, { userId: null }); });
app.use('/v1', openaiCompatRouter);
let api: Server;
const urlOf = (s: Server): string => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
beforeAll(async () => {
    setClusterManager({} as ClusterManager);
    upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
    api = app.listen(0, '127.0.0.1'); await once(api, 'listening');
    upstreamUrl.current = `${urlOf(upstream)}/v1`;
});
afterAll(() => { for (const s of [upstream, api]) { s.closeAllConnections(); s.close(); } });
afterEach(() => { jest.restoreAllMocks(); });

const sdk = (path: string): OpenAI => new OpenAI({ baseURL: urlOf(api) + path, apiKey: 'k', maxRetries: 0 });
const ask = { model: 'm', messages: [{ role: 'user' as const, content: 'q' }] };
/** 흘려 받다가 SDK 가 던진 오류와 그때까지 받은 것 */
const stream = async (path: string) => {
    const got = { text: '', finish: [] as string[] };
    const error = await (async () => {
        for await (const c of await sdk(path).chat.completions.create({ ...ask, stream: true })) {
            got.text += c.choices[0]?.delta?.content ?? '';
            if (c.choices[0]?.finish_reason) got.finish.push(c.choices[0].finish_reason);
        }
    })().then(() => undefined, (e: unknown) => e);
    return { ...got, error };
};
const TIMEOUT = { type: 'server_error', code: 'upstream_timeout' };

describe('내부 모델 직접 호출(raw)', () => {
    it.each([['첫 조각이 없으면', ''], ['답하다 조용해지면', SOME_TEXT]])('한 번에 받기: %s 504 로 끝난다', async (_name, text) => {
        sent = text;
        await expect(sdk('/raw').chat.completions.create(ask)).rejects.toMatchObject({ status: 504, ...TIMEOUT });
    });

    it.each([['첫 조각이 없으면', '', ''], ['답하다 조용해지면', SOME_TEXT, '하나 둘 셋']])('흘려 받기: %s 받은 글 뒤에 오류로 끝난다 — 다 쓴 답으로 읽히지 않는다', async (_name, text, received) => {
        sent = text;
        const r = await stream('/raw');
        expect(r.error).toMatchObject(TIMEOUT);
        expect([r.text, r.finish]).toEqual([received, []]);
    });
});

describe('도구를 넘긴 호출', () => {
    it.each([['첫 조각이 없으면', ''], ['답하다 조용해지면', SOME_TEXT]])('%s UPSTREAM_TIMEOUT 으로 끝난다', async (_name, text) => {
        sent = text;
        const tools = [{ type: 'function' as const, function: { name: 't', description: 'd', parameters: { type: 'object' as const, properties: {} } } }];
        await expect(processExternalToolCalling({ message: 'q', tools, client: createClient({ model: 'm' }), onToken: () => undefined })).rejects.toMatchObject({ code: 'UPSTREAM_TIMEOUT' });
    });
});

describe('/v1 일반 경로', () => {
    const fail = (error: Error): void => { jest.spyOn(ChatRequestHandler, 'processChat').mockRejectedValue(error); };

    it('무응답은 504 · 오류 이벤트로 같은 모양이다', async () => {
        fail(new ProviderError('UPSTREAM_TIMEOUT', '모델 무응답 시한 초과 (idle, 300ms)'));
        await expect(sdk('/v1').chat.completions.create(ask)).rejects.toMatchObject({ status: 504, ...TIMEOUT });
        expect((await stream('/v1')).error).toMatchObject(TIMEOUT);
    });

    it('길이로 끝난 답은 finish_reason 이 length 이고, 안내문 없이 청한다', async () => {
        const run = jest.spyOn(ChatRequestHandler, 'processChat').mockImplementation(async (params) => {
            params.onToken?.('쓰다 만 답');
            return { response: '쓰다 만 답', openAIMessage: { role: 'assistant', content: '쓰다 만 답' }, finish_reason: 'length', sessionId: 's', model: 'm' } as unknown as Awaited<ReturnType<typeof ChatRequestHandler.processChat>>;
        });
        expect((await sdk('/v1').chat.completions.create(ask)).choices[0]).toMatchObject({ finish_reason: 'length', message: { content: '쓰다 만 답' } });
        expect(await stream('/v1')).toEqual({ text: '쓰다 만 답', finish: ['length'], error: undefined });
        expect(run.mock.calls.map(([params]) => params.limitNotice)).toEqual([false, false]);
    });

    it('다른 상류 오류는 지금과 같다', async () => {
        fail(new ProviderError('UPSTREAM_ERROR', 'boom'));
        await expect(sdk('/v1').chat.completions.create(ask)).rejects.toMatchObject({ status: 500 });
    });
});
