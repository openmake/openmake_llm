/**
 * 에이전트 작업 토큰 예산의 비율 — 환경 변수를 읽고 서로 어긋난 값을 맞춘다(runtime-limits-agent-task 에서 분리 — 파일 크기 가드).
 * 쓰는 쪽은 여기가 아니라 AGENT_TASK_LIMITS 를 읽는다.
 *
 * @module config/agent-task-token-ratios
 */

/**
 * 비율 하나를 읽는다. 숫자만 적힌 값(3, 0.25)만 받는다 — parseFloat 는 '3x' 를 3 으로, '1e9' 를 10억으로 읽어 상한이 소리 없이 사라진다.
 * 못 읽는 값은 기본값, 범위를 벗어난 값은 가까운 끝으로 당기고, 둘 다 기동 로그에 알린다.
 */
export function ratioInRange(key: string, fallback: number, min: number, max: number): number {
    const raw = process.env[key]?.trim();
    if (!raw) return fallback;
    const value = /^(\d+(\.\d+)?|\.\d+)$/.test(raw) ? Number(raw) : NaN;
    const used = Number.isNaN(value) ? fallback : Math.min(max, Math.max(min, value));
    // config 는 Logger 보다 먼저 읽힌다(env-validate 와 같다)
    if (used !== value) console.warn(`[Config] ${key}='${raw}' 대신 ${used} 을(를) 씁니다 — ${min}~${max} 의 숫자여야 합니다`);
    return used;
}

/** 마무리 턴 전환 토큰 비율 — 설명은 AGENT_TASK_LIMITS.TOKEN_SOFT_RATIO */
export const TOKEN_SOFT_RATIO = parseFloat(process.env.AGENT_TASK_TOKEN_SOFT_RATIO || '') || 0.7;
/** 산출 안내 비율 — 설명은 AGENT_TASK_LIMITS.DELIVER_FIRST_RATIO */
export const DELIVER_FIRST_RATIO = ratioInRange('AGENT_TASK_DELIVER_FIRST_RATIO', 0.55, 0, 0.9);
/** 산출 안내와 마무리 턴 사이에 남기는 최소 간격 */
const DELIVER_FIRST_GAP = 0.05;

/** 토큰으로 산출 안내를 부르는 비율 — 마무리 비율보다 간격만큼 낮게 묶는다. 마무리 비율이 간격보다 낮으면 앞설 자리가 없어 0(토큰으로는 부르지 않음)이고, 둘 다 기동 로그에 알린다. */
export function deliverFirstTokenRatio(): number {
    const max = Math.max(0, Number((TOKEN_SOFT_RATIO - DELIVER_FIRST_GAP).toFixed(2)));
    if (DELIVER_FIRST_RATIO <= max) return DELIVER_FIRST_RATIO;
    console.warn(`[Config] 산출물 안내는 토큰이 ${max > 0 ? `${max} 에 닿으면 나갑니다` : '닿아서는 나가지 않습니다'} — 토큰 마무리 비율(AGENT_TASK_TOKEN_SOFT_RATIO=${TOKEN_SOFT_RATIO})이 `
        + `안내 비율 ${DELIVER_FIRST_RATIO} 보다 ${DELIVER_FIRST_GAP} 이상 높지 않습니다. 턴·시간은 ${DELIVER_FIRST_RATIO} 그대로입니다`);
    return max;
}

/**
 * 기본 턴 수에서 턴 기준 산출 안내가 나갈 자리가 있는지 — 없으면 기동 로그에 알린다. 마지막 턴은 마무리 턴이라, 안내는 늦어도 그 앞 턴까지
 * 비율에 닿아야 한다(비율 ≤ (턴 수 − 2) / 턴 수). 작업마다 따로 준 턴 수는 보지 않는다.
 */
export function warnTurnNudgeUnreachable(defaultMaxTurns: number): void {
    if (DELIVER_FIRST_RATIO <= 0 || defaultMaxTurns * DELIVER_FIRST_RATIO <= defaultMaxTurns - 2) return;
    console.warn(`[Config] 기본 턴 수 ${defaultMaxTurns}(AGENT_TASK_DEFAULT_MAX_TURNS)에서는 산출물 안내가 턴 기준으로 나가지 않습니다 — `
        + `안내 비율 ${DELIVER_FIRST_RATIO}(AGENT_TASK_DELIVER_FIRST_RATIO)에 닿는 턴이 이미 마무리 턴입니다. 토큰·시간 기준은 그대로입니다`);
}
