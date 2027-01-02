/**
 * HTTP 로 보낸 호출이 네트워크 오류로 끝났을 때, 서버가 이미 받았을 수 있는지 본다.
 *
 * undici 는 글에 `fetch failed`(답이 오기 전)·`terminated`(답을 받다가)만 두고 까닭은 `cause` 에 담는다.
 *
 * @module addons/mcp-runtime/http-cut
 */

type Cause = { code?: unknown; syscall?: unknown; errors?: unknown };

/** 연결을 맺지 못했다 — 요청이 서버에 닿지 않았다. 주소가 여럿이면 `errors` 에 하나씩 들어 있다 */
function neverConnected(cause: Cause | undefined): boolean {
    if (Array.isArray(cause?.errors) && cause.errors.length > 0) return cause.errors.every((e: Cause) => neverConnected(e));
    return cause?.syscall === 'connect' || cause?.syscall === 'getaddrinfo' || cause?.code === 'UND_ERR_CONNECT_TIMEOUT';
}

/** 연결된 뒤에 끊긴 HTTP 호출인가 — 까닭을 모르면 그렇다고 본다 */
export function isHttpCutAfterConnect(error: unknown): boolean {
    const e = error as { message?: unknown; cause?: Cause } | null | undefined;
    return (e?.message === 'fetch failed' || e?.message === 'terminated') && !neverConnected(e.cause);
}
