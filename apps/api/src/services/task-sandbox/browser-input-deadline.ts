/**
 * 넘겨받은 사용자 입력의 응답 상한 — 입력 라우트가 들어온 때부터 재고, 데몬에는 남은 시간을 넘긴다(browser-handover).
 *
 * @module services/task-sandbox/browser-input-deadline
 */
import { BROWSER_CALL, BROWSER_DAEMON } from '../../config/agent-task-browser-web';

/** 사용자 입력 하나의 동작 상한(ms) — 데몬의 입력 상한과 같은 규칙(이동·글자 수) */
export function browserInputLimitMs(input: Record<string, unknown>): number {
    if (input.op === 'goto' || input.op === 'back') return BROWSER_DAEMON.INPUT_NAV_TIMEOUT_MS;
    const typed = input.op === 'type' && typeof input.text === 'string' ? input.text.length : 0;
    return BROWSER_DAEMON.INPUT_TIMEOUT_MS + typed * BROWSER_DAEMON.INPUT_TYPE_PER_CHAR_MS;
}

/** 입력 라우트가 답해야 하는 시각 — 주소 검사(DNS)도 이 안에 든다 */
export function browserInputDeadline(input: Record<string, unknown>, now = Date.now()): number {
    return now + browserInputLimitMs(input) + BROWSER_CALL.INPUT_REPLY_MARGIN_MS;
}

/** 데몬에 넘길 남은 시간(ms) — 응답이 돌아올 전송 여유를 뺀다. 0 이하면 보내지 않는다 */
export function browserInputBudgetMs(deadline: number, now = Date.now()): number {
    return deadline - now - BROWSER_CALL.INPUT_REPLY_MARGIN_MS;
}

export const INPUT_TIMED_OUT = Symbol('input-timed-out');

/** deadline 까지 기다린다 — 넘으면 INPUT_TIMED_OUT(work 는 계속 돌고, 그 실패는 버린다) */
export async function untilDeadline<T>(work: Promise<T>, deadline: number): Promise<T | typeof INPUT_TIMED_OUT> {
    work.catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<typeof INPUT_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(INPUT_TIMED_OUT), Math.max(0, deadline - Date.now()));
    });
    try {
        return await Promise.race([work, late]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}
