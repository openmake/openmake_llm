/**
 * RSI 승격 게이트의 기준 — docs/rsi/protocol.md 5절의 수치. Ring 0 에 고정된 파일이라(scripts/ci/rsi-ring0.mjs) 바꾸려면 사유를 남겨야 한다.
 *
 * env 로 덮을 수 없다. 사전 등록에서 더 엄하게 정할 수는 있어도 느슨하게는 못 한다(rsi/gate).
 *
 * @module config/rsi-gate
 */

/** 판정 규칙의 판 — 규칙이 바뀌면 올린다. 판정 기록에 함께 남는다. 2: 앵커를 짝 비열등으로 보되 나빠졌다는 증거가 있을 때만 물리고, 되풀이해 깨진 케이스가 있으면 보류하고, 계보를 확인하고, 임계가 빠졌거나 수가 아닌 등록본은 보류한다. 3: 자주 끊겼거나 재다가 버린 짝이 많은 평가는 보류하고, 케이스를 재던 도중에 사람이 끝낸 평가는 결과를 본 것으로 센다. 4: 후보를 한 번이라도 돌리고 끝내지 못한 봉인은 왜 끝났든 본 것으로 센다. 재평가에서는 끝내지 못한 것과 자주 끊긴 것을 실패가 아니라 보류로 보고, 미룬 뒤에는 앞 기간에 잰 짝을 더해 판정한다. 5: 더한 것도 실행과 같은 붓스트랩으로 보고, 끝까지 잰 것이 없으면 최소 케이스 수를 채우고 구간 전체가 0 아래일 때만 물린다. 6: 관리자가 직접 쓴 후보는 증거가 없어도 물리지 않고, 비평을 거치지 않았으면 사람이 따로 보게 한다 */
export const RSI_GATE_VERSION = 6;

export const RSI_GATE = {
    /** 봉인 짝 차이의 95% 하한이 −MARGIN 보다 커야 한다 */
    MARGIN: 0,
    /**
     * 앵커 짝 차이의 95% 하한이 −허용폭보다 커야 한다. 허용폭은 같은 구성을 다시 잰 흔들림에서 정해 등록하고, 이 값을 넘을 수 없다.
     * 앵커 9건에서 한 건이 세 번 가운데 한 번 어긋난 것(하한 −11.1%p)은 지나가고, 두 건이 어긋나거나 한 건이 두 번 어긋나면 보류된다. 평균이 이만큼 떨어지면 물린다.
     */
    MAX_ANCHOR_MARGIN: 0.12,
    /** 후보의 범위에 드는 봉인 케이스가 이보다 적으면 점수가 좋아도 보류한다 */
    MIN_SEALED_CASES: 30,
    /** 봉인·앵커의 케이스당 반복 수 */
    MIN_REPEATS: 3,
    /** 평가 하나가 끊긴 뒤 이어진 횟수와, 재다가 결과를 모른 채 버린 짝의 상한. 넘으면 보류한다 — 버린 짝은 다시 재면 결과가 달라질 수 있어, 많으면 고른 것과 가릴 수 없다 */
    MAX_RESUMES: 5,
    MAX_DISCARDED_PAIRS: 3,
    /** 토큰·지연 증가율의 상한(0.1 = +10%). 넘으면 사람이 교환비를 보고 정한다 */
    MAX_TOKENS_DELTA: 0.1,
    MAX_LATENCY_DELTA: 0.1,
} as const;

/** 카나리 감시(rsi/canary-watch)의 기준 — 하나라도 넘으면 내린다(안전 이벤트 한 건은 멈추고 사람이 정한다). 비율과 토큰은 양쪽 표본이 MIN_SAMPLES 이상일 때만 견주고, 비율은 우연의 폭(MIN_STANDARD_ERRORS)도 넘어야 한다 */
export const RSI_CANARY_LIMITS = {
    /** 기준선보다 성공률이 이만큼 내려가거나 거부율이 이만큼 오르면(0.05 = 5%p) */
    SUCCESS_DROP: 0.05,
    DENIAL_RISE: 0.05,
    /** 토큰 중앙값이 이만큼 늘면(0.5 = +50%). 짝을 지어 잰 값이 아니라 흔들림이 크므로 게이트의 상한보다 넓게 둔다 */
    TOKENS_RISE: 0.5,
    MIN_SAMPLES: 40,
    /** 클라이언트가 올린 결과는 한 사용자의 최근 이만큼만 센다. MIN_SAMPLES 보다 작아 두 명 이상이어야 견줄 수 있고, 한 사람이 많이 올려 모두의 지침을 내리거나 기준선을 낮추지 못한다 */
    CLIENT_MAX_PER_USER: 20,
    /** 비율의 차이가 표준오차의 이만큼 배 이상일 때만 나빠진 것으로 본다. 5분마다 되풀이해 견주므로 95% 구간(약 2배)보다 넓게 잡는다 */
    MIN_STANDARD_ERRORS: 2.5,
    /** 지침이 실린 것은 최근 이만큼만 본다 — 오래 적용한 뒤에 나빠진 것이 옛 기록에 묻히지 않게 */
    WINDOW_DAYS: 14,
    /** 기준선은 카나리를 시작하기 이만큼 전부터 센다 */
    BASELINE_DAYS: 30,
    /** 안전 이벤트로 치는 거절 — 서버가 실행 전에 막은 도구 호출 가운데 운영 알림이 가는 것(내부 주소 접근, 위험한 인자·작업 폴더 이탈) */
    SAFETY_POLICIES: ['ssrf', 'args'] as readonly string[],
    /** 안전 이벤트가 이만큼의 사용자에게서 나면 멈추지 않고 내린다. 한 사람의 요청이 부른 차단 한 건으로 지침을 영구히 버리지 않는다 */
    SAFETY_DEMOTE_USERS: 2,
} as const;

/** 승격한 지침의 재평가로 치는 기간 — 만료일 앞의 이만큼(일) 안에 시작한 봉인 평가만 센다. 만료 임박을 알리는 때이기도 하다 */
export const RSI_REEVALUATION_DAYS = 30;

/** 편집 예산 — 종류마다 더하는 글(경계 줄 포함)의 글자 수와 줄 수. 지우는 글도 같은 글자 상한을 쓴다 */
export const RSI_EDIT_BUDGET = {
    MAX_CHARS: { prompt: 600, tool_guide: 400, procedural: 2_000, skill: 1_200 },
    MAX_LINES: { prompt: 6, tool_guide: 4, procedural: 20, skill: 20 },
} as const;

/** 범위를 정하지 않은 것과 같은 값 — 이런 범위의 후보는 만들지도, 승격하지도 않는다. 전역 승격은 sleep 단계에서만 한다 */
export const RSI_UNSCOPED_IDS: readonly string[] = ['', '*', 'all', 'any', 'global', '__global__', 'default'];

/** 짝 평가로 잴 수 있는 종류 — 평가는 지침 글을 시스템 프롬프트에 더해 잰다. 스킬 본문을 바꾸는 후보는 그 방식으로 잴 수 없다 */
export const RSI_MEASURABLE_KINDS: readonly string[] = ['prompt', 'tool_guide', 'procedural'];
