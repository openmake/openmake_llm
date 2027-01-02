/**
 * 토론의 모델 호출 — 모델이 조용하면 시한에 끝나고, 사용자의 중지는 모델 요청까지 간다. 실제 HTTP 상류로 본다.
 */
process.env.LLM_STREAM_FIRST_CHUNK_TIMEOUT_MS = '400';
process.env.LLM_STREAM_IDLE_TIMEOUT_MS = '300';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

jest.mock('../../../llm/user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: async () => undefined }));
jest.mock('../../../llm/request-metrics', () => ({ recordLlmRequestMetric: jest.fn(), classifyLlmError: () => 'unknown' }));
jest.mock('../../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));
const upstreamUrl = { current: '' };
jest.mock('../../../llm/client', () => {
    const actual = jest.requireActual('../../../llm/client');
    return { ...actual, createClient: (config: object) => new actual.LLMClient({ ...config, baseUrl: upstreamUrl.current, timeout: 10_000 }) };
});
type Speak = (system: string, user: string) => Promise<string>;
/** 엔진 대신 발언 하나만 부른다 — 엔진은 발언의 실패를 삼킨다 */
const engine = { start: async (speak: Speak): Promise<unknown> => speak('s', 'u') };
jest.mock('../engine', () => ({ createDiscussionEngine: (speak: Speak) => ({ startDiscussion: () => engine.start(speak) }) }));
jest.mock('../config', () => {
    const actual = jest.requireActual('../config');
    return { ...actual, DISCUSSION_FACTCHECK: { ...actual.DISCUSSION_FACTCHECK, ENABLED: false }, INLINE_DISCUSSION: { ...actual.INLINE_DISCUSSION, EVIDENCE: false } };
});

import { createClient } from '../../../llm/client';
import { discussionChatIntegration } from '../chat-integration';
import { DiscussionStrategy } from '../strategy';
import type { DiscussionStrategyContext } from '../strategy-types';

const sse = (content: string): string => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;
let sent = '', requests = 0, closed = 0;
const upstream = createServer((req, res: ServerResponse) => {
    req.resume(); requests += 1; res.on('close', () => { closed += 1; });
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); if (sent) res.write(sent);
});
beforeAll(async () => { upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening'); upstreamUrl.current = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`; });
afterAll(() => { upstream.closeAllConnections(); upstream.close(); });
let speech: PromiseSettledResult<string> | undefined;
beforeEach(() => {
    sent = ''; requests = 0; closed = 0; speech = undefined;
    engine.start = async (speak) => { [speech] = await Promise.allSettled([speak('s', 'u')]); return { totalTime: 1, participants: [], finalAnswer: '', opinions: [] }; };
});
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
afterEach(() => sleep(30)); // 늦게 닫힌 연결이 다음 시험의 셈에 섞이지 않게

/** 토론 모드 */
const mode = (abortSignal?: AbortSignal, req: object = {}) => new DiscussionStrategy().execute({
    req: { message: '주제', userLanguagePreference: 'ko', ...req }, client: createClient({ model: 'm' }), onToken: () => undefined, formatDiscussionResult: () => '결과', abortSignal,
} as unknown as DiscussionStrategyContext).then((r) => r.response, (e: Error) => e.message);
/** 채팅 안에서 부르는 토론 도구 */
const tool = (signal?: AbortSignal): Promise<string> => discussionChatIntegration.orchestrationTool!.run({ args: { topic: '주제' }, userLanguage: 'ko', ...(signal && { signal }) } as never);
const RUNS = [['토론 모드', mode], ['토론 도구', tool]] as const;

describe.each(RUNS)('%s', (_name, run) => {
    it.each([['첫 조각이 없으면', ''], ['말하다 조용해지면', sse('하나 둘 ')]])('%s 그 발언은 시한에 실패하고 모델 요청도 끊는다', async (_case, text) => {
        sent = text;
        await run();
        expect(speech).toMatchObject({ status: 'rejected', reason: { code: 'UPSTREAM_TIMEOUT' } });
        await sleep(50);
        expect([requests, closed]).toEqual([1, 1]);
    });

    it.each([['첫 조각을 기다리는 동안', ''], ['말하다 조용한 동안', sse('하나 둘 ')]])('%s 중지하면 모델 요청이 바로 끊기고, 쓰다 만 발언은 쓰지 않는다', async (_case, text) => {
        sent = text;
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 100);
        const startedAt = Date.now();
        await run(stop.signal);
        expect(Date.now() - startedAt).toBeLessThan(280);
        expect(speech).toMatchObject({ status: 'rejected' });
        expect((speech as PromiseRejectedResult).reason).not.toMatchObject({ code: 'UPSTREAM_TIMEOUT' });
        await sleep(50);
        expect([requests, closed]).toEqual([1, 1]);
    });
});

describe('토론 모드의 중지', () => {
    const stopSoon = (): AbortSignal => { const stop = new AbortController(); setTimeout(() => stop.abort(), 100); return stop.signal; };

    it('끊긴 호출의 오류가 올라와도 실패 안내로 답하지 않는다', async () => {
        engine.start = async (speak) => { await speak('s', 'u').catch(() => undefined); throw new Error('Request was aborted.'); };
        expect(await mode(stopSoon())).toBe('ABORTED');
    });

    it('이미지 분석 요청도 끊는다', async () => {
        const startedAt = Date.now();
        expect(await mode(stopSoon(), { images: ['aGk='] })).toBe('ABORTED');
        expect(Date.now() - startedAt).toBeLessThan(280);
        await sleep(50);
        expect([requests, closed]).toEqual([1, 1]);
    });
});
