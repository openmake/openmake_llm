/** 외부 provider 일시 차단(403)·키별 분당 한도·중단 뒤 간격 (2026-11-29 딥리서치 403) */
import OpenAI from 'openai';
import { EXTERNAL_PROVIDER_THROTTLE } from '../../config/runtime-limits';
import { describeForbidden, parseTemporaryBlock } from '../../config/provider-temporary-block';
import { isProviderKeyRejection } from '../../config/provider-key-rejection';
import { blockFromError, withBlockHeaders } from '../block-headers';
import { paceWaitMs, noteSent, pacerKey, providerRpm } from '../provider-pacer';
import { throttleExternalClient, withProviderSlot, ProviderPacedError, __resetExternalThrottleForTest } from '../external-throttle';
import type { LLMClient } from '../client';

const mutable = EXTERNAL_PROVIDER_THROTTLE as unknown as Record<string, unknown>;
const original = { ...EXTERNAL_PROVIDER_THROTTLE };
const body = (o: Record<string, unknown>) => JSON.stringify({ error: 'security_policy_blocked', message: 'm', ...o });
const fake = (chat: (...a: unknown[]) => Promise<unknown>): LLMClient => ({ chat, generate: chat, model: 'm' } as unknown as LLMClient);

/** 실제 OpenAI SDK 로 403 을 받은 오류 */
async function sdkError(bodyText: string): Promise<unknown> {
    const client = new OpenAI({
        apiKey: 'k', baseURL: 'http://x/v1', maxRetries: 0,
        fetch: async () => withBlockHeaders(new Response(bodyText, { status: 403, headers: { 'content-type': 'application/json', 'x-omk-block-wait-ms': '1' } })),
    });
    return client.chat.completions.create({ model: 'm', messages: [] }).then(() => null, (e: unknown) => e);
}

beforeEach(() => {
    __resetExternalThrottleForTest();
    Object.assign(mutable, original, { BLOCK_WAIT_MARGIN_MS: 5, BLOCK_RETRY_MAX: 1, BLOCK_WAIT_MAX_MS: 1000, ABORT_COOLDOWN_MS: 60 });
});
afterEach(() => Object.assign(mutable, original));

describe('일시 차단 판정', () => {
    it('대기 시간이 있는 403 만 일시 차단이다 — 키 거절·대기 시간 없음·다른 상태는 아니다', () => {
        expect(parseTemporaryBlock(403, body({ violation_code: 'rate_limit', retry_after_sec: 9.2 }))).toEqual({ code: 'rate_limit', retryAfterMs: 9200 });
        expect(parseTemporaryBlock(403, body({ violation_code: 'api_key_revoked', retry_after_sec: 9 }))).toBeNull();
        expect(parseTemporaryBlock(403, body({ violation_code: 'invalid_api_key', retry_after_sec: 9 }))).toBeNull();
        expect(parseTemporaryBlock(403, body({ violation_code: 'x' }))).toBeNull();
        expect(parseTemporaryBlock(429, body({ retry_after_sec: 9 }))).toBeNull();
        expect(parseTemporaryBlock(403, 'not json')).toBeNull();
    });

    it('폐기된 키도 키 거절이다', () => {
        expect(isProviderKeyRejection(403, body({ violation_code: 'api_key_revoked' }))).toBe(true);
    });

    it('로그 사유는 아는 필드만 남긴다(본문 원문·message 제외)', () => {
        const d = describeForbidden(body({ violation_code: 'rate_limit', retry_after_sec: 9, message: 'SECRET' }));
        expect(d).toBe('violation_code=rate_limit retry_after_sec=9');
    });

    it('SDK 오류에서 되읽는다 — upstream 이 흉내 낸 헤더는 버리고, 403 이 아니면 응답을 그대로 둔다', async () => {
        expect(blockFromError(await sdkError(body({ violation_code: 'rate_limit', retry_after_sec: 2 })))).toEqual({ code: 'rate_limit', retryAfterMs: 2000 });
        expect(blockFromError(await sdkError(body({ violation_code: 'invalid_api_key', retry_after_sec: 2 })))).toBeNull();
        const ok = new Response('x', { status: 200 });
        expect(await withBlockHeaders(ok)).toBe(ok);
    });
});

describe('throttleExternalClient — 일시 차단', () => {
    it('차단이 풀린 뒤 한 번 다시 보내고, 기다리는 시간은 슬롯 대기 훅으로 알린다', async () => {
        const err = await sdkError(body({ violation_code: 'rate_limit', retry_after_sec: 0.05 }));
        const at: number[] = []; const order: string[] = [];
        const c = throttleExternalClient(fake(async () => { at.push(Date.now()); order.push('call'); if (at.length === 1) throw err; return 'ok'; }), 'hasa', 'key-a');
        await expect(c.chat([], undefined, undefined, { onSlotWait: () => order.push('wait'), onSlotAcquired: () => order.push('acq') })).resolves.toBe('ok');
        expect(at[1] - at[0]).toBeGreaterThanOrEqual(50);
        expect(order).toEqual(['wait', 'acq', 'call', 'wait', 'acq', 'call']);
    });

    it('다시 막히면 그대로 던지고, 차단이 상한보다 길거나 키 거절이면 다시 보내지 않는다', async () => {
        for (const [b, calls] of [
            [body({ violation_code: 'rate_limit', retry_after_sec: 0.01 }), 2],
            [body({ violation_code: 'rate_limit', retry_after_sec: 60 }), 1],
            [body({ violation_code: 'invalid_api_key', retry_after_sec: 0.01 }), 1],
        ] as Array<[string, number]>) {
            __resetExternalThrottleForTest();
            const err = await sdkError(b); let n = 0;
            const c = throttleExternalClient(fake(async () => { n++; throw err; }), 'hasa', 'key-a');
            await expect(c.chat([], undefined)).rejects.toBe(err);
            expect(n).toBe(calls);
        }
    });

    it('차단을 기다리는 동안 다른 키의 호출은 막지 않는다', async () => {
        const err = await sdkError(body({ violation_code: 'rate_limit', retry_after_sec: 0.2 }));
        let n = 0; const done: string[] = [];
        const a = throttleExternalClient(fake(async () => { if (n++ === 0) throw err; return 'a'; }), 'hasa', 'key-a').chat([], undefined).then(() => done.push('a'));
        const b = throttleExternalClient(fake(async () => 'b'), 'hasa', 'key-b').chat([], undefined).then(() => done.push('b'));
        await Promise.all([a, b]);
        expect(done).toEqual(['b', 'a']);
    });
});

describe('키별 분당 한도', () => {
    it('카탈로그 값을 쓰고 env 재정의가 우선하며 0 은 세지 않는다', () => {
        expect(providerRpm('hasa')).toBe(10);
        expect(providerRpm('openrouter')).toBe(0);
        Object.assign(mutable, { RPM_OVERRIDES: { hasa: 0 } });
        expect(providerRpm('hasa')).toBe(0);
    });

    it('한도를 채우면 가장 오래된 호출이 1분을 지날 때까지, 다른 키·모르는 키는 바로', () => {
        const k = pacerKey('hasa', 'key-a');
        for (let i = 0; i < 10; i++) noteSent('hasa', k, 1000 + i);
        expect(paceWaitMs('hasa', k, 2000)).toBe(59_000);
        expect(paceWaitMs('hasa', k, 61_000)).toBe(0);
        expect(paceWaitMs('hasa', pacerKey('hasa', 'key-b'), 2000)).toBe(0);
        expect(paceWaitMs('hasa', undefined, 2000)).toBe(0);
    });

    it('채팅과 capability 호출이 같은 예산을 쓰고, 대기 상한을 준 호출은 보내지 않고 실패한다', async () => {
        Object.assign(mutable, { RPM_OVERRIDES: { hasa: 2 } });
        let calls = 0;
        await withProviderSlot('hasa', async () => { calls++; }, undefined, 'key-a');
        const c = throttleExternalClient(fake(async () => { calls++; return 'ok'; }), 'hasa', 'key-a');
        await c.chat([], undefined);
        await expect(c.chat([], undefined, undefined, { maxPaceWaitMs: 10 })).rejects.toBeInstanceOf(ProviderPacedError);
        await expect(withProviderSlot('hasa', async () => { calls++; }, AbortSignal.timeout(20), 'key-a')).rejects.toThrow();
        expect(calls).toBe(2);
    });
});

describe('보낸 요청을 끊은 뒤', () => {
    const abortInFlight = (err: Error & { requestNotSent?: boolean }, provider: string) => {
        const ac = new AbortController();
        return withProviderSlot(provider, async () => { ac.abort(); throw err; }, ac.signal, 'k').catch(() => undefined);
    };
    const nextWait = async (provider: string) => { const t = Date.now(); await withProviderSlot(provider, async () => undefined, undefined, 'k'); return Date.now() - t; };

    it('동시 수를 선언한 provider 는 슬롯을 늦게 놓는다', async () => {
        await abortInFlight(new Error('x'), 'hasa');
        expect(await nextWait('hasa')).toBeGreaterThanOrEqual(50);
    });

    it('보내지 않은 요청이거나 동시 수 선언이 없으면 바로 놓는다', async () => {
        await abortInFlight(Object.assign(new Error('x'), { requestNotSent: true }), 'hasa');
        expect(await nextWait('hasa')).toBeLessThan(40);
        await abortInFlight(new Error('x'), 'openrouter');
        expect(await nextWait('openrouter')).toBeLessThan(40);
    });
});
