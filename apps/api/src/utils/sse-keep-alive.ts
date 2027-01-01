/**
 * SSE 응답이 조용한 동안 주석 줄을 보낸다 — 모델이 생각하거나 도구 인자를 만드는 동안은 보낼 조각이 없는데,
 * 앞단의 프록시는 일정 시간 오가는 것이 없는 연결을 닫는다. 주석 줄(`:` 로 시작)은 SSE 규격에서 읽는 쪽이 건너뛴다.
 *
 * 이벤트는 모두 `write` 로 보낸다. 마지막으로 보낸 때부터 시간을 재고, 이벤트 한가운데에 주석이 끼지 않는다.
 * 보낼 것을 다 만들었으면 `stop` 을 부른다(그 뒤의 `write` 는 타이머를 다시 켜지 않는다). 연결이 닫히면 저절로 멈춘다.
 * 끝났거나 끊긴 응답에는 아무것도 쓰지 않는다 — 시작할 때 이미 끊겼으면 타이머도 걸지 않는다(close 는 다시 오지 않는다).
 *
 * @module utils/sse-keep-alive
 */
import type { Response } from 'express';
import { SSE_KEEP_ALIVE } from '../config/timeouts';

export interface SseKeepAlive {
    write(event: string): void;
    stop(): void;
}

export function startSseKeepAlive(res: Response, idleMs: number = SSE_KEEP_ALIVE.IDLE_MS): SseKeepAlive {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const closed = (): boolean => res.destroyed || res.writableEnded;

    const stop = (): void => {
        stopped = true;
        clearTimeout(timer);
        timer = undefined;
        res.off('close', stop);
    };
    const arm = (): void => {
        clearTimeout(timer);
        if (!stopped && !closed()) timer = setTimeout(beat, idleMs);
    };
    const beat = (): void => {
        if (closed()) { stop(); return; }
        // 받는 쪽이 밀려 있으면 보낼 것이 이미 쌓여 있다 — 더 쌓지 않는다
        if (!res.writableNeedDrain) res.write(': keep-alive\n\n');
        arm();
    };

    if (closed()) stopped = true;
    else { res.once('close', stop); arm(); }
    return {
        write(event) {
            if (closed()) return;
            res.write(event);
            arm();
        },
        stop,
    };
}
