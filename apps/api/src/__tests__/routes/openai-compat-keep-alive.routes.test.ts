/**
 * /api/v1/chat/completions — 모델이 조용한 동안의 스트림. raw·보통 경로·보통 경로의 도구 대화에서 같은 것을 본다.
 * 실제 소켓에 가짜 시계(setTimeout·clearTimeout 만)를 쓴다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import type { ClusterManager } from '../../cluster/manager';

const mockChat = jest.fn();
const mockLog = jest.fn();
const mockQuota = jest.fn(async (): Promise<void> => undefined);
const mockPublish = jest.fn(async (): Promise<string | null> => null);
jest.mock('../../services/artifact-viewer-service', () => ({ publishArtifactAsLink: () => mockPublish() }));
jest.mock('../../utils/logger', () => {
    const logger = { info: (...a: unknown[]) => mockLog(...a), warn: (...a: unknown[]) => mockLog(...a), error: jest.fn(), debug: jest.fn() };
    return { ...jest.requireActual('../../utils/logger'), createLogger: () => logger };
});
// 세션 조회의 저장소는 아래 대역이다 — DB 를 쓸 수 있는 환경에서도 연결하지 않는다.
jest.mock('../../data/models/unified-database', () => ({ ...jest.requireActual('../../data/models/unified-database'), getPool: () => ({}) }));
jest.mock('../../llm/client', () => ({ createClient: () => ({ model: 'test-model', chat: mockChat }) }));
jest.mock('../../llm/user-quota', () => ({ ...jest.requireActual('../../llm/user-quota'), assertUserQuotaAvailable: () => mockQuota() }));
jest.mock('../../chat/profile-resolver', () => ({
    ...jest.requireActual('../../chat/profile-resolver'),
    listAvailableModels: () => [{ id: 'test-model' }],
}));
jest.mock('../../data/repositories/oaicompat-session-repo', () => ({
    OpenAICompatSessionRepository: jest.fn().mockImplementation(() => ({
        findByKeyForUser: async () => undefined, findByKeyForAnon: async () => undefined, tagKey: async () => undefined,
    })),
}));

import openaiCompatRouter, { setClusterManager } from '../../routes/openai-compat.routes';
import { ChatRequestHandler } from '../../chat/request-handler';
import { SSE_KEEP_ALIVE } from '../../config/timeouts';

const COMMENT = ': keep-alive\n\n';
const CALL = { id: 'call_1', type: 'function', function: { name: 'write', arguments: '{"path":"a.txt"}' } };
const QUESTION = [{ role: 'user', content: '파일을 써 줘' }];
/** 도구 결과로 끝나는 대화 */
const TOOL_CONVERSATION = [...QUESTION, { role: 'assistant', content: null, tool_calls: [{ ...CALL, id: 'call_0' }] }, { role: 'tool', tool_call_id: 'call_0', content: '썼다' }];
type Model = { say: (token: string) => void; answer: () => void; fail: () => void; signal: AbortSignal };

/** 아직 걸려 있는 주석 줄 타이머 — 같은 프로세스의 다른 모듈이 건 타이머는 세지 않는다 */
const keepAliveTimers = new Set<unknown>();
/** 가짜 시계를 켠 뒤 부른다. 되돌리는 것은 useRealTimers 가 한다 */
const watchKeepAliveTimers = () => {
    keepAliveTimers.clear();
    const { setTimeout: set, clearTimeout: clear } = global;
    global.setTimeout = ((run: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (ms !== SSE_KEEP_ALIVE.IDLE_MS) return set(run, ms, ...args);
        const timer: unknown = set(() => { keepAliveTimers.delete(timer); run(...args); }, ms);
        keepAliveTimers.add(timer);
        return timer;
    }) as typeof setTimeout;
    global.clearTimeout = ((timer: Parameters<typeof clearTimeout>[0]) => { keepAliveTimers.delete(timer); clear(timer); }) as typeof clearTimeout;
};

/** 진짜 시계로 소켓이 오가게 둔다 */
const settle = async (until: () => boolean) => {
    const end = Date.now() + 8000;
    while (!until()) {
        if (Date.now() > end) throw new Error('조건 대기 시간 초과');
        await new Promise((r) => setImmediate(r));
    }
};

describe.each([['raw', true, QUESTION], ['보통 경로', false, QUESTION], ['보통 경로의 도구 대화', false, TOOL_CONVERSATION]])('조용한 동안의 스트림 — %s', (_name, raw, messages) => {
    let server: http.Server;
    let model: Model | undefined;
    let spy: jest.SpyInstance;
    /** 지금 요청의 응답과, 그것이 닫힌 뒤에 쓴 것 */
    let response: Response | undefined;
    const lateWrites: unknown[] = [];

    beforeAll((done) => {
        setClusterManager({} as unknown as ClusterManager);
        const app = express();
        app.use(express.json());
        app.use((_req: Request, res: Response, next: NextFunction) => {
            response = res;
            const write = res.write.bind(res) as (...a: unknown[]) => boolean;
            res.write = ((...a: unknown[]) => { if (res.destroyed || res.writableEnded) lateWrites.push(a[0]); return write(...a); }) as never;
            next();
        });
        app.use((req: Request, _res: Response, next: NextFunction) => {
            (req as unknown as { apiKeyRecord: { user_id: number } }).apiKeyRecord = { user_id: 11 };
            next();
        });
        app.use('/api/v1', openaiCompatRouter);
        server = app.listen(0, '127.0.0.1', done);
    });
    afterAll((done) => { server.closeAllConnections(); server.close(() => done()); });

    beforeEach(() => {
        model = undefined;
        response = undefined;
        lateWrites.length = 0;
        mockQuota.mockReset().mockResolvedValue(undefined);
        mockPublish.mockReset().mockResolvedValue(null);
        mockLog.mockClear();
        const run = (say: (token: string) => void, signal: AbortSignal, full: unknown) => new Promise((resolve, reject) => {
            model = { say, signal, answer: () => resolve(full), fail: () => reject(new Error('상류 오류')) };
            signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
        mockChat.mockImplementation((_m: unknown, _o: unknown, say: (t: string) => void, o: { signal: AbortSignal }) =>
            run(say, o.signal, { content: '쓴다', tool_calls: [CALL], metrics: { finish_reason: 'tool_calls', prompt_tokens: 3, completion_tokens: 2 } }));
        spy = jest.spyOn(ChatRequestHandler, 'processChat').mockImplementation(((p: { onToken: (t: string) => void; abortSignal: AbortSignal }) =>
            run(p.onToken, p.abortSignal, { response: '쓴다', artifacts: [{ id: 'a', kind: 'html', title: 't', lang: null, version: 1, content: '<p>a</p>' }], tool_calls: [CALL], finish_reason: 'tool_calls', model: 'test-model' })) as never);
        jest.useFakeTimers({ doNotFake: ['Date', 'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval'] });
        watchKeepAliveTimers();
    });
    afterEach(() => { jest.useRealTimers(); spy.mockRestore(); });

    const open = (stream: boolean, extra: Record<string, unknown> = {}) => {
        const got = { text: '', ended: false };
        const req = http.request({
            host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: '/api/v1/chat/completions', method: 'POST',
            headers: { 'content-type': 'application/json', ...(raw ? { 'x-openmake-raw': '1' } : {}) },
        }, (res) => {
            res.setEncoding('utf8');
            res.on('data', (d: string) => { got.text += d; });
            res.on('end', () => { got.ended = true; });
            res.on('error', () => undefined);
        });
        req.on('error', () => undefined);
        req.end(JSON.stringify({ model: 'test-model', stream, messages, ...extra }));
        return { req, got };
    };
    const ask = async (stream: boolean, extra: Record<string, unknown> = {}) => {
        const { req, got } = open(stream, extra);
        await settle(() => model !== undefined && (!stream || got.text.includes('"role":"assistant"')));
        return { req, got };
    };
    const comments = (text: string) => text.split(COMMENT).length - 1;
    const events = (text: string) => text.split('\n\n').filter((e) => e.startsWith('data: ')).map((e) => e.slice(6));

    it('40초 조용해도 15초마다 주석이 가고 답이 온전히 끝난다', async () => {
        const { got } = await ask(true);
        model!.say('쓴다');
        await settle(() => got.text.includes('쓴다'));
        jest.advanceTimersByTime(15_000);
        await settle(() => comments(got.text) === 1);
        jest.advanceTimersByTime(25_000);
        await settle(() => comments(got.text) === 2);
        model!.answer();
        await settle(() => got.ended);
        if (!raw) expect((spy.mock.calls[0][0] as { toolConversation?: unknown[] }).toolConversation !== undefined).toBe(messages === TOOL_CONVERSATION);

        const sent = events(got.text);
        expect(sent.at(-1)).toBe('[DONE]');
        const deltas = sent.slice(0, -1).map((e) => JSON.parse(e).choices[0]);
        expect(deltas.map((c) => c.delta.content ?? '').join('')).toBe('쓴다');
        expect(deltas.flatMap((c) => c.delta.tool_calls ?? [])).toEqual([{ index: 0, ...CALL }]);
        expect(deltas.at(-1).finish_reason).toBe('tool_calls');

        expect(keepAliveTimers.size).toBe(0);
        const before = got.text;
        jest.advanceTimersByTime(60_000);
        expect(got.text).toBe(before);
    });

    it('오류로 끝나면 오류와 [DONE] 뒤에 아무것도 쓰지 않는다', async () => {
        const { got } = await ask(true);
        jest.advanceTimersByTime(15_000);
        await settle(() => comments(got.text) === 1);
        model!.fail();
        await settle(() => got.ended);
        expect(events(got.text).slice(-2).map((e) => e.includes('상류 오류') || e)).toEqual([true, '[DONE]']);
        expect(got.text.endsWith('data: [DONE]\n\n')).toBe(true);
        expect(keepAliveTimers.size).toBe(0);
    });

    it('클라이언트가 끊으면 모델 호출을 그만두고 타이머가 남지 않는다', async () => {
        const { req } = await ask(true);
        expect(keepAliveTimers.size).toBe(1);
        req.destroy();
        await settle(() => model!.signal.aborted);
        await settle(() => keepAliveTimers.size === 0);
        if (raw) {
            await settle(() => mockLog.mock.calls.length > 0);
            expect(mockLog.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/^raw local test-model \d+ms finish=client_closed$/)]);
        }
    });

    it('답을 시작하기 전에 끊긴 연결에는 쓰지 않고 타이머도 걸지 않는다', async () => {
        let allow: () => void = () => undefined;
        mockQuota.mockImplementation(() => new Promise<void>((resolve) => { allow = resolve; }));
        const { req } = open(true);
        await settle(() => mockQuota.mock.calls.length === 1);
        req.destroy();
        await settle(() => response!.destroyed);
        allow();
        await settle(() => model !== undefined);
        expect(model!.signal.aborted).toBe(true);
        expect(keepAliveTimers.size).toBe(0);
        model!.answer();
        await settle(() => response!.writableEnded);
        expect(lateWrites).toEqual([]);
        expect(keepAliveTimers.size).toBe(0);
    });

    (raw ? it.skip : it)('artifact 를 게시하는 동안 끊기면 그 뒤에 쓰지 않는다', async () => {
        let published: () => void = () => undefined;
        mockPublish.mockImplementation(() => new Promise((resolve) => { published = () => resolve('https://example.com/a'); }));
        const { req } = await ask(true, { publish_artifacts: true });
        model!.answer();
        await settle(() => mockPublish.mock.calls.length === 1);
        expect(keepAliveTimers.size).toBe(1);
        req.destroy();
        await settle(() => response!.destroyed);
        published();
        await settle(() => response!.writableEnded);
        expect(lateWrites).toEqual([]);
        expect(keepAliveTimers.size).toBe(0);
    });

    it('스트림이 아닌 응답은 조용했든 아니든 같다', async () => {
        const body = async (quietMs: number) => {
            model = undefined;
            const { got } = await ask(false);
            expect(keepAliveTimers.size).toBe(0);
            jest.advanceTimersByTime(quietMs);
            model!.answer();
            await settle(() => got.ended);
            return got.text.replace(/"id":"chatcmpl-[^"]+"/, '"id":"x"').replace(/"created":\d+/, '"created":0');
        };
        const quick = await body(0);
        expect(JSON.parse(quick).choices[0].finish_reason).toBe('tool_calls');
        expect(await body(40_000)).toBe(quick);
    });
});
