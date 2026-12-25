import type { EmbedModelProblemReason, EmbedModelState } from "@openmake/shared-types";

/**
 * 임베딩 배정의 최근 상태 — 서버가 `text.embed` 항목(effective)에 싣는 `status`(공용 타입 EmbedModelStatus)를 읽는다.
 * 응답 모양을 아는 곳은 이 파일뿐이다. 칸이 없거나(옛 서버·관리자 전역 화면) 모르는 상태면 null 이고, 화면은 아무것도 그리지 않는다.
 */

// 공용 타입에 값이 늘면 여기서 타입 검사가 실패한다 — 문구와 함께 더한다
const STATES: Record<EmbedModelState, true> = {
  unknown: true, ok: true, blocked: true, resting: true, filling: true, budget_exhausted: true, too_large: true,
};
const REASONS: Record<EmbedModelProblemReason, true> = {
  key_rejected: true, forbidden: true, not_found: true, rate_limited: true, timeout: true, upstream_error: true,
};

export interface EmbedStatus {
  /** unknown = 최근에 부른 적이 없다(정상이라는 뜻이 아니다) · blocked = 사용자가 고쳐야 풀린다 · resting = 저절로 풀릴 수 있다 */
  state: EmbedModelState;
  /** blocked·resting 의 까닭 — 모르는 값이면 null */
  reason: EmbedModelProblemReason | null;
  /** 실패하기 시작한 때 */
  since: Date | null;
  /** blocked·resting: 이때까지 부르지 않는다(null 이면 다음에 쓸 때 다시 부른다) · budget_exhausted: 한도가 새로 시작하는 때 */
  until: Date | null;
  /** 도구 목록 채우기의 진행 — 말이 되지 않는 값(0개 가운데, 전체보다 많음)이면 null */
  fill: { done: number; total: number } | null;
  /** 채우기가 하루에 부를 수 있는 횟수와 쓴 횟수 */
  budget: { used: number; limit: number } | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const oneOf = <T extends string>(known: Record<T, true>, v: unknown): T | null => (typeof v === "string" && Object.hasOwn(known, v) ? (v as T) : null);
const time = (v: unknown): Date | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);

export function parseEmbedStatus(effective: unknown): EmbedStatus | null {
  const raw = isObject(effective) ? effective.status : null;
  if (!isObject(raw)) return null;
  const state = oneOf(STATES, raw.state);
  if (!state) return null;
  const { fill, budget } = raw;
  return {
    state,
    reason: oneOf(REASONS, raw.reason),
    since: time(raw.since),
    until: time(raw.until),
    fill:
      isObject(fill) && isCount(fill.done) && isCount(fill.total) && fill.total > 0 && fill.done <= fill.total
        ? { done: fill.done, total: fill.total }
        : null,
    budget: isObject(budget) && isCount(budget.used) && isCount(budget.limit) ? { used: budget.used, limit: budget.limit } : null,
  };
}
