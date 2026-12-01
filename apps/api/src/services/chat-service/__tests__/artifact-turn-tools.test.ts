/**
 * 산출물 턴 표시가 요청에서 도구 선별까지 이어지는가 — 파이프라인과 ChatService 를 실제로 지나고 바깥 의존성만 가짜로 둔다.
 */
const streamed = jest.fn();
jest.mock('../external-fallback', () => ({
    ...jest.requireActual('../external-fallback'),
    streamFromExternalProvider: async (deps: unknown) => { streamed(deps); return '답'; },
}));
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
import { __setChatTurnIntegrationsForTest, type ToolSelectionTurn } from '../turn-integrations';
import { getToolRuntime, registerToolRuntime, resetToolRuntime } from '../../../runtime-ports/tool-runtime';

const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {} } } });

/** 이 요청에서 통합이 본 턴과 모델에 갈 도구 */
async function turnOf(req: Record<string, unknown>): Promise<{ turn: ToolSelectionTurn; tools: string[] }> {
    const svc = Object.assign(new ChatService({ model: 'm' } as never, {} as never), {
        resolveAgent: async () => ({ agentSelection: { primaryAgent: 'general' }, agentSystemMessage: '', selectedAgent: { id: 'general' } }),
        buildContextForLLM: async () => ({ finalEnhancedMessage: 'q' }),
        loadSkillBindings: async () => undefined,
        recordMetricsAndVerify: () => undefined,
    });
    const turns: ToolSelectionTurn[] = [];
    __setChatTurnIntegrationsForTest([{
        id: 'test',
        forceIncludeTools: (_message, turn) => { turns.push(turn); return turn.artifact ? [] : [{ nameIncludes: 'lookup', reason: 'test' }]; },
        isMemoryIsolatedSession: async () => true,
    }]);
    registerToolRuntime({ ...getToolRuntime(), listLLMTools: async () => [tool('lookup'), tool('server::read')], getUserToolGroups: () => [] });
    await runMessagePipeline(svc as never, { userId: 'u1', userRole: 'user', ...req } as never, () => undefined);
    const { allowedTools } = streamed.mock.calls.at(-1)![0] as { allowedTools: Array<{ function: { name: string } }> };
    return { turn: turns[0], tools: allowedTools.map((t) => t.function.name) };
}

afterEach(() => { __setChatTurnIntegrationsForTest(null); resetToolRuntime(); });

it.each([
    ['메시지', { message: '할 일 목록 화면을 html 로 만들어줘' }],
    ['아티팩트 토글', { message: '할 일 목록', artifactMode: true }],
])('산출물 턴(%s)이면 통합이 알고 상시 도구를 뺀다', async (_by, req) => {
    const { turn, tools } = await turnOf(req);
    expect(turn).toEqual({ artifact: true, toolNames: ['lookup', 'server::read'] });
    expect(tools).not.toContain('lookup');
});

it('그 밖의 턴은 그대로 싣는다', async () => {
    const { turn, tools } = await turnOf({ message: '할 일 정리하는 법 알려줘' });
    expect(turn.artifact).toBe(false);
    expect(tools).toContain('lookup');
});
