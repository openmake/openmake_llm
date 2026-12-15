/**
 * 일시 차단(403) 정보를 응답 헤더로 옮기고, 오류 객체에서 되읽는다.
 * OpenAI SDK 는 오류 본문에서 `error` 값만 남겨 사유·대기 시간이 사라진다(로그에 `403 "security_policy_blocked"` 만 남던 원인).
 * 바깥 error 가 `security_policy_blocked` 여도 키 거절일 수 있다 — 판정은 언제나 본문 전체로 한다.
 * LiteLLM 게이트웨이 경유는 상류 사유를 버리거나 provider_specific_fields 로만 옮긴다. 옮긴 필드는 로그 사유로 남기고,
 * 대기 시간(`retry_after_sec`)이 있으면 직결과 같은 일시 차단으로 판정해 대기 헤더를 싣는다 — 재시도는 직결과 같은
 * 1회 상한(external-throttle, 게이트웨이 자체 재시도는 GATEWAY_NO_RETRY_HEADERS 로 끈다)이고, 키 거절이 먼저다.
 * HASA 처럼 게이트웨이가 시간까지 버린 응답은 일시 차단이 아니다(재시도 없음).
 * @module llm/block-headers
 */
import { isProviderKeyRejection } from '../config/provider-key-rejection';
import { describeForbidden, parseTemporaryBlock, type TemporaryBlock } from '../config/provider-temporary-block';
import { createLogger } from '../utils/logger';

const logger = createLogger('ProviderBlock');

const DENIAL_HEADER = 'x-omk-denial';
const CODE_HEADER = 'x-omk-block-code';
const WAIT_HEADER = 'x-omk-block-wait-ms';

/** upstream 이 같은 이름의 헤더를 보내도 믿지 않는다 — 403 이면 지우고 본문에서 판정한 값만 싣는다 */
export async function withBlockHeaders(res: Response): Promise<Response> {
    if (res.status !== 403) return res;
    const text = await res.text().catch(() => '');
    const headers = new Headers();
    res.headers.forEach((v, k) => headers.set(k, v));
    // 본문은 이미 풀어 읽었다 — 길이·압축 표기를 남기면 다시 읽을 때 어긋난다
    for (const h of [DENIAL_HEADER, CODE_HEADER, WAIT_HEADER, 'content-length', 'content-encoding']) headers.delete(h);
    const block = parseTemporaryBlock(res.status, text);
    if (isProviderKeyRejection(403, text)) headers.set(DENIAL_HEADER, 'key');
    else if (block) headers.set(DENIAL_HEADER, 'temporary');
    else if (text.includes('"security_policy_blocked"')) headers.set(DENIAL_HEADER, 'policy');
    logger.warn(`403 사유: ${describeForbidden(text)}`);
    if (block) { headers.set(CODE_HEADER, block.code); headers.set(WAIT_HEADER, String(block.retryAfterMs)); }
    return new Response(text, { status: res.status, statusText: res.statusText, headers });
}

/** SDK 오류 → 일시 차단 정보(없으면 null) */
export function blockFromError(err: unknown): TemporaryBlock | null {
    const e = err as { status?: unknown; headers?: { get?: (k: string) => string | null } } | null;
    if (!e || e.status !== 403 || typeof e.headers?.get !== 'function') return null;
    const wait = e.headers.get(WAIT_HEADER);
    if (wait === null || !Number.isFinite(Number(wait))) return null;
    return { code: e.headers.get(CODE_HEADER) ?? 'unknown', retryAfterMs: Number(wait) };
}

/** 판정 이력에는 제공자 응답 본문 없이 고정된 분류만 남긴다. */
export function denialFromError(err: unknown): string | undefined {
    const e = err as { status?: unknown; headers?: { get?: (key: string) => unknown } } | null;
    if (e?.status !== 403 || typeof e.headers?.get !== 'function') return;
    switch (e.headers.get(DENIAL_HEADER)) {
        case 'key': return '키 거부';
        case 'temporary': return '일시 차단';
        case 'policy': return '정책 차단';
        default: return undefined;
    }
}
