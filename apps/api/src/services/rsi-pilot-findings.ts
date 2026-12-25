/**
 * 관리자 화면의 평가 결과에 싣는 것 — 탐색의 고칠 여지와, 그 탐색으로 봉인을 열 조건이 맞는지. 저장된 평가 기록에서 그때그때 셈하므로 지난 평가에도 나온다.
 *
 * 셈은 평가 실행기와 같은 함수(evaluation/rsi 의 headroom·pilot-stop·opening-conditions)가 한다. src/rsi 는 평가기 안쪽을 부를 수 없어(evaluation/rsi/README.md 의 "봉인 경계") 경로와 저장소 사이인 여기에 둔다.
 * 봉인 케이스를 여는 모듈(staged-evaluation 등)은 서버에 싣지 않는다 — 다른 모듈을 거쳐 닿아도 evaluation/rsi/__tests__/access-boundary.test.ts 가 실패한다.
 *
 * @module services/rsi-pilot-findings
 */
import { isDeepStrictEqual } from 'util';
import type { Pool } from 'pg';
import { RSI_GATE, RSI_OPENING } from '../config/rsi-gate';
import type { RsiEvaluationRow } from '../data/repositories/rsi-evaluation-repository';
import { RsiReviewRepository } from '../data/repositories/rsi-review-repository';
import { noHeadroomReason, pilotHeadroom } from '../evaluation/rsi/headroom';
import { openingConditions, PILOT_PASSED } from '../evaluation/rsi/opening-conditions';
import { pilotRefusalReason, pilotStop, type PilotRule } from '../evaluation/rsi/pilot-stop';
import { readRing0Hash } from '../rsi/gate-runner';

export type OpeningConditionId = 'pilot_passed' | 'baseline_accuracy' | 'cost_growth' | 'ring0';

/** 조건의 이름 → 화면이 제 말로 옮길 코드 */
const CONDITION_IDS: Readonly<Record<string, OpeningConditionId>> = {
    [PILOT_PASSED]: 'pilot_passed', '탐색 기준 정답률': 'baseline_accuracy', '탐색 토큰·지연 증가': 'cost_growth', 'Ring 0 해시': 'ring0',
};

type PilotRow = Pick<RsiEvaluationRow, 'runId' | 'metrics' | 'caseResults' | 'protocol' | 'protocolHash'>;
const HASH_SHOWN = 12;

/** 탐색을 시작할 때 등록한 통과 기준. 등록하지 않은 기록이면 null — 지금의 기본값으로 지난 탐색을 다시 판정하지 않는다 */
function ruleOf({ protocol }: Pick<PilotRow, 'protocol'>): PilotRule | null {
    const { minNetFixes, minSignal } = (protocol.pilot ?? {}) as Partial<Record<keyof PilotRule, unknown>>;
    return typeof minNetFixes === 'number' && typeof minSignal === 'number' ? { minNetFixes, minSignal } : null;
}

/** PURE: 이 탐색에서 고칠 수 있었던 케이스 수. 점수를 낸 케이스가 없거나, 통과 기준을 등록하지 않은 기록이면 null */
export function headroomItem(pilot: Pick<PilotRow, 'caseResults' | 'protocol'>) {
    const rule = ruleOf(pilot);
    const h = rule && pilotHeadroom(pilot.caseResults, rule.minNetFixes);
    // 맞힌 횟수를 적지 않은 기록이면 비율을 낼 수 없다 — JSON 에서 null 이 되는 수를 싣지 않는다
    return h && Number.isFinite(h.baselineAccuracy) ? { cases: h.cases, fixable_cases: h.fixableCases, baseline_accuracy: h.baselineAccuracy, needed_net_fixes: h.neededNetFixes, reason: noHeadroomReason(h) } : null;
}

/** 이 탐색이 어느 계획의 것인가 — 평가 명령이 찍는 "프로토콜 해시" 의 앞부분과, 그 계획이 봉인을 잴 모델 */
function planItem({ protocol, protocolHash }: PilotRow) {
    const { id, version } = ((protocol.holdout as { model?: { id?: unknown; version?: unknown } } | undefined)?.model ?? {});
    return { protocol_hash: protocolHash.slice(0, HASH_SHOWN), sealed_model: typeof id === 'string' && typeof version === 'string' ? { id, version } : null };
}

/** PURE: 이 탐색과 같은 계획으로 끝낸 탐색의 수(자신도 센다). 예산만 올려 다시 등록한 것은 실행기처럼 같은 계획으로 본다 */
export function samePlanPilots(pilot: Pick<RsiEvaluationRow, 'modelId' | 'protocol'>, pilots: ReadonlyArray<Pick<RsiEvaluationRow, 'modelId' | 'protocol'>>): number {
    const plan = (row: Pick<RsiEvaluationRow, 'protocol'>) => ({ ...row.protocol, budgetTokens: null, groupBudgetTokens: null });
    return pilots.filter((p) => p.modelId === pilot.modelId && isDeepStrictEqual(plan(p), plan(pilot))).length;
}

/** PURE: 이 탐색으로 지금 봉인을 열 조건이 맞는가. 통과 기준을 등록하지 않은 기록이면 null */
export function openingItem(pilot: PilotRow, ring0Hash: string | null, finishedPilots = 1) {
    const rule = ruleOf(pilot);
    if (!rule) return null;
    // 서버에 매니페스트가 없으면 "바뀌었다" 가 아니라 모르는 것이다
    const notChecked: OpeningConditionId[] = ring0Hash === null ? ['ring0'] : [];
    const stop = pilotStop(pilot.metrics, rule);
    return {
        plan: planItem(pilot), same_plan_pilots: finishedPilots,
        // 조건의 글(detail)은 한국어뿐이다 — 화면이 다른 언어로 적을 수 있게 통과하지 못한 까닭을 코드와 수로도 준다
        pilot_stop: stop && { code: stop.code, measured: stop.measured, needed: stop.needed },
        conditions: openingConditions({ pilot, finishedPilots, pilotRefusal: pilotRefusalReason(pilot, rule), ring0Hash }).map(({ name, met, detail }) => ({ id: CONDITION_IDS[name], met, detail }))
            .filter(({ id }) => !notChecked.includes(id)),
        limits: { baseline_accuracy: RSI_OPENING.MAX_PILOT_BASELINE_ACCURACY, tokens_delta: RSI_GATE.MAX_TOKENS_DELTA, latency_delta: RSI_GATE.MAX_LATENCY_DELTA },
        not_checked: notChecked,
    };
}

/**
 * 평가 목록의 끝낸 탐색에 고칠 여지(headroom)를, 마지막 탐색에는 봉인을 열 조건(opening)도 더한다. 그 밖의 평가는 그대로다.
 * 봉인 평가가 하나라도 있으면 조건은 싣지 않는다 — 이미 연 것을 두고 열 수 있는지 묻지 않는다. 후보를 한 번도 돌리지 못한 봉인도 센다(평가 명령은 세지 않는다).
 * 조건은 어느 계획의 탐색이든 마지막 것으로 셈한다. 평가 명령은 지금 등록하는 계획과 같은 탐색만 보므로 최종 판정은 그쪽이다.
 * 받은 목록에 끝낸 것으로 적힌 탐색만 읽는다 — 그사이 끝난 것이 섞이면 목록과 조건이 다른 때의 것이 된다.
 */
export async function withPilotFindings<E extends { run_id: string; split: string; status: string }>(pool: Pool, candidateId: string, evaluations: readonly E[]) {
    const finished = evaluations.filter((e) => e.split === 'pilot' && e.status === 'completed').map((e) => e.run_id);
    const pilots = finished.length ? await new RsiReviewRepository(pool).listFinishedPilots(candidateId, finished) : [];
    const last = evaluations.some((e) => e.split === 'sealed') ? undefined : pilots.at(-1);
    const ring0Hash = last ? await readRing0Hash() : null;
    return evaluations.map((e) => {
        const pilot = e.split === 'pilot' ? pilots.find((p) => p.runId === e.run_id) : undefined;
        const headroom = pilot && headroomItem(pilot);
        const opening = pilot && pilot === last ? openingItem(pilot, ring0Hash, samePlanPilots(pilot, pilots)) : null;
        return { ...e, ...(headroom ? { headroom } : {}), ...(opening ? { opening } : {}) };
    });
}
