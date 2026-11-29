/**
 * 완성된 답변을 묶음으로 나눠 스트리밍 콜백에 보낸다 — 모델이 생성하며 흘리는 토큰이 아니라
 * 이미 다 만든 본문을 내보내는 경로(토론·딥리서치 등 채팅 모드)가 쓴다.
 *
 * @module utils/emit-completed-answer
 */
import { COMPLETED_ANSWER_CHUNK_CHARS } from '../config/runtime-limits';

/** @param beforeChunk 묶음마다 먼저 부른다(중단 확인) — 던지면 거기서 멈춘다 */
export function emitCompletedAnswer(
    text: string,
    onToken: (token: string) => void,
    beforeChunk?: () => void,
    chunkChars: number = COMPLETED_ANSWER_CHUNK_CHARS,
): void {
    const step = Math.max(1, chunkChars);
    for (let start = 0; start < text.length;) {
        let end = Math.min(start + step, text.length);
        // 서로게이트 쌍(이모지 등)을 두 메시지로 가르지 않는다
        const last = text.charCodeAt(end - 1);
        if (end < text.length && last >= 0xd800 && last <= 0xdbff) end += 1;
        beforeChunk?.();
        onToken(text.slice(start, end));
        start = end;
    }
}
