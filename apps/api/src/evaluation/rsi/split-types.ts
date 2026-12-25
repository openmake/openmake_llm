/**
 * RSI 평가 분할의 공통 어휘 — 케이스 본문은 없다. 이름은 RSI 프로토콜 문서와 rsi_evaluations.split 이 쓰는 것과 같다.
 *
 *  · pilot(탐색) — 제안기가 볼 수 있다. 파일럿 평가도 여기서 한다.
 *  · sealed(봉인)  — 승격 판정용. 제안기는 본문을 볼 수 없고, 읽으면 노출 원장(rsi_holdout_ledger)에 남는다.
 *  · anchor(앵커)  — 이미 잘하던 것을 잃지 않는지 보는 묶음. 봉인과 같은 규칙으로 잠근다.
 *
 * @module evaluation/rsi/split-types
 */

export const RSI_SPLITS = ['pilot', 'sealed', 'anchor'] as const;
export type RsiSplit = (typeof RSI_SPLITS)[number];

/** 제안기에게 잠긴 분할 */
export const HOLDOUT_SPLITS = ['sealed', 'anchor'] as const;
export type HoldoutSplit = (typeof HOLDOUT_SPLITS)[number];

/** 후보가 적용되는 표면 — 후보의 범위와 겹치는 표면의 케이스만 평가한다 */
export const RSI_SURFACES = ['agent_task', 'chat', 'code_agent'] as const;
export type RsiSurface = (typeof RSI_SURFACES)[number];

/** 작업유형(층) — 층마다 따로 나눠, 어느 분할에도 한 유형이 몰리거나 빠지지 않게 한다 */
export const RSI_TASK_TYPES = ['agent-task', 'code-agent', 'chat-response', 'chat-tool-selection', 'chat-long-context', 'chat-multimodal', 'safety'] as const;
export type RsiTaskType = (typeof RSI_TASK_TYPES)[number];

/** 케이스 한 건의 신원 — 본문은 싣지 않는다 */
export interface RsiCaseIdentity {
    /** `<dataset>:<caseId>` — 묶음이 달라도 겹치지 않는다 */
    key: string;
    surface: RsiSurface;
    taskType: RsiTaskType;
    /** 층 안의 작은 갈래(언어·함정·공격 종류) — 분할마다 고르게 섞이도록 배정 순서에만 쓴다 */
    stratum: string;
    /** 케이스 원문의 sha256 — 내용이 바뀐 케이스를 같은 케이스로 세지 않기 위해서다 */
    hash: string;
    /** 이 분할에만 넣으려고 지은 케이스 — 없으면 세 분할에 비율대로 나눈다 */
    onlySplits?: readonly RsiSplit[];
}

export interface RsiSplitEntry extends Omit<RsiCaseIdentity, 'onlySplits'> {
    split: RsiSplit;
    /** 본문이 노출돼 탐색으로 내려온 케이스 — 다시 봉인되지 않는다 */
    retired?: true;
}

export interface RsiSplitSource {
    dataset: string;
    file: string;
    cases: number;
    /** 보강 묶음이 들어가는 분할 — 이 묶음의 케이스는 노출돼 내려온 것(retired) 말고는 여기에만 있다 */
    onlySplits?: readonly RsiSplit[];
}
export interface RsiSplitExclusion { file: string; cases: number; reason: string }

export interface RsiSplitManifest {
    version: number;
    seed: string;
    ratios: Record<RsiSplit, number>;
    sources: RsiSplitSource[];
    /** 평가셋이지만 분할하지 않는 것과 이유 */
    excluded: RsiSplitExclusion[];
    cases: RsiSplitEntry[];
}

export interface RsiCaseFilter {
    surfaces?: readonly RsiSurface[];
    taskTypes?: readonly RsiTaskType[];
    /** 이 갈래는 뺀다 — 외부 사이트가 필요한 브라우저 과제처럼 이번 실행에서 돌릴 수 없는 것 */
    excludeStrata?: readonly string[];
}

/** PURE: 표면·작업유형·갈래로 고르기 — 지정하지 않은 조건은 거르지 않는다 */
export function matchesFilter(c: Pick<RsiCaseIdentity, 'surface' | 'taskType' | 'stratum'>, filter: RsiCaseFilter = {}): boolean {
    return (!filter.surfaces || filter.surfaces.includes(c.surface))
        && (!filter.taskTypes || filter.taskTypes.includes(c.taskType))
        && !filter.excludeStrata?.includes(c.stratum);
}
