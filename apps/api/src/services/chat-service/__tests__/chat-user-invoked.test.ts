/**
 * 사용자가 이 턴에 `/이름` 으로 직접 부른 것이 도구 노출까지 이어지는가 — 파이프라인과 ChatService 를 실제로 지난다
 * (경계는 artifact-turn-tools.test 와 같다). 카탈로그가 비어도 그 스킬의 딸린 파일을 열 도구는 남아야 한다.
 */
jest.mock('../external-fallback', () => ({ ...jest.requireActual('../external-fallback'), streamFromExternalProvider: async () => '답' }));
jest.mock('../../addon/addon-state', () => ({ ensureAddonStates: async () => undefined, isAddonEnabledSync: () => true }));
jest.mock('../provider-gate', () => ({
    runProviderGate: async () => ({ providerId: 'local-llm', modelId: 'm', fullId: 'local-llm:m' }),
    servedModelLabel: (r: { fullId: string }) => r.fullId,
}));
jest.mock('../memory-policy', () => ({ resolveMemoryLearning: async () => false }));
jest.mock('../user-context-blocks', () => ({ buildUserContextBlocks: async () => ({ memoryBlock: '', customInstructionsBlock: '' }) }));
jest.mock('../artifact-guide-block', () => ({ buildArtifactGuideBlock: async () => '' }));
jest.mock('../../../config/capabilities', () => {
    const actual = jest.requireActual('../../../config/capabilities');
    return { ...actual, ORCHESTRATOR: { ...actual.ORCHESTRATOR, ENABLED: false } };
});

import { ChatService } from '../../ChatService';
import { runMessagePipeline } from '../message-pipeline';
import { getSkillRuntime, registerSkillRuntime, resetSkillRuntime } from '../../../runtime-ports/skill-runtime';

const applyCatalogToTools = jest.fn(async (tools: unknown[]) => tools);

/** 이 요청에서 스킬 카탈로그가 받은 선택 값 */
async function optionsOf(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    applyCatalogToTools.mockClear();
    registerSkillRuntime({ ...getSkillRuntime(), applyCatalogToTools } as never);
    const svc = Object.assign(new ChatService({ model: 'm' } as never, {} as never), {
        resolveAgent: async () => ({ agentSelection: { primaryAgent: 'general' }, agentSystemMessage: '', selectedAgent: { id: 'general' } }),
        buildContextForLLM: async () => ({ finalEnhancedMessage: 'q' }),
        loadSkillBindings: async () => undefined,
        recordMetricsAndVerify: () => undefined,
    });
    await runMessagePipeline(svc as never, { userId: 'u1', userRole: 'user', message: '정리해 줘', ...req } as never, () => undefined);
    return (applyCatalogToTools.mock.calls as unknown as Array<[unknown, unknown, Record<string, unknown>]>)[0][2];
}

afterEach(() => resetSkillRuntime());

it('부른 턴이면 알리고, 부르지 않은 턴이면 알리지 않는다', async () => {
    expect(await optionsOf({ userInvokedIds: ['sk-deep'] })).toMatchObject({ userId: 'u1', userInvoked: true });
    expect(await optionsOf({})).not.toHaveProperty('userInvoked');
});
