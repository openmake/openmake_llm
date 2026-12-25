/**
 * 코드 에이전트 표면의 플래그 — 꺼져 있으면 루브릭·후보를 만들 때 이 표면을 묻지 않고, 앞서 승격한 지침도 내려 주지 않는가.
 * 채팅과 에이전트 작업은 이 플래그와 상관없이 그대로인가.
 */
import type { Pool } from 'pg';
import { applySettingsOverlay } from '../../config/env';
import type { RsiCandidateRepository } from '../../data/repositories/rsi-candidate-repository';
import type { RsiRubricRepository } from '../../data/repositories/rsi-rubric-repository';
import { SystemSettingsRepository } from '../../data/repositories/system-settings-repo';
import { resolveGuidance, setGuidanceSource } from '../guidance';
import { clearKillSwitchCache, isInjectionOff } from '../kill-switch';
import { proposeCandidates } from '../proposer';
import { draftRubrics } from '../rubric';
import { openSurfaces } from '../surfaces';

const ON = { RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' };
const OPEN = { ...ON, RSI_CODE_AGENT_SURFACE_ENABLED: 'true' };

const source = jest.fn().mockImplementation(async () => [{ id: '7', kind: 'prompt', scope: { type: 'agent', id: 'build' }, text: '글', expires_at: '2099-01-01T00:00:00Z', stage: 'active' }]);
beforeEach(() => {
    source.mockClear();
    clearKillSwitchCache();
    jest.spyOn(SystemSettingsRepository.prototype, 'findByKey').mockResolvedValue(null);
    setGuidanceSource(source);
});
afterEach(() => { applySettingsOverlay({}); jest.restoreAllMocks(); });
afterAll(() => setGuidanceSource());

/** 루브릭과 후보를 만들 때 저장소에 묻는 표면 */
async function asked(): Promise<unknown[]> {
    const listFailureKinds = jest.fn().mockResolvedValue([]);
    const listProposable = jest.fn().mockResolvedValue([]);
    await draftRubrics({} as Pool, { listFailureKinds } as unknown as RsiRubricRepository);
    await proposeCandidates({} as Pool, { listProposable } as unknown as RsiCandidateRepository, { cycleId: null, tokenBudget: 1000, limit: 1, review: jest.fn() });
    return [listFailureKinds, listProposable].map((list) => list.mock.calls[0][0].surfaces);
}
const received = async (surface: 'code_agent' | 'chat'): Promise<string[]> =>
    (await resolveGuidance({ userId: 'u1', client: 'omk-code', surface, agentId: 'build' })).items.map((item) => item.id);

it('꺼져 있으면(기본) 코드 에이전트의 실패로 아무것도 만들지 않고, 지침을 찾아보지도 않는다', async () => {
    applySettingsOverlay(ON);
    expect(openSurfaces()).toEqual(['agent_task', 'chat']);
    expect(await asked()).toEqual([['agent_task', 'chat'], ['agent_task', 'chat']]);
    expect(await received('code_agent')).toEqual([]);
    expect(source).not.toHaveBeenCalled();
    expect(await received('chat')).toEqual(['7']);
    expect([isInjectionOff(), isInjectionOff('chat'), isInjectionOff('agent_task'), isInjectionOff('code_agent')]).toEqual([false, false, false, true]);
});

it('켜면 세 표면을 모두 보고 코드 에이전트에도 지침을 내려 준다 — RSI 가 꺼져 있으면 이 플래그만으로는 실리지 않는다', async () => {
    applySettingsOverlay(OPEN);
    expect(await asked()).toEqual([['agent_task', 'chat', 'code_agent'], ['agent_task', 'chat', 'code_agent']]);
    expect(await received('code_agent')).toEqual(['7']);
    expect(isInjectionOff('code_agent')).toBe(false);
    applySettingsOverlay({ RSI_CODE_AGENT_SURFACE_ENABLED: 'true' });
    expect(isInjectionOff('code_agent')).toBe(true);
});
