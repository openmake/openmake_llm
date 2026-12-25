/**
 * 짝지은 비교 (RSI-A) — PURE, 무-LLM, 결정적.
 *
 * 두 셀(또는 조건)의 케이스별 통과 비율(caseId → 0~1)을 같은 케이스끼리 짝지어 차이(후보 − 기준)를 내고,
 * 케이스를 복원 추출하는 부트스트랩으로 평균 차의 95% 구간을 구한다. 구간이 0 을 포함하면 `no-change` —
 * 30건 중 1건 차이(3%p)처럼 잡음 안의 변화를 회귀·향상으로 읽지 않기 위해서다. 시드가 고정이라 같은 입력은 같은 구간이다.
 *
 * @module evaluation/paired-comparison
 */

import { BOOTSTRAP_ITERS_DEFAULT, bootstrapMeanInterval, CI_TAIL } from '../utils/bootstrap';

/** 고정 시드 — 같은 입력이면 같은 구간 */
const BOOTSTRAP_SEED_DEFAULT = 20261104;

export type PairedVerdict = 'improved' | 'regressed' | 'no-change';

export interface PairedComparison {
    /** 짝지은(공통) 케이스 수 */
    cases: number;
    /** 케이스별 (후보 − 기준) 통과 비율 차이의 평균 (−1~1) */
    meanDiff: number;
    /** 평균 차의 부트스트랩 구간 [하한, 상한] — tail 을 주지 않으면 95% */
    ci: [number, number];
    verdict: PairedVerdict;
    /** 한쪽에만 있어 비교에서 뺀 케이스 id (정렬) */
    excluded: string[];
    /** 케이스 집합 불일치 등 사유 */
    note?: string;
}

/** 되풀이 수 — env `OMK_EVAL_BOOTSTRAP_ITERS` 로 덮는다 */
export function bootstrapIterations(): number {
    const v = Number(process.env.OMK_EVAL_BOOTSTRAP_ITERS);
    return process.env.OMK_EVAL_BOOTSTRAP_ITERS && Number.isInteger(v) && v > 0 ? v : BOOTSTRAP_ITERS_DEFAULT;
}

const mean = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;

export function comparePaired(
    baseline: Readonly<Record<string, number>>,
    candidate: Readonly<Record<string, number>>,
    /** tail 은 한쪽 꼬리 확률 — 여러 비교를 한꺼번에 할 때 좁혀 쓴다. 생략하면 95% 구간이다 */
    opts: { iterations?: number; seed?: number; tail?: number } = {},
): PairedComparison {
    if (opts.iterations !== undefined && opts.iterations < 1) throw new Error(`iterations 는 1 이상이어야 합니다: ${opts.iterations}`);
    const tail = opts.tail ?? CI_TAIL;
    if (!(tail > 0 && tail < 0.5)) throw new Error(`tail 은 0 과 0.5 사이여야 합니다: ${tail}`);
    const shared = Object.keys(baseline).filter((id) => id in candidate).sort();
    const excluded = [...Object.keys(baseline).filter((id) => !(id in candidate)), ...Object.keys(candidate).filter((id) => !(id in baseline))].sort();
    if (shared.length === 0) return { cases: 0, meanDiff: 0, ci: [0, 0], verdict: 'no-change', excluded, note: '공통 케이스가 없어 비교할 수 없습니다' };
    const note = excluded.length ? `케이스 불일치 — 교집합 ${shared.length}건만 비교 (제외 ${excluded.length}건: ${excluded.join(', ')})` : undefined;

    const diffs = shared.map((id) => candidate[id] - baseline[id]);
    const iterations = opts.iterations ?? bootstrapIterations();
    const [lo, hi] = bootstrapMeanInterval(diffs, { seed: opts.seed ?? BOOTSTRAP_SEED_DEFAULT, iterations, tail });
    const verdict: PairedVerdict = lo > 0 ? 'improved' : hi < 0 ? 'regressed' : 'no-change';
    return { cases: shared.length, meanDiff: mean(diffs), ci: [lo, hi], verdict, excluded, ...(note ? { note } : {}) };
}

/** 표시용 — `-3.3%p [95% -8.0, +1.2]` */
export function formatPaired(p: Pick<PairedComparison, 'meanDiff' | 'ci'>): string {
    const pp = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`;
    return `${pp(p.meanDiff)}%p [95% ${pp(p.ci[0])}, ${pp(p.ci[1])}]`;
}
