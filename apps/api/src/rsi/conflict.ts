/**
 * RSI API 의 409 — 화면이 문장이 아니라 코드로 까닭을 안다. 코드는 `RSI_` 에 까닭의 이름을 대문자로 붙인 것이고,
 * 후보에 대한 결정에서는 그 이름이 상세의 `actions.<동작>.blocked_by` 와 같다. kill-switch 의 것은 rsi/kill-switch 가 던진다(ENGAGED·FORCED).
 *
 * @module rsi/conflict
 */
import { AppError } from '../utils/error-handler';

/** 후보에 지금 할 수 없는 까닭 — 상세의 actions 가 쓴다 */
export const BLOCKED_BY = [
    'not_judged', 'gate_not_passed', 'judgment_outdated', 'judgment_current', 'not_critiqued', 'critique_rejected', 'already_critiqued', 'no_critic_model', 'own_candidate', 'writer_deleted', 'kind_not_supported', 'scope_not_supported', 'expired', 'already_decided', 'not_approved',
    'widest', 'narrowest', 'paused', 'not_paused', 'kill_switch', 'injection_off',
] as const;
export type BlockedBy = typeof BLOCKED_BY[number];

/** blocked_by 에 없는 까닭 — changed 는 화면을 연 뒤에 바뀐 것이라 다시 불러오면 풀린다 */
export const CONFLICT_REASONS = [
    'changed', 'rubric_has_candidate', 'cycle_disabled', 'cycle_switched_off', 'cycle_same_model_critic', 'cycle_running', 'suggestion_decided', 'critique_running', 'canary_not_open', 'canary_collection_off', 'canary_notice_unseen', 'notice_outdated', 'notice_off',
] as const;
export type ConflictReason = Exclude<BlockedBy, 'kill_switch'> | typeof CONFLICT_REASONS[number];

/** SQL 이 거절해 까닭을 모르는 것 — API 가 내보내기 전에 explainConflict(rsi/review)가 지금 상태에서 찾아 바꾼다 */
const UNEXPLAINED = 'RSI_REFUSED';
export const isUnexplained = (e: unknown): e is AppError => e instanceof AppError && e.code === UNEXPLAINED;
export const refused = (message: string): AppError => new AppError(message, 409, true, UNEXPLAINED);

export const rsiConflict = (reason: ConflictReason, message: string): AppError => new AppError(message, 409, true, `RSI_${reason.toUpperCase()}`);
