/**
 * 큰 도구 목록의 임베딩은 작업의 기한과 따로, 뒤에서 이어 채운다.
 * 운영(v1.220.2)에서 도구 1,206개인 계정은 기한을 10초로 늘려도 작업 7건이 모두 기한 초과였다 — 채우기가 작업의 기한 안에서만 돌고,
 * 겹쳐 도는 작업들이 같은 앞 묶음을 저마다 임베딩했기 때문이다.
 * 시간은 모두 가짜 타이머로 흘린다(실제 기한에 기대지 않는다).
 */
const resolveMock = jest.fn();
jest.mock('../../orchestrator/capability-resolver', () => ({
    ...jest.requireActual('../../orchestrator/capability-resolver'),
    resolveCapabilityTarget: (...a: unknown[]) => resolveMock(...a),
}));
const callJsonMock = jest.fn();
jest.mock('../../orchestrator/http-call', () => ({
    ...jest.requireActual('../../orchestrator/http-call'),
    callJson: (...a: unknown[]) => callJsonMock(...a),
}));
const mockLog = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../../utils/logger', () => ({ ...jest.requireActual('../../../utils/logger'), createLogger: () => mockLog }));
const recordCostMock = jest.fn();
jest.mock('../../cost/cost-ledger-service', () => ({ recordCost: (...a: unknown[]) => recordCostMock(...a) }));

import { selectRelevantToolsEmbedding } from '../tool-selector-embedding';
import { clearToolVectorCache, stopToolVectorFills, toolListStatus } from '../tool-vector-cache';
import { HttpCallError } from '../../orchestrator/http-call';
import { clearTextEmbedKeyRejections, resolveTextEmbed } from '../../orchestrator/text-embed';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';

const TARGET = {
    capability: 'text.embed', fullId: 'openai:emb', providerId: 'openai', model: 'openai/emb', baseUrl: 'http://gw.test',
    endpoint: '/v1/embeddings', headers: {}, params: {}, source: 'user', costOwner: 'user', transport: 'gateway',
};
const LOCAL = { ...TARGET, fullId: 'local-llm:emb', providerId: 'local-llm', model: 'emb', costOwner: 'local', source: 'global' };
const tool = (name: string, description = name) => ({ type: 'function', function: { name, description, parameters: {} } });
const tools = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => tool(`${prefix}::t${i}`));
/** 목표와 뜻이 맞는 도구 하나 — 낱말은 겹치지 않아 키워드로는 고르지 못한다. 목록의 맨 뒤라 마지막 묶음에 든다 */
const CALENDAR = tool('cal::create_event');
const GOAL = '회의 약속 잡아줘';
const DEADLINE = 3000;
const GAP = 1000;

/** 묶음 하나에 걸리는 시간(ms) — 목표는 100ms 다 */
let batchMs = 0;
/** 이 호출을 실패시킨다 — 받은 글과 몇 번째 호출인지로 정한다 */
let failAt: (input: string[], nth: number) => Error | undefined = () => undefined;
let running = 0;
const sent: string[][] = [];
const sentAt: number[] = [];
async function serve(_t: unknown, o: { body: { input: string[] }; signal?: AbortSignal }): Promise<unknown> {
    const { input } = o.body;
    sent.push(input); sentAt.push(Date.now());
    const fail = failAt(input, sent.length);
    running++;
    try {
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, input[0] === GOAL ? 100 : batchMs);
            o.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(o.signal?.reason); });
        });
    } finally { running--; }
    if (fail) throw fail;
    return { data: input.map((text, index) => ({ index, embedding: text === GOAL || text.includes('create_event') ? [2, 0] : [0, 3] })) };
}
/** 시간을 흘린다 — 그사이 풀린 약속도 다 지나가게 한다 */
const pass = (ms: number): Promise<void> => jest.advanceTimersByTimeAsync(ms);
const start = (catalog: unknown[], costUserId = 'u1'): Promise<string[]> =>
    selectRelevantToolsEmbedding(GOAL, catalog as never, { budget: 5, costUserId }).then((r) => r.map((t) => t.function.name));
/** 한 작업을 끝까지 — 걸린 시간도 돌려준다 */
async function pick(catalog: unknown[], costUserId = 'u1'): Promise<{ names: string[]; ms: number }> {
    const from = Date.now();
    let done: { names: string[]; ms: number } | undefined;
    const p = start(catalog, costUserId).then((names) => { done = { names, ms: Date.now() - from }; });
    for (let i = 0; i <= DEADLINE && !done; i += 100) await pass(i === 0 ? 0 : 100);
    await p;
    return done!;
}
const logs = (level: 'info' | 'warn' | 'debug'): string[] => mockLog[level].mock.calls.map(([m]) => String(m)).filter((m) => m.includes('[ToolEmbed]'));
const toolTexts = (): string[] => sent.flat().filter((text) => text !== GOAL);
/** 두 번 넘게 나간 도구 글 — 있으면 비용을 두 번 낸 것이다 */
const repeats = (): string[] => { const all = toolTexts(); return all.filter((text, i) => all.indexOf(text) !== i); };
const fillCalls = (): number => sent.filter((input) => input[0] !== GOAL).length;
const set = (key: 'DYNAMIC_TOOLS_MODE' | 'DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS' | 'DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS' | 'DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS_LOCAL' | 'DYNAMIC_TOOLS_EMBED_BATCH_TIMEOUT_MS', value: unknown): void => {
    jest.replaceProperty(AGENT_TASK_LIMITS, key, value as never);
};

beforeEach(() => {
    jest.useFakeTimers();
    sent.length = 0; sentAt.length = 0; batchMs = 100; failAt = () => undefined; running = 0;
    resolveMock.mockReset().mockResolvedValue(TARGET);
    callJsonMock.mockReset().mockImplementation(serve);
    recordCostMock.mockReset();
    Object.values(mockLog).forEach((f) => f.mockReset());
    clearToolVectorCache();
    clearTextEmbedKeyRejections();
    set('DYNAMIC_TOOLS_MODE', 'embedding');
});
afterEach(() => { clearToolVectorCache(); jest.restoreAllMocks(); jest.useRealTimers(); });

describe('기한 안에 다 채우지 못하는 목록', () => {
    const catalog = [...tools('srv', 1205), CALENDAR]; // 19묶음
    const ALL = 19 * (2500 + GAP);
    beforeEach(() => { batchMs = 2500; }); // 운영에서 잰 묶음 시간

    it('이 작업은 기한까지만 기다려 낱말로 고르고, 남은 묶음은 뒤에서 끝까지 채워 다음 작업이 목표만 임베딩한다', async () => {
        expect(await pick(catalog)).toEqual({ names: [], ms: DEADLINE }); // 일부 도구만 견주어 고르지 않는다
        expect(logs('info')).toEqual([expect.stringContaining('도구 1206개 가운데 64개 임베딩됨 — 이번에는 낱말로 고르고 나머지는 뒤에서 이어 채운다')]);

        await pass(ALL);
        expect(fillCalls()).toBe(19);
        expect(repeats()).toEqual([]);
        expect(logs('info')[1]).toContain('도구 1206개의 임베딩을 뒤에서 마쳤다');
        expect(logs('warn')).toEqual([]);

        expect((await pick(catalog)).names).toEqual(['cal::create_event']);
        expect(sent).toHaveLength(20);
        expect(sent[19]).toEqual([GOAL]);
    });

    it('기다리는 작업이 없으면 호출 사이를 띄운다 — 같은 모델·키를 쓰는 다른 기능이 한도에 걸리지 않게', async () => {
        await pick(catalog);
        await pass(ALL);
        expect(sentAt[1] - sentAt[0]).toBe(2500); // 작업이 기다리는 동안은 잇달아
        expect(sentAt.slice(2).map((at, i) => at - sentAt[i + 1])).toEqual(Array(17).fill(2500 + GAP));
    });

    it('뒤에서 나간 호출도 하나씩 원장에 적는다 — 채우기를 시작한 사용자의 몫이다', async () => {
        await pick(catalog);
        expect(recordCostMock).toHaveBeenCalledTimes(1); // 끝난 것은 바로 적혀 있다(그 뒤 프로세스가 내려가도 남는다)
        await pass(ALL);
        expect(recordCostMock).toHaveBeenCalledTimes(19);
        for (const [row] of recordCostMock.mock.calls) {
            expect(row).toMatchObject({ userId: 'u1', kind: 'search.embed', unit: 'call', quantity: 1, rateKey: 'openai/emb', costOwner: 'byok', ctx: { feature: 'agent_task_tool_select' } });
        }
    });

    it('겹쳐 도는 작업들이 같은 묶음을 저마다 임베딩하지 않는다', async () => {
        const together = Promise.all(Array.from({ length: 7 }, () => start(catalog)));
        await pass(DEADLINE);
        expect(await together).toEqual(Array(7).fill([]));
        await pass(ALL);
        expect(fillCalls()).toBe(19);
        expect(repeats()).toEqual([]);
    });

    it('채우는 도중에 온 작업은 기한 안에 끝날 수 없으면 기다리지 않는다', async () => {
        void start(catalog);
        await pass(500); // 첫 묶음이 아직 답하지 않아 잰 시간이 없을 때도
        expect(await pick(catalog)).toEqual({ names: [], ms: 0 });
        await pass(10_000);
        expect(await pick(catalog)).toEqual({ names: [], ms: 0 });
    });

    it('차례를 기다리는 채우기면 시작한 작업도 기다리지 않는다', async () => {
        void start(catalog, 'u1'); void start(tools('b', 1000), 'u2');
        await pass(100);
        expect(running).toBe(AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_FILL_CONCURRENCY);
        expect(await pick(tools('c', 5), 'u3')).toEqual({ names: [], ms: 0 });
        expect(running).toBe(2);
        await pass(ALL * 2);
        expect(new Set(toolTexts()).size).toBe(1206 + 1000 + 5); // 차례가 오면 채운다
        expect(repeats()).toEqual([]);
    });

    it('서버가 종료를 시작하면 채우기를 끊고 새로 시작하지 않는다', async () => {
        await pick(catalog);
        stopToolVectorFills();
        await pass(0);
        expect(running).toBe(0);
        const before = sent.length;
        await pass(ALL);
        await pick(catalog);
        expect(sent).toHaveLength(before);
        expect(logs('warn')).toEqual([]);
    });
});

describe('임베딩 선별을 켜지 않은 서버(기본 설정) — 딥 리서치가 이 선별을 부른다', () => {
    const catalog = [...tools('srv', 255), CALENDAR]; // 4묶음
    beforeEach(() => { set('DYNAMIC_TOOLS_MODE', 'keyword'); batchMs = 2000; });

    it('기한이 지나면 채우기도 끊는다 — 뒤에서 나가는 호출이 없다', async () => {
        expect(await pick(catalog)).toEqual({ names: [], ms: DEADLINE });
        expect(fillCalls()).toBe(2); // 끝난 묶음 1 + 끊긴 묶음 1 — 전과 같다
        expect(running).toBe(0);
        await pass(60_000);
        expect(fillCalls()).toBe(2);
        expect(logs('info')).toEqual([expect.stringContaining('도구 256개 가운데 64개 임베딩됨 — 이번에는 낱말로 고르고 나머지는 다음 실행이 이어 채운다')]);
        expect(logs('warn')).toEqual([]);
    });

    it('끝난 묶음은 남아 실행을 거듭하면 다 찬다 — 전과 같다', async () => {
        const runs = [await pick(catalog), await pick(catalog), await pick(catalog), await pick(catalog)];
        expect(runs.map((r) => r.names)).toEqual([[], [], [], ['cal::create_event']]);
    });

    it('함께 기다리는 실행이 남아 있으면 끊지 않고, 그 실행이 필요한 만큼만 채운다', async () => {
        const wide = [...tools('a', 100), CALENDAR, ...tools('z', 100)];
        const first = start(wide); // 4묶음 — 기한 안에 못 끝낸다
        await pass(2500);
        const second = start(wide.slice(64, 128)); // 도는 묶음에 든 것만 필요하다
        await pass(2000);
        expect(await first).toEqual([]);
        expect(await second).toEqual(['cal::create_event']);
        await pass(60_000);
        expect(fillCalls()).toBe(2);
    });
});

it('채우는 동안 다른 목록으로 온 작업은 모자란 것만 보탠다', async () => {
    const first = start(tools('a', 10));
    const second = start([...tools('a', 10), CALENDAR]);
    await pass(500);
    expect([await first, await second]).toEqual([[], ['cal::create_event']]);
    expect(repeats()).toEqual([]);
});

it('기한 안에 끝나는 목록은 전처럼 이 작업에서 바로 쓴다', async () => {
    expect(await pick([...tools('a', 100), CALENDAR])).toEqual({ names: ['cal::create_event'], ms: 300 });
    expect(sent).toHaveLength(3); // 두 묶음 + 목표, 사이를 띄우지 않는다
    expect(logs('info')).toEqual([]);
});

it('이름이 같고 설명이 다른 도구도 저마다의 벡터로 견주고, 한 번씩만 임베딩한다', async () => {
    const catalog = [tool('x::run', 'create_event 를 돌린다'), tool('x::run', '다른 일을 한다')];
    const picked = async (user: string): Promise<unknown> => {
        const p = selectRelevantToolsEmbedding(GOAL, catalog as never, { budget: 5, costUserId: user });
        await pass(500);
        return p;
    };
    expect(await picked('u1')).toEqual([catalog[0]]);
    expect(await picked('u2')).toEqual([catalog[0]]); // 글이 같으면 다른 사용자도 나눠 쓴다
    expect(sent.slice(1)).toEqual([[GOAL], [GOAL]]);
});

describe('채우다 실패하면', () => {
    const catalog = [...tools('srv', 199), CALENDAR]; // 4묶음

    it('멈추고, 다음 작업이 남은 묶음부터 이어 간다', async () => {
        failAt = (_input, nth) => (nth === 2 ? new HttpCallError('HTTP 500', 500) : undefined);
        expect((await pick(catalog)).names).toEqual([]);
        expect(logs('warn')).toEqual([expect.stringContaining('임베딩 선별 실패 — 키워드 폴백: HTTP 500')]);
        await pass(60_000);
        expect(sent).toHaveLength(2); // 스스로 다시 부르지 않는다
        expect((await pick(catalog)).names).toEqual(['cal::create_event']);
        expect(new Set(toolTexts()).size).toBe(200);
        expect(fillCalls()).toBe(5); // 1 + 실패 1 + 남은 3
    });

    it('기다리는 작업이 없으면 어디서 멈췄는지 직접 적고, 막힌 모델은 다음 작업도 부르지 않는다', async () => {
        batchMs = 2000;
        failAt = (_input, nth) => (nth === 3 ? new HttpCallError('HTTP 403', 403) : undefined);
        await pick(catalog);
        expect(logs('warn')).toEqual([]);
        await pass(10_000);
        expect(logs('warn')).toEqual([expect.stringContaining('뒤에서 채우다 멈췄다(128개 끝남, 72개 남음): HTTP 403')]);
        expect((await pick(catalog)).names).toEqual([]);
        expect(callJsonMock).toHaveBeenCalledTimes(3);
        expect(logs('warn')).toHaveLength(1);
    });

    it('자기 도구가 이미 다 찼으면 함께 타던 채우기의 뒤 묶음이 실패해도 임베딩으로 고른다', async () => {
        const mine = [CALENDAR, ...tools('a', 10)];
        failAt = (input) => (input.some((text) => text.startsWith('z::')) && !input.some((text) => text.startsWith('a::')) ? new HttpCallError('HTTP 500', 500) : undefined);
        const small = start(mine);
        const large = start([...mine, ...tools('z', 100)]);
        await pass(1000);
        expect(await small).toEqual(['cal::create_event']);
        expect(await large).toEqual([]);
    });
});

describe('하루 호출 예산', () => {
    it('다 채울 만큼 남지 않은 목록은 부르지 않고 한 번만 경고한다', async () => {
        set('DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS', 3);
        for (let i = 0; i < 3; i++) expect((await pick([...tools('a', 199), CALENDAR])).names).toEqual([]); // 4묶음
        expect(sent).toEqual([]);
        expect(logs('warn')).toEqual([expect.stringContaining('도구 200개를 마저 임베딩하려면 4번 불러야 하는데 하루 한도 3번 가운데 0번을 썼다')]);
        expect((await pick([...tools('a', 191), CALENDAR])).names).toEqual(['cal::create_event']); // 3묶음 — 꼭 맞으면 채운다
    });

    it('서로 밀어내는 두 사용자가 작업마다 다시 채우지 않는다 — 하루가 지나면 다시 채운다', async () => {
        set('DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS', 100);
        set('DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS', 4);
        const [a, b] = [tools('a', 80), tools('b', 80)]; // 2묶음씩 — 함께 담기지 않는다
        for (let i = 0; i < 6; i++) { await pick(a, 'u1'); await pick(b, 'u2'); }
        const calls = fillCalls();
        expect(calls).toBeLessThanOrEqual(8); // 되풀이하면 24
        expect(logs('warn').length).toBeLessThanOrEqual(2);
        for (let i = 0; i < 3; i++) { await pick(a, 'u1'); await pick(b, 'u2'); }
        expect(fillCalls()).toBe(calls);
        await pass(24 * 60 * 60 * 1000);
        await pick(a, 'u1'); await pick(b, 'u2');
        expect(fillCalls()).toBeGreaterThan(calls);
    });

    it('설명을 매번 바꾸는 서버가 있어도 한도에서 멈춘다', async () => {
        set('DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS', 5);
        for (let i = 0; i < 10; i++) await pick([tool('x::now', `지금은 ${i}시다`)]);
        expect(fillCalls()).toBe(5);
    });

    it('실패한 호출도 센다', async () => {
        set('DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS', 3);
        failAt = () => new HttpCallError('HTTP 500', 500);
        for (let i = 0; i < 6; i++) await pick([CALENDAR]);
        expect(sent).toHaveLength(3);
    });

    it.each([
        ['한도로 돌려보낸 호출(429)', new HttpCallError('HTTP 429', 429)],
        ['연결하지 못한 호출', new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) })],
    ])('%s은 세지 않는다 — 게이트웨이가 죽은 동안 한도가 닳지 않는다', async (_name, error) => {
        resolveMock.mockResolvedValue(LOCAL);
        set('DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS_LOCAL', 3);
        failAt = () => error;
        for (let i = 0; i < 6; i++) await pick([CALENDAR]);
        failAt = () => undefined;
        expect((await pick([...tools('a', 100), CALENDAR])).names).toEqual(['cal::create_event']); // 3묶음 — 한도가 그대로 남아 있어야 된다
    });

    it('서버가 가진 모델은 따로 둔 큰 한도까지 채운다 — 막히면 쉬는 것은 같다', async () => {
        resolveMock.mockResolvedValue(LOCAL);
        set('DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS_LOCAL', 9);
        set('DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS', 1);
        expect((await pick([...tools('a', 199), CALENDAR])).names).toEqual(['cal::create_event']); // 4묶음
        for (let i = 0; i < 3; i++) await pick([tool('x::now', `지금은 ${i}시다`)]);
        expect(fillCalls()).toBe(7);
        expect(logs('warn')).toEqual([]);

        failAt = () => new HttpCallError('HTTP 404', 404);
        await pick(tools('b', 10));
        const calls = sent.length;
        await pick(tools('c', 10));
        expect(sent.length).toBe(calls);
    });

    it('서버가 가진 모델도 한도를 넘으면 부르지 않고, 어느 설정인지 적는다', async () => {
        resolveMock.mockResolvedValue(LOCAL);
        set('DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS_LOCAL', 3);
        for (let i = 0; i < 2; i++) expect((await pick([...tools('a', 199), CALENDAR])).names).toEqual([]); // 4묶음
        expect(sent).toEqual([]);
        expect(logs('warn')).toEqual([expect.stringContaining('AGENT_TASK_DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS_LOCAL')]);
    });

    it('한 사용자는 모델을 바꿔 가며 채워도 자리를 하나만 쓴다 — 다른 사용자가 기다리지 않는다', async () => {
        batchMs = 5000;
        await pick(tools('a', 10), 'u1');
        resolveMock.mockResolvedValue({ ...TARGET, fullId: 'openai:emb2', model: 'openai/emb2' });
        await pick(tools('b', 10), 'u1'); // 앞의 채우기가 끝나기를 기다린다
        expect(running).toBe(1);
        void start(tools('c', 10), 'u2');
        await pass(0);
        expect(running).toBe(2);
        expect(toolTexts().some((text) => text.startsWith('b::'))).toBe(false);
        await pass(15_000);
        expect(toolTexts().filter((text) => text.startsWith('b::'))).toHaveLength(10);
    });

    it('막힌 모델이라 부르지 않은 것은 세지 않는다', async () => {
        set('DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS', 2);
        failAt = (_input, nth) => (nth === 1 ? new HttpCallError('HTTP 403', 403) : undefined);
        for (let i = 0; i < 4; i++) await pick([CALENDAR]);
        expect(sent).toHaveLength(1);
        await pass(10 * 60_000); // 막힘이 풀린다
        expect((await pick([CALENDAR])).names).toEqual(['cal::create_event']);
    });
});

describe('공급자가 답했는데 쓰지 못한 호출도 원장에 적는다 — 청구됐을 수 있다', () => {
    it.each([
        ['벡터가 모자란다', async () => ({ data: [], usage: { prompt_tokens: 9 } }), { promptTokens: 9 }],
        ['본문이 JSON 이 아니다', async () => { throw new HttpCallError('JSON 파싱 실패', 200, 'type'); }, undefined],
    ])('%s', async (_label, answer, meta) => {
        callJsonMock.mockImplementation(answer);
        expect((await pick([CALENDAR])).names).toEqual([]);
        expect(recordCostMock).toHaveBeenCalledTimes(1);
        expect(recordCostMock.mock.calls[0][0]).toMatchObject({ userId: 'u1', quantity: 1 });
        expect(recordCostMock.mock.calls[0][0].meta).toEqual(meta);
    });

    it('공급자가 거절한 호출은 적지 않는다', async () => {
        failAt = () => new HttpCallError('HTTP 500', 500);
        await pick([CALENDAR]);
        expect(recordCostMock).not.toHaveBeenCalled();
    });
});

describe('캐시의 도구 수 상한', () => {
    it('넘으면 오래 안 쓴 도구부터 버린다', async () => {
        set('DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS', 4);
        const [a, b] = [tools('a', 2), tools('b', 2)];
        await pick(a); await pick(b); await pick(a); // b 가 가장 오래 안 쓴 것이 된다
        await pick(tools('c', 2));
        sent.length = 0;
        await pick(a);
        expect(sent).toEqual([[GOAL]]);
        await pick(b);
        expect(sent).toHaveLength(3); // 다시 채움 + 목표
    });

    it('후보가 상한보다 많으면 부르지 않고 낱말로 고른다 — 채울수록 앞의 것이 밀려나 끝나지 않는다', async () => {
        set('DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS', 4);
        await pick(tools('a', 5));
        await pick(tools('a', 5));
        expect(sent).toEqual([]);
        expect(logs('warn')).toEqual([expect.stringContaining('도구 후보 5개가 벡터 캐시 상한 4개보다 많아')]);
    });

    it('후보가 상한보다 많으면 모델 해석을 기다리지 않는다 — 목록은 해석이 끝난 뒤 남는다', async () => {
        set('DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS', 4);
        let resolved!: (t: unknown) => void;
        resolveMock.mockReturnValueOnce(new Promise((r) => { resolved = r; }));
        expect((await pick(tools('a', 5))).ms).toBe(0);
        const te = await resolveTextEmbed('u1');
        expect(toolListStatus(te)).toBeUndefined();
        resolved(TARGET);
        await pass(0);
        expect(toolListStatus(te)).toMatchObject({ done: 0, total: 5, shortage: 'too_large' });

        resolveMock.mockRejectedValueOnce(new Error('키를 풀지 못함'));
        expect((await pick(tools('a', 5))).ms).toBe(0); // 해석이 실패해도 작업은 그대로다
    });

    it('채우는 사이 다른 사용자의 도구가 밀어냈으면 남은 것만으로 고르지 않는다', async () => {
        set('DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS', 70);
        const mine = start([CALENDAR, ...tools('a', 66)], 'u1'); // 두 묶음 — 둘째가 들어올 때 맨 앞의 CALENDAR 가 밀려난다
        const other = start(tools('b', 5), 'u2');
        await pass(1000);
        expect(await mine).toEqual([]);
        await other;
        expect(logs('debug')).toEqual([expect.stringContaining('도구 벡터가 캐시에서 밀려났습니다')]);
    });
});
