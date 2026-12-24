/**
 * RSI 평가의 상수 — 분할 비율과 봉인 목표.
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
