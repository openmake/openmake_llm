/**
 * 관리자 화면의 평가 결과에 싣는 것 — 탐색의 고칠 여지와, 그 탐색으로 봉인을 열 조건이 맞는지. 저장된 평가 기록에서 그때그때 셈하므로 지난 평가에도 나온다.
 *
 * 셈은 평가 실행기와 같은 함수(evaluation/rsi 의 headroom·opening-conditions)가 한다. src/rsi 는 평가기 안쪽을 부를 수 없어(evaluation/rsi/README.md 의 "봉인 경계") 경로와 저장소 사이인 여기에 둔다.
 * 봉인 케이스를 여는 모듈(staged-evaluation 등)은 서버에 싣지 않는다 — 그래서 거기 있는 "탐색을 통과했는가" 는 판정하지 않고 not_checked 로 알린다.
 *
 * @module services/rsi-pilot-findings
 */
import type { Pool } from 'pg';
import { RSI_GATE, RSI_OPENING } from '../config/rsi-gate';
import type { RsiEvaluationRow } from '../data/repositories/rsi-evaluation-repository';
import { RsiReviewRepository } from '../data/repositories/rsi-review-repository';
import { noHeadroomReason, pilotHeadroom } from '../evaluation/rsi/headroom';
import { openingConditions, PILOT_PASSED } from '../evaluation/rsi/opening-conditions';
import { readRing0Hash } from '../rsi/gate-runner';

export type OpeningConditionId = 'pilot_passed' | 'baseline_accuracy' | 'cost_growth' | 'ring0';

/** 조건의 이름 → 화면이 제 말로 옮길 코드 */
const CONDITION_IDS: Readonly<Record<string, OpeningConditionId>> = {
    [PILOT_PASSED]: 'pilot_passed', '탐색 기준 정답률': 'baseline_accuracy', '탐색 토큰·지연 증가': 'cost_growth', 'Ring 0 해시': 'ring0',
};

type PilotRow = Pick<RsiEvaluationRow, 'runId' | 'metrics' | 'caseResults' | 'protocol'>;

/** PURE: 이 탐색에서 고칠 수 있었던 케이스 수. 점수를 낸 케이스가 없거나, 필요한 순고침 수를 등록하지 않은 기록이면 null */
export function headroomItem({ caseResults, protocol }: Pick<PilotRow, 'caseResults' | 'protocol'>) {
    const needed = (protocol.pilot as { minNetFixes?: unknown } | undefined)?.minNetFixes;
    const h = typeof needed === 'number' ? pilotHeadroom(caseResults, needed) : null;
    return h && { cases: h.cases, fixable_cases: h.fixableCases, baseline_accuracy: h.baselineAccuracy, needed_net_fixes: h.neededNetFixes, reason: noHeadroomReason(h) };
}

/** PURE: 이 탐색으로 지금 봉인을 열 수 있는가 — 서버가 볼 수 있는 조건만 */
export function openingItem(pilot: PilotRow, ring0Hash: string | null) {
    const conditions = openingConditions({ pilot, pilotRefusal: null, ring0Hash }).filter((c) => c.name !== PILOT_PASSED);
    return {
        conditions: conditions.map(({ name, met, detail }) => ({ id: CONDITION_IDS[name], met, detail })),
        limits: { baseline_accuracy: RSI_OPENING.MAX_PILOT_BASELINE_ACCURACY, tokens_delta: RSI_GATE.MAX_TOKENS_DELTA, latency_delta: RSI_GATE.MAX_LATENCY_DELTA },
        not_checked: [CONDITION_IDS[PILOT_PASSED]],
    };
}

/**
 * 평가 목록의 끝낸 탐색에 고칠 여지(headroom)를, 마지막 탐색에는 봉인을 열 조건(opening)도 더한다. 그 밖의 평가는 그대로다.
 * 봉인 평가가 하나라도 있으면 조건은 싣지 않는다 — 이미 연 것을 두고 열 수 있는지 묻지 않는다.
 */
export async function withPilotFindings<E extends { run_id: string; split: string }>(pool: Pool, candidateId: string, evaluations: readonly E[]) {
    const pilots = evaluations.some((e) => e.split === 'pilot') ? await new RsiReviewRepository(pool).listFinishedPilots(candidateId) : [];
    const last = evaluations.some((e) => e.split === 'sealed') ? undefined : pilots.at(-1);
    const ring0Hash = last ? await readRing0Hash() : null;
    return evaluations.map((e) => {
        const pilot = e.split === 'pilot' ? pilots.find((p) => p.runId === e.run_id) : undefined;
        const headroom = pilot && headroomItem(pilot);
        return { ...e, ...(headroom ? { headroom } : {}), ...(pilot && pilot === last ? { opening: openingItem(pilot, ring0Hash) } : {}) };
    });
}
