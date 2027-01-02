/**
 * 시작 중인 MCP 서버 — 화면이 끝까지 따라갈 수 있게 알려 주는 모양과, 연결 요청이 기다리는 시간.
 *
 * 시작은 몇 분 걸릴 수 있다(설치 차례를 기다리고 패키지를 받는다). 요청은 정한 시간까지만 기다리고, 시작은 이어진다.
 *
 * @module addons/mcp-runtime/server-starting
 */

/** 시작 중 / 다른 서버의 설치가 끝나기를 기다림 / 상한을 올려 설치 중 */
export type ServerStartPhase = 'starting' | 'waiting_install' | 'installing';

export interface ServerStarting {
    phase: ServerStartPhase;
    /** ISO 시각 */
    startedAt: string;
}

/** `start` 를 `waitMs` 까지만 기다린다(0 이하면 끝까지). 넘으면 null — `start` 는 이어지고, 그 뒤의 실패는 `onLateFailure` 로 간다. */
export async function settledWithin<T>(start: Promise<T>, waitMs: number, onLateFailure: (error: unknown) => void): Promise<{ value: T } | null> {
    const settled = start.then((value) => ({ value }));
    if (waitMs <= 0) return settled;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
    try {
        const first = await Promise.race([settled, late]);
        if (first === null) settled.catch(onLateFailure);
        return first;
    } finally {
        clearTimeout(timer);
    }
}
