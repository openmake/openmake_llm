import { createHmac, randomBytes } from 'node:crypto';
import { isProviderKeyRejection } from '../config/provider-key-rejection';

/** 같은 모델 호출의 재시도 가능성. 도구 재실행이나 다른 모델로의 전환 권한을 주지 않는다. */
export function modelFailure(error: unknown) {
    const e = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown };
        name?: string; message?: string; cause?: { message?: string; code?: string }; code?: string } | null;
    const explicit = [e?.status, e?.statusCode, e?.response?.status].find((v): v is number => typeof v === 'number');
    const message = String(e?.message ?? error);
    const status = explicit ?? (/^429 status code\b/.test(message) ? 429 : undefined);
    const detail = [message, e?.code, e?.cause?.message, e?.cause?.code].join(' ');
    const kind = e?.name === 'AbortError' || e?.code === 'ABORT_ERR' ? 'cancelled'
        : status === 401 || status === 403 ? 'denied'
        : status === 429 ? 'rate_limit'
        : status !== undefined ? (status === 408 || status >= 500 ? 'transient' : 'request')
        : /connection error|request timed out|econnrefused|econnreset|etimedout|socket hang up|fetch failed|^terminated\b|other side closed|und_err_socket/i.test(detail)
            ? 'transient' : 'unknown';
    return { status, kind, retryable: kind === 'rate_limit' || kind === 'transient' };
}

// 프로세스 내 한정. 키가 바뀌면 즉시 새 호출이 가능하며 원문과 지문은 로그에 남기지 않는다.
const salt = randomBytes(32);
const rejected = new Map<string, { until: number; status: number }>();
const COOLDOWN_MS = 5 * 60_000;
const MAX_ENTRIES = 2048;

export function guardedProviderFetch(send: typeof fetch, provider: string, key: string, gatewayMaster?: string): typeof fetch {
    if (!key) return send;
    const id = createHmac('sha256', salt).update(JSON.stringify([provider, key, gatewayMaster])).digest('hex');
    // 프록시의 인증 거절은 두 키 중 어느 쪽이 원인인지 알 수 없다. 두 키 조합만 냉각하고 원문은 내보내지 않는다.
    const gatewayDenied = (status: number) => Response.json({
        error: { code: 'gateway_auth_failed', message: 'Gateway authentication failed' },
    }, { status, headers: { 'x-should-retry': 'false' } });
    return async (input, init) => {
        init?.signal?.throwIfAborted();
        const prior = rejected.get(id);
        if (prior && prior.until > Date.now()) {
            if (gatewayMaster) return gatewayDenied(prior.status);
            return Response.json({ error: { code: 'invalid_api_key', message: 'Provider rejected this API key' } },
                { status: prior.status, headers: { 'x-should-retry': 'false' } });
        }
        if (prior) rejected.delete(id);
        const response = await send(input, init);
        if (response.status === 401 || (response.status === 403 &&
            isProviderKeyRejection(403, await response.clone().text().catch(() => '')))) {
            if (rejected.size >= MAX_ENTRIES) rejected.delete(rejected.keys().next().value!);
            rejected.set(id, { status: response.status, until: Date.now() + COOLDOWN_MS });
            if (gatewayMaster) {
                await response.body?.cancel().catch(() => undefined);
                return gatewayDenied(response.status);
            }
        }
        return response;
    };
}

/** 요청 형식 오류(400)는 모델 교체로 해결되지 않는다. */
export function canFallback(status: number | undefined): status is number {
    return status !== undefined && status >= 401 && status < 600;
}

export function resetProviderRejectionsForTest(): void {
    if (process.env.NODE_ENV === 'test') rejected.clear();
}
