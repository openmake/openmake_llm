/**
 * 서버 모델이 쓸 수 없게 되는 길마다 사유의 코드가 함께 적힌다 — 화면이 글을 견주지 않고 제 언어로 옮긴다.
 */
process.env.LLM_LOCAL_MODELS_DISCOVERY = 'false';
process.env.LLM_LOCAL_MODELS_JSON = JSON.stringify(['ok', 'off', 'nc', 'gone', 'down'].map((id) => ({
    id, displayName: id, description: '', role: 'chat', ...(id === 'off' ? { available: false } : {}),
})));
// 막는 글이 프로브 뒤에 바뀌어도(라이선스 표를 고침) 코드는 그대로여야 한다
let licenseText = 'license: X 는 상업적 사용 불가';
jest.mock('../config/model-profiles', () => ({
    ...jest.requireActual('../config/model-profiles'),
    licenseBlockReason: (id: string) => (id === 'nc' ? licenseText : null),
}));

import { localModelUnavailableCode, markUnavailable, NOT_SERVED_REASON } from '../config/local-model-unavailable';
import { findLocalModel, getLocalModels, probeLocalModelAvailability, reprobeSingleModel } from '../config/local-models';
import { tryFallbackAfterFailure } from '../providers/local-llm-fallback';

let down = new Set(['down']);
const originalFetch = global.fetch;
beforeAll(() => {
    global.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).endsWith('/v1/models')) return new Response(JSON.stringify({ data: ['ok', 'off', 'nc', 'down'].map((id) => ({ id })) }));
        const { model } = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
        return new Response('{}', { status: model && down.has(model) ? 503 : 200 });
    }) as typeof fetch;
});
afterAll(() => { global.fetch = originalFetch; });

const probe = () => probeLocalModelAvailability('http://test', 'k', 1000);
const codes = () => Object.fromEntries(getLocalModels().filter((m) => m.available === false).map((m) => [m.id, localModelUnavailableCode(m)]));

test('프로브가 내린 까닭마다 코드가 다르고, 다시 재도 같다', async () => {
    const expected = { off: 'disabled', nc: 'license', gone: 'not_served', down: 'unreachable' };
    await probe();
    licenseText = 'license: Y 는 상업적 사용 불가';
    expect(codes()).toEqual(expected);
    await probe();
    expect(codes()).toEqual(expected);
});

test('LLM_LOCAL_MODELS_JSON 에 계약 밖의 갈래가 있으면 어느 모델인지 운영 로그에 알린다', () => {
    const saved = process.env.LLM_LOCAL_MODELS_JSON;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const lines: string[] = [];
    try {
        process.env.LLM_LOCAL_MODELS_JSON = JSON.stringify([{ id: 'chat-a', displayName: 'a', role: 'chat' }, { id: 'bge-reranker', displayName: 'r', role: 'rerank' }]);
        jest.isolateModules(() => {
            jest.doMock('../utils/logger', () => ({ createLogger: () => ({ info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: (m: string) => { lines.push(m); } }) }));
            const fresh = require('../config/local-models') as typeof import('../config/local-models');
            expect(fresh.getLocalModels()).toHaveLength(2);
        });
    } finally {
        jest.dontMock('../utils/logger');
        process.env.LLM_LOCAL_MODELS_JSON = saved;
        warn.mockRestore();
    }
    expect(lines).toEqual([expect.stringMatching(/chat·embedding·capability.*bge-reranker\(rerank\)/)]);
    expect(lines[0]).not.toContain('chat-a');
});

test('돌다가 내려간 모델은 unreachable 이고, 답하면 코드가 지워진다', async () => {
    tryFallbackAfterFailure('ok', new Error('UPSTREAM_ERROR: fetch failed'));
    expect(findLocalModel('ok')).toMatchObject({ available: false, unavailableCode: 'unreachable' });
    await probe();
    expect(findLocalModel('ok')).toMatchObject({ available: true, unavailableCode: undefined });

    down = new Set();
    await probe();
    expect(codes()).toEqual({ off: 'disabled', nc: 'license', gone: 'not_served' });
});

describe('늦게 끝난 재확인 — 재는 사이 다른 확인이 새로 판정했으면 손대지 않는다', () => {
    /** ok 를 런타임이 내린 상태로 두고, 재확인의 응답을 붙잡아 둔 사이 meanwhile 을 돌린 뒤 놓아준다 */
    async function lateReprobe(answers: 'up' | 'down', meanwhile: () => Promise<unknown> | void) {
        down = new Set(['down']);
        await probe();
        markUnavailable(findLocalModel('ok')!, 'unreachable', 'runtime: UPSTREAM_ERROR');
        const probing = global.fetch;
        let release!: () => void;
        const held = new Promise<void>((r) => { release = r; });
        global.fetch = (async () => { await held; return new Response('{}', { status: answers === 'up' ? 200 : 503 }); }) as typeof fetch;
        const late = reprobeSingleModel('ok', 'http://late', 'k');
        global.fetch = probing;
        await meanwhile();
        release();
        await late;
        const { available, unavailableReason, unavailableCode } = findLocalModel('ok')!;
        return { available, unavailableReason, unavailableCode };
    }

    it.each(['up', 'down'] as const)('그사이 아무 일도 없었으면 결과를 적는다 — %s', async (answers) => {
        expect(await lateReprobe(answers, () => undefined)).toEqual(answers === 'up'
            ? { available: true, unavailableReason: undefined, unavailableCode: undefined }
            : { available: false, unavailableReason: expect.stringMatching(/^runtime: .*503/), unavailableCode: 'unreachable' });
    });

    it('실패해도, 그사이 되살아난 모델을 내리지 않는다', async () => {
        expect(await lateReprobe('down', probe)).toEqual({ available: true, unavailableReason: undefined, unavailableCode: undefined });
    });

    it.each([['up', 'license', 'license: X'], ['down', 'license', 'license: X'], ['up', 'not_served', NOT_SERVED_REASON], ['down', 'not_served', NOT_SERVED_REASON]] as const)(
        '%s 로 끝나도, 그사이 내려진 판정(%s)을 덮지 않는다', async (answers, code, reason) => {
            expect(await lateReprobe(answers, () => markUnavailable(findLocalModel('ok')!, code, reason))).toEqual({ available: false, unavailableReason: reason, unavailableCode: code });
        });
});

test('JSON 으로 끄면서 사유를 적은 모델 — 첫 확인 전에는 disabled, 그 뒤에는 다시 재서 답하면 켠다(.env.example)', async () => {
    const entry = { available: false, unavailableReason: '점검 중' };
    expect(localModelUnavailableCode(entry)).toBe('disabled');
    Object.assign(findLocalModel('ok')!, entry, { unavailableCode: undefined });
    await probe();
    expect(findLocalModel('ok')).toMatchObject({ available: true, unavailableReason: undefined });
});
