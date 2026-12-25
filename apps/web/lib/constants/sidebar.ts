/**
 * @module lib/constants/sidebar
 * @description 사이드바 상수 (No-Hardcoding L2).
 */

/** "최근 대화"에 보이는 대화 수 — 더 오래된 대화는 "모두 보기"(/history). */
export const SIDEBAR_RECENT_LIMIT = 20;

/** 폴더를 펼쳤을 때 읽어 오는 대화 수 — 더 있으면 "N개 더"로 /history 를 가리킨다. */
export const SIDEBAR_FOLDER_PREVIEW_LIMIT = 20;

/** 폴더 이름 상한(자) — 서버 CONVERSATION_LIMITS.FOLDER_NAME_MAX_CHARS 와 같다. */
export const CONVERSATION_FOLDER_NAME_MAX_CHARS = 64;

/** 사이드바 사용량 막대 — 이 비율(%)부터 경고색, 다음 값부터 위험색. 사용량 화면(QuotaBar)과 같은 경계. */
export const SIDEBAR_USAGE_WARN_PCT = 70;
export const SIDEBAR_USAGE_DANGER_PCT = 90;

/** 사이드바 사용량 요약을 다시 읽기까지(ms) — 답변이 끝날 때도 다시 읽는다. */
export const SIDEBAR_USAGE_STALE_MS = 60_000;

/** 사이드바 승인 대기 합계를 다시 세는 주기(ms). */
export const SIDEBAR_APPROVALS_POLL_MS = 30_000;

/** 자기 개선에서 확인하지 않은 일을 다시 묻는 주기(ms) — 서버의 카나리 감시도 5분마다 돈다. */
export const RSI_EVENTS_POLL_MS = 5 * 60_000;
