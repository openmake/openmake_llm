/**
 * 채팅 턴의 사용자 서버 띄우기 — 내부 전용이 아닐 때만 시작하고, 도구 목록을 만들기 전에 정한 시간까지만 기다린다.
 */
jest.mock('../../../config/timeouts', () => ({ ...jest.requireActual('../../../config/timeouts'), MCP_CHAT_START_WAIT_MS: 5_000 }));

import { startUserServers } from '../server-start';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

/** 끝났는지 보며 기다림을 건다 */
function track(wait: Promise<void>): () => Promise<boolean> {
    let done = false;
    void wait.then(() => { done = true; });
    return async () => { await jest.advanceTimersByTimeAsync(0); return done; };
}

/** 상한 타이머를 치웠는지 — 남은 타이머를 모두 세면 로그 기록기가 건 것까지 세어 흔들린다 */
function limitCleared(): () => boolean {
    const set = jest.spyOn(global, 'setTimeout');
    const clear = jest.spyOn(global, 'clearTimeout');
    return () => {
        const i = set.mock.calls.findIndex(([, ms]) => ms === 5_000);
        return i >= 0 && clear.mock.calls.some(([timer]) => timer === set.mock.results[i].value);
    };
}

describe('startUserServers', () => {
    it('내부 전용이거나 띄울 것이 없으면 아무것도 하지 않는다', async () => {
        const start = jest.fn(async () => undefined);
        await startUserServers({ startUserServers: start }, true)();
        await startUserServers({}, false)();
        expect(start).not.toHaveBeenCalled();
    });

    it('바로 시작하고, 끝나면 기다림도 끝난다', async () => {
        let finish!: () => void;
        const start = jest.fn(() => new Promise<void>((r) => { finish = r; }));
        const wait = startUserServers({ startUserServers: start }, false);
        const cleared = limitCleared();
        expect(start).toHaveBeenCalledTimes(1);
        const done = track(wait());
        expect(await done()).toBe(false);
        finish();
        expect(await done()).toBe(true);
        expect(cleared()).toBe(true);
    });

    it('상한은 시작한 때부터 잰다 — 이미 지났으면 기다리지 않는다', async () => {
        const never = () => new Promise<void>(() => undefined);
        const wait = startUserServers({ startUserServers: never }, false);
        await jest.advanceTimersByTimeAsync(3_000);
        const done = track(wait());
        await jest.advanceTimersByTimeAsync(1_999);
        expect(await done()).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        expect(await done()).toBe(true);
        expect(await track(wait())()).toBe(true);
    });

    it('중단되면 기다리지 않는다', async () => {
        const ac = new AbortController();
        const cleared = limitCleared();
        const wait = startUserServers({ startUserServers: () => new Promise<void>(() => undefined), abortSignal: ac.signal }, false);
        const done = track(wait());
        expect(await done()).toBe(false);
        ac.abort();
        expect(await done()).toBe(true);
        expect(cleared()).toBe(true);
        expect(await track(wait())()).toBe(true);
    });

    it('띄우기가 실패해도 던지지 않는다', async () => {
        await expect(startUserServers({ startUserServers: async () => { throw new Error('x'); } }, false)()).resolves.toBeUndefined();
        await expect(startUserServers({ startUserServers: () => { throw new Error('x'); } }, false)()).resolves.toBeUndefined();
    });
});
