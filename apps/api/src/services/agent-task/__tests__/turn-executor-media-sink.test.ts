/**
 * 도구 결과 미디어 저장처 — 서버 쪽 작업 공간이 있는 작업의 도구 호출은 저장처를 문맥에 싣고 실행한다
 * (외부 MCP 클라이언트가 읽어 이미지·오디오를 작업 공간에 저장한다). 작업 공간이 없으면 싣지 않는다.
 */
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ addAgentTaskStep: async () => undefined, updateAgentTask: async () => undefined }), getPool: () => ({}) }));
jest.mock('../../PushService', () => ({ getPushService: () => ({ sendPush: async () => undefined }) }));
jest.mock('../../task-sandbox/tools', () => ({ TASK_TERMINATE_SENTINEL: '__TERMINATE__' }));
jest.mock('../../task-sandbox/approval-gate', () => ({ requiresApproval: () => false, getApprovalRegistry: () => ({ request: jest.fn(), isAutoApprove: () => false }) }));
jest.mock('../../task-sandbox/planning', () => ({ currentPlanStepIndex: () => undefined }));
const runTool = jest.fn(async (..._args: unknown[]): Promise<string> => {
    await getToolMediaSink()?.save('mcp-media/a.png', Buffer.from('x'));
    return getToolMediaSink() ? 'sink' : 'no-sink';
});
jest.mock('../task-steps', () => ({ runTool: (...a: unknown[]) => runTool(...(a as [])), isSearchTool: () => false }));
jest.mock('../tool-args', () => ({ prepareToolArgs: (a: unknown) => a }));
jest.mock('../../tool-parallel', () => ({ ...jest.requireActual('../../tool-parallel'), prefetchReadOnlyCalls: async () => new Map() }));
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ runWithUserInputContext: (_c: unknown, fn: () => Promise<unknown>) => fn() }),
}));
jest.mock('../turn-reentry', () => ({ writeTurnCheckpoint: async () => undefined, markToolCallInFlight: async () => undefined }));
jest.mock('../tool-receipt', () => ({ ...jest.requireActual('../tool-receipt'), startReceipt: async () => 'k', finishReceipt: async () => undefined }));
jest.mock('../../../data/repositories/agent-task-repository', () => ({ AgentTaskRepository: jest.fn(() => ({ markParked: async () => undefined })) }));
jest.mock('../progress-tracker');

import { executeTurnToolCalls } from '../turn-executor';
import { getToolMediaSink } from '../../../utils/tool-media-sink';
import { getToolWorkspace } from '../../../runtime-ports/tool-workspace';
import { touchProgress } from '../progress-tracker';
import type { ChatMessage } from '../../../llm/types';

async function run(taskRuntime: unknown, names = ['ext_tool']): Promise<ChatMessage[]> {
    const conversation: ChatMessage[] = [{ role: 'assistant', content: '', tool_calls: [] }];
    await executeTurnToolCalls({
        toolCalls: names.map((name, i) => ({ id: `c${i + 1}`, type: 'function', function: { name, arguments: {} } })),
        taskRuntime, sandboxCfg: { approvalPolicy: 'none', approvalTimeoutMs: 1000 },
        extraToolNames: new Set<string>(), mcp: {}, userCtx: { userId: 'u1' }, userId: 'u1', taskId: 't1', turn: 2,
        conversation, usedTools: new Set<string>(), signal: new AbortController().signal,
        stepNumber: 5, searchCalls: 0, browserCalls: 0, pausedMs: 0, approvalTimeouts: 0,
        getCurStatus: () => 'running', update: jest.fn(async () => undefined), emitStep: jest.fn(),
    } as unknown as Parameters<typeof executeTurnToolCalls>[0]);
    return conversation;
}
const runtime = (localWorkdir: string | null) => ({
    localWorkdir, isTaskTool: () => false, writeWorkspaceFile: jest.fn(async () => undefined), notifyApprovalPending: () => undefined, getPlanSnapshot: () => [],
});

beforeEach(() => { jest.clearAllMocks(); });

describe('executeTurnToolCalls — 도구 결과 미디어 저장처', () => {
    it('서버 쪽 작업 공간이 있으면 저장처를 싣고, 저장은 작업 공간 쓰기로 간다', async () => {
        const rt = runtime('/tmp/ws/t1');
        const conversation = await run(rt);
        expect(conversation[conversation.length - 1].content).toContain('sink');
        expect(conversation[conversation.length - 1].content).not.toContain('no-sink');
        expect(rt.writeWorkspaceFile).toHaveBeenCalledWith('mcp-media/a.png', Buffer.from('x'));
    });

    it('내장 도구는 그 작업 공간에 파일을 놓을 수 있다 — 없는 작업에서는 놓을 곳이 없다', async () => {
        const place = async (): Promise<string> => { await getToolWorkspace()?.write('.skills/a.sh', Buffer.from('y')); return String(!!getToolWorkspace()); };
        const rt = runtime('/tmp/ws/t1');
        runTool.mockImplementationOnce(place);
        await run(rt);
        expect(rt.writeWorkspaceFile).toHaveBeenCalledWith('.skills/a.sh', Buffer.from('y'));
        for (const none of [runtime(null), null]) {
            runTool.mockImplementationOnce(place);
            const conversation = await run(none);
            expect(conversation[conversation.length - 1].content).toContain('false');
        }
    });

    it('실행 권한을 주라는 쓰기는 작업 공간까지 전해진다', async () => {
        const rt = runtime('/tmp/ws/t1');
        runTool.mockImplementationOnce(async () => { await getToolWorkspace()?.write('.skills/a.sh', Buffer.from('y'), { executable: true }); return 'ok'; });
        await run(rt);
        expect(rt.writeWorkspaceFile).toHaveBeenCalledWith('.skills/a.sh', Buffer.from('y'), { executable: true });
    });

    it('놓은 파일을 되읽는다 — 없거나 읽지 못하면 null', async () => {
        const seen: unknown[] = [];
        runTool.mockImplementationOnce(async () => {
            for (const path of ['.skills/.placed', '.skills/none']) seen.push(await getToolWorkspace()?.read(path));
            return 'ok';
        });
        await run({ ...runtime('/tmp/ws/t1'), readWorkspaceFile: async (path: string) => { if (path.endsWith('none')) throw new Error('없음'); return '2026-11-30'; } });
        expect(seen).toEqual(['2026-11-30', null]);
    });

    it('로컬 실행 작업(작업 공간이 사용자 폴더)에는 싣지 않는다', async () => {
        const rt = runtime(null);
        const conversation = await run(rt);
        expect(conversation[conversation.length - 1].content).toContain('no-sink');
        expect(rt.writeWorkspaceFile).not.toHaveBeenCalled();
    });

    it('샌드박스 없는 작업에도 싣지 않는다', async () => {
        const conversation = await run(null);
        expect(conversation[conversation.length - 1].content).toContain('no-sink');
    });
});

describe('executeTurnToolCalls — 사용자에게 보일 조각', () => {
    it('그 호출의 결과 메시지에만 싣는다', async () => {
        runTool.mockImplementationOnce(async (...a: unknown[]) => { (a[6] as (answer: string) => void)('[설치 확인](/install/p1)'); return 'ok'; });
        const conversation = await run(null, ['install_extension', 'ext_tool']);
        expect(conversation.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.toolAnswers])).toEqual([['c1', ['[설치 확인](/install/p1)']], ['c2', undefined]]);
    });
});

describe('executeTurnToolCalls — 마지막 진행 시각(R8)', () => {
    it('도구 1건마다 실행 직전·결과 뒤 진행을 기록한다', async () => {
        await run(null);
        expect(touchProgress).toHaveBeenCalledTimes(2);
        expect(touchProgress).toHaveBeenCalledWith('t1');
    });
});
