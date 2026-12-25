/**
 * 임베딩 배정의 최근 상태 — 막힘·쉼·채우기·예산이 로그에만 남아, 운영에서 한 계정이 며칠 동안 403 을 모르고 지냈다.
 * 실제 text-embed·도구 선별을 태우고 게이트웨이 호출만 바꾼다. 시간은 가짜 타이머로 흘린다.
 */
const resolveMock = jest.fn();
jest.mock('../orchestrator/capability-resolver', () => ({
    ...jest.requireActual('../orchestrator/capability-resolver'),
    resolveCapabilityTarget: (...a: unknown[]) => resolveMock(...a),
}));
const callJsonMock = jest.fn();
jest.mock('../orchestrator/http-call', () => ({
    ...jest.requireActual('../orchestrator/http-call'),
    callJson: (...a: unknown[]) => callJsonMock(...a),
}));
jest.mock('../cost/cost-ledger-service', () => ({ recordCost: jest.fn() }));

import type { EmbedModelProblemReason, EmbedModelState, EmbedModelStatus } from '@openmake/shared-types';
import { embedModelStatus } from '../embed-model-status';
import { selectRelevantToolsEmbedding } from '../agent-task/tool-selector-embedding';
import { clearToolVectorCache } from '../agent-task/tool-vector-cache';
import { HttpCallError, QueueTimeoutError } from '../orchestrator/http-call';
import { noteEmbedProblem } from '../orchestrator/embed-health';
import { clearTextEmbedKeyRejections, embedTexts, type TextEmbedTarget } from '../orchestrator/text-embed';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { CAPABILITY_LIMITS } from '../../config/capabilities';
import { expectContract } from '../../__tests__/contracts/contract-validator';
import { success } from '../../utils/api-response';
import { coreSchemas } from '../../swagger/schemas-core';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const T0 = Date.parse('2026-12-25T00:00:00.000Z');
const at = (ms: number): string => new Date(T0 + ms).toISOString();
const SECRET = 'sk-user-secret';
const target = (over: object = {}) => ({
    capability: 'text.embed', fullId: 'openai:emb', providerId: 'openai', model: 'openai/emb', baseUrl: 'http://gw.test', endpoint: '/v1/embeddings',
    headers: { 'x-api-key': SECRET }, params: {}, source: 'user', costOwner: 'user', transport: 'gateway', ...over,
});
const te = (actorUserId: string | undefined = 'u1', over: object = {}): TextEmbedTarget =>
    ({ target: target(over), modelKey: 'openai:emb|', actorUserId }) as unknown as TextEmbedTarget;
const http = (status: number, headers: Record<string, string> = {}, keyRejected = false): HttpCallError =>
    new HttpCallError(`HTTP ${status}`, status, 'http', keyRejected, { bodyHead: 'upstream says no', hintHeaders: headers });
const timeout = (): Error => Object.assign(new Error('timeout'), { name: 'TimeoutError' });
const answer = (o: { body: { input: string[] } }) => ({ data: o.body.input.map((_, index) => ({ index, embedding: [1, 0] })) });

/** 한 번 부른다 — 실패도 삼킨다 */
async function call(t: TextEmbedTarget, fail?: unknown, signal?: AbortSignal): Promise<void> {
    callJsonMock.mockImplementationOnce(async (_t: unknown, o: { body: { input: string[] } }) => { if (fail) throw fail; return answer(o); });
    await embedTexts(t, ['글'], { timeoutMs: 1000, signal }).catch(() => undefined);
    callJsonMock.mockReset();
}
const pass = (ms: number): Promise<void> => jest.advanceTimersByTimeAsync(ms);
const NONE = { reason: null, since: null, until: null, fill: null, budget: null };

beforeEach(() => {
    jest.useFakeTimers({ now: T0 });
    resolveMock.mockReset().mockResolvedValue(target());
    callJsonMock.mockReset();
    clearToolVectorCache();
    clearTextEmbedKeyRejections();
});
afterEach(() => { clearToolVectorCache(); jest.restoreAllMocks(); jest.useRealTimers(); });

describe('호출 결과', () => {
    it('부른 적이 없으면 정상이라고 하지 않는다', async () => {
        expect(embedModelStatus(te())).toEqual({ ...NONE, state: 'unknown' });
        await call(te());
        expect(embedModelStatus(te())).toEqual({ ...NONE, state: 'ok' });
        await pass(DAY);
        expect(embedModelStatus(te()).state).toBe('unknown');
    });

    it('막힌 까닭과 시각을 쉼이 끝난 뒤에도 다음 성공까지 보인다', async () => {
        await call(te(), http(403));
        const rest = CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS;
        expect(embedModelStatus(te())).toEqual({ ...NONE, state: 'blocked', reason: 'forbidden', since: at(0), until: at(rest) });
        await pass(rest);
        expect(embedModelStatus(te())).toEqual({ ...NONE, state: 'blocked', reason: 'forbidden', since: at(0), until: null });
        await call(te(), http(403)); // 다시 막혀도 처음 막힌 때를 지킨다
        expect(embedModelStatus(te())).toMatchObject({ since: at(0), until: at(2 * rest) });
        await pass(rest);
        await call(te());
        expect(embedModelStatus(te())).toEqual({ ...NONE, state: 'ok' });
    });

    const cases: Array<[string, unknown, Partial<EmbedModelStatus>]> = [
        ['키 거절', http(401, {}, true), { state: 'blocked', reason: 'key_rejected', until: at(CAPABILITY_LIMITS.EMBED_KEY_REJECT_MEMO_MS) }],
        ['없는 모델', http(404), { state: 'blocked', reason: 'not_found', until: at(CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS) }],
        ['호출 한도(공급자가 알려 준 만큼만 쉰다)', http(429, { 'retry-after': '20' }), { state: 'resting', reason: 'rate_limited', until: at(20_000) }],
        ['답 없음', timeout(), { state: 'resting', reason: 'timeout', until: null }],
        ['5xx', http(503), { state: 'resting', reason: 'upstream_error', until: null }],
        ['연결 실패', new TypeError('fetch failed'), { state: 'resting', reason: 'upstream_error', until: null }],
    ];
    it.each(cases)('%s', async (_name, fail, want) => {
        await call(te(), fail);
        expect(embedModelStatus(te())).toEqual({ ...NONE, since: at(0), ...want });
    });

    it('200 인데 벡터가 모자란 답은 성공이 아니다', async () => {
        callJsonMock.mockResolvedValueOnce({ data: [] });
        await expect(embedTexts(te(), ['글'], { timeoutMs: 1000 })).rejects.toThrow('개수');
        expect(embedModelStatus(te())).toMatchObject({ state: 'resting', reason: 'upstream_error' });
    });

    it('부른 쪽이 끊었거나 차례를 기다리다 끝난 것은 모델의 문제로 적지 않는다', async () => {
        await call(te(), new QueueTimeoutError('차례를 기다리다 끝남'));
        await call(te(), new HttpCallError('취소됨', undefined, 'aborted'));
        await call(te(), timeout(), AbortSignal.abort());
        expect(embedModelStatus(te()).state).toBe('unknown');
    });

    it('쉬는 동안에는 먼저 보낸 호출의 늦은 결과로 바뀌지 않는다 — 다음 호출은 여전히 걸러진다', async () => {
        const rest = CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS;
        const blocked = { ...NONE, state: 'blocked', reason: 'forbidden', since: at(0), until: at(rest) };
        /** 막히기 전에 보내 막힌 뒤에 끝나는 호출 */
        const late = (end: (o: { body: { input: string[] } }) => unknown): Promise<unknown> => {
            callJsonMock.mockImplementationOnce(async (_t: unknown, o: { body: { input: string[] } }) => { await new Promise((r) => setTimeout(r, 1000)); return end(o); });
            return embedTexts(te(), ['글'], { timeoutMs: 5000 }).catch(() => undefined);
        };
        const pending = [late(answer), late(() => { throw http(503); }), late(() => ({ data: [] }))];
        await call(te(), http(403));
        await pass(1000);
        await Promise.all(pending);
        expect(embedModelStatus(te())).toEqual(blocked);
        await call(te());
        expect(callJsonMock).not.toHaveBeenCalled();

        await pass(rest); // 쉼이 끝나면 새 결과를 받는다
        await call(te(), http(503));
        expect(embedModelStatus(te())).toMatchObject({ state: 'resting', reason: 'upstream_error', until: null });
        await call(te());
        expect(embedModelStatus(te()).state).toBe('ok');
    });

    it('답이 없어 쉬는 것은 다른 기능의 호출이 성공하면 풀리고, 실패하면 그대로다', async () => {
        const until = T0 + CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS;
        noteEmbedProblem(te(), { reason: 'timeout', until }); // 도구 선별만 쉰다
        await call(te(), http(503));
        expect(embedModelStatus(te())).toMatchObject({ state: 'resting', reason: 'timeout', until: at(until - T0) });
        await call(te());
        expect(embedModelStatus(te())).toEqual({ ...NONE, state: 'ok' });
    });

    it('게이트웨이가 서버를 모두 쉬게 한 429 를 한도라고 하지 않는다', async () => {
        await call(te('u1', { costOwner: 'local' }), http(429, { 'retry-after': '60' }));
        expect(embedModelStatus(te('u1', { costOwner: 'local' }))).toMatchObject({ state: 'resting', reason: 'upstream_error', until: null });
    });

    it('쉬는 중이어도 새로 막힌 까닭은 받는다', async () => {
        await call(te(), http(429));
        noteEmbedProblem(te(), { reason: 'key_rejected', until: Date.now() + MIN });
        expect(embedModelStatus(te())).toMatchObject({ state: 'blocked', reason: 'key_rejected', since: at(0), until: at(MIN) });
    });

    it('키를 바꾸면 앞의 기록을 보이지 않는다', async () => {
        await call(te(), http(403));
        const changed = te('u1', { headers: { 'x-api-key': 'sk-new' } });
        expect(embedModelStatus(changed).state).toBe('unknown');
        await call(changed, http(403)); // 새 키의 첫 실패부터 센다
        expect(embedModelStatus(changed).since).toBe(at(0));
        expect(embedModelStatus(te()).state).toBe('unknown');
    });

    it('남의 결과는 보이지 않는다 — 함께 쓰는 모델이 막혀 있으면 자기 호출이 걸러진 때부터 보인다', async () => {
        await call(te('u1'), http(403));
        expect(embedModelStatus(te('u2')).state).toBe('unknown');
        await pass(MIN);
        await call(te('u2')); // 기억 때문에 부르지 않는다
        expect(embedModelStatus(te('u2'))).toMatchObject({ state: 'blocked', reason: 'forbidden', since: at(0), until: at(CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS) });
    });

    it('거절된 키로 다른 모델을 배정해도 걸러진 까닭을 보인다', async () => {
        await call(te(), http(401, {}, true));
        const other = { ...te(), modelKey: 'openai:other|' };
        await call(other);
        expect(embedModelStatus(other)).toMatchObject({ state: 'blocked', reason: 'key_rejected', since: at(0) });
    });

    it('사용자가 없는 호출은 남기지 않는다', async () => {
        const system = { ...te(), actorUserId: undefined };
        await call(system, http(403));
        expect(embedModelStatus(system).state).toBe('unknown');
    });

    it('키와 공급자의 응답 본문은 싣지 않는다', async () => {
        await call(te(), http(403));
        expect(Object.keys(embedModelStatus(te())).sort()).toEqual(['budget', 'fill', 'reason', 'since', 'state', 'until']);
        expect(JSON.stringify(embedModelStatus(te()))).not.toMatch(/upstream says no|sk-user/);
    });
});

describe('도구 목록 채우기', () => {
    const LIMIT = 4;
    let batchMs = 100;
    let fail: ((nth: number) => unknown) | undefined;
    const tools = (n: number, prefix = 'srv') => Array.from({ length: n }, (_, i) => ({ type: 'function', function: { name: `${prefix}::t${i}`, description: '', parameters: {} } }));
    const run = (n: number, prefix?: string) => selectRelevantToolsEmbedding('목표', tools(n, prefix) as never, { budget: 5, costUserId: 'u1' });
    const set = (key: 'DYNAMIC_TOOLS_MODE' | 'DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS', value: unknown): void => { jest.replaceProperty(AGENT_TASK_LIMITS, key, value as never); };

    beforeEach(() => {
        batchMs = 100; fail = undefined;
        set('DYNAMIC_TOOLS_MODE', 'embedding');
        jest.replaceProperty(AGENT_TASK_LIMITS, 'DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS', LIMIT as never);
        let nth = 0;
        callJsonMock.mockImplementation(async (_t: unknown, o: { body: { input: string[] }; signal?: AbortSignal }) => {
            const error = fail?.(++nth);
            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(resolve, batchMs);
                o.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(o.signal?.reason); });
            });
            if (error) throw error;
            return answer(o);
        });
    });

    it('채우는 동안 몇 개 가운데 몇 개인지 보이고, 다 차면 정상이다', async () => {
        batchMs = 2000;
        const task = run(200); // 4묶음
        await pass(2500);
        expect(embedModelStatus(te())).toEqual({ state: 'filling', reason: null, since: at(0), until: null, fill: { done: 64, total: 200 }, budget: { used: 1, limit: LIMIT } });
        expectContract('/api/users/me/model-assignments', 'get', '200', success({
            slots: [], assignments: [], effective: [{ slot: 'text.embed', fullId: 'openai:emb', source: 'user', status: embedModelStatus(te()) }],
        }));
        await pass(20_000);
        await task;
        expect(embedModelStatus(te())).toEqual({ ...NONE, state: 'ok', fill: { done: 200, total: 200 }, budget: { used: 4, limit: LIMIT } });
    });

    it('도는 채우기에 다른 목록이 보태지면 전체도 는다', async () => {
        batchMs = 2000;
        void run(100);
        await pass(100);
        void run(50, 'other');
        await pass(0);
        expect(embedModelStatus(te()).fill).toEqual({ done: 0, total: 150 });
        await pass(2500);
        expect(embedModelStatus(te()).fill).toEqual({ done: 64, total: 150 });
    });

    it('채우다 막히면 막힌 까닭과 거기까지의 진행을 함께 보인다', async () => {
        batchMs = 2000;
        fail = (nth) => (nth === 2 ? http(403) : undefined);
        void run(200);
        await pass(20_000);
        expect(embedModelStatus(te())).toMatchObject({ state: 'blocked', reason: 'forbidden', fill: { done: 64, total: 200 }, budget: { used: 2, limit: LIMIT } });
    });

    it('답이 없어 쉬게 한 모델은 언제까지 쉬는지 보인다', async () => {
        batchMs = 60 * MIN;
        set('DYNAMIC_TOOLS_MODE', 'keyword'); // 기한에 끊는 서버
        void run(10);
        await pass(AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_TIMEOUT_MS);
        const s = embedModelStatus(te());
        expect(s).toMatchObject({ state: 'resting', reason: 'timeout', fill: { done: 0, total: 10 } });
        expect(Date.parse(s.until!)).toBe(Date.now() + CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS);
        await run(12); // 쉬는 동안의 작업은 부르지 않지만, 본 목록은 그 작업의 것이다
        expect(embedModelStatus(te()).fill).toEqual({ done: 0, total: 12 });
    });

    it('남은 예산으로 다 채울 수 없으면 언제 다시 되는지 보이고, 그때가 지나면 풀린다', async () => {
        void run(192); // 3묶음
        await pass(10_000);
        await run(128, 'more'); // 2묶음 — 1번 남았다
        expect(embedModelStatus(te())).toEqual({ ...NONE, state: 'budget_exhausted', until: at(DAY), fill: { done: 0, total: 128 }, budget: { used: 3, limit: LIMIT } });
        await pass(DAY - 10_000);
        expect(embedModelStatus(te())).toMatchObject({ state: 'ok', until: null, budget: { used: 0, limit: LIMIT } });
    });

    it('하루 한도나 캐시 상한보다 큰 목록은 기다려도 안 된다고 보인다', async () => {
        await run(257); // 5묶음
        expect(embedModelStatus(te())).toEqual({ ...NONE, state: 'too_large', fill: { done: 0, total: 257 }, budget: { used: 0, limit: LIMIT } });
        set('DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS', 9);
        await run(10);
        await pass(0); // 이 목록은 작업을 붙잡지 않고 뒤에서 남긴다
        expect(embedModelStatus(te())).toMatchObject({ state: 'too_large', fill: { done: 0, total: 10 } });
        expect(callJsonMock).not.toHaveBeenCalled();
    });

    it('서버가 가진 모델은 따로 둔 큰 한도로 세고, 캐시 상한보다 큰 목록은 너무 크다고 한다', async () => {
        const local = { costOwner: 'local' };
        resolveMock.mockResolvedValue(target(local));
        void run(257); // 5묶음 — 한도 4 를 넘는다
        await pass(10_000);
        expect(embedModelStatus(te('u1', local))).toEqual({ ...NONE, state: 'ok', fill: { done: 257, total: 257 }, budget: { used: 5, limit: 400 } });
        set('DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS', 9);
        await run(10, 'big');
        await pass(0); // 이 목록은 뒤에서 남긴다
        expect(embedModelStatus(te('u1', local))).toMatchObject({ state: 'too_large', budget: { used: 5, limit: 400 } });
    });

    it('다 채운 목록은 여러 목록을 합쳐 상한을 넘었어도 너무 크다고 하지 않는다', async () => {
        set('DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS', 100);
        batchMs = 2000;
        void run(80);
        await pass(100);
        void run(80, 'other');
        await pass(20_000);
        expect(embedModelStatus(te())).toMatchObject({ state: 'ok', fill: { done: 160, total: 160 } });
    });

    it('도구를 고른 지 하루가 지나면 진행과 예산을 보이지 않는다', async () => {
        void run(10);
        await pass(DAY);
        expect(embedModelStatus(te())).toMatchObject({ fill: { done: 10, total: 10 } }); // 0.1초 뒤에 끝났다
        await pass(1000);
        expect(embedModelStatus(te())).toEqual({ ...NONE, state: 'unknown' });
    });

    it('상태를 읽는 것은 모델을 부르지도, 예산을 쓰지도 않는다', async () => {
        for (let i = 0; i < 3; i++) embedModelStatus(te());
        expect(callJsonMock).not.toHaveBeenCalled();
        expect(embedModelStatus(te()).budget).toBeNull();
    });
});

it('API 명세의 값 목록이 타입과 같다', () => {
    const states: Record<EmbedModelState, true> = { unknown: true, ok: true, blocked: true, resting: true, filling: true, budget_exhausted: true, too_large: true };
    const reasons: Record<EmbedModelProblemReason, true> = { key_rejected: true, forbidden: true, not_found: true, rate_limited: true, timeout: true, upstream_error: true };
    const props = (coreSchemas as unknown as Record<string, { properties: Record<string, { enum: unknown[] }> }>).EmbedModelStatus.properties;
    expect(props.state.enum).toEqual(Object.keys(states));
    expect(props.reason.enum).toEqual([...Object.keys(reasons), null]);
});
