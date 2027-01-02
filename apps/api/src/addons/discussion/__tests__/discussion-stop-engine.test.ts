/**
 * 멈춘 토론은 이어지지 않는다 — 실제 엔진과 실제 HTTP 상류로, 시간 상한이나 사용자의 중지 뒤에 모델 요청이 늘지 않는지 본다.
 */
process.env.LLM_STREAM_FIRST_CHUNK_TIMEOUT_MS = '300';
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
/** 토론 도구의 시간 상한 */
const limit = { ms: 10_000 };
jest.mock('../config', () => {
    const actual = jest.requireActual('../config');
    return {
        ...actual, DISCUSSION_FACTCHECK: { ...actual.DISCUSSION_FACTCHECK, ENABLED: false },
        INLINE_DISCUSSION: { MAX_AGENTS: 3, EVIDENCE: false, get TIMEOUT_MS() { return limit.ms; } },
    };
});

import { createClient } from '../../../llm/client';
import { discussionChatIntegration } from '../chat-integration';
import { createDiscussionEngine } from '../engine';
import { DiscussionStrategy } from '../strategy';
import type { DiscussionStrategyContext } from '../strategy-types';

const sse = (content: string, finish: string | null): string => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta: { content }, finish_reason: finish }] })}\n\n`;
type Kind = 'opinion' | 'synthesis' | 'other';
const kindOf = (system: string): Kind => (/종합 분석가/.test(system) ? 'synthesis' : /전문가입니다/.test(system) ? 'opinion' : 'other');
/** 받은 요청의 종류 — 순서대로 */
let asked: Kind[] = [];
let closed = 0;
/** 답할지 — 아니면 헤더만 보내고 조용하다 */
let answers: (kind: Kind, nth: number) => boolean = () => true;
let onAsk: (kind: Kind, nth: number) => void = () => undefined;
const upstream = createServer((req, res: ServerResponse) => {
    let body = '';
    req.on('data', (d) => { body += String(d); }).on('end', () => {
        const kind = kindOf(JSON.stringify(JSON.parse(body).messages[0]));
        asked.push(kind);
        const nth = asked.filter((k) => k === kind).length;
        res.on('close', () => { closed += 1; });
        res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders();
        if (answers(kind, nth)) res.end(`${sse('## 의견\n- 분석 내용입니다.\n- 추가 근거가 있습니다.', 'stop')}data: [DONE]\n\n`);
        onAsk(kind, nth);
    });
});
beforeAll(async () => { upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening'); upstreamUrl.current = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`; });
afterAll(() => { upstream.closeAllConnections(); upstream.close(); });
beforeEach(() => { asked = []; closed = 0; answers = () => true; onAsk = () => undefined; limit.ms = 10_000; phases = []; });
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

const TOPIC = '새 서비스의 데이터베이스를 무엇으로 고를까';
const tool = (signal?: AbortSignal): Promise<string> =>
    discussionChatIntegration.orchestrationTool!.run({ args: { topic: TOPIC }, userLanguage: 'ko', ...(signal && { signal }) } as never) as Promise<string>;
/** 토론 모드가 화면에 알린 진행 단계 */
let phases: string[] = [];
const mode = (signal?: AbortSignal): Promise<string> => new DiscussionStrategy().execute({
    req: { message: TOPIC, userLanguagePreference: 'ko' }, client: createClient({ model: 'm' }), onToken: () => undefined, onProgress: (p: { phase: string }) => { phases.push(p.phase); }, formatDiscussionResult: () => '결과', abortSignal: signal,
} as unknown as DiscussionStrategyContext).then((r) => r.response, (e: Error) => e.message);
/** 돌려준 뒤 발언의 시한이 지나도록 기다려도 요청이 늘지 않고, 모두 끊겼다 */
const settled = async (): Promise<Kind[]> => {
    const before = [...asked];
    await sleep(450);
    expect(asked).toEqual(before);
    expect(closed).toBe(asked.length);
    return before;
};

it('토론 도구: 한 명만 답한 채 시간 상한에 걸리면, 돌려준 뒤 다시 부르지도 정리하지도 않는다', async () => {
    limit.ms = 150;
    answers = (_kind, nth) => nth === 1;
    expect(await tool()).toContain('토론 시간 상한(150ms) 초과');
    expect(await settled()).toEqual(['opinion', 'opinion', 'opinion']);
});

it('멈추지 않으면 무응답인 전문가를 한 번 다시 부르고 정리까지 간다', async () => {
    answers = (kind, nth) => kind !== 'opinion' || nth === 1 || nth > 3;
    expect(await tool()).toContain('참여 전문가');
    expect(asked.filter((k) => k === 'opinion')).toHaveLength(5);
    expect(asked.at(-1)).toBe('synthesis');
});

describe.each([['토론 도구', tool, 'Error: 토론 실행 실패'], ['토론 모드', mode, 'ABORTED']])('%s: 사용자의 중지', (_name, run, answer) => {
    const stopWhen = (when: (kind: Kind, nth: number) => boolean): AbortSignal => {
        const stop = new AbortController();
        onAsk = (kind, nth) => { if (when(kind, nth)) setTimeout(() => stop.abort(), 20); };
        return stop.signal;
    };

    it('모두가 말하는 도중이면 연결 실패 안내로 끝내지 않는다', async () => {
        answers = () => false;
        expect(await run(stopWhen((kind, nth) => kind === 'opinion' && nth === 1))).toContain(answer);
        expect(phases).not.toContain('complete');
        expect(new Set(await settled())).toEqual(new Set(['opinion']));
    });

    it('다시 부르는 도중이면 그 요청을 끊고 정리로 넘어가지 않는다', async () => {
        answers = (_kind, nth) => nth === 1;
        let first = 0;
        const signal = stopWhen((kind, nth) => {
            // 첫 묶음이 시한에 끊긴 뒤의 요청이 다시 부르기다
            if (kind === 'opinion' && closed < 2) first = nth;
            return kind === 'opinion' && nth === first + 1 && closed >= 2;
        });
        expect(await run(signal)).toContain(answer);
        const kinds = await settled();
        expect(kinds.length).toBeGreaterThan(first);
        expect(new Set(kinds)).toEqual(new Set(['opinion']));
    });

    it('정리하는 도중이면 그 요청을 끊고 끝난다', async () => {
        answers = (kind) => kind !== 'synthesis';
        expect(await run(stopWhen((kind) => kind === 'synthesis'))).toContain(answer);
        expect((await settled()).filter((k) => k === 'synthesis')).toHaveLength(1);
    });
});

describe('엔진', () => {
    /** 부른 순서의 `at` 번째에서 멈춘다 */
    const engineStopping = (at: (kind: Kind, nth: number) => boolean) => {
        const stop = new AbortController();
        const calls: Kind[] = [];
        const engine = createDiscussionEngine(async (system) => {
            const kind = kindOf(system); calls.push(kind);
            const nth = calls.filter((k) => k === kind).length;
            if (at(kind, nth)) { stop.abort(new Error('멈춤')); throw new Error('끊김'); }
            return '## 의견\n- 분석 내용입니다.';
        }, { maxAgents: 3, maxRounds: 1, enableCrossReview: false, enableDeepThinking: false, userLanguage: 'ko', signal: stop.signal });
        return { calls, done: engine.startDiscussion(TOPIC) };
    };

    it.each([
        ['발언하다', (k: Kind, n: number) => k === 'opinion' && n >= 2, ['opinion', 'opinion', 'opinion']],
        ['합의도를 재다', (k: Kind) => k === 'other', ['opinion', 'opinion', 'opinion', 'other']],
    ])('%s 멈추면 그 까닭으로 끝나고 더 부르지 않는다', async (_name, at, calls) => {
        const e = engineStopping(at);
        await expect(e.done).rejects.toThrow('멈춤');
        expect(e.calls).toEqual(calls);
    });
});
