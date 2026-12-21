/**
 * 에이전트 작업 포함 도구 훅(`agentTaskIncludeTools`) 모으기 — 게스트·게이트·실패·시간 상한, 실을 수 있는 도구 안의 것만.
 * 사용자별 프롬프트 조각과 같은 게이트·시간 상한·실패 격리를 쓴다(공용 `callGatedUserHook`).
 */
const integrationGate = jest.fn();
jest.mock('../../addon/integration-gate', () => ({ integrationGate: (...a: unknown[]) => integrationGate(...a) }));
const isAddonEnabledSync = jest.fn((_id: string) => true);
jest.mock('../../addon/addon-state', () => ({ isAddonEnabledSync: (id: string) => isAddonEnabledSync(id) }));
jest.mock('../../../addon-host/addon-data', () => ({ getAddonDataModules: () => [] }));

import { __setChatTurnIntegrationsForTest, collectAgentTaskIncludeTools } from '../turn-integrations';
import { TURN_CONTEXT_TIMEOUT_MS } from '../../../config/service-limits';

const input = { userId: 'u1', toolNames: ['web_search', 'lookup_list', 'lookup_call', 'other_tool'] };

afterEach(() => { __setChatTurnIntegrationsForTest(null); jest.useRealTimers(); });
beforeEach(() => {
    integrationGate.mockReset(); integrationGate.mockResolvedValue({ allowed: true });
    isAddonEnabledSync.mockReset(); isAddonEnabledSync.mockImplementation(() => true);
});

describe('collectAgentTaskIncludeTools', () => {
    it('통합 순서대로 모으고 중복을 빼며, 실을 수 있는 도구 밖의 이름은 버린다 — 입력은 그대로 넘긴다', async () => {
        const seen: unknown[] = [];
        __setChatTurnIntegrationsForTest([
            { id: 'a', agentTaskIncludeTools: async (i) => { seen.push(i); return ['lookup_list', 'lookup_call']; } },
            { id: 'none' },
            { id: 'b', agentTaskIncludeTools: async () => ['lookup_call', 'not_usable', 'other_tool'] },
        ]);
        expect(await collectAgentTaskIncludeTools(input)).toEqual(['lookup_list', 'lookup_call', 'other_tool']);
        expect(seen).toEqual([input]);
    });

    it('게스트·사용자 없음은 부르지 않는다', async () => {
        const hook = jest.fn(async () => ['lookup_list']);
        __setChatTurnIntegrationsForTest([{ id: 'a', agentTaskIncludeTools: hook }]);
        expect(await collectAgentTaskIncludeTools({ ...input, userId: 'guest' })).toEqual([]);
        expect(await collectAgentTaskIncludeTools({ ...input, userId: '' })).toEqual([]);
        expect(hook).not.toHaveBeenCalled();
    });

    it('꺼진 add-on·게이트에 막힌 통합은 건너뛴다(조직 사용권 축)', async () => {
        isAddonEnabledSync.mockImplementation((id) => id !== 'off');
        integrationGate.mockImplementation(async (id: string) => ({ allowed: id !== 'denied', reason: 'org' }));
        const denied = jest.fn(async () => ['lookup_call']);
        __setChatTurnIntegrationsForTest([
            { id: 'off', agentTaskIncludeTools: async () => ['web_search'] },
            { id: 'denied', agentTaskIncludeTools: denied },
            { id: 'ok', agentTaskIncludeTools: async () => ['lookup_list'] },
        ]);
        expect(await collectAgentTaskIncludeTools(input)).toEqual(['lookup_list']);
        expect(denied).not.toHaveBeenCalled();
    });

    it('던지거나 시간 상한을 넘긴 통합은 건너뛰고 나머지는 모은다', async () => {
        jest.useFakeTimers();
        __setChatTurnIntegrationsForTest([
            { id: 'bad', agentTaskIncludeTools: async () => { throw new Error('boom'); } },
            { id: 'slow', agentTaskIncludeTools: () => new Promise<string[]>(() => undefined) },
            { id: 'ok', agentTaskIncludeTools: async () => ['lookup_list'] },
        ]);
        const pending = collectAgentTaskIncludeTools(input);
        await jest.advanceTimersByTimeAsync(TURN_CONTEXT_TIMEOUT_MS + 1);
        expect(await pending).toEqual(['lookup_list']);
    });

    it('훅을 가진 통합이 없으면 게이트도 부르지 않는다(add-on 을 끈 상태 — 조립 그대로)', async () => {
        __setChatTurnIntegrationsForTest([{ id: 'a', userSystemPromptPart: async () => 'X' }]);
        expect(await collectAgentTaskIncludeTools(input)).toEqual([]);
        __setChatTurnIntegrationsForTest([]);
        expect(await collectAgentTaskIncludeTools(input)).toEqual([]);
        expect(integrationGate).not.toHaveBeenCalled();
    });
});
