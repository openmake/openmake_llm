/**
 * 계획 단계 문맥 조각(`plannerContextPart`) 모으기 — 게스트·게이트·실패·시간 상한은 사용자별 시스템 프롬프트 조각과 같다.
 * 어느 경우든 던지지 않고 그 통합 없이 돌아온다(그러면 자료원이 없는 사용자와 똑같이 계획한다).
 */
const integrationGate = jest.fn();
jest.mock('../../addon/integration-gate', () => ({ integrationGate: (...a: unknown[]) => integrationGate(...a) }));
const isAddonEnabledSync = jest.fn((_id: string) => true);
jest.mock('../../addon/addon-state', () => ({ isAddonEnabledSync: (id: string) => isAddonEnabledSync(id) }));
jest.mock('../../../addon-host/addon-data', () => ({ getAddonDataModules: () => [] }));

import { __setChatTurnIntegrationsForTest, collectPlannerContextParts } from '../turn-integrations';
import { TURN_CONTEXT_TIMEOUT_MS } from '../../../config/service-limits';

const input = { userId: 'u1', message: '조문 찾아줘', artifact: false, turn: {} };

afterEach(() => { __setChatTurnIntegrationsForTest(null); jest.useRealTimers(); });
beforeEach(() => {
    integrationGate.mockReset(); integrationGate.mockResolvedValue({ allowed: true });
    isAddonEnabledSync.mockReset(); isAddonEnabledSync.mockImplementation(() => true);
});

it('통합 순서대로 모으고 입력을 그대로 넘긴다 — 빈 글과 훅이 없는 통합은 뺀다(게이트도 묻지 않는다)', async () => {
    const seen: unknown[] = [];
    __setChatTurnIntegrationsForTest([
        { id: 'a', plannerContextPart: async (i) => { seen.push(i); return '  SRC-A  '; } },
        { id: 'none', userSystemPromptPart: async () => 'SYSTEM' },
        { id: 'empty', plannerContextPart: async () => undefined },
        { id: 'b', plannerContextPart: async () => 'SRC-B' },
    ]);
    expect(await collectPlannerContextParts(input)).toEqual(['SRC-A', 'SRC-B']);
    expect(seen).toEqual([input]);
    expect(integrationGate.mock.calls.map((c) => c[0])).toEqual(['a', 'empty', 'b']);
});

it('게스트·사용자 없음은 부르지 않는다', async () => {
    const hook = jest.fn(async () => 'X');
    __setChatTurnIntegrationsForTest([{ id: 'a', plannerContextPart: hook }]);
    expect(await collectPlannerContextParts({ ...input, userId: 'guest' })).toEqual([]);
    expect(await collectPlannerContextParts({ ...input, userId: '' })).toEqual([]);
    expect(hook).not.toHaveBeenCalled();
});

it('꺼진 add-on·게이트에 막힌 통합은 부르지 않는다', async () => {
    isAddonEnabledSync.mockImplementation((id) => id !== 'off');
    integrationGate.mockImplementation(async (id: string) => ({ allowed: id !== 'denied', reason: 'org' }));
    const off = jest.fn(async () => 'OFF');
    const denied = jest.fn(async () => 'DENIED');
    __setChatTurnIntegrationsForTest([
        { id: 'off', plannerContextPart: off },
        { id: 'denied', plannerContextPart: denied },
        { id: 'ok', plannerContextPart: async () => 'OK' },
    ]);
    expect(await collectPlannerContextParts(input)).toEqual(['OK']);
    expect(off).not.toHaveBeenCalled();
    expect(denied).not.toHaveBeenCalled();
});

it('던지거나 시간 상한을 넘긴 통합만 빠진다', async () => {
    jest.useFakeTimers();
    __setChatTurnIntegrationsForTest([
        { id: 'bad', plannerContextPart: async () => { throw new Error('boom'); } },
        { id: 'slow', plannerContextPart: () => new Promise<string>(() => undefined) },
        { id: 'ok', plannerContextPart: async () => 'OK' },
    ]);
    const pending = collectPlannerContextParts(input);
    await jest.advanceTimersByTimeAsync(TURN_CONTEXT_TIMEOUT_MS + 1);
    expect(await pending).toEqual(['OK']);
});
