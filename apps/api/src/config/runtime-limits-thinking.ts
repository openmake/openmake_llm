/**
 * 런타임 제한값 — 추론 상한. 공개 진입점은 config/runtime-limits(이 파일을 re-export).
 *
 * @module config/runtime-limits-thinking
 */

/**
 * 추론만 이어지는 호출의 상한(글자) — 본문도 도구 호출도 없이 추론만 쌓이면 그 호출을 끊고 도구·추론 없이 한 번 다시 답하게 한다.
 * 시간이 아니라 글자로 재는 까닭: 추론 요약만 드문드문 보내는 모델은 오래 걸려도 정상이고, 끝나지 않는 추론은 양으로 드러난다.
 * 0 은 끔. 사용자가 추론을 켠 턴은 따로 더 크게 둔다.
 * 답을 내지 못한 턴의 실측이 1만 8천~2만 7천 자라 그보다 넉넉히 둔다 — 길게 생각한 뒤 답하거나 도구를 부르는 정상 턴을 끊지 않는 쪽이 먼저다.
 */
export const CHAT_THINKING_ONLY = {
    /** CHAT_THINKING_ONLY_MAX_CHARS */
    MAX_CHARS: parseInt(process.env.CHAT_THINKING_ONLY_MAX_CHARS || '60000', 10),
    /** 사용자가 추론을 켠 턴. CHAT_THINKING_ONLY_MAX_CHARS_REQUESTED */
    MAX_CHARS_REQUESTED: parseInt(process.env.CHAT_THINKING_ONLY_MAX_CHARS_REQUESTED || '120000', 10),
} as const;

/** 모델이 보내는데 화면에 나오는 글이 없을 때, 이만큼 이어지면 만드는 중이라고 알린다(ms) — 짧은 도구 호출마다 문구가 깜빡이지 않을 만큼 */
export const GENERATION_PROGRESS_QUIET_MS = 1_500;
