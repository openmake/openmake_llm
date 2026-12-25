/**
 * 도구 선별(임베딩 모드)은 text.embed capability 배정으로 임베딩한다 — env 기본값(bge-m3)을 부르지 않는다.
 * 경계 두 곳(capability-resolver·http-call)만 가로챈다.
 */
const sdkModels: string[] = [];
jest.mock('openai', () => ({
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
        embeddings: { create: async ({ model, input }: { model: string; input: string[] }) => {
            sdkModels.push(model);
            return { data: input.map(() => ({ embedding: [1, 0] })) };
        } },
    })),
}));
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

import { selectRelevantToolsEmbedding, clearToolVectorCache } from '../tool-selector-embedding';
import { selectRelevantTools } from '../tool-selector';
import { CapabilityUnavailableError } from '../../orchestrator/capability-resolver';
import { HttpCallError, QueueTimeoutError } from '../../orchestrator/http-call';
import { clearTextEmbedKeyRejections } from '../../orchestrator/text-embed';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import { CAPABILITY_LIMITS } from '../../../config/capabilities';

const TARGET = {
    capability: 'text.embed', fullId: 'local-llm:assigned-embed', providerId: 'local-llm', model: 'assigned-embed',
    baseUrl: 'http://gw.test', endpoint: '/v1/embeddings', headers: {}, params: {}, source: 'global', costOwner: 'local', transport: 'gateway',
};
const tool = (name: string) => ({ type: 'function', function: { name, description: `${name} 설명`, parameters: {} } });

/** 모든 입력에 같은 방향 벡터(dim 차원)를 돌려준다 */
function okEmbed(dim = 2) {
    return async (_t: unknown, o: { body: { input: string[] } }) => ({
        data: o.body.input.map((_, index) => ({ index, embedding: [1, ...new Array(dim - 1).fill(0)] })),
    });
}

beforeEach(() => {
    sdkModels.length = 0;
    resolveMock.mockReset();
    callJsonMock.mockReset();
    recordCostMock.mockReset();
    clearToolVectorCache();
    clearTextEmbedKeyRejections();
    Object.values(mockLog).forEach((f) => f.mockReset());
});
const warns = (): string[] => mockLog.warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes('[ToolEmbed]'));

it('배정된 text.embed 모델로 임베딩한다 — env 기본값 bge-m3 를 부르지 않는다', async () => {
    resolveMock.mockResolvedValue(TARGET);
    callJsonMock.mockImplementation(okEmbed());

    const picked = await selectRelevantToolsEmbedding('일정 잡아줘', [tool('calendar_create')] as never, { budget: 1, costUserId: 'u1' });

    expect(sdkModels).toEqual([]);
    expect(resolveMock).toHaveBeenCalledWith('text.embed', 'u1');
    expect(callJsonMock.mock.calls.every(([t, o]) => t === TARGET && o.body.model === 'assigned-embed')).toBe(true);
    expect(picked.map((t) => t.function.name)).toEqual(['calendar_create']);
});

it('미배정이면 callJson 없이 키워드 폴백과 같은 결과', async () => {
    resolveMock.mockRejectedValue(new CapabilityUnavailableError('미배정', 'CAPABILITY_UNASSIGNED'));
    const catalog = [tool('calendar_create'), tool('web_search')] as never;
    const opts = { budget: 2, costUserId: 'u1' };
    const picked = await selectRelevantToolsEmbedding('calendar 일정', catalog, opts);
    expect(callJsonMock).not.toHaveBeenCalled();
    expect(picked).toEqual(selectRelevantTools('calendar 일정', catalog, opts));
});

it('costUserId 없으면 행위자 없이 해석한다', async () => {
    resolveMock.mockResolvedValue(TARGET);
    callJsonMock.mockImplementation(okEmbed());
    await selectRelevantToolsEmbedding('g', [tool('a')] as never, { budget: 1 });
    expect(resolveMock).toHaveBeenCalledWith('text.embed', undefined);
    expect(recordCostMock).not.toHaveBeenCalled();
});

it('모델별 캐시 분리 — 차원이 다른 모델이 섞여도 결과가 비지 않는다', async () => {
    const X = { ...TARGET, fullId: 'local-llm:x', model: 'x' };
    const Y = { ...TARGET, fullId: 'local-llm:y', model: 'y', params: { dimensions: '3' } };
    resolveMock.mockImplementation(async (_c: string, u?: string) => (u === 'A' ? X : Y));
    callJsonMock.mockImplementation(async (t: { model: string }, o: { body: { input: string[] } }) =>
        okEmbed(t.model === 'x' ? 2 : 3)(t, o));
    const catalog = [tool('a'), tool('b')] as never;

    expect(await selectRelevantToolsEmbedding('g', catalog, { budget: 2, costUserId: 'A' })).toHaveLength(2);
    expect(await selectRelevantToolsEmbedding('g', catalog, { budget: 2, costUserId: 'B' })).toHaveLength(2);
    // 카탈로그 1회 + goal 1회 씩
    expect(callJsonMock).toHaveBeenCalledTimes(4);
    callJsonMock.mockClear();
    await selectRelevantToolsEmbedding('g', catalog, { budget: 2, costUserId: 'A' });
    expect(callJsonMock).toHaveBeenCalledTimes(1); // goal 만
    expect(callJsonMock.mock.calls[0][1].body.input).toEqual(['g']);
});

it('모델 키 상한을 넘으면 가장 오래된 키가 지워진다', async () => {
    const limit = AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_CACHE_MODELS;
    const targets = Array.from({ length: limit + 1 }, (_, i) => ({ ...TARGET, fullId: `local-llm:m${i}`, model: `m${i}` }));
    resolveMock.mockImplementation(async (_c: string, u?: string) => targets[Number(u)]);
    callJsonMock.mockImplementation(okEmbed());
    for (let i = 0; i <= limit; i++) await selectRelevantToolsEmbedding('g', [tool('a')] as never, { budget: 1, costUserId: String(i) });
    callJsonMock.mockClear();
    // 마지막 키는 남아 있다 — goal 만
    await selectRelevantToolsEmbedding('g', [tool('a')] as never, { budget: 1, costUserId: String(limit) });
    expect(callJsonMock).toHaveBeenCalledTimes(1);
    callJsonMock.mockClear();
    // 첫 키는 밀려났다 — 카탈로그 재임베딩 + goal
    await selectRelevantToolsEmbedding('g', [tool('a')] as never, { budget: 1, costUserId: '0' });
    expect(callJsonMock).toHaveBeenCalledTimes(2);
});

it('임베딩 호출 실패 → 키워드 폴백', async () => {
    resolveMock.mockResolvedValue(TARGET);
    callJsonMock.mockRejectedValue(new HttpCallError('HTTP 500', 500));
    const catalog = [tool('calendar_create')] as never;
    const opts = { budget: 1, costUserId: 'u1' };
    expect(await selectRelevantToolsEmbedding('calendar', catalog, opts)).toEqual(selectRelevantTools('calendar', catalog, opts));
});

it('기한 초과 → 진행 중 호출이 실제로 끊기고, 이미 성공한 호출만 원장에 1회 기록, 키워드 폴백', async () => {
    const restore = jest.replaceProperty(AGENT_TASK_LIMITS, 'DYNAMIC_TOOLS_EMBED_TIMEOUT_MS', 50);
    try {
        resolveMock.mockResolvedValue(TARGET);
        let aborted!: () => void;
        const abortedP = new Promise<void>((r) => { aborted = r; });
        const ok = okEmbed();
        // 첫 호출(카탈로그 배치)은 성공, 둘째 호출(goal)은 신호가 끊을 때까지 걸려 있다.
        callJsonMock
            .mockImplementationOnce(ok)
            .mockImplementationOnce((_t: unknown, o: { signal?: AbortSignal }) => new Promise((_, rej) => {
                o.signal?.addEventListener('abort', () => { aborted(); rej(new Error('aborted')); });
            }));
        const catalog = [tool('calendar_create')] as never;
        const opts = { budget: 1, costUserId: 'u1' };

        expect(await selectRelevantToolsEmbedding('calendar', catalog, opts)).toEqual(selectRelevantTools('calendar', catalog, opts));
        // 신호가 전달되지 않으면 둘째 호출은 끊기지 않는다 — 기다림 상한 안에 abort 가 와야 한다.
        const wasAborted = await Promise.race([abortedP.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 1000).unref())]);
        expect(wasAborted).toBe(true);
        await new Promise((r) => setImmediate(r));
        expect(callJsonMock).toHaveBeenCalledTimes(2);
        expect(recordCostMock).toHaveBeenCalledTimes(1);
        expect(recordCostMock.mock.calls[0][0]).toMatchObject({ userId: 'u1', kind: 'search.embed', quantity: 1 });
    } finally {
        restore.restore();
    }
});

it('원장: rateKey 는 해석된 model, 사용자 키 대상이면 byok, quantity 는 호출 수', async () => {
    resolveMock.mockResolvedValue({ ...TARGET, fullId: 'openai:emb', providerId: 'openai', model: 'openai/emb', costOwner: 'user', source: 'user' });
    callJsonMock.mockImplementation(okEmbed());
    await selectRelevantToolsEmbedding('g', [tool('a')] as never, { budget: 1, costUserId: 'u1' });
    expect(recordCostMock).toHaveBeenCalledTimes(1);
    expect(recordCostMock.mock.calls[0][0]).toMatchObject({ userId: 'u1', kind: 'search.embed', rateKey: 'openai/emb', costOwner: 'byok', quantity: 2 });
});

it('원장: 로컬 대상은 costOwner user 유지', async () => {
    resolveMock.mockResolvedValue(TARGET);
    callJsonMock.mockImplementation(okEmbed());
    await selectRelevantToolsEmbedding('g', [tool('a')] as never, { budget: 1, costUserId: 'u1' });
    expect(recordCostMock.mock.calls[0][0]).toMatchObject({ rateKey: 'assigned-embed', costOwner: 'user', quantity: 2 });
});

it('원장: 서버 공용 키 대상은 costOwner server — 사용자 몫(user)으로 적지 않는다', async () => {
    resolveMock.mockResolvedValue({ ...TARGET, fullId: 'openai:emb', providerId: 'openai', model: 'openai/emb', costOwner: 'server' });
    callJsonMock.mockImplementation(okEmbed());
    await selectRelevantToolsEmbedding('g', [tool('a')] as never, { budget: 1, costUserId: 'u1' });
    expect(recordCostMock.mock.calls[0][0]).toMatchObject({ kind: 'search.embed', costOwner: 'server', quantity: 2 });
});

it('원장: 센 호출 전부가 입력 토큰 수를 주면 합계를 meta.promptTokens 로, 하나라도 빠지면 싣지 않는다', async () => {
    resolveMock.mockResolvedValue({ ...TARGET, fullId: 'openai:emb', providerId: 'openai', model: 'openai/emb', costOwner: 'user', source: 'user' });
    const withUsage = (tokens: number | undefined) => async (t: unknown, o: { body: { input: string[] } }) =>
        ({ ...(await okEmbed()(t, o)), ...(tokens !== undefined ? { usage: { prompt_tokens: tokens } } : {}) });
    callJsonMock.mockImplementationOnce(withUsage(30)).mockImplementationOnce(withUsage(4));
    await selectRelevantToolsEmbedding('g', [tool('a')] as never, { budget: 1, costUserId: 'u1' });
    expect(recordCostMock.mock.calls[0][0]).toMatchObject({ costOwner: 'byok', quantity: 2, meta: { promptTokens: 34 } });

    recordCostMock.mockReset(); clearToolVectorCache();
    callJsonMock.mockImplementationOnce(withUsage(30)).mockImplementationOnce(withUsage(undefined));
    await selectRelevantToolsEmbedding('g', [tool('a')] as never, { budget: 1, costUserId: 'u1' });
    expect(recordCostMock.mock.calls[0][0]).toMatchObject({ quantity: 2 });
    expect(recordCostMock.mock.calls[0][0].meta).toBeUndefined();
});

describe('부분 성공 원장', () => {
    const catalog = Array.from({ length: 65 }, (_, i) => tool(`t${i}`)) as never;

    it('첫 배치 성공·둘째 배치 실패 → 폴백, quantity 1 로 한 번', async () => {
        resolveMock.mockResolvedValue(TARGET);
        let n = 0;
        callJsonMock.mockImplementation(async (t: unknown, o: { body: { input: string[] } }) => {
            if (n++ === 0) return okEmbed()(t, o);
            throw new HttpCallError('HTTP 500', 500);
        });
        const opts = { budget: 3, costUserId: 'u1' };
        expect(await selectRelevantToolsEmbedding('t1', catalog, opts)).toEqual(selectRelevantTools('t1', catalog, opts));
        expect(recordCostMock).toHaveBeenCalledTimes(1);
        expect(recordCostMock.mock.calls[0][0]).toMatchObject({ quantity: 1 });
    });

    it('첫 호출부터 실패 → 원장 없음', async () => {
        resolveMock.mockResolvedValue(TARGET);
        callJsonMock.mockRejectedValue(new HttpCallError('HTTP 500', 500));
        await selectRelevantToolsEmbedding('t1', catalog, { budget: 3, costUserId: 'u1' });
        expect(recordCostMock).not.toHaveBeenCalled();
    });

    it('배치는 다 성공, goal 실패 → quantity = 배치 수', async () => {
        resolveMock.mockResolvedValue(TARGET);
        callJsonMock.mockImplementation(async (t: unknown, o: { body: { input: string[] } }) => {
            if (o.body.input.length === 1 && o.body.input[0] === 't1') throw new HttpCallError('HTTP 500', 500);
            return okEmbed()(t, o);
        });
        await selectRelevantToolsEmbedding('t1', catalog, { budget: 3, costUserId: 'u1' });
        expect(recordCostMock).toHaveBeenCalledTimes(1);
        expect(recordCostMock.mock.calls[0][0]).toMatchObject({ quantity: 2 });
    });
});

it('사용자 키 거절 뒤 같은 사용자의 재선별은 공급자를 다시 부르지 않는다', async () => {
    resolveMock.mockResolvedValue({ ...TARGET, fullId: 'openai:emb', providerId: 'openai', model: 'openai/emb', costOwner: 'user', source: 'user' });
    callJsonMock.mockRejectedValue(new HttpCallError('거절', 401, 'http', true));
    const catalog = [tool('calendar_create')] as never;
    const opts = { budget: 1, costUserId: 'u1' };
    expect(await selectRelevantToolsEmbedding('calendar', catalog, opts)).toEqual(selectRelevantTools('calendar', catalog, opts));
    expect(callJsonMock).toHaveBeenCalledTimes(1);
    expect(await selectRelevantToolsEmbedding('calendar', catalog, opts)).toEqual(selectRelevantTools('calendar', catalog, opts));
    expect(callJsonMock).toHaveBeenCalledTimes(1);
});

describe('실패를 되풀이하지 않는다', () => {
    const catalog = [tool('calendar_create')] as never;
    const opts = { budget: 1, costUserId: 'u1' };
    const pick = () => selectRelevantToolsEmbedding('calendar', catalog, opts);
    const fallback = selectRelevantTools('calendar', catalog, opts);
    /** 신호가 끊을 때까지 걸려 있는 호출 — make 가 끊길 때의 오류를 만든다 */
    const hang = (make: (s: AbortSignal) => unknown) => (_t: unknown, o: { signal: AbortSignal }) => new Promise((_, rej) => {
        o.signal.addEventListener('abort', () => rej(make(o.signal)));
    });
    const settle = () => new Promise((r) => setTimeout(r, 5));
    let restore: { restore(): void };
    beforeEach(() => { restore = jest.replaceProperty(AGENT_TASK_LIMITS, 'DYNAMIC_TOOLS_EMBED_TIMEOUT_MS', 30); });
    afterEach(() => { restore.restore(); jest.restoreAllMocks(); });

    it('공급자가 403 으로 막으면 잠시 부르지 않고 바로 폴백하고, 경고는 첫 번만 — 시간이 지나면 다시 부른다', async () => {
        resolveMock.mockResolvedValue({ ...TARGET, fullId: 'hasa:emb', providerId: 'hasa', model: 'hasa/emb', costOwner: 'user', source: 'user' });
        callJsonMock.mockRejectedValue(new HttpCallError('HTTP 403 {"error":{"message":"litellm.PermissionDeniedError"}}', 403));
        expect(await pick()).toEqual(fallback);
        expect(await pick()).toEqual(fallback);
        expect(callJsonMock).toHaveBeenCalledTimes(1);
        expect(warns()).toHaveLength(1);
        expect(mockLog.debug.mock.calls.some(([m]) => String(m).includes('최근 HTTP 403 로 막혀'))).toBe(true);

        const later = Date.now() + CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS;
        jest.spyOn(Date, 'now').mockReturnValue(later);
        callJsonMock.mockImplementation(okEmbed());
        await pick();
        expect(callJsonMock).toHaveBeenCalledTimes(3); // 카탈로그 1 + 목표 1
    });

    it('요청을 보내고 기한 안에 하나도 끝나지 않으면 다음 작업은 기한을 쓰지 않고 바로 폴백한다', async () => {
        resolveMock.mockResolvedValue(TARGET);
        callJsonMock.mockImplementation(hang((s) => s.reason));
        expect(await pick()).toEqual(fallback);
        await settle();
        expect(await pick()).toEqual(fallback);
        expect(callJsonMock).toHaveBeenCalledTimes(1);
        expect(warns()).toHaveLength(1);
        expect(warns()[0]).toContain('기한 30ms 초과(도구 0/1개까지 임베딩)');
    });

    it('끝난 배치가 있으면 쉬지 않는다 — 다음 작업이 캐시에서 이어 간다', async () => {
        resolveMock.mockResolvedValue(TARGET);
        callJsonMock.mockImplementationOnce(okEmbed()).mockImplementationOnce(hang((s) => s.reason)).mockImplementation(okEmbed());
        expect(await pick()).toEqual(fallback);
        await settle();
        expect(warns()[0]).toContain('도구 1/1개까지 임베딩');
        await pick();
        expect(callJsonMock).toHaveBeenCalledTimes(3); // 카탈로그 1(캐시에 남음) + 끊긴 목표 1 + 목표 1
    });

    it('공급자 차례를 기다리다 기한이 지난 것은 기억하지 않고, 그 사실을 로그에 적는다', async () => {
        resolveMock.mockResolvedValue(TARGET);
        callJsonMock.mockImplementationOnce(hang(() => new QueueTimeoutError('The operation was aborted due to timeout'))).mockImplementation(okEmbed());
        expect(await pick()).toEqual(fallback);
        expect(warns()[0]).toContain('도구 0/1개까지 임베딩, 공급자 차례를 기다리는 중이었음');
        await settle();
        await pick();
        expect(callJsonMock).toHaveBeenCalledTimes(3);
    });

    it('모델 배정을 찾다가 기한이 지나면 임베딩을 부르지 않고, 다음 작업도 쉬지 않는다', async () => {
        let finish!: (t: unknown) => void;
        resolveMock.mockImplementationOnce(() => new Promise((r) => { finish = r; })).mockResolvedValue(TARGET);
        callJsonMock.mockImplementation(okEmbed());
        expect(await pick()).toEqual(fallback);
        expect(warns()[0]).toContain('모델 배정과 키를 찾는 중 — 임베딩은 부르지 않음');
        finish(TARGET);
        await settle();
        expect(callJsonMock).not.toHaveBeenCalled();
        await pick();
        expect(callJsonMock).toHaveBeenCalledTimes(2);
    });

    it('배정이 없으면 "실패"가 아니라 낱말로 고른다고 한 번만 알린다', async () => {
        resolveMock.mockRejectedValue(new CapabilityUnavailableError('미배정', 'CAPABILITY_UNASSIGNED'));
        await pick();
        await pick();
        expect(callJsonMock).not.toHaveBeenCalled();
        // info 는 프로세스당 한 번(앞 시험이 이미 썼을 수 있다), 나머지는 debug — 어느 쪽이든 "실패"라고 적지 않는다
        const all = [...mockLog.info.mock.calls, ...mockLog.debug.mock.calls].map(([m]) => String(m)).filter((m) => m.includes('[ToolEmbed]'));
        expect(all).toHaveLength(2);
        expect(all.every((m) => m.includes('임베딩 모델이 없어 작업 도구를 낱말로 고른다') && !m.includes('실패'))).toBe(true);
        expect(warns()).toEqual([]);
    });
});
