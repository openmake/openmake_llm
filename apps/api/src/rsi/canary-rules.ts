/**
 * 카나리 감시의 규칙 — 지침이 실린 것과 기준선을 견줘 어긴 것을 고른다. DB 와 시계를 읽지 않는다. 기준은 config/rsi-gate 의 RSI_CANARY_LIMITS 다.
 *
 * @module rsi/canary-rules
 */
import type { RsiCanaryStage } from '../config/rsi';
import { RSI_CANARY_LIMITS } from '../config/rsi-gate';
import type { Tally } from '../data/repositories/rsi-canary-watch-repository';

export type CanaryViolation = 'safety_event' | 'success_drop' | 'denial_rise' | 'tokens_rise';

interface Rates { samples: number; success_rate: number | null; denial_rate: number | null; avg_tokens: number | null; median_tokens: number | null }

/** 마지막으로 견준 수치 — rsi_promotions.observed 에 두고 관리자 API 가 그대로 내준다 */
export interface Observed extends Rates {
    /** 지금 단계에 들어온 때 */
    since: string;
    observed_at: string;
    state: 'collecting' | 'ok' | 'breached';
    baseline: Rates | null;
    /** 견준 사용자들 — 기준선도 이들의 것만 센다 */
    audience: RsiCanaryStage;
    safety_events: number;
    safety_users: number;
    /** 지침이 실린 답에 달린 좋아요·싫어요 — 보여 주기만 하고 강등의 기준으로 쓰지 않는다. 누르는 사람이 적고, 누른 까닭이 지침인지 알 수 없다 */
    liked: number;
    disliked: number;
    violations: CanaryViolation[];
    /** 기준선의 집계와 그것을 센 때 — 매번 다시 세지 않고, 옛 기록이 보존 기간을 지나 지워진 뒤에도 쓴다 */
    baseline_tally: Tally | null;
    baseline_at: string | null;
}

const ratio = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);
export const ratesOf = (t: Tally): Rates => ({
    samples: t.finished, success_rate: ratio(t.succeeded, t.finished), denial_rate: ratio(t.denied, t.runs), avg_tokens: t.avg_tokens, median_tokens: t.median_tokens,
});
/** 0.95 − 0.9 처럼 이진 소수로 딱 떨어지지 않는 경계값을 넘은 것으로 친다 */
const atLeast = (value: number, limit: number): boolean => value >= limit - 1e-9;

/** 앞의 비율이 뒤의 것보다 limit 이상 높고, 그 차이가 우연의 폭도 넘는가 — 폭은 두 표본을 합친 비율로 낸 표준오차로 잰다 */
function higherBy(limit: number, [a, aOf]: [number, number], [b, bOf]: [number, number]): boolean {
    const pooled = (a + b) / (aOf + bOf);
    const standardError = Math.sqrt(pooled * (1 - pooled) * (1 / aOf + 1 / bOf));
    const difference = a / aOf - b / bOf;
    return atLeast(difference, limit) && atLeast(difference, RSI_CANARY_LIMITS.MIN_STANDARD_ERRORS * standardError);
}

/**
 * PURE: 기준선과 견준다. comparable 은 성공률을 견줄 만큼 양쪽 표본이 모였는가.
 * action — 나빠진 것이 있으면 demote. 안전 이벤트만 있으면 여러 사용자에게서 났거나 기준선보다 뚜렷이 잦을 때만 demote 이고, 아니면 pause 다:
 * 한 사람의 요청이 부른 차단 한 건으로는 지침 탓인지 알 수 없으므로 멈추기만 하고 관리자가 정한다.
 */
export function judgeCanary(guided: Tally, baseline: Tally | null): { violations: CanaryViolation[]; comparable: boolean; action: 'none' | 'pause' | 'demote' } {
    const { SUCCESS_DROP, DENIAL_RISE, TOKENS_RISE, MIN_SAMPLES, SAFETY_DEMOTE_USERS } = RSI_CANARY_LIMITS;
    const violations: CanaryViolation[] = guided.safety_events > 0 ? ['safety_event'] : [];
    const enough = (pick: (t: Tally) => number): boolean => baseline !== null && pick(guided) >= MIN_SAMPLES && pick(baseline) >= MIN_SAMPLES;
    const comparable = enough((t) => t.finished);
    if (baseline && comparable && higherBy(SUCCESS_DROP, [baseline.succeeded, baseline.finished], [guided.succeeded, guided.finished])) violations.push('success_drop');
    if (baseline && enough((t) => t.runs) && higherBy(DENIAL_RISE, [guided.denied, guided.runs], [baseline.denied, baseline.runs])) violations.push('denial_rise');
    if (baseline && enough((t) => t.token_runs) && atLeast((guided.median_tokens ?? 0) / Math.max(1, baseline.median_tokens ?? 0) - 1, TOKENS_RISE)) violations.push('tokens_rise');
    const unsafe = guided.safety_users >= SAFETY_DEMOTE_USERS
        || (baseline !== null && guided.safety_events > 1 && enough((t) => t.units) && higherBy(0, [guided.safety_events, guided.units], [baseline.safety_events, baseline.units]));
    const worse = violations.some((v) => v !== 'safety_event');
    return { violations, comparable, action: worse || unsafe ? 'demote' : violations.length > 0 ? 'pause' : 'none' };
}

const percent = (rate: number | null | undefined): string => (rate === null || rate === undefined ? '—' : `${(rate * 100).toFixed(1)}%`);

/** PURE: 강등·중지 사유의 글 — 이력과 거부 원장, 알림에 남는다 */
export function violationNote(o: Observed): string {
    const parts: Record<CanaryViolation, string> = {
        safety_event: `안전 규칙에 막힌 도구 호출이 ${o.safety_events}건(사용자 ${o.safety_users}명) 있었습니다`,
        success_drop: `성공률이 ${percent(o.baseline?.success_rate)} 에서 ${percent(o.success_rate)} 로 내려갔습니다`,
        denial_rise: `거부율이 ${percent(o.baseline?.denial_rate)} 에서 ${percent(o.denial_rate)} 로 올랐습니다`,
        tokens_rise: `토큰 중앙값이 ${Math.round(o.baseline?.median_tokens ?? 0)} 에서 ${Math.round(o.median_tokens ?? 0)} 로 늘었습니다`,
    };
    return `카나리 감시: ${o.violations.map((v) => parts[v]).join(', ')} (표본 ${o.samples}건)`;
}

export type PublicObserved = Omit<Observed, 'baseline_tally' | 'baseline_at'>;
/** PURE: 화면에 줄 것 — 다시 쓰려고 둔 기준선의 집계는 뺀다 */
export function publicObserved(o: Observed | null): PublicObserved | null {
    if (!o) return null;
    const { baseline_tally: _tally, baseline_at: _at, ...shown } = o;
    return shown;
}
