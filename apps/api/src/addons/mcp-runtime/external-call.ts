/**
 * 외부 MCP 도구 호출 한 번 — 부르기 직전에 갈 서버를 확인하고, 마감을 건다 (tool-router 에서 분리 — 파일 크기 가드).
 *
 * @module addons/mcp-runtime/external-call
 */
import { MCP_EXTERNAL_TOOL_LIMITS } from '../../config/timeouts';
import { unknownOutcomeNotice } from '../../runtime-ports/tool-outcome';

/** 보낸 뒤 시간이 다 돼 결과를 모른다 — 글이 고정이라 이름을 붙여 감싸지 않고 그대로 올린다 */
export class UnknownOutcomeError extends Error {}

/** 클라이언트가 부르기 시작할 때 알려 준다 — 답하는 함수는 지금 이 호출이 이미 실행됐을 수 있는지(보냈고 읽기 전용이 아닌지) 말한다 */
export type OnCall = (mayHaveRun: () => boolean) => void;

/**
 * 외부 호출 마감(#1472) — 상위 중단과 마감을 한 신호로 묶어 하위 호출에 넘긴다. 마감이 나면 타임아웃으로 끝내면서
 * 하위 호출도 끊고(관찰자만 끝나고 부작용이 계속 도는 일이 없게), 성공·실패·중단 어느 경로든 타이머를 치운다.
 * arm 은 마감 타이머를 건다 — 전역 경로는 단순 setTimeout, 사용자 풀은 입력 대기 중 재무장(inputAwareTimer).
 */
export async function callWithDeadline<T>(
    name: string,
    outer: AbortSignal | undefined,
    arm: (onTimeout: () => void) => { cancel(): void },
    call: (signal: AbortSignal, onCall: OnCall) => Promise<T>,
): Promise<T> {
    // 준비 대기(풀 보장·재기동) 동안 호출자가 끊었으면 부르지 않는다 — 디스패처가 호출자 신호로 aborted 로 분류한다.
    if (outer?.aborted) throw new Error(`외부 도구 호출이 중단되었습니다: ${name}`);
    const deadline = new AbortController();
    const signal = outer ? AbortSignal.any([outer, deadline.signal]) : deadline.signal;
    let timer: { cancel(): void } | undefined;
    let mayHaveRun = (): boolean => false;
    const expired = new Promise<never>((_, reject) => {
        timer = arm(() => {
            const ms = MCP_EXTERNAL_TOOL_LIMITS.EXECUTION_TIMEOUT_MS;
            const err = mayHaveRun() ? new UnknownOutcomeError(unknownOutcomeNotice('timedOut', ms)) : new Error(`외부 도구 타임아웃: ${name} (${ms}ms 초과)`);
            reject(err); // 먼저 — 하위 호출이 끊기며 내는 "aborted" 거부가 타임아웃 분류를 가리지 않게
            deadline.abort(err);
        });
    });
    try {
        return await Promise.race([call(signal, (ask) => { mayHaveRun = ask; }), expired]);
    } finally {
        timer?.cancel();
    }
}

export const plainTimer = (onTimeout: () => void): { cancel(): void } => {
    const t = setTimeout(onTimeout, MCP_EXTERNAL_TOOL_LIMITS.EXECUTION_TIMEOUT_MS);
    return { cancel: () => clearTimeout(t) };
};

/**
 * 부르기 직전의 확인 — 승인·경로 인자를 판정한 서버(opts.target)로만 보내고, 경로 인자를 그대로 둔 호출은 사용자 폴더를 보지 않는
 * 곳에서 도는 서버로만 보낸다. 판정한 뒤 갈 곳이 바뀌었으면 부르지 않는다.
 */
export function assertDestination(
    name: string, opts: { target?: { serverId: string }; pathArgsAsIs?: boolean } | undefined, serverId: string, outsideHost: (() => boolean) | undefined,
): void {
    const moved = opts?.target !== undefined && opts.target.serverId !== serverId;
    if (moved || (opts?.pathArgsAsIs && outsideHost?.() !== true)) {
        throw new Error(`서버 연결이 바뀌어 도구를 실행하지 않았습니다: ${name} — 같은 인자로 다시 호출하세요.`);
    }
}
