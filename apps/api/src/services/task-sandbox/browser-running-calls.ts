/**
 * 이 서버에서 결과를 기다리는 공유 브라우저 호출 — 강제 인계·유휴 정리가 실행 중 호출을 닫을 때 읽기 전용인 것만 failed 로,
 * 나머지는 결과 불명으로 닫는다. 호출 기록에는 액션을 남기지 않으므로 읽기 전용 여부는 실행 중인 서버만 안다(모르면 쓰기로 본다).
 *
 * @module services/task-sandbox/browser-running-calls
 */
const running = new Map<string, Map<string, boolean>>();

/** 결과를 기다리는 동안 등록한다. 돌려준 함수로 뺀다 */
export function trackRunningBrowserCall(taskId: string, callId: string, hasWrite: boolean): () => void {
    const calls = running.get(taskId) ?? new Map<string, boolean>();
    calls.set(callId, hasWrite);
    running.set(taskId, calls);
    return () => {
        calls.delete(callId);
        if (calls.size === 0 && running.get(taskId) === calls) running.delete(taskId);
    };
}

/** 이 서버가 지금 결과를 기다리는 호출인가 — 대조가 이 호출을 "데몬에 없음"으로 닫지 않게 한다(조회는 그 실행기가 한다) */
export function isBrowserCallInFlight(taskId: string, callId: string): boolean {
    return running.get(taskId)?.has(callId) ?? false;
}

/** 이 작업의 실행 중 호출 가운데 쓰기가 없는 것 */
export function readOnlyRunningCallIds(taskId: string): string[] {
    return [...(running.get(taskId) ?? new Map<string, boolean>())].filter(([, write]) => !write).map(([id]) => id);
}
