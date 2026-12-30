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
const memoryLearning = jest.fn(async () => false);
jest.mock('../memory-policy', () => ({ resolveMemoryLearning: () => memoryLearning() }));
const autoFormMemories = jest.fn(async (_p: unknown) => undefined);
jest.mock('../memory-extraction', () => ({ ...jest.requireActual('../memory-extraction'), autoFormMemories: (p: unknown) => autoFormMemories(p) }));
// 능력 정보가 없는 가짜 모델은 실제 함수가 false 를 낸다 — 위임 시험만 값을 바꾼다
const chatModelCallsTools = jest.fn();
jest.mock('../model-capabilities', () => ({ ...jest.requireActual('../model-capabilities'), chatModelCallsTools: (...a: unknown[]) => chatModelCallsTools(...a) }));
// 모델을 다른 것으로 돌렸다는 알림 — 값을 주면 모델 확인 단계가 그 알림을 낸다
const gateNotice = jest.fn();
jest.mock('../chat-health-route', () => ({
    routeAroundUnhealthyModel: async (_r: unknown, resolved: unknown, ctx: { onSystemEvent?: (e: unknown) => void }) => {
        const notice = gateNotice();
        if (notice) ctx.onSystemEvent?.(notice);
        return resolved;
    },
}));
const recordTailShadow = jest.fn();
jest.mock('../tail-shadow-recorder', () => ({ recordTailShadow: (p: unknown) => recordTailShadow(p) }));
jest.mock('../user-context-blocks', () => ({ buildUserContextBlocks: async () => ({ memoryBlock: '', customInstructionsBlock: '' }) }));
jest.mock('../artifact-guide-block', () => ({ buildArtifactGuideBlock: async () => '' }));
jest.mock('../turn-integrations', () => ({
    ...jest.requireActual('../turn-integrations'),
    getActiveChatTurnIntegrations: () => [],
    isSessionMemoryIsolated: async () => false,
}));

import { runMessagePipeline } from '../message-pipeline';
import { DelegationNotMadeError } from '../confirmed-delegation';
import { ORCHESTRATOR } from '../../../config/capabilities';
import { getConfig } from '../../../config/env';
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
    beforeEach(() => {
        runOrchestrator.mockReset();
        memoryLearning.mockReset().mockResolvedValue(false);
        gateNotice.mockReset();
        chatModelCallsTools.mockReset().mockImplementation(jest.requireActual('../model-capabilities').chatModelCallsTools);
    });

    describe('위임이 확정된 턴', () => {
        const PREPARED = { webSearchContext: '미룬 검색 결과', fileContext: '미룬 주소 글', sourceNumberBase: 3 };
        const prepare = jest.fn(async () => PREPARED);
        const ASK = { message: '이 이미지로 pptx 파일을 만들어줘', images: ['data:image/png;base64,aGVsbG8='], userId: 'u1', userRole: 'user', thinkingMode: true };
        /** 스트림 단계가 차례로 낼 결과 — 오류면 던진다 */
        const run = async (outcomes: Array<string | Error>, over: Record<string, unknown> = {}) => {
            const seen: Array<Record<string, unknown>> = [];
            const svc = {
                ...(fakeService({}) as Record<string, unknown>),
                streamFromExternalProvider: async (_r: unknown, req: Record<string, unknown>) => {
                    seen.push(req);
                    const next = outcomes.shift();
                    if (next instanceof Error) throw next;
                    return next ?? '';
                },
            } as never;
            const out = runMessagePipeline(svc, { ...ASK, delegation: { goalFrom: 'message', webSearchOn: false, prepare }, ...over } as never, () => undefined);
            return { out: await out.catch((e: unknown) => e), seen };
        };
        beforeEach(() => {
            prepare.mockClear();
            chatModelCallsTools.mockReset().mockResolvedValue(true);
            memoryLearning.mockReset().mockResolvedValue(true);
            autoFormMemories.mockClear();
            runOrchestrator.mockResolvedValue({ mode: 'direct', mediaMarkdowns: [], plannerMs: 1 });
        });

        it('맡겼으면 오케스트레이터도 미룬 사전 작업도 하지 않는다', async () => {
            const r = await run(['맡겼어요']);
            expect(r.out).toBe('맡겼어요');
            expect(runOrchestrator).not.toHaveBeenCalled();
            expect(prepare).not.toHaveBeenCalled();
            expect(autoFormMemories).toHaveBeenCalledTimes(1);
        });

        it('맡기지 못했으면 미룬 사전 작업을 하고 일반 경로로 한 번 다시 답한다 — 기억은 한 번만 만든다', async () => {
            const r = await run([new DelegationNotMadeError('작업 저장 실패'), '모델 답']);
            expect(r.out).toBe('모델 답');
            expect(prepare).toHaveBeenCalledTimes(1);
            expect(r.seen).toHaveLength(2);
            expect(r.seen[0].delegation).toBeDefined();
            expect(r.seen[1].delegation).toBeUndefined();
            expect(r.seen[1]).toMatchObject({ ...PREPARED, message: ASK.message, images: ASK.images, thinkingMode: true });
            expect(runOrchestrator).toHaveBeenCalledTimes(1);
            expect(autoFormMemories).toHaveBeenCalledTimes(1);
        });

        it('다시 답할 때 에이전트 선택·모델 대체 알림·턴 기록을 되풀이하지 않는다', async () => {
            const resolveAgent = jest.fn(async (_m: unknown, _u: unknown, _l: unknown, onAgentSelected?: (a: unknown) => void) => {
                onAgentSelected?.({ type: 'general', name: '일반' });
                return { agentSelection: { primaryAgent: 'general' }, agentSystemMessage: '', selectedAgent: { id: 'general' } };
            });
            const outcomes: Array<string | Error> = [new DelegationNotMadeError('작업 저장 실패'), '모델 답'];
            const svc = {
                ...(fakeService({}) as Record<string, unknown>), resolveAgent,
                streamFromExternalProvider: async () => { const next = outcomes.shift(); if (next instanceof Error) throw next; return next; },
            } as never;
            gateNotice.mockReturnValue({ type: 'model_fallback', message: '다른 모델로 답합니다' });
            jest.replaceProperty(getConfig(), 'tailRoutingShadowEnabled', true);
            const [onAgentSelected, onSystemEvent] = [jest.fn(), jest.fn()];
            const out = await runMessagePipeline(svc, { ...ASK, delegation: { goalFrom: 'message', webSearchOn: false, prepare } } as never, () => undefined,
                onAgentSelected, undefined, undefined, undefined, undefined, onSystemEvent);
            expect(out).toBe('모델 답');
            expect(gateNotice).toHaveBeenCalledTimes(2); // 모델 확인은 차례마다 한다
            expect(onSystemEvent).toHaveBeenCalledTimes(1);
            expect(resolveAgent).toHaveBeenCalledTimes(1);
            expect(onAgentSelected).toHaveBeenCalledTimes(1);
            expect(recordTailShadow).toHaveBeenCalledTimes(1);
            jest.restoreAllMocks();
        });

        it('사용자 지정 에이전트 턴도 에이전트 알림은 한 번만 낸다', async () => {
            const outcomes: Array<string | Error> = [new DelegationNotMadeError('작업 저장 실패'), '모델 답'];
            const svc = {
                ...(fakeService({}) as Record<string, unknown>),
                streamFromExternalProvider: async () => { const next = outcomes.shift(); if (next instanceof Error) throw next; return next; },
            } as never;
            const onAgentSelected = jest.fn();
            const out = await runMessagePipeline(svc, { ...ASK, userAgentId: 'agent-1', delegation: { goalFrom: 'message', webSearchOn: false, prepare } } as never, () => undefined, onAgentSelected);
            expect(out).toBe('모델 답');
            expect(onAgentSelected).toHaveBeenCalledTimes(1);
        });

        it('추론만 이어져 끊은 턴이면 다시 답할 때 추론을 끈다', async () => {
            const r = await run([new DelegationNotMadeError('목표를 쓰지 못했다', true), '모델 답']);
            expect(r.seen[1].thinkingMode).toBe(false);
        });

        it('도구를 부르지 못하는 모델이면 맡기려 하지 않고 바로 일반 경로로 간다', async () => {
            chatModelCallsTools.mockResolvedValue(false);
            const r = await run(['모델 답']);
            expect(r.out).toBe('모델 답');
            expect(r.seen).toHaveLength(1);
            expect(r.seen[0].delegation).toBeUndefined();
            expect(prepare).toHaveBeenCalledTimes(1);
        });

        it('다른 오류는 그대로 낸다', async () => {
            const failure = new Error('UPSTREAM');
            const r = await run([failure, '다시']);
            expect(r.out).toBe(failure);
            expect(prepare).not.toHaveBeenCalled();
        });
    });

    it('위임이 확정되지 않은 파일 제작 요청은 종전대로 오케스트레이터를 지난다', async () => {
        runOrchestrator.mockResolvedValue({ mode: 'direct', mediaMarkdowns: [], plannerMs: 1 });
        await runMessagePipeline(fakeService({}), { message: '이 이미지로 pptx 파일을 만들어줘', images: ['data:image/png;base64,aGVsbG8='], userId: 'u1', userRole: 'user' } as never, () => undefined);
        expect(runOrchestrator).toHaveBeenCalledTimes(1);
    });

    it('턴 번호 기준을 넘기고, 출처 수만큼 민 기준·출처·블록 앞 번호표 원문을 스트림에 싣는다', async () => {
        runOrchestrator.mockResolvedValue({ mode: 'executed', contextBlock: BLOCK, mediaMarkdowns: [], sources: orchSources, plannerMs: 1, execMs: 1 });
        const captured: { ctx?: StreamFromExternalContext; reqCtx?: RequestContext } = {};

        await runMessagePipeline(fakeService(captured), { message: '서울 날씨', userId: 'u1', userRole: 'user', sourceNumberBase: 10 } as never, () => undefined);

        expect(runOrchestrator.mock.calls[0][0]).toEqual(expect.objectContaining({ sourceNumberBase: 10 }));
        expect(captured.ctx).toEqual(expect.objectContaining({ orchestratorSources: orchSources, orchestratorBlockInjected: true, sourceContextText: PRE_INJECTED }));
        expect(captured.ctx!.enhancedMessage).toContain(BLOCK);
        expect(captured.reqCtx!.userContext.sourceNumberBase).toBe(12);
    });

    it('사용자가 이 턴에 직접 부른 것의 id 를 도구 문맥에 싣고, 없으면 싣지 않는다', async () => {
        runOrchestrator.mockResolvedValue({ mode: 'simple', mediaMarkdowns: [], plannerMs: 1 });
        const contextOf = async (over: Record<string, unknown>) => {
            const captured: { reqCtx?: RequestContext } = {};
            await runMessagePipeline(fakeService(captured), { message: '안녕', userId: 'u1', userRole: 'user', ...over } as never, () => undefined);
            return captured.reqCtx!.userContext;
        };
        expect((await contextOf({ userInvokedIds: ['sk-deep'] })).userInvokedIds).toEqual(['sk-deep']);
        expect(await contextOf({})).not.toHaveProperty('userInvokedIds');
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
