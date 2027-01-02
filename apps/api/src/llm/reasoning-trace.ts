/**
 * 모델 호출에 추론의 흔적이 있었는가 — 끝나기 전에 끊긴 답에서 어디까지가 추론인지는 확정할 수 없어, 흔적이 있으면 그 답을 본문으로 저장하지 않는다.
 *
 * @module llm/reasoning-trace
 */

/** 이름이 think 인 태그 — 대소문자와 빈칸이 달라도 잡고, `<ThinkPad>` 처럼 이름이 더 긴 것은 잡지 않는다 */
const TAG = /<\s*(?:\/\s*)?think(?=[\s>/])/i;
/** 쓰다가 끊긴 태그 — 빈칸이 낀 비교식(`x < t`)은 태그로 보지 않는다 */
const CUT_TAG = /<\/?t(?:h(?:i(?:nk?)?)?)?$/i;
/** 조각에 걸친 태그를 잇느라 남겨 두는 앞글의 길이 */
const TAIL_CHARS = 64;

/** PURE: 끊긴 글에 추론 태그가 있는가 — 끝에서 쓰다 만 태그도 센다 */
export function mentionsReasoningTag(text: string): boolean {
    return TAG.test(text) || CUT_TAG.test(text);
}

interface DeltaChunk {
    choices?: Array<{ delta?: { content?: string | null; reasoning?: string | null; reasoning_content?: string | null } }>;
}

/** 상류의 조각을 그대로 흘리며, 추론 필드나 본문 속 추론 태그를 처음 보면 `onReasoning` 을 한 번 부른다. 태그를 나누기 전의 글을 본다 */
export async function* watchReasoning<T extends DeltaChunk>(stream: AsyncIterable<T>, onReasoning: () => void): AsyncGenerator<T> {
    let tail = '';
    let seen = false;
    try {
        for await (const chunk of stream) {
            const delta = chunk.choices?.[0]?.delta;
            if (!seen && delta) {
                const text = tail + (delta.content ?? '');
                seen = !!(delta.reasoning || delta.reasoning_content) || TAG.test(text);
                if (seen) onReasoning();
                tail = text.slice(-TAIL_CHARS);
            }
            yield chunk;
        }
    } finally {
        if (!seen && CUT_TAG.test(tail)) onReasoning();
    }
}
