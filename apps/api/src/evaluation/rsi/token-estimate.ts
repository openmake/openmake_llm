/**
 * 끝까지 받지 못한 호출이 쓴 토큰의 어림 — 두 팔의 비용 비교에 들어가므로 채점기(Ring 0)의 일부다.
 *
 * 글자 종류별 값은 라우팅용 추정기(llm/model-pool)에서 베꼈다. 가져다 쓰지 않는다 — 그쪽은 Ring 0 이 아니라서, 가중치를 바꾸면 평가의 토큰
 * 수가 해시는 그대로인 채 바뀐다. 두 곳이 갈라지면 시험이 알려 주고, 여기를 따라 바꿀지는 따로 정한다.
 *
 * @module evaluation/rsi/token-estimate
 */
import type { ChatMessage } from '../../llm/types';

/** 메시지마다 붙는 역할·구분 토큰 */
const TOKENS_PER_MESSAGE = 4;
const TOKENS_PER_IMAGE = 1500;

/**
 * 도구 정의·도구 호출 인자·도구 결과에 곱하는 값 — 글자로 세는 어림은 산문에서는 실제보다 조금 크지만 JSON 에서는 실제의 61% 만 나온다
 * (llm/exact-tokenizer 의 실측). 도구 결과는 모양을 가리지 않는다 — 앞에 글이 붙은 JSON·XML·로그를 놓쳐 모자라는 것보다 산문에서 넘치는 쪽이 낫다.
 * base64·hex 처럼 병합되지 않는 글은 이래도 모자랄 수 있다.
 */
const STRUCTURED_FACTOR = 1.7;

/** 한글·한자·가나·전각 1, ASCII 0.25, 나머지 0.5 에 5% 를 더한다 */
export function estimateText(text: string): number {
    let tokens = 0;
    for (const ch of text) {
        const code = ch.codePointAt(0) ?? 0;
        const wide = (code >= 0xAC00 && code <= 0xD7A3) || (code >= 0x3040 && code <= 0x9FFF) || (code >= 0xFF00 && code <= 0xFFEF);
        tokens += wide ? 1 : code < 0x80 ? 0.25 : 0.5;
    }
    return Math.ceil(tokens * 1.05);
}

const estimateStructured = (text: string): number => Math.ceil(estimateText(text) * STRUCTURED_FACTOR);

function estimateMessage({ role, content, images, tool_calls }: ChatMessage): number {
    const text = content || '';
    return TOKENS_PER_MESSAGE + (images?.length ?? 0) * TOKENS_PER_IMAGE
        + (role === 'tool' ? estimateStructured(text) : estimateText(text))
        + (tool_calls?.length ? estimateStructured(JSON.stringify(tool_calls)) : 0);
}

/** 보낸 글과 도구 정의, 받은 데까지의 글. 받다 만 도구 호출은 보이지 않아 빠진다 */
export function estimateCall(messages: readonly ChatMessage[], tools: unknown, received: string): number {
    return messages.reduce((n, m) => n + estimateMessage(m), 0) + (tools ? estimateStructured(JSON.stringify(tools)) : 0) + estimateText(received);
}
