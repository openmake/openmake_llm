/**
 * 일시 차단(403) 정보를 응답 헤더로 옮기고, 오류 객체에서 되읽는다.
 * OpenAI SDK 는 오류 본문에서 `error` 값만 남겨 사유·대기 시간이 사라진다(로그에 `403 "security_policy_blocked"` 만 남던 원인).
 * @module llm/block-headers
 */
import { describeForbidden, parseTemporaryBlock, type TemporaryBlock } from '../config/provider-temporary-block';
import { createLogger } from '../utils/logger';

const logger = createLogger('ProviderBlock');

const CODE_HEADER = 'x-omk-block-code';
const WAIT_HEADER = 'x-omk-block-wait-ms';

/** upstream 이 같은 이름의 헤더를 보내도 믿지 않는다 — 403 이면 지우고 본문에서 판정한 값만 싣는다 */
export async function withBlockHeaders(res: Response): Promise<Response> {
    if (res.status !== 403) return res;
    const text = await res.text().catch(() => '');
    const headers = new Headers();
    res.headers.forEach((v, k) => headers.set(k, v));
    // 본문은 이미 풀어 읽었다 — 길이·압축 표기를 남기면 다시 읽을 때 어긋난다
    for (const h of [CODE_HEADER, WAIT_HEADER, 'content-length', 'content-encoding']) headers.delete(h);
    const block = parseTemporaryBlock(res.status, text);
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
