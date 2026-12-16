/**
 * 완료 관문의 엑셀 결과 검증 게이트 — 문제가 있으면 한 번 되돌려 보내고, 남아도 실패시키지 않고(inconclusive) 판정에 계산 요약을 싣는다.
 * 검사 자체(spreadsheet-verify)는 대역으로 두고 관문의 분기만 본다.
 */
const mockLimits = { VERIFY_DELIVERABLE_ENABLED: true };
jest.mock('../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../config/runtime-limits');
    return {
        ...actual,
        AGENT_TASK_LIMITS: new Proxy({ ...actual.AGENT_TASK_LIMITS, GOAL_JUDGE_ENABLED: true, GOAL_JUDGE_SHADOW_ENABLED: true, VERIFY_DELIVERABLE_MAX_RETRIES: 1 }, {
            get: (t, k: string) => (k === 'VERIFY_DELIVERABLE_ENABLED' ? mockLimits.VERIFY_DELIVERABLE_ENABLED : (t as Record<string, unknown>)[k]),
        }),
    };
});
jest.mock('./goal-judge', () => ({
    ...jest.requireActual('./goal-judge'),
    judgeGoal: jest.fn(async () => ({ achieved: true, reason: 'ok', raw: '' })),
    buildJudgeExecutionContext: jest.fn(() => 'ctx'),
}));
jest.mock('./deliverable-verify', () => ({ verifyCodeArtifacts: jest.fn(async () => ({ ok: true, status: 'passed', report: '' })) }));
jest.mock('./workspace-test-verify', () => ({ verifyWorkspaceTests: jest.fn(async (_r: unknown, _t: string, _u: unknown, n: number) => ({ ran: false, ok: true, status: 'not_run' as const, report: '', stepNumber: n })) }));
jest.mock('./role-client', () => ({ judgeClientsFor: jest.fn(async () => ({ client: {}, label: 'local-llm:judge' })) }));
jest.mock('./task-steps', () => ({
    persistArtifactSteps: jest.fn(async (_t: string, _a: unknown[], n: number) => n + 1),
    persistJudgeStep: jest.fn(async (_t: string, n: number) => n + 1),
    persistVerifySkippedStep: jest.fn(async (_t: string, n: number) => n + 1),
    verifyExhaustedMessage: jest.fn((gates: readonly string[]) => `검증 실패: ${gates.join(',')}`),
}));
jest.mock('./code-diff', () => ({ maybePersistCodeDiff: jest.fn(async (_r: unknown, _c: unknown, _t: string, n: number) => n) }));
jest.mock('../../data/repositories/agent-task-approval-repository', () => ({
    AgentTaskApprovalRepository: jest.fn().mockImplementation(() => ({ listRejectedForTask: async () => [] })),
}));
jest.mock('../../data/models/unified-database', () => ({ getPool: jest.fn(() => ({})) }));
jest.mock('./spreadsheet-verify', () => ({ checkWorkspaceSpreadsheets: jest.fn() }));

import { finalizeTask, finalizeMaxTurnsExhausted, type FinalizeInput, type VerifyHold } from './finalize';
import { judgeGoal } from './goal-judge';
import { verifyCodeArtifacts } from './deliverable-verify';
import { checkWorkspaceSpreadsheets, type SpreadsheetCheck } from './spreadsheet-verify';
import type { TaskRuntime } from '../task-sandbox/runtime';
import type { TaskSandboxConfig } from '../../config/task-sandbox';

const sheetMock = checkWorkspaceSpreadsheets as jest.MockedFunction<typeof checkWorkspaceSpreadsheets>;
const judgeMock = judgeGoal as jest.MockedFunction<typeof judgeGoal>;
const verifyMock = verifyCodeArtifacts as jest.MockedFunction<typeof verifyCodeArtifacts>;

const SUMMARY = '<spreadsheet_check>\n답변에 적었지만 계산된 칸 값 어디에도 없는 숫자: 4,439,000\n</spreadsheet_check>';
const check = (over: Partial<SpreadsheetCheck> = {}): SpreadsheetCheck => ({
    ran: true, status: 'passed', hasIssues: false, errorCells: 0, missingNumbers: [], summary: SUMMARY,
    stepLine: '엑셀 검사: 파일 1개 다시 계산 · 수식 오류 0 · 답변 숫자 불일치 0', stepNumber: 6, ...over,
});
const withIssue = (over: Partial<SpreadsheetCheck> = {}): SpreadsheetCheck => check({ hasIssues: true, missingNumbers: ['4,439,000'], stepLine: '엑셀 검사: … 불일치 1', ...over });

function input(over: Partial<FinalizeInput> = {}): FinalizeInput & { _updates: Array<Record<string, unknown>>; _steps: Array<[string, string | null | undefined]> } {
    const updates: Array<Record<string, unknown>> = [];
    const steps: Array<[string, string | null | undefined]> = [];
    return {
        taskId: 'task-1', goal: '전표를 엑셀로 정리', userId: '3', path: 'final_answer',
        rawContent: '전체 합계 4,439,000원입니다. 엑셀에서 열면 동일 값입니다.',
        taskRuntime: { getPlanSnapshot: () => [] } as unknown as TaskRuntime,
        sandboxCfg: {} as TaskSandboxConfig, usedTools: new Set<string>(['python_execute']), turn: 3, stepNumber: 5,
        verifyRetries: { deliverable: 0, workspace_tests: 0, spreadsheet: 0 }, signal: new AbortController().signal,
        update: async (u) => { updates.push(u as Record<string, unknown>); },
        emitStep: (t, _n, c) => { steps.push([t, c]); },
        ...over, _updates: updates, _steps: steps,
    };
}
const last = (i: { _updates: Array<Record<string, unknown>> }) => i._updates[i._updates.length - 1];
const judgeCtx = (): string => String(judgeMock.mock.calls[judgeMock.mock.calls.length - 1][4] ?? '');

beforeEach(() => {
    sheetMock.mockReset();
    judgeMock.mockClear();
    verifyMock.mockClear();
    mockLimits.VERIFY_DELIVERABLE_ENABLED = true;
});

describe('엑셀 검증 게이트', () => {
    it('문제가 있고 수정 기회가 남았으면 되돌려 보낸다 — "다르다" 안내, 판정·완료 없음, 보류 답변은 실패시키지 않는 게이트로 표시', async () => {
        sheetMock.mockResolvedValue(withIssue());
        const hold: VerifyHold = {};
        const i = input({ hold });
        const out = await finalizeTask(i);
        expect(out).toMatchObject({ kind: 'verify_retry', gate: 'spreadsheet', stepNumber: 6 });
        if (out.kind !== 'verify_retry') throw new Error('unreachable');
        expect(out.nudge).toContain('답변의 값이 파일을 열었을 때의 값과 다릅니다 — 파일이 맞는지 답변이 맞는지 확인하세요');
        expect(out.nudge).toContain('4,439,000');
        expect(out.nudge).toContain(SUMMARY);
        expect(out.nudge).not.toContain('틀렸');
        expect(judgeMock).not.toHaveBeenCalled();
        expect(i._updates).toHaveLength(0);
        expect(hold.answer?.heldGate).toBe('spreadsheet');
        expect(i._steps).toContainEqual(['spreadsheet_verify', '엑셀 검사: … 불일치 1']);
        expect(sheetMock).toHaveBeenCalledWith(i.taskRuntime, expect.objectContaining({ answer: expect.stringContaining('4,439,000'), goal: '전표를 엑셀로 정리' }));
    });

    it('되돌려 보낸 뒤에도 남으면 실패시키지 않는다 — completed · inconclusive, 판정에 계산 요약과 판정 지시', async () => {
        sheetMock.mockResolvedValue(withIssue());
        const i = input({ verifyRetries: { deliverable: 0, workspace_tests: 0, spreadsheet: 1 } });
        expect((await finalizeTask(i)).kind).toBe('completed');
        expect(last(i)).toMatchObject({ status: 'completed', verificationStatus: 'inconclusive', judgeVerdict: 'achieved' });
        expect(judgeCtx()).toContain('SPREADSHEET_CHECK');
        expect(judgeCtx()).toContain('수식 칸의 값은 여기 적힌 계산값이 사실이며 답변의 주장보다 우선한다');
        expect(judgeCtx()).toContain(SUMMARY);
    });

    it('판정이 계산 요약을 보고 미달성이면 종전처럼 goal_incomplete', async () => {
        sheetMock.mockResolvedValue(withIssue());
        judgeMock.mockResolvedValueOnce({ achieved: false, reason: '파일 합계 1,522,500 과 다름', raw: '' });
        const i = input({ verifyRetries: { deliverable: 0, workspace_tests: 0, spreadsheet: 1 } });
        expect((await finalizeTask(i)).kind).toBe('goal_incomplete');
        expect(last(i)).toMatchObject({ status: 'failed', error: 'goal_incomplete', verificationStatus: 'failed' });
    });

    it('문제가 없으면 추가 턴 없이 passed — 판정에는 계산 요약을 싣는다', async () => {
        sheetMock.mockResolvedValue(check());
        const i = input({ rawContent: '전체 합계 1,522,500원' });
        expect((await finalizeTask(i)).kind).toBe('completed');
        expect(last(i)).toMatchObject({ status: 'completed', verificationStatus: 'passed' });
        expect(judgeMock).toHaveBeenCalledTimes(1);
        expect(judgeCtx()).toContain(SUMMARY);
    });

    it('엔진이 없거나 검사할 파일이 없으면 종전과 같다 — 스텝·판정 입력·검증 상태에 흔적이 없다', async () => {
        sheetMock.mockResolvedValue(check({ ran: false, status: 'not_run', summary: '', stepLine: '', stepNumber: 5 }));
        const i = input({ rawContent: '보고서를 썼습니다.' });
        expect((await finalizeTask(i)).kind).toBe('completed');
        expect(last(i)).toMatchObject({ status: 'completed', verificationStatus: 'passed' }); // judge achieved 만
        expect(judgeCtx()).toBe('ctx');
        expect(i._steps.some(([t]) => t === 'spreadsheet_verify')).toBe(false);
    });

    it('검사 실패(시간 초과 등)는 inconclusive 로만 남기고 되돌려 보내지 않는다', async () => {
        sheetMock.mockResolvedValue(check({ ran: false, status: 'inconclusive', summary: '', stepLine: '', stepNumber: 5 }));
        const i = input();
        expect((await finalizeTask(i)).kind).toBe('completed');
        expect(last(i)).toMatchObject({ status: 'completed', verificationStatus: 'inconclusive' });
    });

    it('비상 끄기(AGENT_TASK_VERIFY_DELIVERABLE=false)면 검사하지 않는다', async () => {
        mockLimits.VERIFY_DELIVERABLE_ENABLED = false;
        const i = input();
        await finalizeTask(i);
        expect(sheetMock).not.toHaveBeenCalled();
    });

    it('실행기가 없으면(샌드박스 없이 진행) 검사하지 않는다', async () => {
        await finalizeTask(input({ taskRuntime: null }));
        expect(sheetMock).not.toHaveBeenCalled();
    });
});

describe('턴 상한에서 꺼낸 보류 답변', () => {
    it('엑셀 검증이 보류한 답변은 실패로 세지 않는다 — 검사는 다시 돌리되 되돌려 보내지 않고 completed(inconclusive)', async () => {
        sheetMock.mockResolvedValue(withIssue());
        const updates: Array<Record<string, unknown>> = [];
        const held = { ...input(), heldGate: 'spreadsheet' as const, update: async (u: unknown) => { updates.push(u as Record<string, unknown>); } };
        await finalizeMaxTurnsExhausted({
            taskId: 'task-1', userId: '3', turnCeiling: 10, conversation: [], taskRuntime: held.taskRuntime, sandboxCfg: held.sandboxCfg,
            stepNumber: 20, update: held.update, emitStep: () => undefined, held,
        });
        expect(sheetMock).toHaveBeenCalledTimes(1);
        expect(updates[updates.length - 1]).toMatchObject({ status: 'completed', verificationStatus: 'inconclusive' });
    });

    it('보류 답변을 꺼낼 때는 다른 게이트도 되돌려 보내지 않는다 — 실패하면 그 결과로 끝난다(턴 상한 출구가 결과를 버리지 않게)', async () => {
        sheetMock.mockResolvedValue(check());
        verifyMock.mockResolvedValueOnce({ ok: false, status: 'failed', report: 'SyntaxError' });
        const i = input({ rawContent: '정리\n<artifact kind="code" lang="python" title="t">print(</artifact>', heldGate: 'spreadsheet', verifyHeld: true });
        const out = await finalizeTask(i);
        expect(out.kind).toBe('goal_incomplete');
        expect(last(i)).toMatchObject({ status: 'failed', error: 'verification_failed' });
    });

    it('다른 게이트가 보류한 답변은 종전처럼 검증 미통과(failed) — 엑셀 검사도 돌리지 않는다', async () => {
        const i = input({ verifyHeld: true });
        await finalizeTask(i);
        expect(sheetMock).not.toHaveBeenCalled();
        expect(last(i)).toMatchObject({ status: 'failed', error: 'verification_failed' });
    });
});
