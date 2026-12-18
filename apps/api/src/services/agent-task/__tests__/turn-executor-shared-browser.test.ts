/**
 * 턴 실행기의 공유 브라우저 처리 — 호출 문맥(id·체크포인트 저장 여부)·미실행 제외·결과 스텝 뒤 정리·종료 신호.
 */
const order: string[] = [];
const addAgentTaskStep = jest.fn(async (s: { stepType: string }) => { order.push(`step:${s.stepType}`); });
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ addAgentTaskStep, updateAgentTask: async () => undefined }), getPool: () => ({}) }));
jest.mock('../../PushService', () => ({ getPushService: () => ({ sendPush: async () => undefined }) }));
jest.mock('../../task-sandbox/tools', () => ({ TASK_TERMINATE_SENTINEL: '__TERMINATE__' }));
const request = jest.fn();
jest.mock('../../task-sandbox/approval-gate', () => ({ requiresApproval: () => false, getApprovalRegistry: () => ({ request, isAutoApprove: () => false }) }));
jest.mock('../../task-sandbox/planning', () => ({ currentPlanStepIndex: () => undefined }));
jest.mock('../task-steps', () => ({ runTool: jest.fn(), isSearchTool: () => false }));
jest.mock('../tool-args', () => ({ prepareToolArgs: (a: unknown) => a }));
jest.mock('../../tool-parallel', () => ({ ...jest.requireActual('../../tool-parallel'), prefetchReadOnlyCalls: async () => new Map() }));
const markToolCallInFlight = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../turn-reentry', () => ({ writeTurnCheckpoint: async () => undefined, markToolCallInFlight: (...a: unknown[]) => markToolCallInFlight(...a) }));
jest.mock('../../../data/repositories/agent-task-repository', () => ({ AgentTaskRepository: jest.fn().mockImplementation(() => ({ markParked: async () => undefined })) }));

import { executeTurnToolCalls } from '../turn-executor';
import { AgentTaskAbort } from '../types';
import { AGENT_TASK_OWNERSHIP_ABORT, AGENT_TASK_SHUTDOWN_ABORT } from '../shutdown-drain';
import { getBrowserCallContext, type BrowserCallContext } from '../../../utils/tool-call-context';
import type { ChatMessage, ToolCall } from '../../../llm/types';

const BR = 'br_0123456789abcdef0123456789abcdef';
const call = (id: string, name: string, args: Record<string, unknown> = {}): ToolCall => ({ id, type: 'function', function: { name, arguments: args } }) as ToolCall;

/** 공유 브라우저 런타임 대역 — 핸들러 자리에서 호출 문맥을 읽고 실행기처럼 settlement 를 남긴다 */
function runtime(behave: (ctx: BrowserCallContext | undefined, name: string) => { result: string; notRun?: boolean; shared?: boolean }) {
    const seen: Array<BrowserCallContext | undefined> = [];
    return {
        seen,
        usesSharedBrowser: true,
        isTaskTool: () => true,
        consumeDeviceLoss: () => null,
        getPlanSnapshot: () => [],
        executeTaskTool: jest.fn(async (name: string, _args: unknown, opts: { onBeforeExecute?: (i: { sharedBrowser: boolean }) => Promise<void> }) => {
            const ctx = getBrowserCallContext();
            seen.push(ctx ? { ...ctx } : undefined);
            const b = behave(ctx, name);
            await opts.onBeforeExecute?.({ sharedBrowser: b.shared ?? name === 'browser' });
            if (ctx) ctx.settlement = { notRun: !!b.notRun, settle: async () => { order.push('settle'); } };
            return b.result;
        }),
    };
}

function input(taskRuntime: unknown, toolCalls: ToolCall[], over: Record<string, unknown> = {}) {
    const conversation: ChatMessage[] = [{ role: 'assistant', content: '', tool_calls: toolCalls }];
    const executionProof = { executedTool: false } as { executedTool: boolean };
    return {
        conversation, executionProof,
        args: {
            toolCalls, taskRuntime, sandboxCfg: { approvalPolicy: 'none', approvalTimeoutMs: 1000 },
            extraToolNames: new Set<string>(), mcp: {}, userCtx: { userId: 'u1' }, userId: 'u1', taskId: 't1', turn: 3,
            conversation, usedTools: new Set<string>(), signal: new AbortController().signal, executionProof,
            stepNumber: 1, searchCalls: 0, browserCalls: 0, pausedMs: 0, approvalTimeouts: 0,
            getCurStatus: () => 'running', update: jest.fn(async () => undefined), emitStep: jest.fn(), ...over,
        } as unknown as Parameters<typeof executeTurnToolCalls>[0],
    };
}

beforeEach(() => { jest.clearAllMocks(); order.length = 0; });

describe('executeTurnToolCalls — 공유 브라우저', () => {
    it('호출 문맥에 호출 id·사용자·체크포인트 저장 여부를 싣고, 실행 중 표식은 남기지 않는다', async () => {
        const rt = runtime(() => ({ result: '[stdout]\n{"ok":true,"results":[]}\n[exit=0 1ms]' }));
        const { args, executionProof } = input(rt, [call(BR, 'browser', { actions: [{ type: 'click', selector: '#a' }] })], { checkpointSaved: true });
        const out = await executeTurnToolCalls(args);
        expect(rt.seen[0]).toMatchObject({ callId: BR, userId: 'u1', checkpointSaved: true });
        expect(markToolCallInFlight).not.toHaveBeenCalled();
        expect(out.browserCalls).toBe(1);
        expect(executionProof.executedTool).toBe(true);
    });

    it('체크포인트 저장 여부를 모르면(넘기지 않으면) 저장되지 않은 것으로 싣는다', async () => {
        const rt = runtime(() => ({ result: 'ok' }));
        await executeTurnToolCalls(input(rt, [call(BR, 'browser')]).args);
        expect(rt.seen[0]?.checkpointSaved).toBe(false);
    });

    it('실행하지 않은 호출은 호출 횟수·사용 도구·실행 증거에서 뺀다(결과 스텝은 남긴다)', async () => {
        const rt = runtime(() => ({ result: '[stdout]\n{}\n[stderr]\n[브라우저 미실행] 사용자 조작 중\n[exit=-1 1ms]', notRun: true }));
        const { args, executionProof } = input(rt, [call(BR, 'browser')]);
        const out = await executeTurnToolCalls(args);
        expect(out.browserCalls).toBe(0);
        expect((args.usedTools as Set<string>).has('browser')).toBe(false);
        expect(executionProof.executedTool).toBe(false);
        expect(addAgentTaskStep).toHaveBeenCalledWith(expect.objectContaining({ stepType: 'tool_result', toolCallId: BR }));
    });

    it('저널로 재개한 미실행 호출도 호출 횟수·사용 도구에 넣지 않는다 — 실행한 저널 호출은 센다', async () => {
        const notRun = '[stdout]\n{}\n[stderr]\n[브라우저 미실행] 사용자 조작 중\n[exit=-1 1ms]';
        const ran = `${BR.slice(0, -1)}0`;
        const rt = runtime(() => ({ result: 'unused' }));
        const journal = new Map([[BR, notRun]]);
        const first = input(rt, [call(BR, 'browser')], { journal });
        const out = await executeTurnToolCalls(first.args);
        expect(rt.executeTaskTool).not.toHaveBeenCalled();
        expect(out.browserCalls).toBe(0);
        expect((first.args.usedTools as Set<string>).has('browser')).toBe(false);

        const again = input(rt, [call(BR, 'browser'), call(ran, 'browser')], { journal: new Map([[BR, notRun], [ran, '[stdout]\n{"ok":true}\n[exit=0 1ms]']]) });
        const both = await executeTurnToolCalls(again.args);
        expect(both.browserCalls).toBe(1);
        expect((again.args.usedTools as Set<string>).has('browser')).toBe(true);
    });

    it('앞선 호출이 이미 넣은 사용 도구는 미실행 호출이 빼지 않는다', async () => {
        let n = 0;
        const rt = runtime(() => ({ result: 'ok', notRun: n++ === 1 }));
        const { args } = input(rt, [call(BR, 'browser'), call(`${BR.slice(0, -1)}0`, 'browser')]);
        const out = await executeTurnToolCalls(args);
        expect(out.browserCalls).toBe(1);
        expect((args.usedTools as Set<string>).has('browser')).toBe(true);
    });

    it('ack·화면 본 세대 기록(settle)은 결과 스텝 저장 뒤에만 부른다', async () => {
        const rt = runtime(() => ({ result: 'ok' }));
        await executeTurnToolCalls(input(rt, [call(BR, 'browser')]).args);
        expect(order).toEqual(['step:tool_result', 'settle']);
    });

    it.each([
        ['서버 종료', AGENT_TASK_SHUTDOWN_ABORT],
        ['실행 소유권 상실', AGENT_TASK_OWNERSHIP_ABORT],
    ])('%s로 끊긴 호출은 결과 스텝·ack 없이 끝낸다(재개 때 같은 호출이 결과를 다시 받는다)', async (_label, reason) => {
        const ac = new AbortController();
        const rt = runtime(() => { ac.abort(reason); return { result: '실행 결과 확인이 멈췄습니다' }; });
        await expect(executeTurnToolCalls(input(rt, [call(BR, 'browser')], { signal: ac.signal }).args)).rejects.toBeInstanceOf(AgentTaskAbort);
        expect(addAgentTaskStep).not.toHaveBeenCalled();
        expect(order).not.toContain('settle');
    });

    it('실행 중 표식(172)의 결과 불명 질문에서 뺀다 — 같은 id 가 표식으로 남아 있어도 묻지 않고 실행 경로로 보낸다', async () => {
        const rt = runtime(() => ({ result: 'ok' }));
        await executeTurnToolCalls(input(rt, [call(BR, 'browser')], { unknownOutcomeId: BR }).args);
        expect(request).not.toHaveBeenCalled();
        expect(rt.executeTaskTool).toHaveBeenCalledTimes(1);
    });

    it('브라우저가 아닌 절차 skill_run 은 id 가 br_ 여도 종전처럼 실행 중 표식을 남긴다', async () => {
        const rt = runtime(() => ({ result: 'ok', shared: false }));
        await executeTurnToolCalls(input(rt, [call(BR, 'skill_run', { skill_id: 's1' })]).args);
        expect(markToolCallInFlight).toHaveBeenCalledWith('t1', BR, 'skill_run');
    });

    it('공유 브라우저가 아닌 실행기(로컬)는 호출 문맥을 싣지 않는다', async () => {
        const rt = { ...runtime(() => ({ result: 'ok' })), usesSharedBrowser: false };
        await executeTurnToolCalls(input(rt, [call(BR, 'browser')]).args);
        expect(rt.seen[0]).toBeUndefined();
    });
});
