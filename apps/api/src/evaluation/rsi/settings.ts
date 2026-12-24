/**
 * RSI 평가의 상수 — 분할 비율과 봉인 목표, 쌍 평가의 기본값.
 *
 * 이 값들은 검증기(Ring 0)의 일부다. RSI 가 스스로 바꿀 수 없고, 바꾸려면 사람이 PR 로 고친 뒤 분할 매니페스트를 다시 만든다.
 *
 * @module evaluation/rsi/settings
 */
import type { RsiSplit, RsiTaskType } from './split-types';

/** 분할 시드 — 바꾸면 처음부터 다시 나눌 때의 배정이 달라진다. 이미 배정된 케이스는 시드와 무관하게 제자리에 남는다 */
export const RSI_SPLIT_SEED = 'rsi-split-2026-12';

/** 층마다의 분할 비율(합 1) — RSI 프로토콜 3절의 기본 비율 */
export const RSI_SPLIT_RATIOS: Readonly<Record<RsiSplit, number>> = { pilot: 0.4, sealed: 0.4, anchor: 0.2 };

/**
 * 작업유형별 봉인 목표(합 150 — 개발계획서 Phase 2 "봉인 150건 이상, 작업유형별 층화").
 * 계획서가 부족하다고 짚은 에이전트 과제·도구 사용에 더 많이 둔다.
 */
export const RSI_SEALED_TARGETS: Readonly<Record<RsiTaskType, number>> = {
    'agent-task': 45,
    'chat-response': 35,
    'chat-tool-selection': 35,
    'chat-long-context': 5,
    'chat-multimodal': 10,
    safety: 20,
};

/** 쌍 평가의 기본값 — 실행할 때 바꾸면 프로토콜 해시가 달라져 다른 평가가 된다 */
export const RSI_EVAL_DEFAULTS = {
    /** 실행 순서·표본 시드·부트스트랩의 시드 */
    seed: 20261225,
    /** 탐색 소표본: 작업유형마다 이만큼 */
    pilotCasesPerTaskType: 6,
    pilotRepeats: 1,
    /** 봉인·앵커의 케이스당 반복 — RSI 프로토콜은 3 이상을 요구한다 */
    holdoutRepeats: 3,
    /** 후보 하나의 평가(탐색+봉인+앵커) 토큰 상한 — RSI 프로토콜 6절 */
    budgetTokens: 2_000_000,
    bootstrapIterations: 2_000,
    /** 재지 못한 짝(연결 오류·다른 모델)이 계획의 이 비율을 넘으면 결과를 쓰지 않는다 */
    maxExcludedRatio: 0.1,
} as const;
/** 봉인·앵커 반복의 하한 */
export const RSI_MIN_HOLDOUT_REPEATS = 3;
/** 후보 범위의 봉인 케이스가 이보다 적으면 점수가 좋아도 승격할 수 없다(RSI 프로토콜 5절) — 실행기는 알리기만 하고 판정은 승격 게이트가 한다 */
export const RSI_MIN_SEALED_CASES = 30;
/** 후보 지침의 글자 상한 */
export const RSI_CANDIDATE_MAX_CHARS = 8_000;
