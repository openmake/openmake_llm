const continueMock = jest.fn();
jest.mock('./continuation', () => ({
    chainBudgetState: jest.requireActual('./continuation').chainBudgetState,
    continueAsNewSegment: (...a: unknown[]) => continueMock(...a),
    followExistingSuccessor: (...a: unknown[]) => followMock(...a),
}));
const followMock = jest.fn();
const ratioMock = jest.fn(() => 0.5);
jest.mock('./turn-context', () => ({ contextUsageRatio: () => ratioMock() }));
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../utils/logger', () => ({ createLogger: () => mockLogger }));
const db = { getAgentTask: jest.fn(), addAgentTaskStep: jest.fn().mockResolvedValue(undefined) };
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => db, getPool: () => ({}) }));
const initWorkspaceBaseline = jest.fn();
jest.mock('./code-diff', () => ({ initWorkspaceBaseline: (...a: unknown[]) => initWorkspaceBaseline(...a) }));
const markChainCancelled = jest.fn().mockResolvedValue(undefined);
jest.mock('../../data/repositories/agent-task-chain-repository', () => ({ AgentTaskChainRepository: jest.fn(() => ({ markChainCancelled })) }));
const inheritBrowser = jest.fn();
const waitForBrowserReturn = jest.fn();
jest.mock('../task-sandbox/browser-continuation', () => ({
    inheritBrowser: (...a: unknown[]) => inheritBrowser(...a), waitForBrowserReturn: (...a: unknown[]) => waitForBrowserReturn(...a),
}));
const removeLegacyBrowserFiles = jest.fn();
jest.mock('../task-sandbox/browser-legacy-cleanup', () => ({ removeLegacyBrowserFiles: (...a: unknown[]) => removeLegacyBrowserFiles(...a) }));
jest.mock('../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../config/runtime-limits');
    return { ...actual, AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, FINAL_TURN_NUDGE_ENABLED: true } };
});
import { getAgentTaskDeliverFirstNudge } from '../../prompts/agent-task-prompt';
import { loadChainContext, chainGateInput, finishAsContinued, finishIfAlreadyContinued, gateTurnWithContinuation, prepareSegmentWorkspace, segmentHasProgress, effectiveSegmentTimeoutMs } from './continuation-hook';
import { proofFields, restoreExecutionProof } from './execution-proof';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { AGENT_TASK_LONG_RUNNING } from '../../config/agent-task-long-running';
import { HANDOFF_SUMMARY_MARKER } from '../../prompts/agent-task-context';
import type { ChatMessage, ToolDefinition } from '../../llm/types';

const budget = { maxDurationMs: 10_000, maxTotalTokens: 1000, maxSegments: 3, startedAt: 0 };
const rt = { localWorkdir: '/ws', workspacePath: '/ws' } as never;
beforeEach(() => {
    waitForBrowserReturn.mockReset().mockResolvedValue(true);
    inheritBrowser.mockReset().mockResolvedValue(undefined);
    removeLegacyBrowserFiles.mockReset().mockResolvedValue(undefined);
});

describe('continuation-hook', () => {
    beforeEach(() => jest.clearAllMocks());
    it('체인이 아니면 loadChainContext 는 null, chainGateInput 은 undefined', async () => {
        db.getAgentTask.mockResolvedValueOnce({ id: 't' });
        expect(await loadChainContext('t')).toBeNull();
        expect(chainGateInput(null, [], [], 'm', 0, 0)).toBeUndefined();
    });
    it('이미 읽은 행을 넘기면 체인이 아닐 때 DB 를 다시 읽지 않는다(장기 실행이 아닌 작업은 종전과 같다)', async () => {
        expect(await loadChainContext('t', { id: 't' } as never)).toBeNull();
        expect(db.getAgentTask).not.toHaveBeenCalled();
    });
    it('루트 행과 현재 행을 읽어 게이트 입력을 만든다', async () => {
        db.getAgentTask.mockResolvedValueOnce({ id: 's1', chain_root_task_id: 'root' }).mockResolvedValueOnce({ id: 'root', long_running: budget });
        const ctx = await loadChainContext('s1');
        expect(ctx?.root.id).toBe('root');
        expect(chainGateInput(ctx, [], [], 'm', 100, 10)).toEqual({ canContinue: true, contextRatio: 0.5, timeUp: false });
    });
    it('finishAsContinued — 성공하면 completed/continued 로 마감하고 true, 알림은 보내지 않는다', async () => {
        continueMock.mockResolvedValueOnce({ successorId: 's2' });
        const update = jest.fn().mockResolvedValue(undefined);
        const ok = await finishAsContinued({ ctx: { task: { id: 's1', goal: 'g' } as never, root: { id: 'root' } as never }, reason: 'context', conversation: [], turn: 3, roleState: {} as never, signal: new AbortController().signal, taskRuntime: null, userRole: 'user', activeMs: 1, totalTokens: 1, update });
        expect(ok).toBe(true);
        expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', completionPath: 'continued', result: expect.stringContaining('s2') }));
    });
    it('finishAsContinued — 실패하면 false 만 돌려주고 상태를 바꾸지 않는다', async () => {
        continueMock.mockResolvedValueOnce({ skipped: '체인 예산 소진' });
        const update = jest.fn();
        const ok = await finishAsContinued({ ctx: { task: { id: 's1', goal: 'g' } as never, root: { id: 'root' } as never }, reason: 'turns', conversation: [], turn: 3, roleState: {} as never, signal: new AbortController().signal, taskRuntime: null, userRole: 'user', activeMs: 1, totalTokens: 1, update });
        expect(ok).toBe(false);
        expect(update).not.toHaveBeenCalled();
    });
    it('주차 시간은 체인 사용량에 들어가지 않는다 — activeMs 는 호출부가 (지금-시작-주차) 로 넘긴다', () => {
        const ctx = { task: { id: 'r', chain_root_task_id: 'r' } as never, root: { id: 'r', long_running: budget } as never };
        const startedAt = 0, now = 12_000, pausedMs = 5_000;
        expect(chainGateInput(ctx, [], [], 'm', now - startedAt - pausedMs, 0)?.canContinue).toBe(true); // 7,000 < 10,000
        expect(chainGateInput(ctx, [], [], 'm', now - startedAt, 0)?.canContinue).toBe(false); // 12,000 ≥ 10,000 — 주차를 넣으면 멈춘다
    });
    it('chainGateInput — timeUp 은 세그먼트 시간 상한 × SEGMENT_TIME_RATIO(기본 0.8) 기준', () => {
        const ctx = { task: { id: 'r', chain_root_task_id: 'r' } as never, root: { id: 'r', long_running: budget } as never };
        expect(chainGateInput(ctx, [], [], 'm', 4_000, 0, 5_000)).toMatchObject({ timeUp: true });
        expect(chainGateInput(ctx, [], [], 'm', 3_999, 0, 5_000)).toMatchObject({ timeUp: false });
        expect(chainGateInput(ctx, [], [], 'm', 4_000, 0)).toMatchObject({ timeUp: false }); // 상한을 모르면 판정하지 않는다
    });
});

describe('gateTurnWithContinuation', () => {
    beforeEach(() => jest.clearAllMocks());
    const tool = { type: 'function', function: { name: 'shell', description: '', parameters: {} } } as unknown as ToolDefinition;
    const chain = () => ({ task: { id: 'r', chain_root_task_id: 'r' } as never, root: { id: 'r', long_running: budget } as never });
    const gateInput = (turn: number, conversation: ChatMessage[], flags: { searchLimitNotified: boolean; browserLimitNotified: boolean; finalTurnNotified: boolean; approvalDegradeNotified: boolean }) => ({
        taskId: 'r', turn, startTurn: 0, turnCeiling: 32, totalTokens: 0, searchCalls: 0, browserCalls: 0, approvalTimeouts: 0,
        tools: [tool], sandboxCfg: { approvalPolicy: 'none', deviceGatesShell: false } as never, conversation, flags, stepNumber: 0, emitStep: jest.fn(),
    });
    /** 이 세그먼트에서 한 턴 일한 대화(assistant 도구 호출 + 결과) */
    const worked = (): ChatMessage[] => [{ role: 'user', content: 'g' }, { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'shell', arguments: {} } }] }, { role: 'tool', content: 'ok', tool_call_id: 'c' } as ChatMessage];
    const freshFlags = () => ({ searchLimitNotified: false, browserLimitNotified: false, finalTurnNotified: false, approvalDegradeNotified: false });
    const seed = (): ChatMessage[] => [{ role: 'system', content: 's' }, { role: 'user', content: 'g' }, { role: 'user', content: `${HANDOFF_SUMMARY_MARKER} 메시지 0개를 정리` }];

    it('산출 턴 안내 — 쓴 활성 시간의 비율을 게이트에 넘긴다(장기 실행이 아닌 작업)', async () => {
        const noticesAt = async (activeMs: number): Promise<number> => {
            const conversation = worked();
            await gateTurnWithContinuation({ chain: null, model: 'm', cont: { ...cont, activeMs, segmentTimeoutMs: 10_000 }, gate: gateInput(1, conversation, freshFlags()) });
            return conversation.filter((m) => m.content === getAgentTaskDeliverFirstNudge()).length;
        };
        expect(await noticesAt(5_499)).toBe(0);
        expect(await noticesAt(5_500)).toBe(1);
    });
    it('산출 턴 안내를 했다는 표시는 체크포인트에 실리는 실행 상태에 남고, 되살린 표시가 있으면 다시 알리지 않는다', async () => {
        const tell = async (roleState: { deliverFirstTold?: boolean }, activeMs = 6_000): Promise<number> => {
            const conversation = worked();
            await gateTurnWithContinuation({ chain: null, model: 'm', cont: { ...cont, roleState: roleState as never, activeMs, segmentTimeoutMs: 10_000 }, gate: gateInput(1, conversation, freshFlags()) });
            return conversation.filter((m) => m.content === getAgentTaskDeliverFirstNudge()).length;
        };
        const early: { deliverFirstTold?: boolean } = {};
        expect(await tell(early, 1_000)).toBe(0);
        expect(proofFields('t1', early)).toEqual({}); // 알리지 않은 실행은 종전과 같은 체크포인트다

        const first: { deliverFirstTold?: boolean } = {};
        expect(await tell(first)).toBe(1);
        const saved = JSON.parse(JSON.stringify({ conversation: [], ...proofFields('t1', first) }));

        const resumed: { deliverFirstTold?: boolean } = {};
        restoreExecutionProof('t1', saved, resumed);
        expect(await tell(resumed)).toBe(0); // 압축으로 대화에서 빠졌어도
        const other: { deliverFirstTold?: boolean } = {};
        restoreExecutionProof('t2', saved, other);
        expect(await tell(other)).toBe(1); // 다른 작업의 표시는 믿지 않는다
    });
    it('폭주 방지 — 세그먼트 첫 턴(시드뿐)에 컨텍스트 0.95 여도 이어가지 않고 경고만 남긴다', async () => {
        ratioMock.mockReturnValue(0.95);
        const r = await gateTurnWithContinuation({ chain: chain(), model: 'm', cont, gate: gateInput(0, seed(), freshFlags()) });
        ratioMock.mockReturnValue(0.5);
        expect(continueMock).not.toHaveBeenCalled();
        expect(r.gate?.continuationReason).toBeNull();
        expect(r.chain).not.toBeNull(); // 체인은 끄지 않는다 — 다음 턴에 일을 하면 이어갈 수 있다
        expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringMatching(/진행 없음/));
    });
    it('폭주 방지 — 두 번째 턴이어도 시드 뒤 assistant/도구 메시지가 없으면 이어가지 않는다', async () => {
        ratioMock.mockReturnValue(0.95);
        await gateTurnWithContinuation({ chain: chain(), model: 'm', cont, gate: gateInput(1, seed(), freshFlags()) });
        ratioMock.mockReturnValue(0.5);
        expect(continueMock).not.toHaveBeenCalled();
    });
    it('폭주 방지 — 한 턴 일한 뒤(assistant+tool)에는 0.95 면 context 로 이어간다', async () => {
        ratioMock.mockReturnValue(0.95);
        continueMock.mockResolvedValueOnce({ successorId: 's2' });
        const r = await gateTurnWithContinuation({ chain: chain(), model: 'm', cont, gate: gateInput(1, [...seed(), ...worked().slice(1)], freshFlags()) });
        ratioMock.mockReturnValue(0.5);
        expect(r.gate).toBeNull();
        expect(continueMock).toHaveBeenCalledWith(expect.objectContaining({ reason: 'context' }));
    });
    it('segmentHasProgress — turn > startTurn 이고 마지막 인계 요약 뒤에 도구 일(tool, tool_calls 있는 assistant)이 있어야 한다', () => {
        expect(segmentHasProgress(worked(), 0, 0)).toBe(false);
        expect(segmentHasProgress(worked(), 1, 0)).toBe(true);
        expect(segmentHasProgress(seed(), 3, 0)).toBe(false);
        expect(segmentHasProgress([...worked(), ...seed()], 3, 0)).toBe(false); // 인계 요약 앞의 일은 세지 않는다
        // 도구 없는 텍스트 답은 진행이 아니다 — 채택됐으면 작업이 끝났고, 채택되지 않았으면(산출물 재촉 등) 일이 아니다
        expect(segmentHasProgress([...seed(), { role: 'assistant', content: '답' }], 3, 0)).toBe(false);
        expect(segmentHasProgress([...seed(), worked()[1]], 3, 0)).toBe(true); // tool_calls 있는 assistant
        expect(segmentHasProgress([...seed(), worked()[2]], 3, 0)).toBe(true); // tool 메시지
    });
    it('이어가기를 건너뛰면 사유를 info 로그로 남긴다', async () => {
        continueMock.mockResolvedValueOnce({ skipped: '체인 예산 소진' });
        await gateTurnWithContinuation({ chain: chain(), model: 'm', cont, gate: gateInput(31, worked(), freshFlags()) });
        expect(mockLogger.info).toHaveBeenCalledWith('[Continuation] 이어가기 건너뜀: r — 체인 예산 소진');
    });

    const cont = { roleState: {} as never, signal: new AbortController().signal, taskRuntime: null, userRole: 'user' as const, activeMs: 1, update: jest.fn().mockResolvedValue(undefined) };

    it('이어가기에 성공하면 gate 없이(null) 돌려준다 — 호출부는 루프를 끝낸다', async () => {
        continueMock.mockResolvedValueOnce({ successorId: 's2' });
        const flags = { searchLimitNotified: false, browserLimitNotified: false, finalTurnNotified: false, approvalDegradeNotified: false };
        const r = await gateTurnWithContinuation({ chain: chain(), model: 'm', cont, gate: gateInput(31, worked(), flags) });
        expect(r.gate).toBeNull();
        expect(continueMock).toHaveBeenCalledWith(expect.objectContaining({ reason: 'turns', turn: 31 }));
    });
    it('이어가기에 실패하면 같은 턴이 종전 마무리 턴이 되고(사유·도구 차단·nudge) 체인을 끈다 — 다음 턴엔 다시 시도하지 않는다', async () => {
        continueMock.mockResolvedValueOnce({ skipped: '디스패치 실패' });
        const flags = { searchLimitNotified: false, browserLimitNotified: false, finalTurnNotified: false, approvalDegradeNotified: false };
        const conversation: ChatMessage[] = worked();
        const big = { task: { id: 'r', chain_root_task_id: 'r' } as never, root: { id: 'r', long_running: { ...budget, maxTotalTokens: 1e12 } } as never }; // 체인 예산은 남고 세그먼트 토큰 상한만 넘음
        const r = await gateTurnWithContinuation({ chain: big, model: 'm', cont, gate: { ...gateInput(30, conversation, flags), totalTokens: 10_000_000 } });
        expect(continueMock).toHaveBeenCalledWith(expect.objectContaining({ reason: 'tokens' }));
        expect(r.gate?.finalTurnReason).toBe('tokens');
        expect(r.gate?.effectiveTools).toEqual([]);
        expect(r.gate?.continuationReason).toBeNull();
        expect(flags.finalTurnNotified).toBe(true);
        expect(conversation.length).toBe(4); // 마무리 nudge 주입
        expect(r.chain).toBeNull();
        const next = await gateTurnWithContinuation({ chain: r.chain, model: 'm', cont, gate: { ...gateInput(31, conversation, flags), totalTokens: 10_000_000 } });
        expect(next.gate?.finalTurnReason).toBe('tokens');
        expect(continueMock).toHaveBeenCalledTimes(1);
    });
    it('세그먼트 활성 시간이 시간 상한의 SEGMENT_TIME_RATIO 이상이면 time 사유로 이어간다(timeout 으로 failed 가 되기 전에)', async () => {
        continueMock.mockResolvedValueOnce({ successorId: 's2' });
        const flags = { searchLimitNotified: false, browserLimitNotified: false, finalTurnNotified: false, approvalDegradeNotified: false };
        const r = await gateTurnWithContinuation({ chain: chain(), model: 'm', cont: { ...cont, activeMs: 800, segmentTimeoutMs: 1_000 }, gate: gateInput(3, worked(), flags) });
        expect(r.gate).toBeNull();
        expect(continueMock).toHaveBeenCalledWith(expect.objectContaining({ reason: 'time' }));
    });
    it('시간 상한 비율 미만이면 time 사유 없음', async () => {
        const flags = { searchLimitNotified: false, browserLimitNotified: false, finalTurnNotified: false, approvalDegradeNotified: false };
        const r = await gateTurnWithContinuation({ chain: chain(), model: 'm', cont: { ...cont, activeMs: 799, segmentTimeoutMs: 1_000 }, gate: gateInput(3, [], flags) });
        expect(r.gate?.continuationReason).toBeNull();
        expect(continueMock).not.toHaveBeenCalled();
    });
    it('체인이 아니면 시간 비율을 넘어도 time 사유가 없다 — 종전과 같다(시간 초과는 assertWithinLimits 가 처리)', async () => {
        const flags = { searchLimitNotified: false, browserLimitNotified: false, finalTurnNotified: false, approvalDegradeNotified: false };
        const r = await gateTurnWithContinuation({ chain: null, model: 'm', cont: { ...cont, activeMs: 999, segmentTimeoutMs: 1_000 }, gate: gateInput(3, [], flags) });
        expect(r.gate?.continuationReason).toBeNull();
        expect(r.gate?.finalTurnReason).toBeNull();
        expect(continueMock).not.toHaveBeenCalled();
    });
    it('체인이 아니면 게이트만 한 번 — 종전과 같다', async () => {
        const flags = { searchLimitNotified: false, browserLimitNotified: false, finalTurnNotified: false, approvalDegradeNotified: false };
        const r = await gateTurnWithContinuation({ chain: null, model: 'm', cont, gate: gateInput(31, [], flags) });
        expect(r.gate?.finalTurnReason).toBe('turns');
        expect(continueMock).not.toHaveBeenCalled();
    });
});

describe('effectiveSegmentTimeoutMs — 세그먼트 시간 상한을 체인 남은 시간으로 묶는다', () => {
    const HOUR = 3_600_000;
    const TURN = AGENT_TASK_LIMITS.TURN_TIME_BUDGET_MS;
    const seg = (maxDurationMs: number, chainUsedMs?: number) => ({
        task: { id: 's', chain_root_task_id: 'r', ...(chainUsedMs != null ? { continuation: { chainUsedMs } } : {}) } as never,
        root: { id: 'r', long_running: { ...budget, maxDurationMs } } as never,
    });
    it('체인이 아니면(또는 루트에 예산이 없으면) 세그먼트 상한 그대로', () => {
        expect(effectiveSegmentTimeoutMs(null, 900_000)).toBe(900_000);
        expect(effectiveSegmentTimeoutMs({ task: { id: 't' } as never, root: { id: 'r' } as never }, 900_000)).toBe(900_000);
    });
    it('체인 남은 시간이 세그먼트 상한보다 길면 세그먼트 상한', () => {
        expect(effectiveSegmentTimeoutMs(seg(8 * HOUR), 900_000)).toBe(900_000); // 루트: 앞 누적 0
        expect(effectiveSegmentTimeoutMs(seg(8 * HOUR, 2 * HOUR), 900_000)).toBe(900_000);
    });
    it('체인 남은 시간(maxDurationMs − 앞 세그먼트 누적)이 더 짧으면 남은 시간', () => {
        expect(effectiveSegmentTimeoutMs(seg(HOUR, HOUR - 300_000), 900_000)).toBe(300_000);
    });
    it('남은 시간이 0 이하이거나 한 턴도 안 되면 하한(지금까지의 활성 시간 + 한 턴 예산) — 최소 한 턴은 돈다, 세그먼트 상한은 넘지 않는다', () => {
        expect(effectiveSegmentTimeoutMs(seg(HOUR, HOUR + 5_000), 900_000)).toBe(TURN); // 음수
        expect(effectiveSegmentTimeoutMs(seg(HOUR, HOUR), 900_000, 12_000)).toBe(12_000 + TURN); // 0, 준비에 12초 썼다
        expect(effectiveSegmentTimeoutMs(seg(HOUR, HOUR - 1_000), 900_000)).toBe(TURN); // 1초 남음
        expect(effectiveSegmentTimeoutMs(seg(HOUR, HOUR + 5_000), TURN / 2)).toBe(TURN / 2);
    });
    it('SEGMENT_TIME_RATIO 는 실효 상한에 곱한다 — 체인에 시간이 남아 있으면 남은 시간 × 비율에서 time 사유로 잇는다', () => {
        const ctx = seg(HOUR, HOUR - 300_000); // 남은 5분 < 세그먼트 상한 15분
        const eff = effectiveSegmentTimeoutMs(ctx, 900_000);
        const at = eff * AGENT_TASK_LONG_RUNNING.SEGMENT_TIME_RATIO;
        expect(chainGateInput(ctx, [], [], 'm', at, 0, eff)).toMatchObject({ canContinue: true, timeUp: true });
        expect(chainGateInput(ctx, [], [], 'm', at - 1, 0, eff)).toMatchObject({ timeUp: false });
        expect(chainGateInput(ctx, [], [], 'm', at, 0, 900_000)).toMatchObject({ timeUp: false }); // 종전(세그먼트 상한 기준)이면 판정하지 못했다
    });
    it('남은 시간이 0 이하면 timeUp 이어도 canContinue=false — time 으로 잇지 않고 예산 소진으로 끝난다(하한 시간 뒤 assertWithinLimits 의 timeout)', async () => {
        const ctx = seg(HOUR, HOUR + 5_000);
        const eff = effectiveSegmentTimeoutMs(ctx, 900_000);
        expect(chainGateInput(ctx, [], [], 'm', eff, 0, eff)).toMatchObject({ canContinue: false, timeUp: true });
        continueMock.mockClear();
        const flags = { searchLimitNotified: false, browserLimitNotified: false, finalTurnNotified: false, approvalDegradeNotified: false };
        const cont = { roleState: {} as never, signal: new AbortController().signal, taskRuntime: null, userRole: 'user' as const, activeMs: eff, segmentTimeoutMs: eff, update: jest.fn() };
        const worked: ChatMessage[] = [{ role: 'user', content: 'g' }, { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'shell', arguments: {} } }] }, { role: 'tool', content: 'ok', tool_call_id: 'c' } as ChatMessage];
        const r = await gateTurnWithContinuation({ chain: ctx, model: 'm', cont, gate: {
            taskId: 's', turn: 3, startTurn: 0, turnCeiling: 32, totalTokens: 0, searchCalls: 0, browserCalls: 0, approvalTimeouts: 0,
            tools: [], sandboxCfg: { approvalPolicy: 'none', deviceGatesShell: false } as never, conversation: worked, flags, stepNumber: 0, emitStep: jest.fn(),
        } });
        expect(r.gate?.continuationReason).toBeNull();
        expect(continueMock).not.toHaveBeenCalled();
    });
});

describe('prepareSegmentWorkspace', () => {
    it('요청과 실제 실행기가 다르면 호스트 경로가 있는 쪽에서만 이전 파일을 지운다', async () => {
        await prepareSegmentWorkspace({ localWorkdir: null } as never, undefined, true, undefined);
        expect(removeLegacyBrowserFiles).not.toHaveBeenCalled();
        await prepareSegmentWorkspace(rt, undefined, true, 'local');
        expect(removeLegacyBrowserFiles).toHaveBeenCalledWith('/ws');
    });
    beforeEach(() => jest.clearAllMocks());
    it('이어받은 세그먼트가 아니면 종전대로 code-diff 설정일 때만 기준점을 만든다', async () => {
        await prepareSegmentWorkspace(rt, { id: 't' } as never, false, undefined);
        expect(initWorkspaceBaseline).not.toHaveBeenCalled();
        initWorkspaceBaseline.mockResolvedValueOnce(false);
        await prepareSegmentWorkspace(rt, { id: 't' } as never, true, undefined);
        expect(initWorkspaceBaseline).toHaveBeenCalledWith(rt, { id: 't' }, { forceRestore: false });
    });
    it('이어받은 세그먼트는 code-diff 와 무관하게 강제 복원하고, 성공하면 계속', async () => {
        initWorkspaceBaseline.mockResolvedValueOnce(true);
        const pre = { id: 's1', continuation: {}, chain_root_task_id: 'root' } as never;
        await prepareSegmentWorkspace(rt, pre, false, undefined);
        expect(initWorkspaceBaseline).toHaveBeenCalledWith(rt, pre, { forceRestore: true });
        expect(markChainCancelled).not.toHaveBeenCalled();
    });
    it('샌드박스에서 복원 실패면 루트에 취소 표식 후 workspace_restore_failed 로 던진다', async () => {
        initWorkspaceBaseline.mockResolvedValueOnce(false);
        const pre = { id: 's1', continuation: {}, chain_root_task_id: 'root' } as never;
        await expect(prepareSegmentWorkspace(rt, pre, true, 'sandbox')).rejects.toThrow('workspace_restore_failed');
        expect(markChainCancelled).toHaveBeenCalledWith('root');
    });
    it('로컬 실행기는 같은 폴더를 쓰므로 복원 실패여도 계속', async () => {
        initWorkspaceBaseline.mockResolvedValueOnce(false);
        await prepareSegmentWorkspace(rt, { id: 's1', continuation: {}, chain_root_task_id: 'root' } as never, false, 'local');
        expect(markChainCancelled).not.toHaveBeenCalled();
    });
});

describe('prepareSegmentWorkspace — 앞 세그먼트의 브라우저 승계', () => {
    const seg = { id: 's2', continuation: { fromTaskId: 's1' }, chain_root_task_id: 'root' } as never;
    beforeEach(() => { jest.clearAllMocks(); initWorkspaceBaseline.mockResolvedValue(true); });
    it('복원한 뒤 이전 판의 로그인 파일을 지우고, 그 다음 앞 작업의 브라우저를 이어받는다', async () => {
        await prepareSegmentWorkspace(rt, seg, false, 'sandbox');
        expect(removeLegacyBrowserFiles).toHaveBeenCalledWith('/ws');
        expect(inheritBrowser).toHaveBeenCalledWith('s1', 's2');
        const order = [initWorkspaceBaseline, removeLegacyBrowserFiles, inheritBrowser].map((m) => m.mock.invocationCallOrder[0]);
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });
    it('승계에 실패하면 시작하지 않는다 — 체인을 멈추고 이유를 작업의 오류로 남긴다', async () => {
        inheritBrowser.mockRejectedValueOnce(new Error('db'));
        await expect(prepareSegmentWorkspace(rt, seg, false, undefined)).rejects.toThrow('앞 작업의 브라우저 상태를 이어받지 못했습니다(browser_inherit_failed)');
        expect(markChainCancelled).toHaveBeenCalledWith('root');
    });
    it('이전 판의 로그인 파일을 지우지 못하면 도구를 실행하지 않는다', async () => {
        removeLegacyBrowserFiles.mockRejectedValueOnce(new Error('이전 판 브라우저 파일을 지우지 못했습니다'));
        await expect(prepareSegmentWorkspace(rt, seg, false, 'sandbox')).rejects.toThrow('지우지 못했습니다');
        expect(inheritBrowser).not.toHaveBeenCalled();
    });
    it('로컬 실행에는 공유 브라우저가 없다 — 사용자의 폴더를 건드리지 않는다', async () => {
        await prepareSegmentWorkspace({ localWorkdir: null } as never, seg, false, 'local');
        expect(removeLegacyBrowserFiles).not.toHaveBeenCalled();
        expect(inheritBrowser).not.toHaveBeenCalled();
    });
});

describe('prepareSegmentWorkspace — 로컬 worktree 자리 비교(D3)', () => {
    beforeEach(() => { jest.clearAllMocks(); initWorkspaceBaseline.mockResolvedValue(false); });
    const prevIso = { state: 'worktree', branch: 'omk-task/root1111', worktreeRel: '.openmake/worktrees/root-1111' };
    const seg2 = { id: 'seg2', continuation: { fromTaskId: 'seg1' }, chain_root_task_id: 'root' } as never;
    const runtimeWith = (isolation: unknown) => ({ localWorkdir: null, isolation } as never);
    it('로컬 + 앞 세그먼트가 worktree 인데 이번이 direct 면 취소 표식 + workspace_restore_failed', async () => {
        db.getAgentTask.mockResolvedValue({ id: 'seg1', isolation: prevIso });
        await expect(prepareSegmentWorkspace(runtimeWith({ state: 'direct', reason: 'unavailable' }), seg2, false, 'local'))
            .rejects.toThrow('workspace_restore_failed');
        expect(db.getAgentTask).toHaveBeenCalledWith('seg1');
        expect(markChainCancelled).toHaveBeenCalledWith('root');
    });
    it.each([
        ['같은 worktree', prevIso, prevIso, true],
        ['다른 worktreeRel', prevIso, { ...prevIso, worktreeRel: '.openmake/worktrees/seg2' }, false],
        ['다른 branch', prevIso, { ...prevIso, branch: 'omk-task/seg22222' }, false],
        ['worktree → 값 없음(브랜치 없는 응답)', prevIso, null, false],
        ['direct → direct', { state: 'direct', reason: 'not_repo' }, { state: 'direct', reason: 'not_repo' }, true],
        ['direct → worktree', { state: 'direct', reason: 'unavailable' }, prevIso, false],
        ['앞 기록 없음', null, prevIso, true],
        ['outcome 만 다른 것은 같은 자리(앞 행에 outcome 이 남은 옛 체인)', { ...prevIso, outcome: 'kept' }, prevIso, true],
    ])('%s', async (_name, prev, cur, pass) => {
        db.getAgentTask.mockResolvedValue({ id: 'seg1', isolation: prev });
        const run = prepareSegmentWorkspace(runtimeWith(cur), seg2, false, 'local');
        if (pass) await expect(run).resolves.toBeUndefined();
        else await expect(run).rejects.toThrow('workspace_restore_failed');
        expect(markChainCancelled).toHaveBeenCalledTimes(pass ? 0 : 1);
    });
    it('앞 행 조회가 실패하면(DB 오류) 확인할 수 없으므로 멈춘다(닫힌 실패)', async () => {
        db.getAgentTask.mockRejectedValue(new Error('db'));
        await expect(prepareSegmentWorkspace(runtimeWith(prevIso), seg2, false, 'local')).rejects.toThrow('workspace_restore_failed');
        expect(markChainCancelled).toHaveBeenCalledWith('root');
    });
});

describe('finishIfAlreadyContinued — 이미 후속을 만든 세그먼트의 재실행(위험 4)', () => {
    beforeEach(() => jest.clearAllMocks());
    it('후속이 살아 있으면 도구를 돌리지 않고 이어짐으로 마감한다', async () => {
        followMock.mockResolvedValueOnce({ successorId: 'seg2' });
        const update = jest.fn().mockResolvedValue(undefined);
        expect(await finishIfAlreadyContinued({ preTask: { id: 'seg1', continued_by_task_id: 'seg2' } as never, userRole: 'user', update })).toBe(true);
        expect(followMock).toHaveBeenCalledWith('seg1', { userRole: 'user' });
        expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', completionPath: 'continued', result: expect.stringContaining('seg2') }));
        // 재실행 행은 pending·queued 다 — completed 로 바로 갈 수 없어(task-state) running 을 먼저 거친다
        expect(update.mock.calls.map(([u]) => (u as { status?: string }).status)).toEqual(['running', 'completed']);
    });
    it('후속이 없으면 아무것도 하지 않는다(종전 재개)', async () => {
        const update = jest.fn();
        expect(await finishIfAlreadyContinued({ preTask: { id: 'seg1' } as never, userRole: 'user', update })).toBe(false);
        expect(followMock).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
    });
    it('후속이 실패·취소돼 따를 수 없으면 false(종전 재개 — 겹칠 실행이 없다)', async () => {
        followMock.mockResolvedValueOnce({ skipped: '없음' });
        const update = jest.fn();
        expect(await finishIfAlreadyContinued({ preTask: { id: 'seg1', continued_by_task_id: 'seg2' } as never, userRole: 'user', update })).toBe(false);
        expect(update).not.toHaveBeenCalled();
    });
});
