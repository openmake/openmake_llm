/**
 * 외부 role 모델의 호출 한도 초과(429) 대기 — 전환 결정(role-client decideSwitch) 전에 정해진 만큼 기다려 다시 부른다.
 *
 * 분당 호출 한도처럼 잠깐이면 풀리는 한도에 "로컬로 바꿀까요" 질문(ask)이나 자동 전환(auto)이 바로 뜨지 않게 한다
 * (role-model-switch 추가 지시, 2026-12-18). 스로틀 프록시(llm/external-throttle)가 호출 안에서 짧게 재시도한 뒤에도
 * 429 면 여기서 더 길게 기다린다.
 * - 잔액·월 한도 소진(insufficient_quota·잔액 부족 문구·INSUFFICIENT_CREDIT)은 기다려도 풀리지 않는다 — 기다리지 않는다.
 *   구분할 수 없으면 기다린다.
 * - Retry-After 가 있으면 그 값을 존중한다. 남은 대기 상한보다 길면 기다리지 않는다(창이 열리기 전에 상한에 닿는다).
 * - 대기 합계는 이 턴 호출 시작부터 TURN_RATE_LIMIT_WAIT_TOTAL_MS(스로틀 재시도 시간 포함), 작업 시간 예산 안에서만.
 *
 * @module services/agent-task/rate-limit-wait
 */
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { retryAfterMs } from '../../llm/external-throttle';
import { isLastingQuotaError } from '../../providers/openai-compat-errors';

/**
 * PURE: 이번 429 에 기다릴 시간(ms) — null 이면 기다리지 않고 전환 결정으로 간다. 0 은 곧바로 다시 부른다(Retry-After: 0).
 * @param s.waits 이 호출에서 이미 기다린 횟수
 * @param s.elapsedMs 이 턴 호출 시작부터 지난 시간(스로틀 재시도 포함)
 * @param s.budgetLeftMs 남은 작업 시간 예산(모르면 생략)
 */
export function rateLimitWaitMs(err: unknown, s: { waits: number; elapsedMs: number; budgetLeftMs?: number }): number | null {
    const L = AGENT_TASK_LIMITS;
    // 비교는 부정형으로 — 상한이 숫자가 아니면(설정 누락) 기다리지 않는다(무한 대기 고리 방지)
    if (!(s.waits < L.TURN_RATE_LIMIT_WAIT_MAX) || isLastingQuotaError(err)) return null;
    const left = Math.min(L.TURN_RATE_LIMIT_WAIT_TOTAL_MS - s.elapsedMs, s.budgetLeftMs ?? Number.POSITIVE_INFINITY);
    const hinted = retryAfterMs(err);
    if (!(left > 0) || (hinted !== undefined && hinted > left)) return null;
    const wait = Math.min(hinted ?? L.TURN_RATE_LIMIT_WAIT_BASE_MS * 2 ** s.waits, left);
    return Number.isFinite(wait) ? wait : null;
}
