/**
 * 응답 본문을 상한까지만 읽는다 — content-length 를 믿지 않는다.
 *
 * @module agents/git-ingest/capped-body
 */

/** `label` 은 넘었을 때의 오류 머리(`CODE: 무엇`) */
export async function readBodyCapped(res: Response, max: number, label: string): Promise<Uint8Array> {
    const declared = parseInt(res.headers.get('content-length') || '0', 10);
    if (declared > max) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error(`${label} content-length ${declared} > ${max}`);
    }
    if (!res.body) return new Uint8Array(0);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) {
            await reader.cancel().catch(() => undefined);
            throw new Error(`${label} > ${max}`);
        }
        chunks.push(value);
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.byteLength; }
    return out;
}
