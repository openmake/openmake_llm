/**
 * 카나리 감시의 규칙 — 지침이 실린 것과 기준선을 견줘 어긴 것을 고른다. DB 와 시계를 읽지 않는다. 기준은 config/rsi-gate 의 RSI_CANARY_LIMITS 다.
 *
 * @module rsi/canary-rules
 */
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
    safety_events: number;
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

/** PURE: 기준선과 견준다. comparable 은 성공률을 견줄 만큼 양쪽 표본이 모였는가 */
export function judgeCanary(guided: Tally, baseline: Tally | null): { violations: CanaryViolation[]; comparable: boolean } {
    const { SUCCESS_DROP, DENIAL_RISE, TOKENS_RISE, MIN_SAMPLES } = RSI_CANARY_LIMITS;
    const violations: CanaryViolation[] = guided.safety_events > 0 ? ['safety_event'] : [];
    const enough = (pick: (t: Tally) => number): boolean => baseline !== null && pick(guided) >= MIN_SAMPLES && pick(baseline) >= MIN_SAMPLES;
    const comparable = enough((t) => t.finished);
    if (baseline && comparable && atLeast(baseline.succeeded / baseline.finished - guided.succeeded / guided.finished, SUCCESS_DROP)) violations.push('success_drop');
    if (baseline && enough((t) => t.runs) && atLeast(guided.denied / guided.runs - baseline.denied / baseline.runs, DENIAL_RISE)) violations.push('denial_rise');
    if (baseline && enough((t) => t.token_runs) && atLeast((guided.median_tokens ?? 0) / Math.max(1, baseline.median_tokens ?? 0) - 1, TOKENS_RISE)) violations.push('tokens_rise');
    return { violations, comparable };
}

const percent = (rate: number | null | undefined): string => (rate === null || rate === undefined ? '—' : `${(rate * 100).toFixed(1)}%`);

/** PURE: 강등 사유의 글 — 이력과 거부 원장, 알림에 남는다 */
export function violationNote(o: Observed): string {
    const parts: Record<CanaryViolation, string> = {
        safety_event: `안전 규칙에 막힌 도구 호출이 ${o.safety_events}건 있었습니다`,
        success_drop: `성공률이 ${percent(o.baseline?.success_rate)} 에서 ${percent(o.success_rate)} 로 내려갔습니다`,
        denial_rise: `거부율이 ${percent(o.baseline?.denial_rate)} 에서 ${percent(o.denial_rate)} 로 올랐습니다`,
        tokens_rise: `토큰 중앙값이 ${Math.round(o.baseline?.median_tokens ?? 0)} 에서 ${Math.round(o.median_tokens ?? 0)} 로 늘었습니다`,
    };
    return `카나리 감시: ${o.violations.map((v) => parts[v]).join(', ')} (표본 ${o.samples}건)`;
}

/** PURE: 화면에 줄 것 — 다시 쓰려고 둔 기준선의 집계는 뺀다 */
export function publicObserved(o: Observed | null): Omit<Observed, 'baseline_tally' | 'baseline_at'> | null {
    if (!o) return null;
    const { baseline_tally: _tally, baseline_at: _at, ...shown } = o;
    return shown;
}
