const resolveMock = jest.fn();
jest.mock('../capability-resolver', () => ({
    ...jest.requireActual('../capability-resolver'),
    resolveCapabilityTarget: (...a: unknown[]) => resolveMock(...a),
}));
const callJsonMock = jest.fn();
jest.mock('../http-call', () => ({
    ...jest.requireActual('../http-call'),
    callJson: (...a: unknown[]) => callJsonMock(...a),
}));

import { resolveTextEmbed, embedTexts, clearTextEmbedKeyRejections, EmbedSkippedError, type TextEmbedTarget } from '../text-embed';
import { HttpCallError } from '../http-call';
import { CAPABILITY_LIMITS } from '../../../config/capabilities';
import type { CapabilityTarget } from '../capability-resolver';

const LOCAL = {
    capability: 'text.embed', fullId: 'local-llm:emb', providerId: 'local-llm', model: 'emb',
    baseUrl: 'http://gw.test', endpoint: '/v1/embeddings', headers: {}, params: {}, source: 'global', costOwner: 'local', transport: 'gateway',
} as unknown as CapabilityTarget;
const USER = { ...LOCAL, fullId: 'openai:emb', providerId: 'openai', model: 'openai/emb', costOwner: 'user', source: 'user' } as CapabilityTarget;

const te = (target: CapabilityTarget, actorUserId?: string): TextEmbedTarget => ({ target, modelKey: target.fullId, actorUserId });
const OPTS = { timeoutMs: 1000 };
const rejection = () => new HttpCallError('거절', 401, 'http', true);

beforeEach(() => {
    resolveMock.mockReset();
    callJsonMock.mockReset();
    clearTextEmbedKeyRejections();
});

describe('embedTexts — 응답 정렬·검증', () => {
    it('data[].index 가 뒤섞여 와도 입력 순서대로 돌려준다', async () => {
        callJsonMock.mockResolvedValue({ data: [{ index: 2, embedding: [3] }, { index: 0, embedding: [1] }, { index: 1, embedding: [2] }] });
        expect(await embedTexts(te(LOCAL), ['a', 'b', 'c'], OPTS)).toEqual([[1], [2], [3]]);
    });

    it('개수 부족은 throw', async () => {
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        await expect(embedTexts(te(LOCAL), ['a', 'b'], OPTS)).rejects.toThrow('개수');
    });

    it('빈 벡터는 throw', async () => {
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [] }] });
        await expect(embedTexts(te(LOCAL), ['a'], OPTS)).rejects.toThrow('벡터');
    });

    it('기한·신호를 callJson 에 넘긴다', async () => {
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        const signal = new AbortController().signal;
        await embedTexts(te(LOCAL), ['a'], { timeoutMs: 1234, signal });
        expect(callJsonMock.mock.calls[0][1]).toMatchObject({ timeoutMs: 1234, signal });
    });
});

describe('embedTexts — 공급자가 답했음(onAnswered)', () => {
    it('usage.prompt_tokens 를 한 번 넘긴다', async () => {
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }], usage: { prompt_tokens: 17 } });
        const onAnswered = jest.fn();
        await embedTexts(te(USER, 'u1'), ['a'], { ...OPTS, onAnswered });
        expect(onAnswered.mock.calls).toEqual([[{ promptTokens: 17 }]]);
    });
    it.each([
        ['usage 없음', {}],
        ['숫자가 아님', { usage: { prompt_tokens: '17' } }],
        ['음수', { usage: { prompt_tokens: -1 } }],
    ])('%s 이면 토큰 수 없이 부른다 — 0 으로 간주하지 않는다', async (_label, extra) => {
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }], ...extra });
        const onAnswered = jest.fn();
        await embedTexts(te(USER, 'u1'), ['a'], { ...OPTS, onAnswered });
        expect(onAnswered.mock.calls).toEqual([[{}]]);
    });
    it('벡터 검증에 실패해도 부르고(청구됐을 수 있다) 답이 오지 않으면 부르지 않는다. 훅이 던져도 결과는 그대로', async () => {
        callJsonMock.mockResolvedValueOnce({ data: [{ index: 0, embedding: [] }], usage: { prompt_tokens: 3 } });
        const onAnswered = jest.fn();
        await expect(embedTexts(te(USER, 'u1'), ['a'], { ...OPTS, onAnswered })).rejects.toThrow('벡터');
        expect(onAnswered.mock.calls).toEqual([[{ promptTokens: 3 }]]);
        callJsonMock.mockRejectedValueOnce(new HttpCallError('HTTP 500', 500));
        await expect(embedTexts(te(USER, 'u1'), ['a'], { ...OPTS, onAnswered })).rejects.toThrow('HTTP 500');
        expect(onAnswered).toHaveBeenCalledTimes(1);
        callJsonMock.mockResolvedValueOnce({ data: [{ index: 0, embedding: [1] }], usage: { prompt_tokens: 3 } });
        expect(await embedTexts(te(USER, 'u1'), ['a'], { ...OPTS, onAnswered: () => { throw new Error('훅 실패'); } })).toEqual([[1]]);
    });
});

describe('embedTexts — dimensions', () => {
    it('params.dimensions 가 있으면 숫자로 싣는다', async () => {
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        await embedTexts(te({ ...LOCAL, params: { dimensions: '512' } }), ['a'], OPTS);
        expect(callJsonMock.mock.calls[0][1].body).toEqual({ model: 'emb', input: ['a'], dimensions: 512 });
    });

    it('없으면 싣지 않는다', async () => {
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        await embedTexts(te(LOCAL), ['a'], OPTS);
        expect(callJsonMock.mock.calls[0][1].body).toEqual({ model: 'emb', input: ['a'] });
    });
});

describe('embedTexts — 사용자 키 거절 메모', () => {
    afterEach(() => jest.restoreAllMocks());

    it('거절 뒤 TTL 안의 같은 사용자·공급자는 호출 없이 throw, 다른 사용자·공급자는 호출된다', async () => {
        callJsonMock.mockRejectedValueOnce(rejection());
        await expect(embedTexts(te(USER, 'u1'), ['a'], OPTS)).rejects.toMatchObject({ keyRejected: true });
        expect(callJsonMock).toHaveBeenCalledTimes(1);

        await expect(embedTexts(te(USER, 'u1'), ['a'], OPTS)).rejects.toMatchObject({ keyRejected: true });
        expect(callJsonMock).toHaveBeenCalledTimes(1);

        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        await embedTexts(te(USER, 'u2'), ['a'], OPTS);
        await embedTexts(te({ ...USER, providerId: 'other' }, 'u1'), ['a'], OPTS);
        expect(callJsonMock).toHaveBeenCalledTimes(3);
    });

    it('키를 교체하면(해석된 인증 헤더가 바뀌면) TTL 안이라도 메모가 풀리고, 같은 키는 계속 막힌다 (2026-11-18 r4)', async () => {
        const oldKey = { ...USER, headers: { Authorization: 'Bearer sk-old' } } as CapabilityTarget;
        const newKey = { ...USER, headers: { Authorization: 'Bearer sk-new' } } as CapabilityTarget;
        callJsonMock.mockRejectedValueOnce(rejection());
        await expect(embedTexts(te(oldKey, 'u1'), ['a'], OPTS)).rejects.toMatchObject({ keyRejected: true });
        await expect(embedTexts(te({ ...oldKey, headers: { Authorization: 'Bearer sk-old' } }, 'u1'), ['a'], OPTS)).rejects.toMatchObject({ keyRejected: true });
        expect(callJsonMock).toHaveBeenCalledTimes(1);

        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        await expect(embedTexts(te(newKey, 'u1'), ['a'], OPTS)).resolves.toEqual([[1]]);
        expect(callJsonMock).toHaveBeenCalledTimes(2);
    });

    it('TTL 뒤에는 다시 시도한다', async () => {
        const now = Date.now();
        const spy = jest.spyOn(Date, 'now').mockReturnValue(now);
        callJsonMock.mockRejectedValueOnce(rejection());
        await expect(embedTexts(te(USER, 'u1'), ['a'], OPTS)).rejects.toThrow();
        spy.mockReturnValue(now + CAPABILITY_LIMITS.EMBED_KEY_REJECT_MEMO_MS);
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        await embedTexts(te(USER, 'u1'), ['a'], OPTS);
        expect(callJsonMock).toHaveBeenCalledTimes(2);
    });

    it('로컬 대상의 401 과 행위자 없는 대상은 메모하지 않는다', async () => {
        callJsonMock.mockRejectedValue(rejection());
        await expect(embedTexts(te(LOCAL, 'u1'), ['a'], OPTS)).rejects.toThrow();
        await expect(embedTexts(te(LOCAL, 'u1'), ['a'], OPTS)).rejects.toThrow();
        await expect(embedTexts(te(USER), ['a'], OPTS)).rejects.toThrow();
        await expect(embedTexts(te(USER), ['a'], OPTS)).rejects.toThrow();
        expect(callJsonMock).toHaveBeenCalledTimes(4);
    });

});

describe('embedTexts — 막힘 메모(키 거절로 알아볼 수 없는 실패)', () => {
    afterEach(() => jest.restoreAllMocks());
    const twice = async (target: TextEmbedTarget, err: Error): Promise<unknown> => {
        callJsonMock.mockRejectedValue(err);
        await expect(embedTexts(target, ['a'], OPTS)).rejects.toBe(err);
        return embedTexts(target, ['a'], OPTS).catch((e: unknown) => e);
    };

    it.each([403, 404, 429])('HTTP %i 뒤에는 부르지 않고 EmbedSkippedError 로 던진다', async (status) => {
        const second = await twice(te(USER, 'u1'), new HttpCallError(`HTTP ${status}`, status));
        expect(second).toBeInstanceOf(EmbedSkippedError);
        expect(second).toMatchObject({ status, keyRejected: false });
        expect(callJsonMock).toHaveBeenCalledTimes(1);
    });

    it.each([400, 413, 422, 500, 503])('입력 탓이거나 금방 풀릴 수 있는 HTTP %i 는 기억하지 않는다', async (status) => {
        const second = await twice(te(USER, 'u1'), new HttpCallError(`HTTP ${status}`, status));
        expect(second).not.toBeInstanceOf(EmbedSkippedError);
        expect(callJsonMock).toHaveBeenCalledTimes(2);
    });

    it('크기 초과·시간 초과처럼 공급자가 막은 것이 아닌 실패는 기억하지 않는다', async () => {
        await twice(te(USER, 'u1'), new HttpCallError('너무 큼', 403, 'size'));
        await twice(te(USER, 'u1'), new DOMException('timeout', 'TimeoutError'));
        expect(callJsonMock).toHaveBeenCalledTimes(4);
    });

    it('다른 모델이나 다른 키는 막지 않는다 — 배정이나 키를 바꾸면 곧바로 다시 부른다', async () => {
        await twice(te(USER, 'u1'), new HttpCallError('HTTP 403', 403));
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        await expect(embedTexts({ ...te(USER, 'u1'), modelKey: 'other|' }, ['a'], OPTS)).resolves.toEqual([[1]]);
        await expect(embedTexts(te({ ...USER, headers: { 'x-api-key': 'sk-new' } } as CapabilityTarget, 'u1'), ['a'], OPTS)).resolves.toEqual([[1]]);
        expect(callJsonMock).toHaveBeenCalledTimes(3);
    });

    it('TTL 뒤에는 다시 시도한다', async () => {
        const now = Date.now();
        const spy = jest.spyOn(Date, 'now').mockReturnValue(now);
        await twice(te(USER), new HttpCallError('HTTP 429', 429));
        expect(callJsonMock).toHaveBeenCalledTimes(1);
        spy.mockReturnValue(now + CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS);
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        await expect(embedTexts(te(USER), ['a'], OPTS)).resolves.toEqual([[1]]);
    });

    it('서버가 가진 모델의 429 는 기억하지 않는다 — 게이트웨이가 서버를 쉬게 하는 동안의 답이라, 돌아오면 모두가 바로 쓴다', async () => {
        const err = new HttpCallError('HTTP 429', 429, 'http', false, { hintHeaders: { 'retry-after': '60' }, bodyHead: 'No deployments available for selected model' });
        expect(await twice(te(LOCAL, 'u1'), err)).toBe(err);
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        await expect(embedTexts(te(LOCAL, 'u2'), ['a'], OPTS)).resolves.toEqual([[1]]);
        expect(await twice(te(LOCAL, 'u1'), new HttpCallError('HTTP 404', 404))).toBeInstanceOf(EmbedSkippedError); // 없는 모델은 그대로 쉰다
    });

    it('서버 공용 키 모델이 막히면 다른 사용자의 호출도 함께 쉰다 — 같은 키가 같은 이유로 막힌다', async () => {
        const SERVER = { ...USER, costOwner: 'server', source: 'global', headers: { 'x-api-key': 'sk-server' } } as CapabilityTarget;
        await twice(te(SERVER, 'u1'), new HttpCallError('HTTP 403', 403));
        await expect(embedTexts(te(SERVER, 'u2'), ['a'], OPTS)).rejects.toBeInstanceOf(EmbedSkippedError);
        expect(callJsonMock).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['초', '20', 20_000],
        ['HTTP 날짜', new Date(1_800_000_020_000).toUTCString(), 20_000],
        ['기억 시간보다 긴 값', '99999', CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS],
        ['읽을 수 없는 값', 'soon', CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS],
    ])('429 는 Retry-After(%s)와 기억 시간 중 짧은 쪽만 쉰다', async (_n, header, waitMs) => {
        const now = 1_800_000_000_000;
        const spy = jest.spyOn(Date, 'now').mockReturnValue(now);
        const err = new HttpCallError('HTTP 429', 429, 'http', false, { hintHeaders: { 'retry-after': header }, bodyHead: '' });
        expect(await twice(te(USER, 'u1'), err)).toBeInstanceOf(EmbedSkippedError);
        callJsonMock.mockResolvedValue({ data: [{ index: 0, embedding: [1] }] });
        spy.mockReturnValue(now + waitMs - 1);
        await expect(embedTexts(te(USER, 'u1'), ['a'], OPTS)).rejects.toBeInstanceOf(EmbedSkippedError);
        spy.mockReturnValue(now + waitMs);
        await expect(embedTexts(te(USER, 'u1'), ['a'], OPTS)).resolves.toEqual([[1]]);
    });

    it('403 의 Retry-After 는 보지 않는다', async () => {
        const err = new HttpCallError('HTTP 403', 403, 'http', false, { hintHeaders: { 'retry-after': '0' }, bodyHead: '' });
        expect(await twice(te(USER, 'u1'), err)).toBeInstanceOf(EmbedSkippedError);
    });
});

describe('resolveTextEmbed', () => {
    it('행위자로 text.embed 를 해석하고 actorUserId 를 싣는다', async () => {
        resolveMock.mockResolvedValue(LOCAL);
        const r = await resolveTextEmbed('u1');
        expect(resolveMock).toHaveBeenCalledWith('text.embed', 'u1');
        expect(r.target).toBe(LOCAL);
        expect(r.actorUserId).toBe('u1');
    });

    it('modelKey 는 fullId·dimensions 조합마다 다르다', async () => {
        const keys = new Set<string>();
        for (const t of [LOCAL, { ...LOCAL, params: { dimensions: '256' } }, { ...LOCAL, params: { dimensions: '512' } }, USER]) {
            resolveMock.mockResolvedValueOnce(t);
            keys.add((await resolveTextEmbed('u1')).modelKey);
        }
        expect(keys.size).toBe(4);
    });
});
