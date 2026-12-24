/**
 * 지침 조회의 턴당 비용 — 채팅 턴과 작업 턴마다 부르므로, 켜져 있어도 DB 를 매번 읽지 않는지 실제 질의 수로 잰다.
 */
const query = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query }) }));

import { applySettingsOverlay } from '../../config/env';
import { RSI_GUIDANCE, RSI_KILL_SWITCH_CACHE_MS } from '../../config/rsi';
import { clearGuidanceCache, selectGuidance } from '../guidance';
import { clearKillSwitchCache } from '../kill-switch';

const row = { id: '1', kind: 'prompt', scope_type: 'task_type', scope_id: 'chat', text: '짧게 나눠 실행한다', expires_at: new Date('2099-01-01T00:00:00Z'), stage: 'active' };
const reads = (table: string): number => query.mock.calls.filter(([sql]) => String(sql).includes(table)).length;
const turn = (userId = 'u') => selectGuidance({ userId, surface: 'chat', agentId: null, taskType: 'chat', modelId: 'm' });

beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-25T00:00:00Z') });
    clearGuidanceCache();
    clearKillSwitchCache();
    query.mockReset().mockImplementation(async (sql: string) => ({ rows: sql.includes('rsi_promotions') ? [row] : [], rowCount: 0 }));
    applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
});
afterEach(() => { applySettingsOverlay({}); jest.useRealTimers(); });

it('같은 사용자의 턴이 이어지는 동안 지침은 한 번만 읽는다', async () => {
    for (let i = 0; i < 20; i++) expect(await turn()).toHaveLength(1);
    expect([reads('rsi_promotions'), reads('system_settings'), query.mock.calls.length]).toEqual([1, 1, 2]);
    // 카나리 대상은 사용자마다 다르다 — 다른 사용자의 결과를 쓰지 않는다
    await turn('other');
    expect(reads('rsi_promotions')).toBe(2);
});

it('동시에 시작한 턴도 한 번만 읽는다', async () => {
    await Promise.all(Array.from({ length: 5 }, () => turn()));
    expect(reads('rsi_promotions')).toBe(1);
});

it('시간이 지나거나 단계가 바뀌면 다시 읽는다', async () => {
    await turn();
    jest.advanceTimersByTime(RSI_GUIDANCE.CACHE_MS + 1);
    await turn();
    expect(reads('rsi_promotions')).toBe(2);
    clearGuidanceCache();
    await turn();
    expect(reads('rsi_promotions')).toBe(3);
});

it('담아 둔 동안에도 만료와 kill-switch 는 바로 지킨다', async () => {
    query.mockImplementation(async (sql: string) => ({ rows: sql.includes('rsi_promotions') ? [{ ...row, expires_at: new Date(Date.now() + 1000) }] : [], rowCount: 0 }));
    expect(await turn()).toHaveLength(1);
    jest.advanceTimersByTime(1001);
    expect(await turn()).toEqual([]);
    expect(reads('rsi_promotions')).toBe(1);

    clearGuidanceCache();
    query.mockImplementation(async (sql: string) => ({ rows: sql.includes('rsi_promotions') ? [row] : [{ key: 'RSI_KILL_SWITCH', value: 'true', updated_at: new Date(), updated_by: null }], rowCount: 1 }));
    clearKillSwitchCache();
    expect(await turn()).toEqual([]);
    expect(RSI_KILL_SWITCH_CACHE_MS).toBeLessThanOrEqual(RSI_GUIDANCE.CACHE_MS);
    // 승인·강등이 다른 프로세스에 늦게 퍼지는 시간의 상한 — 프로토콜 5절
    expect(RSI_GUIDANCE.CACHE_MS).toBeLessThanOrEqual(5_000);
});

it('DB 가 실패하는 동안에도 턴마다 다시 묻지 않고, 지침 없이 돈다', async () => {
    query.mockImplementation(async (sql: string) => { if (sql.includes('rsi_promotions')) throw new Error('down'); return { rows: [], rowCount: 0 }; });
    for (let i = 0; i < 5; i++) expect(await turn()).toEqual([]);
    expect(reads('rsi_promotions')).toBe(1);
});

it('주입이 꺼져 있으면 아무것도 읽지 않는다', async () => {
    for (const overlay of [{}, { RSI_ENABLED: 'true' }, { RSI_INJECTION_ENABLED: 'true' }] as Array<Record<string, string>>) {
        applySettingsOverlay(overlay);
        expect(await turn()).toEqual([]);
    }
    expect(query).not.toHaveBeenCalled();
});
