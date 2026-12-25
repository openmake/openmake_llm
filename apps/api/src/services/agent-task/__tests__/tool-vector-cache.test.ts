/**
 * 큰 도구 목록의 임베딩은 작업의 기한과 따로, 뒤에서 이어 채운다.
 * 운영(v1.220.2)에서 도구 1,206개인 계정은 기한을 10초로 늘려도 작업 7건이 모두 기한 초과였다 — 채우기가 작업의 기한 안에서만 돌고,
 * 겹쳐 도는 작업들이 같은 앞 묶음을 저마다 임베딩했기 때문이다.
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
import { clearToolVectorCache } from '../tool-vector-cache';
import { HttpCallError } from '../../orchestrator/http-call';
import { clearTextEmbedKeyRejections } from '../../orchestrator/text-embed';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';

const TARGET = {
    capability: 'text.embed', fullId: 'openai:emb', providerId: 'openai', model: 'openai/emb', baseUrl: 'http://gw.test',
    endpoint: '/v1/embeddings', headers: {}, params: {}, source: 'user', costOwner: 'user', transport: 'gateway',
};
const tool = (name: string, description = name) => ({ type: 'function', function: { name, description, parameters: {} } });
const tools = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => tool(`${prefix}::t${i}`));
/** 목표와 뜻이 맞는 도구 하나 — 낱말은 겹치지 않아 키워드로는 고르지 못한다. 목록의 맨 뒤라 마지막 묶음에 든다 */
const CALENDAR = tool('cal::create_event');
const GOAL = '회의 약속 잡아줘';

/** 잡아 둔 호출 — hold 가 참인 호출은 releaseAll 을 부를 때까지 답하지 않는다 */
let held: Array<() => void> = [];
let hold: (nth: number) => boolean = () => false;
let running = 0; let peak = 0;
const sent: string[][] = [];
async function serve(_t: unknown, o: { body: { input: string[] } }): Promise<unknown> {
    const { input } = o.body;
    sent.push(input);
    peak = Math.max(peak, ++running);
    if (hold(sent.length)) await new Promise<void>((r) => { held.push(r); });
    else await new Promise((r) => setImmediate(r));
    running--;
    return { data: input.map((text, index) => ({ index, embedding: text === GOAL || text.includes('create_event') ? [2, 0] : [0, 3] })) };
}
const releaseAll = (): void => { hold = () => false; held.splice(0).forEach((f) => f()); };
const flush = async (): Promise<void> => { for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)); };
const pick = async (catalog: unknown[], costUserId = 'u1'): Promise<string[]> =>
    (await selectRelevantToolsEmbedding(GOAL, catalog as never, { budget: 5, costUserId })).map((t) => t.function.name);
const logs = (level: 'info' | 'warn' | 'debug'): string[] => mockLog[level].mock.calls.map(([m]) => String(m)).filter((m) => m.includes('[ToolEmbed]'));
/** 도구 글이 몇 번씩 나갔는지 — 한 번보다 많으면 비용을 두 번 낸 것이다 */
const repeats = (): string[] => {
    const all = sent.flat().filter((text) => text !== GOAL);
    return all.filter((text, i) => all.indexOf(text) !== i);
};

beforeEach(() => {
    sent.length = 0; held = []; hold = () => false; running = 0; peak = 0;
    resolveMock.mockReset().mockResolvedValue(TARGET);
    callJsonMock.mockReset().mockImplementation(serve);
    recordCostMock.mockReset();
    Object.values(mockLog).forEach((f) => f.mockReset());
    clearToolVectorCache();
    clearTextEmbedKeyRejections();
    jest.replaceProperty(AGENT_TASK_LIMITS, 'DYNAMIC_TOOLS_EMBED_TIMEOUT_MS', 60);
});
afterEach(async () => { releaseAll(); await flush(); jest.restoreAllMocks(); });

describe('기한 안에 다 채우지 못하는 목록', () => {
    const catalog = [...tools('srv', 1205), CALENDAR]; // 19묶음

    it('이 작업은 낱말로 고르고, 남은 묶음은 뒤에서 끝까지 채워 다음 작업이 목표만 임베딩한다', async () => {
        hold = (nth) => nth > 3; // 세 묶음 뒤로는 기한이 지나도록 답이 없다
        expect(await pick(catalog)).toEqual([]); // 일부 도구만 견주어 고르지 않는다
        expect(logs('info')).toEqual([expect.stringContaining('도구 1206개 가운데 192개 임베딩됨(기한 60ms) — 이 작업은 낱말로 고르고')]);
        expect(logs('warn')).toEqual([]);

        releaseAll();
        await flush();
        expect(sent).toHaveLength(19);
        expect(repeats()).toEqual([]);
        expect(logs('info')[1]).toContain('도구 1206개의 임베딩을 뒤에서 마쳤다');

        expect(await pick(catalog)).toEqual(['cal::create_event']);
        expect(sent).toHaveLength(20);
        expect(sent[19]).toEqual([GOAL]);
    });

    it('뒤에서 나간 호출도 하나씩 원장에 적는다 — 채우기를 시작한 사용자의 몫이다', async () => {
        hold = (nth) => nth > 3;
        await pick(catalog);
        expect(recordCostMock).toHaveBeenCalledTimes(3); // 끝난 것은 바로 적혀 있다(그 뒤 프로세스가 내려가도 남는다)
        releaseAll();
        await flush();
        expect(recordCostMock).toHaveBeenCalledTimes(19);
        for (const [row] of recordCostMock.mock.calls) {
            expect(row).toMatchObject({ userId: 'u1', kind: 'search.embed', unit: 'call', quantity: 1, rateKey: 'openai/emb', costOwner: 'byok', ctx: { feature: 'agent_task_tool_select' } });
        }
    });

    it('겹쳐 도는 작업들이 같은 묶음을 저마다 임베딩하지 않는다', async () => {
        hold = (nth) => nth > 3;
        expect(await Promise.all(Array.from({ length: 7 }, () => pick(catalog)))).toEqual(Array(7).fill([]));
        expect(await pick(catalog)).toEqual([]); // 채우는 도중에 온 작업
        expect(sent).toHaveLength(4);
        releaseAll();
        await flush();
        expect(repeats()).toEqual([]);
        expect(await pick(catalog)).toEqual(['cal::create_event']);
    });
});

it('채우는 동안 다른 목록으로 온 작업은 모자란 것만 보탠다', async () => {
    hold = () => true;
    const first = pick(tools('a', 10));
    const second = pick([...tools('a', 10), CALENDAR]);
    await flush();
    releaseAll();
    expect(await first).toEqual([]);
    expect(await second).toEqual(['cal::create_event']);
    expect(repeats()).toEqual([]);
});

it('기한 안에 끝나는 목록은 전처럼 이 작업에서 바로 쓴다', async () => {
    expect(await pick([...tools('a', 100), CALENDAR])).toEqual(['cal::create_event']);
    expect(sent).toHaveLength(3); // 두 묶음 + 목표
    expect(logs('info')).toEqual([]);
});

it('이름이 같고 설명이 다른 도구도 저마다의 벡터로 견주고, 한 번씩만 임베딩한다', async () => {
    const catalog = [tool('x::run', 'create_event 를 돌린다'), tool('x::run', '다른 일을 한다')];
    const picked = async (user: string): Promise<unknown> => selectRelevantToolsEmbedding(GOAL, catalog as never, { budget: 5, costUserId: user });
    expect(await picked('u1')).toEqual([catalog[0]]);
    expect(await picked('u2')).toEqual([catalog[0]]); // 글이 같으면 다른 사용자도 나눠 쓴다
    expect(sent.slice(1)).toEqual([[GOAL], [GOAL]]);
});

describe('채우다 실패하면', () => {
    const catalog = [...tools('srv', 199), CALENDAR]; // 4묶음

    it('멈추고, 다음 작업이 남은 묶음부터 이어 간다', async () => {
        callJsonMock.mockImplementation(async (t: unknown, o: { body: { input: string[] } }) => {
            if (sent.length === 2) { callJsonMock.mockImplementation(serve); throw new HttpCallError('HTTP 500', 500); }
            return serve(t, o);
        });
        expect(await pick(catalog)).toEqual([]);
        expect(logs('warn')).toEqual([expect.stringContaining('임베딩 선별 실패 — 키워드 폴백: HTTP 500')]);
        await flush();
        expect(sent).toHaveLength(2); // 스스로 다시 부르지 않는다
        expect(await pick(catalog)).toEqual(['cal::create_event']);
        expect(sent).toHaveLength(5);
        expect(repeats()).toEqual([]);
    });

    it('기다리는 작업이 없으면 어디서 멈췄는지 직접 적고, 막힌 모델은 다음 작업도 부르지 않는다', async () => {
        let block!: () => void;
        callJsonMock.mockImplementation(async (t: unknown, o: { body: { input: string[] } }) => {
            if (sent.length < 2) return serve(t, o);
            await new Promise<void>((r) => { block = r; });
            throw new HttpCallError('HTTP 403', 403);
        });
        await pick(catalog);
        expect(logs('warn')).toEqual([]);
        block();
        await flush();
        expect(logs('warn')).toEqual([expect.stringContaining('뒤에서 채우다 멈췄다(128개 끝남, 72개 남음): HTTP 403')]);
        expect(callJsonMock).toHaveBeenCalledTimes(3);
        expect(await pick(catalog)).toEqual([]);
        expect(callJsonMock).toHaveBeenCalledTimes(3);
        expect(logs('warn')).toHaveLength(1);
    });
});

it('채우는 일은 사용자가 여럿이어도 정한 수만큼만 함께 돈다', async () => {
    hold = () => true;
    const waits = ['u1', 'u2', 'u3', 'u4'].map((u) => pick(tools(u, 5), u));
    await flush();
    expect(running).toBe(AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_FILL_CONCURRENCY);
    releaseAll();
    await Promise.all(waits);
    await flush();
    expect(new Set(sent.flat().filter((text) => text !== GOAL)).size).toBe(20);
});

describe('캐시의 도구 수 상한', () => {
    beforeEach(() => { jest.replaceProperty(AGENT_TASK_LIMITS, 'DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS', 4); });

    it('넘으면 오래 안 쓴 도구부터 버린다', async () => {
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
        await pick(tools('a', 5));
        await pick(tools('a', 5));
        expect(sent).toEqual([]);
        expect(resolveMock).not.toHaveBeenCalled();
        expect(logs('warn')).toEqual([expect.stringContaining('도구 후보 5개가 벡터 캐시 상한 4개보다 많아')]);
    });

    it('채우는 사이 다른 사용자의 도구가 밀어냈으면 남은 것만으로 고르지 않는다', async () => {
        hold = () => true;
        const mine = pick([CALENDAR, ...tools('a', 2)], 'u1');
        const other = pick(tools('b', 3), 'u2');
        await flush();
        releaseAll(); // 둘이 잇달아 끝나 앞의 것이 밀려난다
        expect(await mine).toEqual([]);
        await other;
        expect(logs('debug')).toEqual([expect.stringContaining('도구 벡터가 캐시에서 밀려났습니다')]);
    });
});
