/** 다른 프로세스가 바꾼 관리자 설정을 정해진 주기로 확인하고, 실패해도 다음 주기에 다시 보며, 종료하면 멈추는가. */
import { CLEANUP_INTERVALS } from '../../config/timeouts';
import { startSettingsFollow } from '../settings-follow';

const followOthers = jest.fn();
jest.mock('../../services/system-settings-service', () => ({ getSystemSettingsService: () => ({ followOthers }) }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('주기마다 한 번 확인하고, 실패한 회차가 다음 회차를 막지 않고, 종료 신호 뒤에는 부르지 않는다', async () => {
    const timers: NodeJS.Timeout[] = [];
    const stop = new AbortController();
    followOthers.mockRejectedValueOnce(new Error('연결 끊김')).mockResolvedValue(false);
    startSettingsFollow((timer) => timers.push(timer), stop.signal);
    expect(followOthers).not.toHaveBeenCalled();
    for (const calls of [1, 2]) {
        await jest.advanceTimersByTimeAsync(CLEANUP_INTERVALS.SETTINGS_FOLLOW_MS);
        expect(followOthers).toHaveBeenCalledTimes(calls);
    }
    stop.abort();
    await jest.advanceTimersByTimeAsync(CLEANUP_INTERVALS.SETTINGS_FOLLOW_MS);
    expect(followOthers).toHaveBeenCalledTimes(2);
    timers.forEach(clearInterval);
});
