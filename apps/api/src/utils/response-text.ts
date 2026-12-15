/**
 * HTTP 응답 본문 → 글자 — 페이지가 선언한 문자셋으로 푼다 (2026-12-15).
 *
 * `Response.text()` 는 늘 UTF-8 로 풀어 EUC-KR 같은 페이지(국내 관공서·언론 일부)가 깨진 글자로 모델에 갔다.
 * 순서: Content-Type 의 charset → HTML 앞부분의 `<meta charset>` → UTF-8. 본문은 상한까지만 읽는다.
 * extract_webpage(tools/web-search/page-reader)와 web_scrape(utils/web-scraper)가 함께 쓴다.
 *
 * @module utils/response-text
 */

/** Content-Type 의 charset 매개변수 */
const CONTENT_TYPE_CHARSET = /charset\s*=\s*"?([\w.:-]+)/i;
/** HTML 앞부분의 문자셋 선언 — `<meta charset="euc-kr">` 와 `<meta http-equiv="Content-Type" content="text/html; charset=euc-kr">` */
const META_CHARSET = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i;
/** 문자셋 선언을 찾는 앞부분 바이트 — 선언은 `<head>` 맨 앞에 온다 */
const CHARSET_SNIFF_BYTES = 4096;

/** 문자셋 이름이 TextDecoder 가 아는 것이면 그 정식 이름, 아니면 undefined */
function knownCharset(label: string | undefined): string | undefined {
    if (!label) return undefined;
    try {
        return new TextDecoder(label).encoding;
    } catch {
        return undefined;
    }
}

/** 바이트를 글자로 — Content-Type 의 charset → HTML 의 `<meta charset>` → UTF-8 */
export function decodeBody(bytes: Uint8Array, contentType: string): string {
    const declared = knownCharset(CONTENT_TYPE_CHARSET.exec(contentType)?.[1]);
    if (declared) return new TextDecoder(declared).decode(bytes);
    // 선언 자체는 ASCII 라 앞부분을 latin1 로 풀어 찾는다(어느 문자셋이든 ASCII 구간은 같다)
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, CHARSET_SNIFF_BYTES));
    return new TextDecoder(knownCharset(META_CHARSET.exec(head)?.[1]) ?? 'utf-8').decode(bytes);
}

/** 본문 바이트를 상한까지만 읽는다 — 넘으면 나머지는 받지 않고 끊는다 */
async function readCappedBytes(reader: ReadableStreamDefaultReader<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
    }
    if (size >= maxBytes) await reader.cancel().catch(() => undefined);
    const bytes = new Uint8Array(Math.min(size, maxBytes));
    let at = 0;
    for (const chunk of chunks) {
        if (at >= bytes.length) break;
        const take = chunk.subarray(0, bytes.length - at);
        bytes.set(take, at);
        at += take.length;
    }
    return bytes;
}

/**
 * 응답 본문을 선언된 문자셋으로 푼 글자. maxBytes 를 주면 그만큼만 읽는다.
 * 본문 스트림도 arrayBuffer 도 없는 응답(시험 대역 등)은 `text()` 로 — 종전 동작.
 */
export async function readResponseText(response: Response, maxBytes = Number.POSITIVE_INFINITY): Promise<string> {
    const contentType = response.headers?.get?.('content-type') ?? '';
    const reader = response.body?.getReader?.();
    if (reader) return decodeBody(await readCappedBytes(reader, maxBytes), contentType);
    if (typeof response.arrayBuffer === 'function') {
        const bytes = new Uint8Array(await response.arrayBuffer());
        return decodeBody(Number.isFinite(maxBytes) ? bytes.subarray(0, maxBytes) : bytes, contentType);
    }
    return response.text();
}
