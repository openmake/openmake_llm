/**
 * capability 호출(http-call)의 게이트웨이 일시 차단 — 재시도 없이 같은 키의 다음 호출만 미룬다.
 * LiteLLM 이 상류 대기 시간을 error.provider_specific_fields 로 옮겨 실은 403 도 직결과 같다(호출 조절은 실제 모듈).
 */
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));

import { callJson } from '../http-call';
import { __resetExternalThrottleForTest } from '../../../llm/external-throttle';
import { paceWaitMs, pacerKey } from '../../../llm/provider-pacer';
import { EXTERNAL_PROVIDER_THROTTLE } from '../../../config/runtime-limits';

const target = {
    capability: 'text.reason', fullId: 'hasa:m', providerId: 'hasa', model: 'hasa/m', baseUrl: 'http://gw', endpoint: '/v1/chat/completions',
    headers: { Authorization: 'Bearer m', 'x-api-key': 'k' }, params: {}, source: 'user', transport: 'gateway',
} as const;

/** 게이트웨이가 OpenAI 표준 모양 403 에 돌려준 본문 — 추가 필드를 옮겨 싣는다(gateway-forbidden-reason 시험과 같은 모양) */
const relayed = (fields: Record<string, unknown>): string => JSON.stringify({ error: {
    message: "litellm.PermissionDeniedError: OpenAIException - mock std message\n\nLiteLLM: model group 'hasa/std' failed with the error above. No fallback was attempted.",
    type: 'permission_error', param: null, code: '403', provider_specific_fields: fields,
} });

const realFetch = global.fetch;
let calls = 0;
const answer = (body: string): void => {
    global.fetch = (async () => { calls++; return new Response(body, { status: 403 }); }) as unknown as typeof fetch;
};
const waitFor = (apiKey: string): number => paceWaitMs('hasa', pacerKey('hasa', apiKey), Date.now());

beforeEach(() => { calls = 0; __resetExternalThrottleForTest(); });
afterEach(() => { global.fetch = realFetch; });

describe('http-call — 게이트웨이가 옮긴 일시 차단', () => {
    it('다시 보내지 않고, 같은 키의 다음 호출이 대기 시간만큼 미뤄진다(다른 키는 막지 않는다)', async () => {
        answer(relayed({ violation_code: 'rate_limit', retry_after_sec: 30 }));
        await expect(callJson(target as never, { timeoutMs: 1000 })).rejects.toMatchObject({ status: 403, keyRejected: false });
        expect(calls).toBe(1);
        expect(waitFor('k')).toBeGreaterThan(30_000);
        expect(waitFor('k')).toBeLessThanOrEqual(30_000 + EXTERNAL_PROVIDER_THROTTLE.BLOCK_WAIT_MARGIN_MS);
        expect(waitFor('other')).toBe(0);
    });

    it('옮긴 violation_code 가 키 무효면 키 거절이고 미루지 않는다', async () => {
        answer(relayed({ code: 'security_policy_blocked', violation_code: 'invalid_api_key', retry_after_sec: 30 }));
        await expect(callJson(target as never, { timeoutMs: 1000 })).rejects.toMatchObject({ status: 403, keyRejected: true });
        expect(calls).toBe(1);
        expect(waitFor('k')).toBe(0);
    });

    it('사유를 버린 게이트웨이 응답(HASA 모양)은 미루지도 않는다', async () => {
        answer(JSON.stringify({ error: { message: 'litellm.PermissionDeniedError: OpenAIException - Error code: 403', type: 'permission_error', param: null, code: '403' } }));
        await expect(callJson(target as never, { timeoutMs: 1000 })).rejects.toMatchObject({ status: 403, keyRejected: false });
        expect(calls).toBe(1);
        expect(waitFor('k')).toBe(0);
    });
});
