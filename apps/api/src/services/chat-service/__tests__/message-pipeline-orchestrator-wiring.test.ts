/**
 * message-pipeline ↔ 오케스트레이터 배선 — 턴 출처 번호 기준 전달·밀기와 스트림 ctx 필드.
 *
 * 각 단계(orchestratorStreamFields·appendDeterministicBlocks)는 단위 테스트가 있지만, 파이프라인이 기준을 넘기지 않거나
 * 번호표 원문(sourceContextText)을 싣지 않으면 오케스트레이터 검색만 돈 턴에서 블록 안 `[출처 N]` 줄이 사전 주입으로 읽힌다.
 * 그래서 파이프라인을 실제로 돌리고, 바깥 의존성(DB·LLM·에이전트 라우팅)만 가짜로 둔다.
 */
const runOrchestrator = jest.fn();
jest.mock('../../orchestrator/orchestrate', () => ({
    ...jest.requireActual('../../orchestrator/orchestrate'),
    runOrchestrator: (...args: unknown[]) => runOrchestrator(...args),
}));
jest.mock('../../addon/addon-state', () => ({ ensureAddonStates: async () => undefined }));
jest.mock('../provider-gate', () => ({
    runProviderGate: async () => ({ providerId: 'gemini', modelId: 'gemini-2.5-flash', fullId: 'gemini:gemini-2.5-flash' }),
    servedModelLabel: (r: { fullId: string }) => r.fullId,
}));
jest.mock('../memory-policy', () => ({ resolveMemoryLearning: async () => false }));
jest.mock('../user-context-blocks', () => ({ buildUserContextBlocks: async () => ({ memoryBlock: '', customInstructionsBlock: '' }) }));
jest.mock('../artifact-guide-block', () => ({ buildArtifactGuideBlock: async () => '' }));
jest.mock('../turn-integrations', () => ({
    ...jest.requireActual('../turn-integrations'),
    getActiveChatTurnIntegrations: () => [],
    isSessionMemoryIsolated: async () => true,
}));

import { runMessagePipeline } from '../message-pipeline';
import { ORCHESTRATOR } from '../../../config/capabilities';
import { choicesAnswer } from '../../../install/answer';
import type { StreamFromExternalContext } from '../external-provider-types';
import type { RequestContext } from '../request-context';
import { setGuidanceSource } from '../../../rsi/guidance';
import * as killSwitch from '../../../rsi/kill-switch';
import * as planBuilder from '../../../chat/execution-plan-builder';

const PRE_INJECTED = '질문\n\n[출처 1] 사전 1\n   URL: https://pre.example/1';
const BLOCK = '[오케스트레이터 작업 결과 — …]\n\n### t1 · web.search\n[출처 11] 날씨\n   URL: https://orch.example/11';
const orchSources = [[{ n: 11, title: '날씨', url: 'https://orch.example/11', snippet: '' }, { n: 12, title: '날씨 2', url: 'https://orch.example/12', snippet: '' }]];

function fakeService(captured: { ctx?: StreamFromExternalContext; reqCtx?: RequestContext }) {
    return {
        providerRouter: { getExternalKeysRepo: () => undefined },
        client: { model: 'local-default' },
        buildUserContext: (userId: string) => ({ userId, role: 'user', tier: 'free' }),
        resolveLanguagePolicy: () => ({ resolvedLanguage: 'ko' }),
        resolveAgent: async () => ({ agentSelection: { primaryAgent: 'general' }, agentSystemMessage: '', selectedAgent: { id: 'general' } }),
        buildContextForLLM: async () => ({ finalEnhancedMessage: PRE_INJECTED }),
        loadSkillBindings: async () => undefined,
        streamFromExternalProvider: async (_r: unknown, _req: unknown, _onToken: unknown, ctx: StreamFromExternalContext, reqCtx: RequestContext) => {
            captured.ctx = ctx;
            captured.reqCtx = reqCtx;
            return '맑음';
        },
        setDelegatedTasks: () => undefined,
        recordMetricsAndVerify: () => undefined,
    } as never;
}

describe('runMessagePipeline — 승격된 지침(RSI)', () => {
    const source = jest.fn(async () => [{ id: '3', kind: 'prompt' as const, scope: { type: 'agent' as const, id: 'general' }, text: '나눠 실행한다', expires_at: '2099-01-01T00:00:00Z', stage: 'active' as const }]);
    beforeEach(() => { source.mockClear(); setGuidanceSource(source); runOrchestrator.mockResolvedValue({ mode: 'simple', mediaMarkdowns: [], plannerMs: 1 }); });
    afterEach(() => { setGuidanceSource(); jest.restoreAllMocks(); });
    const run = async () => {
        const captured: { ctx?: StreamFromExternalContext } = {};
        await runMessagePipeline(fakeService(captured), { message: '안녕', userId: 'u1', userRole: 'user' } as never, () => undefined);
        return captured.ctx!;
    };

    it('기본값에서는 지침을 조회하지도 싣지도 않는다', async () => {
        expect(await run()).not.toHaveProperty('guidance');
        expect(source).not.toHaveBeenCalled();
    });

    it('주입이 열려 있으면 이 사용자·에이전트·모델의 지침을 스트림에 넘긴다', async () => {
        jest.spyOn(killSwitch, 'isRsiInjectionAllowed').mockResolvedValue(true);
        expect((await run()).guidance).toEqual({ block: expect.stringContaining('나눠 실행한다'), ids: ['3'] });
        expect(source).toHaveBeenCalledWith({ client: 'server', surface: 'chat', userId: 'u1', agentId: 'general', taskType: 'chat', modelId: 'gemini:gemini-2.5-flash' });
    });
});

describe('runMessagePipeline — 사용자 에이전트가 맡은 턴의 RSI 범위', () => {
    it('프롬프트가 실리지 않은 산업 에이전트의 지침을 싣지 않고, 증거의 범위로도 쓰지 않는다', async () => {
        const source = jest.fn(async () => []);
        setGuidanceSource(source);
        jest.spyOn(killSwitch, 'isRsiInjectionAllowed').mockResolvedValue(true);
        jest.spyOn(planBuilder, 'getExecutionPlanBuilder').mockReturnValue({ loadUserAgent: async () => ({ name: '내 에이전트', systemPrompt: '내 지시', allowedSkills: [] }) } as never);
        runOrchestrator.mockResolvedValue({ mode: 'simple', mediaMarkdowns: [], plannerMs: 1 });
        const captured: { ctx?: StreamFromExternalContext } = {};
        try {
            await runMessagePipeline(fakeService(captured), { message: '안녕', userId: 'u1', userRole: 'user', userAgentId: 'ua1' } as never, () => undefined);
        } finally { setGuidanceSource(); jest.restoreAllMocks(); }
        expect(captured.ctx!.agentSystemMessage).toContain('내 지시');
        expect(captured.ctx!.agentId).toBeUndefined();
        expect(source).toHaveBeenCalledWith(expect.objectContaining({ agentId: null, taskType: 'chat' }));
    });
});

describe('runMessagePipeline — 오케스트레이터 출처 배선', () => {
    const enabled = ORCHESTRATOR.ENABLED;
    beforeAll(() => { (ORCHESTRATOR as { ENABLED: boolean }).ENABLED = true; });
    afterAll(() => { (ORCHESTRATOR as { ENABLED: boolean }).ENABLED = enabled; });
    beforeEach(() => runOrchestrator.mockReset());

    it('턴 번호 기준을 넘기고, 출처 수만큼 민 기준·출처·블록 앞 번호표 원문을 스트림에 싣는다', async () => {
        runOrchestrator.mockResolvedValue({ mode: 'executed', contextBlock: BLOCK, mediaMarkdowns: [], sources: orchSources, plannerMs: 1, execMs: 1 });
        const captured: { ctx?: StreamFromExternalContext; reqCtx?: RequestContext } = {};

        await runMessagePipeline(fakeService(captured), { message: '서울 날씨', userId: 'u1', userRole: 'user', sourceNumberBase: 10 } as never, () => undefined);

        expect(runOrchestrator.mock.calls[0][0]).toEqual(expect.objectContaining({ sourceNumberBase: 10 }));
        expect(captured.ctx).toEqual(expect.objectContaining({ orchestratorSources: orchSources, orchestratorBlockInjected: true, sourceContextText: PRE_INJECTED }));
        expect(captured.ctx!.enhancedMessage).toContain(BLOCK);
        expect(captured.reqCtx!.userContext.sourceNumberBase).toBe(12);
    });

    it('블록이 없는 턴은 출처·주입 표시 없이 번호표 원문만 싣는다(종전 enhancedMessage 와 같은 값)', async () => {
        runOrchestrator.mockResolvedValue({ mode: 'simple', mediaMarkdowns: [], plannerMs: 1 });
        const captured: { ctx?: StreamFromExternalContext; reqCtx?: RequestContext } = {};

        await runMessagePipeline(fakeService(captured), { message: '서울 날씨', userId: 'u1', userRole: 'user', sourceNumberBase: 10 } as never, () => undefined);

        expect(captured.ctx!.orchestratorSources).toBeUndefined();
        expect(captured.ctx!.orchestratorBlockInjected).toBeUndefined();
        expect(captured.ctx!.sourceContextText).toBe(captured.ctx!.enhancedMessage);
        expect(captured.reqCtx!.userContext.sourceNumberBase).toBe(10);
    });

    // 연결된 자료원을 Planner 에 알릴지 정하는 두 값 — 빠지면 산출물 턴·도구를 못 부르는 모델에서 웹 검색만 사라진다(2026-12-21).
    it.each([
        ['근로기준법 연차휴가 조문 찾아줘', false],
        ['버튼을 누르면 숫자가 1씩 커지는 HTML 한 파일을 만들어줘', true],
    ])('산출물 턴 여부와 채팅 모델의 도구 능력을 오케스트레이터에 넘긴다: %s', async (message, artifact) => {
        runOrchestrator.mockResolvedValue({ mode: 'simple', mediaMarkdowns: [], plannerMs: 1 });
        const captured: { ctx?: StreamFromExternalContext; reqCtx?: RequestContext } = {};
        await runMessagePipeline(fakeService(captured), { message, userId: 'u1', userRole: 'user' } as never, () => undefined);
        const input = runOrchestrator.mock.calls[0][0] as { artifactTurn?: boolean; chatModelCallsTools?: () => Promise<boolean> };
        expect(!!input.artifactTurn).toBe(artifact);
        expect(!!input.artifactTurn).toBe(!!captured.reqCtx!.artifactTurn);
        // 가짜 모델에는 능력 정보가 없다 — 모르면 못 부르는 것으로 본다(던지지 않는다)
        expect(await input.chatModelCallsTools!()).toBe(false);
    });

    const LISTED = [{ role: 'assistant', content: choicesAnswer('https://github.com/o/r', { name: 'r', choices: [{ name: 'docs' }, { name: 'blog' }] }, 'ko') }];
    it.each([
        ['설치만 부탁했다', 'https://github.com/o/r 설치해줘', undefined, 0],
        ['고르기만 했다', 'docs, blog', LISTED, 0],
        ['다른 말이 섞였다', 'https://github.com/o/r 설치해줘. 로고 그림도 하나 그려줘', undefined, 1],
        ['설치가 아니다', 'https://github.com/o/r 요약해줘', undefined, 1],
    ])('할 일이 설치로 정해진 턴은 계획을 세우지 않는다: %s', async (_what, message, history, planned) => {
        runOrchestrator.mockResolvedValue({ mode: 'simple', mediaMarkdowns: [], plannerMs: 1 });
        await runMessagePipeline(fakeService({}), { message, history, userId: 'u1', userRole: 'user' } as never, () => undefined);
        expect(runOrchestrator).toHaveBeenCalledTimes(planned);
    });
});
