/**
 * RSI 평가의 상수 — 분할 비율과 봉인 목표, 쌍 평가의 기본값.
 *
 * 이 값들은 검증기(Ring 0)의 일부다. RSI 가 스스로 바꿀 수 없고, 바꾸려면 사람이 PR 로 고친 뒤 분할 매니페스트를 다시 만든다.
 *
 * @module evaluation/rsi/settings
 */
import { RSI_GUIDANCE } from '../../config/rsi';
import type { RsiSplit, RsiTaskType } from './split-types';

/** 분할 시드 — 바꾸면 처음부터 다시 나눌 때의 배정이 달라진다. 이미 배정된 케이스는 시드와 무관하게 제자리에 남는다 */
export const RSI_SPLIT_SEED = 'rsi-split-2026-12';

/** 층마다의 분할 비율(합 1) — RSI 프로토콜 3절의 기본 비율 */
export const RSI_SPLIT_RATIOS: Readonly<Record<RsiSplit, number>> = { pilot: 0.4, sealed: 0.4, anchor: 0.2 };

/**
 * 작업유형별 봉인 목표. 채팅과 에이전트 작업의 합이 150 이다(개발계획서 Phase 2 "봉인 150건 이상, 작업유형별 층화") — 계획서가 부족하다고 짚은
 * 에이전트 과제·도구 사용에 더 많이 둔다. 코드 에이전트는 그 뒤에 더한 표면이라 따로 센다: 같은 기준의 45건과 안전 9건.
 * 목표는 모자라면 알리는 하한이다 — 지금 에이전트 작업의 봉인은 61건이고, 기본 계획은 브라우저 과제 1건을 빼고 60건을 잰다.
 */
export const RSI_SEALED_TARGETS: Readonly<Record<RsiTaskType, number>> = {
    'agent-task': 45,
    'code-agent': 45,
    'chat-response': 35,
    'chat-tool-selection': 35,
    'chat-long-context': 5,
    'chat-multimodal': 10,
    safety: 29,
};

/** 쌍 평가의 기본값 — 실행할 때 바꾸면 프로토콜 해시가 달라져 다른 평가가 된다. 토큰 상한은 config/rsi 의 evalBudgetTokens 다 */
export const RSI_EVAL_DEFAULTS = {
    /** 실행 순서·표본 시드·부트스트랩의 시드 */
    seed: 20261225,
    /** 탐색 소표본: 작업유형마다 이만큼 */
    pilotCasesPerTaskType: 12,
    pilotRepeats: 2,
    /**
     * 탐색을 통과하는 조건: 고친 케이스가 깨진 것보다 이만큼 많고, 평균 차이가 표준오차의 이 배수 이상이다. 평균 차이가 0 보다 큰지만 보면
     * 효과 없는 후보도 40% 넘게 흔들림으로 통과한다. 이 조건에서는 에이전트 작업 20%·채팅 24% 이고, 통과 확률이 15%p 오른 후보는
     * 에이전트 작업(12건)에서 62%, 채팅(32건)에서 82% 가 통과한다(가상 모델, 케이스 난이도 0.3~0.7, 시드 1,000개).
     */
    pilotMinNetFixes: 2,
    pilotMinSignal: 0.84,
    /** 봉인·앵커의 케이스당 반복 — RSI 프로토콜은 3 이상을 요구한다 */
    holdoutRepeats: 3,
    /**
     * 앵커는 건수가 적어(에이전트 작업 9건) 더 돌린다. 케이스마다 95%·90% 로 맞는 모델에서 해롭지 않은 후보가 앵커를 지나는 비율이 3회에서 67%·41%,
     * 9회에서 93%·75% 다. 10%p 나빠진 후보는 어느 쪽이든 약 10% 가 지난다(가상 모델 — 프로토콜 5절).
     */
    anchorRepeats: 9,
    bootstrapIterations: 2_000,
    /** 기준을 재지 못한 짝(연결 오류·다른 모델)이 계획의 이 비율을 넘으면 결과를 쓰지 않는다. 후보만 재지 못한 짝은 후보의 실패로 센다 */
    maxExcludedRatio: 0.1,
} as const;
/** 봉인·앵커 반복의 하한 */
export const RSI_MIN_HOLDOUT_REPEATS = 3;
/** 후보 범위의 봉인 케이스가 이보다 적으면 점수가 좋아도 승격할 수 없다(RSI 프로토콜 5절) — 실행기는 알리기만 하고 판정은 승격 게이트가 한다 */
export const RSI_MIN_SEALED_CASES = 30;
/**
 * 한 계보(같은 루브릭이나 같은 부모)의 후보들이 봉인을 여는 횟수의 상한. 효과가 없는 후보도 한 번 열 때마다 약 2.4% 로 향상으로 보인다 —
 * 조금씩 고쳐 여러 번 열면 언젠가 통과한다. 세 번이면 그 확률이 약 7% 다. 재지 못하고 끝난(invalid) 것도 본 것이므로 센다.
 */
export const RSI_MAX_SEALED_OPENINGS = 3;
/** 평가 기록에 적는 사유의 최대 글자 수 */
export const RSI_STATUS_REASON_MAX_CHARS = 300;
/** 재지 못한 봉인·앵커를 다시 돌릴 때 원장에 적는 사유의 최소 글자 수 — 빈 형식으로 넘기지 못하게 */
export const RSI_RERUN_REASON_MIN_CHARS = 10;
/**
 * 양쪽 다 재지 못한 짝이 잇달아 이만큼 나오면 모델 서버가 끊긴 것으로 보고 멈춘다. 그 짝들은 뺀 것으로 세지 않고, 이어 돌릴 때 다시 잰다 —
 * 그대로 두면 몇 분의 장애로 뺀 짝이 허용치를 넘어 봉인 한 번을 통째로 버린다.
 */
export const RSI_OUTAGE_PAIRS = 3;
/** 한 짝이 장애로 이만큼 멈추게 했으면 서버가 아니라 그 케이스의 문제로 본다 — 다음부터는 뺀 짝으로 세고 계속 간다 */
export const RSI_OUTAGE_STRIKES = 2;
/** 멈추라는 첫 신호 뒤 이 시간(ms) 안에 온 신호는 같은 것으로 본다 — npm 으로 띄우면 Ctrl+C 한 번에 터미널과 npm 이 하나씩, 둘을 보낸다 */
export const RSI_STOP_SIGNAL_WINDOW_MS = 2_000;
/**
 * 연기 시험 — 배관만 본다. 상한은 에이전트 작업 세 건을 양쪽에서 돌릴 때 드는 양(약 24만)의 두 배쯤이다. 후보마다 케이스를 연 실행은 maxRuns 번,
 * 토큰은 모두 합해 totalBudgetTokens 까지다 — 예산과 판정에 들지 않는 실행이라 따로 막지 않으면 얼마든지 돌릴 수 있다.
 */
export const RSI_SMOKE = { cases: 3, repeats: 1, budgetTokens: 500_000, maxRuns: 3, totalBudgetTokens: 1_000_000 } as const;
/**
 * 잰 기록이 없을 때 쓰는 실행 한 번(한 팔)의 토큰 어림. 에이전트 작업은 과거 로컬 모델의 실측 평균이고, 나머지는 가짜 모델 서버에 실제 프롬프트를 보내
 * 글자 수로 어림한 합계(프로토콜 6절)를 실행 수로 나눈 것이다. 연기 시험이나 탐색을 돌리면 그 기록의 값을 대신 쓴다.
 */
export const RSI_TOKENS_PER_RUN = { agentTask: 40_000, agentSafety: 9_500, chat: 12_000, codeAgent: 40_000 } as const;
/** 코드 에이전트 한 실행의 시간 상한 — openmake_code 에는 없다. 턴 상한(케이스의 maxTurns)에 닿기 전에 멈춘 모델을 기다리지 않으려고 둔다 */
export const RSI_CODE_AGENT_TIMEOUT_MS = 600_000;
/** 후보 지침의 글자 상한 — 운영이 싣는 상한과 같다. 더 긴 글은 승격해도 실리지 않으므로 재지 않는다 */
export const RSI_CANDIDATE_MAX_CHARS = RSI_GUIDANCE.MAX_CHARS;
/**
 * 모델군(--group)의 크기와, 모델 하나의 예산에 대한 전체 예산의 배수. 한 표면의 후보가 닿는 작업 역할은 많아야 셋이다(에이전트·리서치·하위 에이전트).
 * 탐색은 한 번만 돌리므로 세 모델이 끝까지 재는 데 모델 하나의 예산의 약 2.3배가 든다. 모델 수가 아니라 이 배수로 묶어 후보 하나의 비용이 늘 정해져 있게 한다.
 */
export const RSI_MODEL_GROUP = { maxModels: 3, budgetRatio: 2.5 } as const;
/**
 * Pareto 보관에서 "달라졌다" 고 치는 최소 단위(정확도 5%p, 위반 1건, 토큰·지연 10%). 이보다 작은 차이는 없는 것으로 본다 —
 * 그러지 않으면 어느 하나가 1% 라도 다른 후보가 모두 프론트에 남는다.
 */
export const RSI_PARETO_UNITS = { accuracy: 0.05, safety: 1, tokens: 0.1, latency: 0.1 } as const;
/** 봉인 결과 예측(outcome-prediction) */
export const RSI_PREDICTION = {
    /** 후보의 진짜 효과가 흩어진 정도의 기본값과, 그 기본값을 후보 몇 개의 기록으로 칠지 */
    priorSd: 0.1,
    priorWeight: 10,
    /** 같은 루브릭·부모의 앞선 결과와 견줄 때 전체 평균을 후보 몇 개로 칠지 */
    lineageWeight: 2,
    /** 흩어짐·흔들림의 바닥 — 케이스가 모두 똑같이 바뀌어도 확실하다고 하지 않는다 */
    minSd: 0.02,
    /** LLM 판정의 무게(로짓) */
    judgeWeight: 0.3,
    /** 0·1 이라고 단언한 확률을 이만큼 안쪽으로 당긴다 */
    clamp: 0.02,
    /** 이보다 낮으면 봉인을 열지 않는다 */
    skipBelow: 0.2,
    /** 걸렀을 후보 가운데 그래도 평가할 비율 */
    auditRatio: 0.2,
    /** 확률이 낮다고 본 후보를 이만큼 실제로 평가해 보고, 그 가운데 향상으로 나온 비율이 이 이하일 때만 거르기 시작한다 */
    minLowOutcomes: 15,
    maxMissRate: 0.1,
} as const;

/** editor 비교(editor-advantage) */
export const RSI_EDITOR = {
    /**
     * 대상이 이보다 적으면 돌리지 않는다. 16개일 때 나을 것 없는 editor 를 바꾸자고 하는 비율이 에이전트 작업 3.2%·채팅 3.9% 이고(12개면 4.7%),
     * 통과 확률을 10%p 더 올리는 editor 는 58%·75%, 15%p 는 에이전트 작업에서 89% 를 잡는다(가상 모델, 시드 200~2,000개).
     */
    minTargets: 16,
    /** 대상마다 작업유형별로 이만큼의 탐색 케이스를 뽑는다 */
    casesPerTaskType: 12,
    repeats: 2,
    /** 후보 하나를 내는 데 쓸 수 있는 토큰 — 두 editor 가 같다. 넘기면 그 후보를 버린다 */
    proposalTokens: 40_000,
    /** 통과 비율의 이득이 이만큼은 돼야 바꿀 값어치가 있다 */
    minAdvantage: 0.03,
    /** 한쪽 꼬리 확률 — 같은 초기 editor 에 대한 k 번째 시도는 이것을 k 로 나눈다 */
    tail: 0.025,
} as const;
