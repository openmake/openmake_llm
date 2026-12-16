/**
 * 최종 수정본 재검증(하네스 A1) — 수정 요청 횟수와 검사 기회를 분리한다.
 *
 * 종전: 산출물 검증·테스트 게이트가 재시도 카운터 하나(verifyRetries)를 같이 쓰고, 카운터가 상한에 닿으면
 * 검사를 돌리지 않고(skippedGates) strict 규칙으로 verification_failed 가 됐다. 그래서 산출물 검증이 한 번 실패하면
 * 고친 제출은 검사받지 못하고 실패했고, 테스트가 한 번 실패하면 한 번도 실패한 적 없는 산출물 검사까지 생략됐다.
 * 이제 게이트마다 수정 요청 횟수를 따로 세고, 검사는 언제나 돌린다 — 카운터는 "한 번 더 고쳐 달라고 할 수 있는가" 만 정한다.
 *
 * 턴 루프(AgentTaskService)가 하는 일을 그대로 흉내 낸다: verify_retry 면 bumpVerifyRetries 로 그 게이트만 올리고 다음 제출.
 */
jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return {
        ...actual,
        AGENT_TASK_LIMITS: {
            ...actual.AGENT_TASK_LIMITS,
            GOAL_JUDGE_ENABLED: true, GOAL_JUDGE_SHADOW_ENABLED: false,
            VERIFY_DELIVERABLE_ENABLED: true, VERIFY_DELIVERABLE_MAX_RETRIES: 1,
            WORKSPACE_TEST_GATE_ENABLED: true, WORKSPACE_TEST_MAX_RETRIES: 2,
        },
    };
});
jest.mock('../goal-judge', () => ({
    ...jest.requireActual('../goal-judge'),
    judgeGoal: jest.fn(async () => ({ achieved: true, reason: 'ok', raw: '' })),
    buildJudgeExecutionContext: jest.fn(() => 'ctx'),
}));
jest.mock('../deliverable-verify', () => ({ verifyCodeArtifacts: jest.fn() }));
jest.mock('../workspace-test-verify', () => ({ verifyWorkspaceTests: jest.fn() }));
jest.mock('../role-client', () => ({ judgeClientFor: jest.fn(async () => ({})), judgeClientsFor: jest.fn(async () => ({ client: {}, label: 'local-llm:judge' })) }));
jest.mock('../task-steps', () => ({
    ...jest.requireActual('../task-steps'),
    persistArtifactSteps: jest.fn(async (_t: string, _a: unknown[], n: number) => n),
    persistJudgeStep: jest.fn(async (_t: string, n: number) => n + 1),
    persistVerifySkippedStep: jest.fn(async (_t: string, n: number) => n + 1),
}));
jest.mock('../code-diff', () => ({ maybePersistCodeDiff: jest.fn(async (_r: unknown, _c: unknown, _t: string, n: number) => n) }));
jest.mock('../../../data/repositories/agent-task-approval-repository', () => ({
    AgentTaskApprovalRepository: jest.fn().mockImplementation(() => ({ listRejectedForTask: jest.fn(async () => []) })),
}));
jest.mock('../../../data/models/unified-database', () => ({ getPool: jest.fn(() => ({})) }));

import { finalizeTask, type FinalizeInput } from '../finalize';
import { bumpVerifyRetries, initialVerifyRetries } from '../verify-retry';
import { persistVerifySkippedStep } from '../task-steps';
import { verifyCodeArtifacts } from '../deliverable-verify';
import { verifyWorkspaceTests } from '../workspace-test-verify';
import type { TaskRuntime } from '../../task-sandbox/runtime';
import type { TaskSandboxConfig } from '../../../config/task-sandbox';

const verifyMock = verifyCodeArtifacts as jest.MockedFunction<typeof verifyCodeArtifacts>;
const testsMock = verifyWorkspaceTests as jest.MockedFunction<typeof verifyWorkspaceTests>;
const skippedStepMock = persistVerifySkippedStep as jest.MockedFunction<typeof persistVerifySkippedStep>;

const WITH_ARTIFACT = '고쳤습니다.\n<artifact id="fix" kind="code" lang="python" title="fix">print(1)</artifact>';
const NO_ARTIFACT = '고쳤습니다.';

type Submission = { artifact: boolean; deliverableOk?: boolean; testsOk: boolean };
let updates: Array<Record<string, unknown>>;

async function runLoop(submissions: Submission[]): Promise<{ kind: string; last: Record<string, unknown> | undefined }> {
    let verifyRetries = initialVerifyRetries();
    let kind = '';
    for (const s of submissions) {
        verifyMock.mockResolvedValue(s.deliverableOk === false
            ? { ok: false, status: 'failed', report: 'SyntaxError' }
            : { ok: true, status: 'passed', report: '' });
        testsMock.mockImplementation((async (_r: unknown, _t: string, _u: unknown, n: number) => (s.testsOk
            ? { ran: true, ok: true, status: 'passed', runner: 'npm test', report: '', stepNumber: n }
            : { ran: true, ok: false, status: 'failed', runner: 'npm test', report: '1 failed', stepNumber: n })) as never);
        const input: FinalizeInput = {
            taskId: 'task-1', goal: '버그를 고친다', userId: '3', path: 'final_answer',
            rawContent: s.artifact ? WITH_ARTIFACT : NO_ARTIFACT,
            taskRuntime: { getPlanSnapshot: () => [] } as unknown as TaskRuntime, sandboxCfg: {} as TaskSandboxConfig,
            usedTools: new Set<string>(['str_replace_editor']), turn: 3, stepNumber: 5, verifyRetries,
            signal: new AbortController().signal,
            update: async (u) => { updates.push(u as Record<string, unknown>); },
            emitStep: () => undefined,
        };
        const out = await finalizeTask(input);
        kind = out.kind;
        if (out.kind !== 'verify_retry') break;
        verifyRetries = bumpVerifyRetries(verifyRetries, out.gate);
    }
    return { kind, last: updates[updates.length - 1] };
}

beforeEach(() => {
    jest.clearAllMocks();
    updates = [];
});

describe('최종 수정본 재검증 — 리뷰 표(A1)', () => {
    it('① 첫 검사 모두 통과 → 완료', async () => {
        const r = await runLoop([{ artifact: true, deliverableOk: true, testsOk: true }]);
        expect(r.kind).toBe('completed');
        expect(r.last).toMatchObject({ status: 'completed', verificationStatus: 'passed' });
    });

    it('② 산출물 실패 → 수정본 통과 → 수정본을 다시 검사하고 완료', async () => {
        const r = await runLoop([
            { artifact: true, deliverableOk: false, testsOk: true },
            { artifact: true, deliverableOk: true, testsOk: true },
        ]);
        expect(verifyMock).toHaveBeenCalledTimes(2);
        expect(r.kind).toBe('completed');
        expect(r.last).toMatchObject({ status: 'completed', verificationStatus: 'passed' });
    });

    it('③ 산출물 있음, 테스트 실패 → 통과 → 산출물 검사도 생략하지 않고 완료', async () => {
        const r = await runLoop([
            { artifact: true, deliverableOk: true, testsOk: false },
            { artifact: true, deliverableOk: true, testsOk: true },
        ]);
        expect(verifyMock).toHaveBeenCalledTimes(2);
        expect(r.kind).toBe('completed');
        expect(skippedStepMock).not.toHaveBeenCalled();
    });

    it('④ 산출물 없음, 테스트 실패 → 통과 → 완료', async () => {
        const r = await runLoop([{ artifact: false, testsOk: false }, { artifact: false, testsOk: true }]);
        expect(r.kind).toBe('completed');
    });

    it('⑤ 산출물 없음, 테스트 2회 실패 → 수정 통과 → 마지막 테스트를 실행하고 완료', async () => {
        const r = await runLoop([{ artifact: false, testsOk: false }, { artifact: false, testsOk: false }, { artifact: false, testsOk: true }]);
        expect(testsMock).toHaveBeenCalledTimes(3);
        expect(r.kind).toBe('completed');
        expect(r.last).toMatchObject({ status: 'completed', verificationStatus: 'passed' });
    });

    it('⑥ 수정 한도까지 고쳐도 계속 실패 → 마지막 제출도 검사하고 그 결과로 실패(verification_failed)', async () => {
        const r = await runLoop([{ artifact: false, testsOk: false }, { artifact: false, testsOk: false }, { artifact: false, testsOk: false }]);
        expect(testsMock).toHaveBeenCalledTimes(3);
        expect(r.kind).toBe('goal_incomplete');
        expect(r.last).toMatchObject({ status: 'failed', error: 'verification_failed', verificationStatus: 'failed' });
        expect(skippedStepMock).toHaveBeenCalledTimes(1);
        expect(String(skippedStepMock.mock.calls[0][3])).toContain('검증 실패');
        expect(skippedStepMock.mock.calls[0][2]).toEqual(['workspace_tests']);
    });

    it('⑦ 산출물 검증이 수정 뒤에도 실패 → 다시 검사한 결과로 실패', async () => {
        const r = await runLoop([
            { artifact: true, deliverableOk: false, testsOk: true },
            { artifact: true, deliverableOk: false, testsOk: true },
        ]);
        expect(verifyMock).toHaveBeenCalledTimes(2);
        expect(r.kind).toBe('goal_incomplete');
        expect(r.last).toMatchObject({ status: 'failed', error: 'verification_failed' });
        expect(skippedStepMock.mock.calls[0][2]).toEqual(['deliverable']);
    });
});

describe('bumpVerifyRetries', () => {
    it('되돌려 보낸 게이트만 올린다', () => {
        const a = bumpVerifyRetries(initialVerifyRetries(), 'workspace_tests');
        expect(a).toEqual({ deliverable: 0, workspace_tests: 1, spreadsheet: 0 });
        expect(bumpVerifyRetries(a, 'deliverable')).toEqual({ deliverable: 1, workspace_tests: 1, spreadsheet: 0 });
        expect(bumpVerifyRetries(a, 'spreadsheet')).toEqual({ deliverable: 0, workspace_tests: 1, spreadsheet: 1 });
    });
});
