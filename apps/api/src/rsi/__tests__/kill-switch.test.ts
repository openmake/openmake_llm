/**
 * kill-switch — 하나라도 켜면 켜짐, 확인할 수 없으면 켜짐, 플래그가 꺼져 있으면 DB 를 읽지 않음.
 */
const query = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query }) }));
const update = jest.fn().mockResolvedValue({ requiresRestart: [] });
jest.mock('../../services/system-settings-service', () => ({ getSystemSettingsService: () => ({ update }) }));

const logError = jest.fn();
jest.mock('../../utils/logger', () => ({ createLogger: () => ({ error: logError, warn: jest.fn(), info: jest.fn(), debug: jest.fn() }) }));

import fs from 'node:fs';
import { applySettingsOverlay, resetConfig } from '../../config/env';
import { RSI_KILL_SWITCH_CACHE_MS } from '../../config/rsi';
import { assertKillSwitchReleased, clearKillSwitchCache, isRsiInjectionAllowed, readKillSwitch, setKillSwitch } from '../kill-switch';

const updatedAt = new Date('2026-12-25T00:00:00Z');
const row = (value: string) => ({ rows: [{ key: 'RSI_KILL_SWITCH', value, is_secret: false, updated_at: updatedAt }], rowCount: 1 });
const none = { rows: [], rowCount: 0 };

describe('RSI kill-switch', () => {
    const originalEnv = process.env.RSI_KILL_SWITCH;
    beforeEach(() => {
        jest.clearAllMocks();
        query.mockReset();
        delete process.env.RSI_KILL_SWITCH;
        clearKillSwitchCache();
        applySettingsOverlay({});
    });
    afterEach(() => jest.useRealTimers());
    afterAll(() => {
        if (originalEnv === undefined) delete process.env.RSI_KILL_SWITCH;
        else process.env.RSI_KILL_SWITCH = originalEnv;
        applySettingsOverlay({});
        resetConfig();
    });

    it('저장된 값이 없으면 꺼짐이다', async () => {
        query.mockResolvedValue(none);
        expect(await readKillSwitch()).toEqual({ engaged: false, source: 'default', updatedAt: null });
        expect(query).toHaveBeenCalledWith(expect.stringContaining('WHERE key = $1'), ['RSI_KILL_SWITCH']);
    });

    it.each([['true', true], ['false', false], ['깨진 값', true]])('DB 값 %s → 켜짐 %s', async (value, engaged) => {
        query.mockResolvedValue(row(value));
        expect(await readKillSwitch()).toEqual({ engaged, source: 'db', updatedAt: updatedAt.toISOString() });
    });

    it('DB 를 읽지 못하면 켜진 것으로 보고, 그 판정도 짧게 캐시한다 — 장애가 이어져도 로그는 한 번이다', async () => {
        jest.useFakeTimers();
        query.mockRejectedValue(new Error('db down'));
        for (let i = 0; i < 3; i++) expect(await readKillSwitch()).toMatchObject({ engaged: true, source: 'unavailable' });
        expect(query).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(RSI_KILL_SWITCH_CACHE_MS);
        await readKillSwitch();
        expect(query).toHaveBeenCalledTimes(2);
        expect(logError).toHaveBeenCalledTimes(1);

        query.mockResolvedValue(none);
        jest.advanceTimersByTime(RSI_KILL_SWITCH_CACHE_MS);
        expect((await readKillSwitch()).engaged).toBe(false);
    });

    it('캐시가 살아 있는 동안에는 .env 도 다시 읽지 않는다', async () => {
        query.mockResolvedValue(none);
        await readKillSwitch();
        const lookup = jest.spyOn(fs, 'existsSync');
        await readKillSwitch();
        expect(lookup).not.toHaveBeenCalled();
        clearKillSwitchCache();
        await readKillSwitch();
        expect(lookup).toHaveBeenCalled();
        lookup.mockRestore();
    });

    it('켜기 전에 시작한 읽기가 늦게 끝나도 옛 상태를 되살리지 않는다', async () => {
        let finish: (value: object) => void = () => undefined;
        query.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
        const slow = readKillSwitch();
        query.mockResolvedValue(row('true'));
        await setKillSwitch(true, 'admin-1');
        finish(none);
        await slow;
        expect((await readKillSwitch()).engaged).toBe(true);
    });

    it('env 로 켜면 DB 값이 false 여도 켜져 있고, API 로 풀 수 없다', async () => {
        process.env.RSI_KILL_SWITCH = 'true';
        query.mockResolvedValue(row('false'));
        expect(await readKillSwitch()).toEqual({ engaged: true, source: 'env', updatedAt: null });
        await expect(setKillSwitch(false, 'admin-1')).rejects.toMatchObject({ statusCode: 409 });
        expect(update).not.toHaveBeenCalled();
    });

    it('짧게 캐시하고, 시간이 지나면 다른 프로세스가 켠 것을 알아챈다', async () => {
        jest.useFakeTimers();
        query.mockResolvedValue(none);
        expect((await readKillSwitch()).engaged).toBe(false);
        query.mockResolvedValue(row('true'));
        expect((await readKillSwitch()).engaged).toBe(false);
        expect(query).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(RSI_KILL_SWITCH_CACHE_MS);
        expect((await readKillSwitch()).engaged).toBe(true);
    });

    it('결정 앞의 확인은 캐시를 쓰지 않는다 — 다른 프로세스가 방금 켠 것도, 읽지 못한 것도 막는다', async () => {
        query.mockResolvedValue(none);
        await expect(assertKillSwitchReleased()).resolves.toBeUndefined();
        query.mockResolvedValue(row('true'));
        await expect(assertKillSwitchReleased()).rejects.toMatchObject({ statusCode: 409 });
        query.mockRejectedValue(new Error('db down'));
        await expect(assertKillSwitchReleased()).rejects.toMatchObject({ statusCode: 409 });
        query.mockResolvedValue(none);
        await expect(assertKillSwitchReleased()).resolves.toBeUndefined();
    });

    it('전환은 이 프로세스에 바로 적용된다', async () => {
        query.mockResolvedValue(none);
        await readKillSwitch();
        query.mockResolvedValue(row('true'));
        expect(await setKillSwitch(true, 'admin-1')).toMatchObject({ engaged: true, source: 'db' });
        expect(update).toHaveBeenCalledWith({ RSI_KILL_SWITCH: 'true' }, 'admin-1');
        expect((await readKillSwitch()).engaged).toBe(true);
    });

    it('주입 허용은 두 플래그가 모두 켜지고 kill-switch 가 꺼졌을 때만이다', async () => {
        query.mockResolvedValue(none);
        expect(await isRsiInjectionAllowed()).toBe(false);
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        expect(await isRsiInjectionAllowed()).toBe(false);
        applySettingsOverlay({ RSI_INJECTION_ENABLED: 'true' });
        expect(await isRsiInjectionAllowed()).toBe(false);
        expect(query).not.toHaveBeenCalled();
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        expect(await isRsiInjectionAllowed()).toBe(true);
        clearKillSwitchCache();
        query.mockResolvedValue(row('true'));
        expect(await isRsiInjectionAllowed()).toBe(false);
    });
});
