/**
 * 채팅 도구 카드의 알림 짝 — 시작(`mcp_tool_start`)을 알린 호출은 반드시 결과(`mcp_tool_result.summary`)도 한 번 알린다.
 *
 * 배경(2026-12-19 운영 v1.191.5): "백그라운드 에이전트 작업을 위임해 줘" 턴에서 delegate_agent_task 가 성공(started)했는데
 * 도구 카드는 "실패"였다. 위임·병렬 위임·오케스트레이션 갈래가 시작만 알리고 결과를 알리지 않아, 웹이 답변 끝에 결과를 못 받은
 * 카드를 실패로 닫았다(apps/web lib/tool-calls settleToolCalls). 모든 갈래가 같은 도우미(tool-call-notice)를 거치게 했다.
 */
const executeTool = jest.fn();

jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool, normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }) }),
}));
jest.mock('../../tool-result-truncation-recorder', () => ({ recordToolResultTruncation: jest.fn() }));
// 승인 정책 none — 이 시험은 알림 짝만 본다(승인 대기·거절 갈래는 external-tool-batch-approval 시험이 본다)
jest.mock('../chat-approval', () => ({ ...jest.requireActual('../chat-approval'), resolveChatApprovalPolicy: jest.fn().mockResolvedValue('none') }));
jest.mock('../chat-delegate', () => ({ ...jest.requireActual('../chat-delegate'), runChatDelegate: jest.fn() }));
jest.mock('../../agent-spawn/spawn-agents', () => ({ ...jest.requireActual('../../agent-spawn/spawn-agents'), runChatSpawnAgents: jest.fn() }));
jest.mock('../orchestration-dispatch', () => {
    const actual = jest.requireActual('../orchestration-dispatch');
    // 기본은 실제 분배(가짜 통합의 도구를 실제로 찾아 돌린다) — delegate_agent_task 만 시험마다 결과를 정한다(DB·큐를 타지 않게)
    return { ...actual, runOrchestrationTool: jest.fn((p: unknown) => actual.runOrchestrationTool(p)) };
});
jest.mock('../../addon/integration-gate', () => ({ integrationGate: async () => ({ allowed: true }) }));

import { runToolCallBatch, createToolBatchState } from '../external-tool-batch';
import { runChatDelegate, CHAT_DELEGATE_TOOL_NAME } from '../chat-delegate';
import { runChatSpawnAgents, SPAWN_AGENTS_TOOL_NAME } from '../../agent-spawn/spawn-agents';
import { runOrchestrationTool, DELEGATE_AGENT_TASK_TOOL_NAME } from '../orchestration-dispatch';
import { __setChatTurnIntegrationsForTest, type ChatTurnIntegration } from '../turn-integrations';
import { CHAT_SUBAGENT, AGENT_SPAWN, ORCHESTRATION_DISPATCH } from '../../../config/runtime-limits';
import type { ExternalProviderDeps } from '../external-provider-types';
import type { ChatMessage } from '../../../llm';

const delegate = runChatDelegate as jest.Mock;
const spawn = runChatSpawnAgents as jest.Mock;
const orchestrate = runOrchestrationTool as jest.Mock;

/** 가짜 통합이 기여한 오케스트레이션 도구 — 실제 add-on 이름을 Base 시험에 쓰지 않는다 */
const FAKE_TOOL = 'fake_orchestration_tool';
const fakeRun = jest.fn();
const fakeIntegration = {
    id: 'fake-integration',
    orchestrationTool: {
        name: FAKE_TOOL,
        detectIntent: () => true,
        buildTool: () => ({ type: 'function', function: { name: FAKE_TOOL, description: 'fake', parameters: { type: 'object', properties: {} } } }),
        promptGuideClause: { ko: '', en: '' },
        exposureLog: 'fake',
        run: (p: { args: Record<string, unknown> }) => fakeRun(p),
    },
} as unknown as ChatTurnIntegration;

type Summary = { ok: boolean; durationMs: number; args?: string; preview?: string };
type Event = { kind: 'start'; toolName: string } | { kind: 'result'; toolName: string; summary?: Summary };

/** 시계를 고정한다 — 실행 함수 안에서 clock 을 옮겨 걸린 시간을 정확히 본다(흐르는 시간에 기대지 않는다) */
let clock = 1_700_000_000_000;

function setup(opts: { throwingCallbacks?: boolean } = {}) {
    const events: Event[] = [];
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user' as const }, allowedTools: [],
        mcpToolStartCallback: (e: { toolName: string }) => {
            events.push({ kind: 'start', toolName: e.toolName });
            if (opts.throwingCallbacks) throw new Error('ws closed');
        },
        mcpToolResultCallback: (e: { toolName: string; summary?: Summary }) => {
            events.push({ kind: 'result', toolName: e.toolName, ...(e.summary ? { summary: e.summary } : {}) });
            if (opts.throwingCallbacks) throw new Error('ws closed');
        },
    } as unknown as ExternalProviderDeps;
    const state = createToolBatchState('q');
    const messages: ChatMessage[] = [];
    const ctx: { orchestrationTelemetry?: { addonToolIntent: boolean; taskDelegateIntent: boolean; exposed: string[]; called?: string; success?: boolean } } = {};
    const run = (toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>) =>
        runToolCallBatch({ deps, req: { message: 'q', sessionId: 's1' } as never, ctx: ctx as never, tools: [], messages, toolCalls: toolCalls as never, state });
    return { events, state, messages, ctx, run };
}

const results = (events: Event[]) => events.filter((e): e is Extract<Event, { kind: 'result' }> => e.kind === 'result');

beforeEach(() => {
    executeTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    delegate.mockReset();
    spawn.mockReset();
    orchestrate.mockClear();
    fakeRun.mockReset();
    clock = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    __setChatTurnIntegrationsForTest([fakeIntegration]);
});
afterEach(() => {
    jest.restoreAllMocks();
    __setChatTurnIntegrationsForTest(null);
});

describe('시작을 알린 호출은 결과도 한 번 알린다 — 위임·오케스트레이션 갈래', () => {
    it('delegate_agent_task 가 작업을 위임하면(started) 시작 뒤에 성공 결과가 한 번 온다', async () => {
        const json = JSON.stringify({ task_id: '76023f9d-0000-4000-8000-000000000000', status: 'started', note: '백그라운드 에이전트 작업으로 위임되었습니다.' });
        orchestrate.mockImplementationOnce(async () => { clock += 250; return json; });
        const { events, messages, run } = setup();
        await run([{ id: 'c1', name: DELEGATE_AGENT_TASK_TOOL_NAME, args: { goal: '보고서 작성' } }]);
        expect(events.map((e) => `${e.kind}:${e.toolName}`)).toEqual([`start:${DELEGATE_AGENT_TASK_TOOL_NAME}`, `result:${DELEGATE_AGENT_TASK_TOOL_NAME}`]);
        const summary = results(events)[0].summary!;
        expect(summary).toMatchObject({ ok: true, durationMs: 250 });
        expect(summary.args).toContain('보고서 작성');
        expect(summary.preview).toContain('started');
        // 모델에게 가는 결과는 그대로다
        expect(messages).toHaveLength(1);
        expect(messages[0]).toMatchObject({ role: 'tool', tool_call_id: 'c1', content: expect.stringContaining('started') });
    });

    it('delegate_expert(서브에이전트 위임)도 성공 결과를 한 번 알린다', async () => {
        delegate.mockImplementationOnce(async () => { clock += 1200; return '전문가 답변'; });
        const { events, run } = setup();
        await run([{ id: 'c1', name: CHAT_DELEGATE_TOOL_NAME, args: { subgoal: '세율 확인' } }]);
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
        expect(results(events)[0]).toMatchObject({ toolName: CHAT_DELEGATE_TOOL_NAME, summary: { ok: true, durationMs: 1200, preview: '전문가 답변' } });
    });

    it('spawn_agents(병렬 위임)도 성공 결과를 한 번 알린다', async () => {
        spawn.mockResolvedValueOnce('태스크 1 결과');
        const { events, run } = setup();
        await run([{ id: 'c1', name: SPAWN_AGENTS_TOOL_NAME, args: { tasks: [{ prompt: 'a' }] } }]);
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
        expect(results(events)[0]).toMatchObject({ toolName: SPAWN_AGENTS_TOOL_NAME, summary: { ok: true } });
    });

    it('add-on 이 기여한 오케스트레이션 도구(가짜 통합)도 성공 결과를 한 번 알린다', async () => {
        fakeRun.mockResolvedValueOnce('참여 전문가: A, B\n\n결론');
        const { events, run } = setup();
        await run([{ id: 'c1', name: FAKE_TOOL, args: { topic: 't' } }]);
        expect(fakeRun).toHaveBeenCalledTimes(1);
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
        expect(results(events)[0]).toMatchObject({ toolName: FAKE_TOOL, summary: { ok: true } });
    });

    it('도구가 실패 글(Error: …)을 돌려주면 ok=false', async () => {
        delegate.mockResolvedValueOnce('Error: 전문가 위임 실패 — 시간 초과. 직접 답변을 작성하세요.');
        const { events, run } = setup();
        await run([{ id: 'c1', name: CHAT_DELEGATE_TOOL_NAME, args: { subgoal: 'x' } }]);
        expect(results(events)[0].summary).toMatchObject({ ok: false });
    });
});

describe('한도 초과(Error: …)는 실패로 알린다', () => {
    it('delegate_expert 한도', async () => {
        const { events, state, run } = setup();
        state.delegateCalls = CHAT_SUBAGENT.MAX_CALLS;
        await run([{ id: 'c1', name: CHAT_DELEGATE_TOOL_NAME, args: { subgoal: 'x' } }]);
        expect(delegate).not.toHaveBeenCalled();
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
        expect(results(events)[0].summary).toMatchObject({ ok: false, preview: expect.stringContaining('한도') });
    });

    it('spawn_agents 한도', async () => {
        const { events, state, run } = setup();
        state.spawnCalls = AGENT_SPAWN.MAX_CALLS_PER_MESSAGE;
        await run([{ id: 'c1', name: SPAWN_AGENTS_TOOL_NAME, args: { tasks: [{ prompt: 'a' }] } }]);
        expect(spawn).not.toHaveBeenCalled();
        expect(results(events)).toHaveLength(1);
        expect(results(events)[0].summary).toMatchObject({ ok: false });
    });

    it('오케스트레이션 한도', async () => {
        const { events, state, run } = setup();
        state.orchestrationCalls = ORCHESTRATION_DISPATCH.MAX_CALLS_PER_MESSAGE;
        await run([{ id: 'c1', name: DELEGATE_AGENT_TASK_TOOL_NAME, args: { goal: 'x' } }]);
        expect(orchestrate).not.toHaveBeenCalled();
        expect(results(events)).toHaveLength(1);
        expect(results(events)[0].summary).toMatchObject({ ok: false });
    });
});

describe('셰도우 계측의 성공 판정은 도구 카드와 같은 규칙이다', () => {
    it.each([
        ['Error: 작업 위임 실패 — db down', false],
        // 'Error' 로 시작하지만 실패 글 접두(Error:)가 아닌 정상 결과 — 카드와 계측이 함께 성공으로 본다
        ['Errors 목록 정리 결과: 없음', true],
    ])('%s → %s', async (text, ok) => {
        orchestrate.mockResolvedValueOnce(text);
        const { events, ctx, run } = setup();
        ctx.orchestrationTelemetry = { addonToolIntent: false, taskDelegateIntent: true, exposed: [DELEGATE_AGENT_TASK_TOOL_NAME] };
        await run([{ id: 'c1', name: DELEGATE_AGENT_TASK_TOOL_NAME, args: { goal: 'x' } }]);
        expect(results(events)[0].summary!.ok).toBe(ok);
        expect(ctx.orchestrationTelemetry.success).toBe(ok);
    });
});

describe('알림 콜백이 throw 해도 도구 결과는 모델에게 돌아간다', () => {
    it('위임 갈래', async () => {
        delegate.mockResolvedValueOnce('전문가 답변');
        const { events, messages, run } = setup({ throwingCallbacks: true });
        await expect(run([{ id: 'c1', name: CHAT_DELEGATE_TOOL_NAME, args: { subgoal: 'x' } }])).resolves.toEqual(['전문가 답변']);
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
        expect(messages[0]).toMatchObject({ role: 'tool', content: expect.stringContaining('전문가 답변') });
    });

    it('일반 도구 갈래', async () => {
        const { events, messages, run } = setup({ throwingCallbacks: true });
        await run([{ id: 'c1', name: 'web_search', args: { query: 'a' } }]);
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
        expect(messages[0]).toMatchObject({ role: 'tool', content: expect.stringContaining('ok') });
    });
});

describe('일반 도구 경로는 결과 알림이 중복되지 않는다(호출당 정확히 한 번)', () => {
    it('순차 실행', async () => {
        const { events, run } = setup();
        await run([{ id: 'c1', name: 'web_search', args: { query: 'a' } }]);
        expect(events.map((e) => `${e.kind}:${e.toolName}`)).toEqual(['start:web_search', 'result:web_search']);
        expect(results(events)[0].summary).toMatchObject({ ok: true, preview: 'ok' });
    });

    it('읽기 전용 병렬 선실행 — 소비할 때 다시 알리지 않는다', async () => {
        const { events, messages, run } = setup();
        await run([{ id: 'c1', name: 'web_search', args: { query: 'a' } }, { id: 'c2', name: 'web_search', args: { query: 'b' } }]);
        expect(executeTool).toHaveBeenCalledTimes(2);
        expect(events.filter((e) => e.kind === 'start')).toHaveLength(2);
        expect(results(events)).toHaveLength(2);
        expect(messages).toHaveLength(2);
    });

    it('도구와 위임이 섞인 배치 — 호출마다 시작 1·결과 1', async () => {
        delegate.mockResolvedValueOnce('전문가 답변');
        orchestrate.mockResolvedValueOnce(JSON.stringify({ task_id: 't-1', status: 'started' }));
        const { events, run } = setup();
        await run([
            { id: 'c1', name: 'web_search', args: { query: 'a' } },
            { id: 'c2', name: CHAT_DELEGATE_TOOL_NAME, args: { subgoal: 'x' } },
            { id: 'c3', name: DELEGATE_AGENT_TASK_TOOL_NAME, args: { goal: 'y' } },
        ]);
        expect(events.map((e) => `${e.kind}:${e.toolName}`)).toEqual([
            'start:web_search', 'result:web_search',
            `start:${CHAT_DELEGATE_TOOL_NAME}`, `result:${CHAT_DELEGATE_TOOL_NAME}`,
            `start:${DELEGATE_AGENT_TASK_TOOL_NAME}`, `result:${DELEGATE_AGENT_TASK_TOOL_NAME}`,
        ]);
        expect(results(events).every((e) => e.summary?.ok === true)).toBe(true);
    });
});
