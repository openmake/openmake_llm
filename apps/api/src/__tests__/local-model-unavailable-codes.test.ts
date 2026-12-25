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

import { localModelUnavailableCode } from '../config/local-model-unavailable';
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

test('돌다가 내려간 모델은 unreachable 이고, 답하면 코드가 지워진다', async () => {
    tryFallbackAfterFailure('ok', new Error('UPSTREAM_ERROR: fetch failed'));
    expect(findLocalModel('ok')).toMatchObject({ available: false, unavailableCode: 'unreachable' });
    await probe();
    expect(findLocalModel('ok')).toMatchObject({ available: true, unavailableCode: undefined });

    down = new Set();
    await probe();
    expect(codes()).toEqual({ off: 'disabled', nc: 'license', gone: 'not_served' });
});

test('늦게 끝난 재확인이 실패해도, 그사이 되살아난 모델을 내리지 않는다', async () => {
    down = new Set(['down']);
    await reprobeSingleModel('down', 'http://test', 'k');
    expect(findLocalModel('down')?.available).toBe(true);
});
