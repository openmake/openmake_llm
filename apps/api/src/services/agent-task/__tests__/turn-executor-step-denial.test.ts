/**
 * 작업 턴 실행의 거절 표지 저장·전달(2026-12-19) — 실행하지 않은 호출은 스텝의 denial 칸(234)과 진행 알림에 거절 표지를 싣는다.
 * 승인 거절(사유: 사람·만료·정책 바닥, 읽기 선실행 포함)·정책 거절(runTool 의 onDenial — 거절한 자리가 실은 표지)·task 도구의 거절.
 * 일반 실패·성공·중단에는 싣지 않는다. 모델에게 가는 글·스텝 status·저널 id(tool_call_id)·저널 재사용은 종전과 같다.
 */
const addAgentTaskStep = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ addAgentTaskStep, updateAgentTask: async () => undefined }), getPool: () => ({}) }));
jest.mock('../../PushService', () => ({ getPushService: () => ({ sendPush: async () => undefined }) }));
jest.mock('../../task-sandbox/tools', () => ({ TASK_TERMINATE_SENTINEL: '__TERMINATE__' }));
jest.mock('../../task-sandbox/planning', () => ({ currentPlanStepIndex: () => undefined }));
jest.mock('../../../security/security-audit', () => ({ auditSecurityEvent: jest.fn(async () => undefined) }));
let registry: import('../../task-sandbox/approval-gate').ApprovalRegistry;
jest.mock('../../task-sandbox/approval-gate', () => {
    const actual = jest.requireActual('../../task-sandbox/approval-gate');
    return { ...actual, getApprovalRegistry: () => registry };
});
const runTool = jest.fn(async (..._a: unknown[]): Promise<string> => '도구 결과');
jest.mock('../task-steps', () => ({ runTool: (...a: unknown[]) => runTool(...a), isSearchTool: () => false }));
jest.mock('../tool-args', () => ({ prepareToolArgs: (a: unknown) => a }));
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ runWithUserInputContext: (_c: unknown, fn: () => Promise<unknown>) => fn() }),
}));
jest.mock('../turn-reentry', () => ({ writeTurnCheckpoint: async () => undefined, markToolCallInFlight: async () => undefined }));
jest.mock('../tool-receipt', () => ({ ...jest.requireActual('../tool-receipt'), startReceipt: async () => 'k', finishReceipt: async () => undefined }));
jest.mock('../../../data/repositories/agent-task-repository', () => ({ AgentTaskRepository: jest.fn(() => ({ markParked: async () => undefined })) }));
jest.mock('../../../runtime-ports/skill-runtime', () => ({
    LOAD_SKILL_TOOL_NAME: 'load_skill',
    getSkillRuntime: () => ({ applyCatalogToTools: async (tools: unknown[]) => tools }),
}));
/** 시간 상한 — 켜면 실행이 끝난 뒤 시간 초과로 끝난 것처럼 만든다(늦게 온 거절 표지는 받지 않아야 한다). */
let forceTimeout = false;
jest.mock('../tool-call-cap', () => {
    const actual = jest.requireActual('../tool-call-cap');
    return {
        ...actual,
        runWithToolCallCap: (run: () => Promise<unknown>, opts: { onTimeout: () => unknown }) =>
            (forceTimeout ? run().then(() => opts.onTimeout()) : actual.runWithToolCallCap(run, opts)),
    };
});

import { executeTurnToolCalls } from '../turn-executor';
import { assembleAgentTools } from '../tool-assembly';
import { ApprovalRegistry } from '../../task-sandbox/approval-gate';
import { getApprovalRejectedNotice } from '../../../prompts/agent-task-approval';
import type { ChatMessage, ToolDefinition } from '../../../llm/types';
import type { TaskSandboxApprovalPolicy, TaskSandboxConfig } from '../../../config/task-sandbox';
import type { ToolPolicyDenial } from '../../../tool-contract/types';

const tool = (name: string): ToolDefinition => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } }) as ToolDefinition;
const catalog = [tool('web_search'), tool('srv::create_item'), tool('srv::search_docs'), tool('mcp_call'), tool('ask_human')];
const legacyCfg = (approvalPolicy: TaskSandboxApprovalPolicy, approvalTimeoutMs = 60_000) =>
    ({ enabled: false, extraTools: [], internalOnly: false, approvalPolicy, approvalTimeoutMs }) as unknown as TaskSandboxConfig;

async function input(policy: TaskSandboxApprovalPolicy, calls: Array<{ id: string; name: string; args?: Record<string, unknown> }>, overrides: Record<string, unknown> = {}) {
    const sandboxCfg = legacyCfg(policy, (overrides.approvalTimeoutMs as number | undefined) ?? 60_000);
    const { extraToolNames } = await assembleAgentTools({ mcpTools: catalog, taskRuntime: null, sandboxCfg, goal: 'g' });
    const conversation: ChatMessage[] = [{ role: 'assistant', content: '', tool_calls: [] }];
    const emitStep = jest.fn();
    return {
        conversation, emitStep,
        args: {
            toolCalls: calls.map((c) => ({ id: c.id, function: { name: c.name, arguments: c.args ?? {} } })),
            taskRuntime: null, sandboxCfg, extraToolNames, mcp: {}, userCtx: { userId: 'u1' }, userId: 'u1', taskId: 't1', turn: 1,
            conversation, usedTools: new Set<string>(), signal: new AbortController().signal,
            stepNumber: 1, searchCalls: 0, browserCalls: 0, pausedMs: 0, approvalTimeouts: 0,
            getCurStatus: () => 'running', update: jest.fn(async () => undefined), emitStep, ...overrides,
        } as unknown as Parameters<typeof executeTurnToolCalls>[0],
    };
}

type StepParams = { toolName: string; content: string; toolCallId?: string; denial?: unknown; status?: unknown };
const steps = (): StepParams[] => addAgentTaskStep.mock.calls.map((c) => c[0] as StepParams);
const toolResults = (conversation: ChatMessage[]) => conversation.filter((m) => m.role === 'tool').map((m) => m.content);
/** runTool 이 거절한 자리의 표지를 onDenial(9번째 인자)로 넘기고 실패 글을 돌려준다 — 디스패처·보안 실행기의 거절과 같은 모양 */
const deniedBy = (kind: ToolPolicyDenial['kind'], text = `Error: 도구 실행이 정책에 의해 거절되었습니다 (${kind})`) =>
    async (...a: unknown[]): Promise<string> => { (a[8] as ((d: ToolPolicyDenial) => void) | undefined)?.({ kind }); return text; };
const waitForPending = async (): Promise<Awaited<ReturnType<ApprovalRegistry['list']>>> => {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
        const p = await registry.list('u1');
        if (p.length > 0) return p;
        await new Promise((r) => setTimeout(r, 5));
    }
    return [];
};

beforeEach(() => { jest.clearAllMocks(); runTool.mockImplementation(async () => '도구 결과'); registry = new ApprovalRegistry(); forceTimeout = false; });

describe('승인 거절 → deniedReason', () => {
    it('사람의 거절: 스텝·진행 알림에 싣고, 글·저널 id 는 종전 그대로, status 는 넘기지 않는다', async () => {
        const { args, conversation, emitStep } = await input('high-risk', [{ id: 'c1', name: 'srv::create_item' }]);
        const done = executeTurnToolCalls(args);
        const pending = await waitForPending();
        await registry.reject(pending[0].approvalId, 'u1');
        await done;
        const notice = getApprovalRejectedNotice('srv::create_item', 'user', undefined);
        expect(toolResults(conversation)).toEqual([notice]);
        expect(steps()).toEqual([expect.objectContaining({ toolName: 'srv::create_item', content: notice, toolCallId: 'c1', denial: { deniedReason: 'user' } })]);
        expect(steps()[0]).not.toHaveProperty('status');
        expect(emitStep).toHaveBeenCalledWith('tool_result', 'srv::create_item', notice, { deniedReason: 'user' });
    });

    it('무응답 만료 → timeout', async () => {
        const { args } = await input('high-risk', [{ id: 'c1', name: 'srv::create_item' }], { approvalTimeoutMs: 20 });
        await executeTurnToolCalls(args);
        expect(steps()[0].denial).toEqual({ deniedReason: 'timeout' });
    });

    it('정책 바닥(none) → policy_floor — 선실행 후보도 같다', async () => {
        registry.setAutoApprove('t1', true);
        const { args } = await input('none', [{ id: 'c1', name: 'srv::create_item' }, { id: 'c2', name: 'srv::search_docs', args: { q: 'a' } }]);
        await executeTurnToolCalls(args);
        expect(steps().map((s) => [s.toolCallId, s.denial])).toEqual([['c1', { deniedReason: 'policy_floor' }], ['c2', { deniedReason: 'policy_floor' }]]);
    });

    it('대기 중 중단은 거절로 싣지 않는다', async () => {
        const ac = new AbortController();
        const { args } = await input('high-risk', [{ id: 'c1', name: 'srv::create_item' }], { signal: ac.signal });
        const done = executeTurnToolCalls(args).catch((e: unknown) => e);
        await waitForPending();
        ac.abort();
        await done;
        expect(steps().filter((s) => s.denial !== undefined)).toEqual([]);
    });
});

describe('정책 거절(runTool onDenial) → deniedPolicy', () => {
    it.each(['role', 'hook', 'egress', 'args', 'ssrf', 'circuit'] as const)('%s: 스텝·진행 알림에 싣고 글은 runTool 이 준 그대로', async (kind) => {
        runTool.mockImplementation(deniedBy(kind));
        const { args, conversation, emitStep } = await input('none', [{ id: 'c1', name: 'web_search', args: { query: 'a' } }]);
        await executeTurnToolCalls(args);
        const text = `Error: 도구 실행이 정책에 의해 거절되었습니다 (${kind})`;
        expect(toolResults(conversation)).toEqual([text]);
        expect(steps()).toEqual([expect.objectContaining({ content: text, toolCallId: 'c1', denial: { deniedPolicy: kind } })]);
        expect(emitStep).toHaveBeenCalledWith('tool_result', 'web_search', text, { deniedPolicy: kind });
    });

    it('서킷 차단의 남은 시간: 스텝(저장)·진행 알림 모두에 deniedRetryAfterMs 로 싣고 글은 그대로', async () => {
        const text = 'Error: 서킷 차단';
        runTool.mockImplementation(async (...a: unknown[]): Promise<string> => {
            (a[8] as ((d: ToolPolicyDenial) => void) | undefined)?.({ kind: 'circuit', retryAfterMs: 287_000 });
            return text;
        });
        const { args, conversation, emitStep } = await input('none', [{ id: 'c1', name: 'web_search', args: { query: 'a' } }]);
        await executeTurnToolCalls(args);
        const denial = { deniedPolicy: 'circuit', deniedRetryAfterMs: 287_000 };
        expect(toolResults(conversation)).toEqual([text]);
        expect(steps()).toEqual([expect.objectContaining({ content: text, toolCallId: 'c1', denial })]);
        expect(emitStep).toHaveBeenCalledWith('tool_result', 'web_search', text, denial);
    });

    it('승인한 뒤 실행 안에서 막힌 호출도 정책 거절이다', async () => {
        runTool.mockImplementation(deniedBy('args'));
        const { args } = await input('high-risk', [{ id: 'c1', name: 'srv::create_item', args: { path: '/opt/elsewhere/x' } }]);
        const done = executeTurnToolCalls(args);
        const pending = await waitForPending();
        await registry.approve(pending[0].approvalId, 'u1');
        await done;
        expect(steps()[0].denial).toEqual({ deniedPolicy: 'args' });
    });

    it('읽기 선실행(병렬)도 호출마다 제 표지만 싣는다', async () => {
        registry.setAutoApprove('t1', true);
        runTool.mockImplementation(async (...a: unknown[]) =>
            ((a[2] as Record<string, unknown>).query === 'a' ? deniedBy('ssrf')(...a) : '도구 결과'));
        const { args } = await input('all', [{ id: 'c1', name: 'web_search', args: { query: 'a' } }, { id: 'c2', name: 'web_search', args: { query: 'b' } }]);
        await executeTurnToolCalls(args);
        expect(steps().map((s) => [s.toolCallId, s.denial])).toEqual([['c1', { deniedPolicy: 'ssrf' }], ['c2', undefined]]);
    });

    it('시간 상한으로 끝난 호출은 늦게 온 표지를 싣지 않는다', async () => {
        forceTimeout = true;
        runTool.mockImplementation(deniedBy('role'));
        const { args } = await input('none', [{ id: 'c1', name: 'web_search', args: { query: 'a' } }]);
        await executeTurnToolCalls(args);
        expect(steps()[0].denial).toBeUndefined();
    });
});

describe('task 도구의 거절 → executeTaskTool onDenial', () => {
    it('task 도구 실행부가 알린 표지를 싣는다', async () => {
        const taskRuntime = {
            isTaskTool: (n: string) => n === 'bash', getPlanSnapshot: () => [],
            executeTaskTool: jest.fn(async (_n: string, _a: unknown, opts: { onDenial?: (d: unknown) => void }) => {
                opts.onDenial?.({ deniedPolicy: 'hook' });
                return 'Error: 도구 "bash" 호출이 정책 훅에 의해 거절되었습니다: 셸 금지';
            }),
        };
        const { args, emitStep } = await input('none', [{ id: 'c1', name: 'bash', args: { command: 'ls' } }], { taskRuntime, extraToolNames: new Set<string>() });
        await executeTurnToolCalls(args);
        expect(steps()[0]).toMatchObject({ toolName: 'bash', toolCallId: 'c1', denial: { deniedPolicy: 'hook' } });
        expect(emitStep).toHaveBeenCalledWith('tool_result', 'bash', expect.any(String), { deniedPolicy: 'hook' });
    });
});

describe('오탐 없음 — 일반 실패·성공·저널 재사용', () => {
    it('일반 실패(외부 403 글)·성공에는 denial 칸도, 진행 알림 표지도 없다', async () => {
        runTool.mockImplementation(async (...a: unknown[]) =>
            ((a[2] as Record<string, unknown>).query === 'a' ? 'Error: HTTP 403 Forbidden — permission denied' : '도구 결과'));
        const { args, emitStep } = await input('none', [{ id: 'c1', name: 'web_search', args: { query: 'a' } }]);
        await executeTurnToolCalls(args);
        expect(steps()[0]).not.toHaveProperty('denial');
        expect(emitStep).toHaveBeenCalledWith('tool_result', 'web_search', 'Error: HTTP 403 Forbidden — permission denied');
        expect(emitStep.mock.calls.every((c) => c.length === 3)).toBe(true);
        addAgentTaskStep.mockClear();
        const ok = await input('none', [{ id: 'c2', name: 'web_search', args: { query: 'b' } }]);
        await executeTurnToolCalls(ok.args);
        expect(steps()[0]).toMatchObject({ content: '도구 결과', toolCallId: 'c2' });
        expect(steps()[0]).not.toHaveProperty('denial');
    });

    it('저널 재사용(재개)은 다시 실행하지도, 새 스텝을 쓰지도 않는다(첫 스텝의 표지가 그대로 남는다)', async () => {
        const { args, conversation } = await input('high-risk', [{ id: 'c1', name: 'srv::create_item' }], {
            journal: new Map([['c1', getApprovalRejectedNotice('srv::create_item', 'user', undefined)]]),
        });
        await executeTurnToolCalls(args);
        expect(runTool).not.toHaveBeenCalled();
        expect(addAgentTaskStep).not.toHaveBeenCalled();
        expect(await registry.list('u1')).toEqual([]);
        expect(toolResults(conversation)).toEqual([getApprovalRejectedNotice('srv::create_item', 'user', undefined)]);
    });
});
