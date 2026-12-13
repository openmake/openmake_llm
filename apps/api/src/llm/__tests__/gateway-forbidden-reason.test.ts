/**
 * 403 사유 보존 — 직결과 LiteLLM 게이트웨이 경유 (2026-12-13 격리 재현)
 *
 * 게이트웨이 고정값은 모의 상류(127.0.0.1)에 HASA 모양 403 을 두고 LiteLLM 1.113.3(openai-python 3.68.0)을 거쳐
 * 받은 응답 그대로다(모델 이름만 모의 값).
 * - 상류 error 가 글자(HASA 모양)면 게이트웨이가 message·violation_code·retry_after_sec 를 모두 버린다.
 * - 상류 error 가 객체(OpenAI 표준 모양)면 추가 필드를 error.provider_specific_fields 로 옮긴다.
 */
import OpenAI from 'openai';
import { EXTERNAL_PROVIDER_THROTTLE } from '../../config/runtime-limits';
import { describeForbidden, parseTemporaryBlock } from '../../config/provider-temporary-block';
import { isProviderKeyRejection } from '../../config/provider-key-rejection';
import { blockFromError, denialFromError, withBlockHeaders } from '../block-headers';
import { throttleExternalClient, __resetExternalThrottleForTest } from '../external-throttle';
import type { LLMClient } from '../client';

/** 상류(HASA 모양) 모의 본문 — 저장소 시험 고정값과 같은 모양의 가짜 값 */
const HASA = {
    key: JSON.stringify({ error: 'security_policy_blocked', message: '[경고 8/10] 유효하지 않거나 만료된 API Key를 사용했습니다. (model=mock)', violation_code: 'invalid_api_key' }),
    temporary: JSON.stringify({ error: 'security_policy_blocked', message: 'mock temporary', violation_code: 'rate_limit', phase: 'cooldown', strike_count: 3, retry_after_sec: 9.2, block_duration_label: '10s' }),
    bare: JSON.stringify({ error: 'security_policy_blocked' }),
};

/** 게이트웨이가 HASA 모양 403 에 돌려준 본문 — 상류 사유가 없다 */
const dropped = (scenario: string): string => JSON.stringify({ error: {
    message: `litellm.PermissionDeniedError: OpenAIException - Error code: 403\n\nLiteLLM: model group 'hasa/${scenario}' failed with the error above. No fallback was attempted.`,
    type: 'permission_error', param: null, code: '403',
} });

/** 게이트웨이가 OpenAI 표준 모양 403 에 돌려준 본문 — 추가 필드를 옮겨 싣는다 */
const relayed = (fields: Record<string, unknown>): string => JSON.stringify({ error: {
    message: "litellm.PermissionDeniedError: OpenAIException - mock std message\n\nLiteLLM: model group 'hasa/std' failed with the error above. No fallback was attempted.",
    type: 'permission_error', param: null, code: '403', provider_specific_fields: fields,
} });
const RELAYED_KEY = relayed({ code: 'security_policy_blocked', violation_code: 'invalid_api_key', retry_after_sec: 9.2 });

/** 2026-10-03 실측 모양(옛 게이트웨이 — 상류 본문이 message 글 안에 들어 있다, http-and-attachments 시험과 같은 값) */
const LEGACY_EMBEDDED = JSON.stringify({ error: { message: "litellm.APIError: APIError: OpenAIException - Error code: 403 - {'error': 'security_policy_blocked', 'message': '[경고 8/10] 유효하지 않거나 만료된 API Key를 사용했습니다. 10회 초과부터 차단 시간이 1→2→4→16→32분 으로 늘어납니다. (model=Qwen-Image)', 'violation_code': 'invalid_api_key'}" } });

/** 실제 OpenAI SDK 로 403 을 받은 오류 — 앱의 전송 경로(withBlockHeaders)를 그대로 지난다 */
async function sdkError(bodyText: string): Promise<Error & { status?: number }> {
    const client = new OpenAI({
        apiKey: 'k', baseURL: 'http://x/v1', maxRetries: 0,
        fetch: async () => withBlockHeaders(new Response(bodyText, { status: 403, headers: { 'content-type': 'application/json' } })),
    });
    return client.chat.completions.create({ model: 'm', messages: [] }).then(
        () => { throw new Error('403 이 아님'); },
        (e: unknown) => e as Error & { status?: number },
    );
}

const fake = (chat: (...a: unknown[]) => Promise<unknown>): LLMClient => ({ chat, generate: chat, model: 'm' } as unknown as LLMClient);
const mutable = EXTERNAL_PROVIDER_THROTTLE as unknown as Record<string, unknown>;
const original = { ...EXTERNAL_PROVIDER_THROTTLE };

beforeEach(() => {
    __resetExternalThrottleForTest();
    Object.assign(mutable, original, { BLOCK_WAIT_MARGIN_MS: 5, BLOCK_RETRY_MAX: 1, BLOCK_WAIT_MAX_MS: 1000, ABORT_COOLDOWN_MS: 60 });
});
afterEach(() => Object.assign(mutable, original));

describe('직결 — 바깥 error 만으로 키 무효를 배제할 수 없다', () => {
    it('키 무효와 정책 차단이 같은 바깥 error 를 쓰고, SDK 오류 문구에는 그 바깥 값만 남는다', async () => {
        const key = await sdkError(HASA.key);
        const bare = await sdkError(HASA.bare);
        expect(key.message).toBe('403 "security_policy_blocked"');
        expect(bare.message).toBe(key.message);
        // 본문 전체로 판정하면 갈린다
        expect(isProviderKeyRejection(403, HASA.key)).toBe(true);
        expect(isProviderKeyRejection(403, HASA.bare)).toBe(false);
        expect(denialFromError(key)).toBe('키 거부');
        expect(denialFromError(bare)).toBe('정책 차단');
        expect(describeForbidden(HASA.key)).toBe('violation_code=invalid_api_key');
    });
});

describe('게이트웨이 — HASA 모양 403 은 프록시가 사유를 버린다', () => {
    it.each(['key', 'temporary', 'bare'])('%s: 없는 사유를 만들지 않고, 게이트웨이 응답에 사유가 없다고 적는다', async (scenario) => {
        const body = dropped(scenario);
        expect(describeForbidden(body)).toBe('게이트웨이 응답에 상류 사유 필드 없음');
        expect(isProviderKeyRejection(403, body)).toBe(false);
        expect(parseTemporaryBlock(403, body)).toBeNull();
        const err = await sdkError(body);
        expect(err.status).toBe(403);
        expect(err.message).toContain('Error code: 403');
        expect(err.message).not.toMatch(/security_policy_blocked|invalid_api_key|rate_limit/);
        expect(denialFromError(err)).toBeUndefined();
        expect(blockFromError(err)).toBeNull();
    });
});

describe('게이트웨이 — 표준 모양 403 은 옮겨 실은 필드를 사유로 보존', () => {
    it('옮긴 code·violation_code·대기 시간을 로그 사유로 남기고, 키 거절도 본문 전체로 판정한다', async () => {
        expect(describeForbidden(RELAYED_KEY)).toBe('게이트웨이 전달 code=security_policy_blocked violation_code=invalid_api_key retry_after_sec=9.2');
        expect(isProviderKeyRejection(403, RELAYED_KEY)).toBe(true);
        expect(denialFromError(await sdkError(RELAYED_KEY))).toBe('키 거부');
    });

    it('본문 원문·message·모르는 필드는 싣지 않는다', () => {
        const d = describeForbidden(relayed({ violation_code: 'mock_violation', detail: 'SECRET', message: 'SECRET' }));
        expect(d).toBe('게이트웨이 전달 violation_code=mock_violation');
        expect(d).not.toContain('mock std message');
    });

    it('옮긴 일시 차단 필드는 기록만 하고 대기·재시도 판정은 바꾸지 않는다(추가 재시도 없음)', async () => {
        const body = relayed({ violation_code: 'rate_limit', retry_after_sec: 0.01 });
        expect(describeForbidden(body)).toBe('게이트웨이 전달 violation_code=rate_limit retry_after_sec=0.01');
        expect(parseTemporaryBlock(403, body)).toBeNull();
        const err = await sdkError(body);
        expect(blockFromError(err)).toBeNull();
        expect(denialFromError(err)).toBeUndefined();
        let calls = 0;
        const client = throttleExternalClient(fake(async () => { calls++; throw err; }), 'hasa', 'key-a');
        await expect(client.chat([], undefined)).rejects.toBe(err);
        expect(calls).toBe(1);
    });
});

describe('그 밖의 모양 — 종전과 같다', () => {
    it('상류가 직접 준 필드가 있으면 그것만 적는다', () => {
        expect(describeForbidden(HASA.temporary)).toBe('violation_code=rate_limit phase=cooldown strike_count=3 retry_after_sec=9.2 block_duration_label=10s');
    });

    it('옛 게이트웨이(상류 본문이 message 글 안)는 키 거절 판정이 그대로이고, 구조 필드는 없다고 적는다', () => {
        expect(isProviderKeyRejection(403, LEGACY_EMBEDDED)).toBe(true);
        expect(describeForbidden(LEGACY_EMBEDDED)).toBe('게이트웨이 응답에 상류 사유 필드 없음');
    });

    it('게이트웨이 표시가 없는 error 객체·배열·JSON 아님은 종전 문구', () => {
        expect(describeForbidden(JSON.stringify({ error: { message: 'denied', provider_specific_fields: { violation_code: 'x' } } }))).toBe('알려진 사유 필드 없음');
        expect(describeForbidden('[]')).toBe('알려진 사유 필드 없음');
        expect(describeForbidden('forbidden')).toBe('본문이 JSON 이 아님');
    });
});
