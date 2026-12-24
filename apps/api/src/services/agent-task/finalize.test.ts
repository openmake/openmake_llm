// judge/verify 는 .env 플래그에 좌우되므로 고정해 결정적으로 만든다.
jest.mock('../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../config/runtime-limits');
    return {
        ...actual,
        AGENT_TASK_LIMITS: {
            ...actual.AGENT_TASK_LIMITS,
            GOAL_JUDGE_ENABLED: true,
            GOAL_JUDGE_SHADOW_ENABLED: true,
            VERIFY_DELIVERABLE_ENABLED: true,
            VERIFY_DELIVERABLE_MAX_RETRIES: 1,
        },
    };
});
// 검증 증거 원장은 기본 꺼짐 — 테스트가 켜고 끌 수 있게 값을 바꿀 수 있는 사본으로 둔다.
jest.mock('../../config/agent-task-tools', () => {
    const actual = jest.requireActual('../../config/agent-task-tools');
    return { ...actual, VERIFY_EVIDENCE: { ...actual.VERIFY_EVIDENCE, ENABLED: false } };
});
// 산출물 렌더(buildJudgeArtifactSummary)는 실제 구현을 쓴다 — judge 에 실제로 무엇이
// 도달하는지가 검증 대상이라 mock 으로 대체하면 의미가 없다.
jest.mock('./goal-judge', () => ({
    ...jest.requireActual('./goal-judge'),
    judgeGoal: jest.fn(),
    judgeGoalAchieved: jest.fn(),
    buildJudgeExecutionContext: jest.fn(() => 'ctx'),
}));
jest.mock('./deliverable-verify', () => ({ verifyCodeArtifacts: jest.fn(async () => ({ ok: true, status: 'passed', report: '' })) }));
jest.mock('./workspace-test-verify', () => ({ verifyWorkspaceTests: jest.fn(async (_r: unknown, _t: string, _u: unknown, n: number) => ({ ran: false, ok: true, status: 'not_run' as const, report: '', stepNumber: n })) }));
// 판정 클라이언트 — 기본은 내부 모델(대체 없음). V1 시험이 외부 모델 + 내부 대체를 넣는다.
jest.mock('./role-client', () => ({ judgeClientFor: jest.fn(async () => ({})), judgeClientsFor: jest.fn(async () => ({ client: {}, label: 'local-llm:judge' })) }));
jest.mock('./task-steps', () => ({
    persistArtifactSteps: jest.fn(async (_t: string, _a: unknown[], n: number) => n + 1),
    persistJudgeStep: jest.fn(async (_t: string, n: number) => n + 1),
    persistVerifySkippedStep: jest.fn(async (_t: string, n: number) => n + 1),
    verifySkippedMessage: jest.fn((gates: readonly string[]) => `skipped: ${gates.join(',')}`),
    verifyExhaustedMessage: jest.fn((gates: readonly string[]) => `검증 실패: ${gates.join(',')}`),
}));
jest.mock('./code-diff', () => ({ maybePersistCodeDiff: jest.fn(async (_r: unknown, _c: unknown, _t: string, n: number) => n) }));
// 사용자가 거절한 승인 조회 — DB 대신 테스트가 행을 정한다(기본 0건).
const mockListRejected = jest.fn(async (_taskId: string): Promise<unknown[]> => []);
jest.mock('../../data/repositories/agent-task-approval-repository', () => ({
    AgentTaskApprovalRepository: jest.fn().mockImplementation(() => ({ listRejectedForTask: (id: string) => mockListRejected(id) })),
}));
jest.mock('../../data/models/unified-database', () => ({ getPool: jest.fn(() => ({})) }));

import { finalizeMaxTurnsExhausted, finalizeTask, type FinalizeInput } from './finalize';
import { judgeGoal } from './goal-judge';
import { persistArtifactSteps, persistJudgeStep, persistVerifySkippedStep } from './task-steps';
import { verifyCodeArtifacts } from './deliverable-verify';
import { verifyWorkspaceTests } from './workspace-test-verify';
import { AGENT_TASK_INCOMPLETE_MARKER } from '../../prompts/agent-task-prompt';
import type { TaskRuntime } from '../task-sandbox/runtime';
import type { TaskSandboxConfig } from '../../config/task-sandbox';
import type { ChatMessage } from '../../llm/types';
import { VERIFY_EVIDENCE } from '../../config/agent-task-tools';
import { judgeClientsFor } from './role-client';

const judgeMock = judgeGoal as jest.MockedFunction<typeof judgeGoal>;
const judgeStepMock = persistJudgeStep as jest.MockedFunction<typeof persistJudgeStep>;
const skippedStepMock = persistVerifySkippedStep as jest.MockedFunction<typeof persistVerifySkippedStep>;
const verifyMock = verifyCodeArtifacts as jest.MockedFunction<typeof verifyCodeArtifacts>;
const testsMock = verifyWorkspaceTests as jest.MockedFunction<typeof verifyWorkspaceTests>;

/** 코드 아티팩트 1개를 담은 최종 응답 — 실제 파서를 통과하는 형태. */
const WITH_ARTIFACT = '정리했습니다.\n<artifact kind="code" lang="python" title="t">print(1)</artifact>';

function input(over: Partial<FinalizeInput> = {}): FinalizeInput {
    const updates: Array<Record<string, unknown>> = [];
    const base: FinalizeInput = {
        taskId: 'task-1',
        goal: '보고서를 작성한다',
        userId: '3',
        path: 'final_answer',
        rawContent: '작업을 마쳤습니다.',
        taskRuntime: { getPlanSnapshot: () => [] } as unknown as TaskRuntime,
        sandboxCfg: {} as TaskSandboxConfig,
        usedTools: new Set<string>(['bash']),
        turn: 1,
        stepNumber: 5,
        verifyRetries: { deliverable: 0, workspace_tests: 0, spreadsheet: 0 },
        signal: new AbortController().signal,
        update: async (u) => { updates.push(u as Record<string, unknown>); },
        emitStep: () => { /* noop */ },
        ...over,
    };
    // 마지막 update 페이로드를 검사할 수 있게 배열을 노출한다.
    (base as FinalizeInput & { _updates: typeof updates })._updates = updates;
    return base;
}
const lastUpdate = (i: FinalizeInput): Record<string, unknown> => {
    const us = (i as FinalizeInput & { _updates: Array<Record<string, unknown>> })._updates;
    return us[us.length - 1];
};

beforeEach(() => {
    jest.clearAllMocks();
    verifyMock.mockResolvedValue({ ok: true, status: 'passed', report: '' });
    mockListRejected.mockResolvedValue([]);
});

describe('도구가 사용자에게 보이라고 한 조각', () => {
    const LINK = '[설치 확인](/install/plan-1)';
    const conversation: ChatMessage[] = [{ role: 'tool', content: 'ok', tool_call_id: 'c1', toolAnswers: [LINK] }, { role: 'assistant', content: '여기까지 했습니다.' }];

    it('완료·미완료·턴 상한 어느 결과에도 붙는다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: '', raw: '' });
        const done = input({ conversation });
        await finalizeTask(done);
        expect(lastUpdate(done)).toMatchObject({ status: 'completed', result: `작업을 마쳤습니다.\n\n${LINK}` });
        const incomplete = input({ conversation, rawContent: `${AGENT_TASK_INCOMPLETE_MARKER}\n못 했습니다.` });
        await finalizeTask(incomplete);
        expect(lastUpdate(incomplete)).toMatchObject({ status: 'failed', result: expect.stringContaining(LINK) });
        const base = input();
        await finalizeMaxTurnsExhausted({ ...base, userId: '3', turnCeiling: 8, conversation });
        expect(lastUpdate(base)).toMatchObject({ error: 'max_turns_exhausted', result: `여기까지 했습니다.\n\n${LINK}` });
    });
});

describe('finalizeTask — 완료 관문 단일화(091)', () => {
    it('실제 실행 증거가 목표 달성을 확인하면 자기신고 미완료 마커를 재판정한다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'continuity.txt 에 두 단어를 읽음', raw: '' });
        const i = input({
            rawContent: `${AGENT_TASK_INCOMPLETE_MARKER}\n턴이 소진되었습니다. 파일에는 FIRST와 SECOND가 있습니다.`,
            usedTools: new Set(['str_replace_editor']),
            toolEvidence: '- str_replace_editor [view continuity.txt]: FIRST SECOND',
            taskRuntime: { getPlanSnapshot: () => [], listWorkspace: async () => ['continuity.txt'] } as unknown as TaskRuntime,
        });
        expect((await finalizeTask(i)).kind).toBe('completed');
        expect(judgeMock.mock.calls[0][4]).toContain('continuity.txt');
        expect(lastUpdate(i)).toMatchObject({ status: 'completed', judgeVerdict: 'achieved' });
        expect(String(lastUpdate(i).result)).not.toContain(AGENT_TASK_INCOMPLETE_MARKER);
    });

    it.each([false, null])('자기신고 미완료를 뒤집을 확실한 판정이 없으면 실패를 유지한다: %s', async (achieved) => {
        judgeMock.mockResolvedValue({ achieved, reason: '', raw: '' });
        const i = input({ rawContent: `${AGENT_TASK_INCOMPLETE_MARKER}\n남은 파일을 만들지 못했습니다.`, toolEvidence: '- str_replace_editor [view partial.txt]: PARTIAL' });
        expect((await finalizeTask(i)).kind).toBe('goal_incomplete');
        expect(judgeMock).toHaveBeenCalledTimes(1);
        expect(lastUpdate(i)).toMatchObject({ status: 'failed', error: 'goal_incomplete' });
    });

    it('judge 가 꺼져 있으면 실행 증거가 있어도 미완료 자기신고를 그대로 유지한다', async () => {
        const { AGENT_TASK_LIMITS } = jest.requireMock('../../config/runtime-limits') as typeof import('../../config/runtime-limits');
        const flag = jest.replaceProperty(AGENT_TASK_LIMITS, 'GOAL_JUDGE_ENABLED', false);
        try {
            const i = input({ rawContent: AGENT_TASK_INCOMPLETE_MARKER, toolEvidence: '- str_replace_editor [view a.txt]: done' });
            expect((await finalizeTask(i)).kind).toBe('goal_incomplete');
            expect(judgeMock).not.toHaveBeenCalled();
        } finally { flag.restore(); }
    });

    it.each([false, null])('아티팩트가 있어도 미완료 신고 재판정은 셰도우로 우회하지 않는다: %s', async (achieved) => {
        const { AGENT_TASK_LIMITS } = jest.requireMock('../../config/runtime-limits') as typeof import('../../config/runtime-limits');
        const flag = jest.replaceProperty(AGENT_TASK_LIMITS, 'GOAL_JUDGE_SHADOW_ENABLED', false);
        judgeMock.mockResolvedValue({ achieved, reason: '', raw: '' });
        try {
            const i = input({ rawContent: `${AGENT_TASK_INCOMPLETE_MARKER}\n${WITH_ARTIFACT}`, toolEvidence: '- bash: file operation incomplete' });
            expect((await finalizeTask(i)).kind).toBe('goal_incomplete');
            expect(judgeMock).toHaveBeenCalledTimes(1);
            expect(judgeStepMock.mock.calls[0][6]).toEqual({ shadow: false });
        } finally { flag.restore(); }
    });

    it.each([true, false])('판정 모델 해석 실패는 자기신고 여부에 맞는 기존 결과를 보존한다: %s', async (incomplete) => {
        jest.mocked(judgeClientsFor).mockRejectedValueOnce(new Error('judge role unavailable'));
        const i = input({ rawContent: `${incomplete ? AGENT_TASK_INCOMPLETE_MARKER : ''}작업 결과`, toolEvidence: '- bash: execution result' });
        expect((await finalizeTask(i)).kind).toBe(incomplete ? 'goal_incomplete' : 'completed');
        expect(lastUpdate(i)).toMatchObject({ status: incomplete ? 'failed' : 'completed', result: '작업 결과', judgeVerdict: 'unknown' });
    });

    it('파일 작업의 보고서 아티팩트가 있어도 실제 파일 목록으로 판정해 거짓 완료를 막는다', async () => {
        judgeMock.mockResolvedValue({ achieved: false, reason: 'chain-two.txt 없음', raw: '' });
        const i = input({
            goal: 'chain-one.txt 와 chain-two.txt 를 생성한다',
            rawContent: '<artifact kind="markdown" title="결과">chain-two.txt 생성 완료</artifact>',
            usedTools: new Set(['str_replace_editor']),
            taskRuntime: { getPlanSnapshot: () => [], listWorkspace: async () => ['chain-one.txt'] } as unknown as TaskRuntime,
        });
        const out = await finalizeTask(i);
        expect(out.kind).toBe('goal_incomplete');
        expect(judgeMock.mock.calls[0][4]).toContain('chain-one.txt');
        expect(judgeStepMock.mock.calls[0][5]).toContain('chain-one.txt');
        expect(lastUpdate(i)).toMatchObject({ status: 'failed', judgeVerdict: 'not_achieved' });
        expect(persistArtifactSteps).toHaveBeenCalledWith('task-1', expect.arrayContaining([
            expect.objectContaining({ kind: 'markdown', content: 'chain-two.txt 생성 완료' }),
        ]), expect.any(Number), '3');
    });

    it('조회 성공한 빈 workspace 와 파일 목록 조회 실패를 구분해 판정한다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });
        await finalizeTask(input({ usedTools: new Set(['file_ops']), taskRuntime: { getPlanSnapshot: () => [], listWorkspace: async () => [] } as unknown as TaskRuntime }));
        const emptyCtx = judgeMock.mock.calls[0][4];
        expect(emptyCtx).toContain('WORKSPACE_FILES');
        expect(emptyCtx).toContain('0');
        judgeMock.mockClear();
        const failed = input({ usedTools: new Set(['file_ops']), taskRuntime: { getPlanSnapshot: () => [], listWorkspace: async () => { throw new Error('unavailable'); } } as unknown as TaskRuntime });
        expect((await finalizeTask(failed)).kind).toBe('completed');
        expect(judgeMock.mock.calls[0][4]).not.toContain('WORKSPACE_FILES');
    });
    it('goal judge 호출은 그 작업의 비용 귀속 문맥 안에서 돈다', async () => {
        const { getCostSessionId } = jest.requireActual('../../utils/cost-attribution-context') as typeof import('../../utils/cost-attribution-context');
        const seen: Array<string | undefined> = [];
        judgeMock.mockImplementation(async () => { seen.push(getCostSessionId()); return { achieved: true, reason: 'ok', raw: '' }; });

        await finalizeTask(input());

        expect(seen).toEqual(['task-1']);
    });

    it('terminate 경로도 goal judge 를 거친다 (종전엔 우회)', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: '파일이 생성됨', raw: '' });
        const i = input({ path: 'terminate', terminateSummary: '완료했습니다.' });

        const out = await finalizeTask(i);

        expect(judgeMock).toHaveBeenCalledTimes(1);
        expect(out.kind).toBe('completed');
        expect(lastUpdate(i)).toMatchObject({
            status: 'completed', completionPath: 'terminate', judgeVerdict: 'achieved',
        });
    });

    it('terminate 인데 목표 미달성이면 completed 가 아니라 failed(goal_incomplete)', async () => {
        judgeMock.mockResolvedValue({ achieved: false, reason: '자료 없음', raw: '' });
        const i = input({ path: 'terminate', terminateSummary: '' });

        const out = await finalizeTask(i);

        expect(out.kind).toBe('goal_incomplete');
        expect(lastUpdate(i)).toMatchObject({
            status: 'failed', error: 'goal_incomplete', completionPath: 'terminate', judgeVerdict: 'not_achieved',
        });
    });

    it('judge 판정 불가는 fail-open — 완료 유지하되 verdict=unknown 으로 남긴다', async () => {
        judgeMock.mockResolvedValue({ achieved: null, reason: '', raw: '판정 불가' });
        const i = input();

        const out = await finalizeTask(i);

        expect(out.kind).toBe('completed');
        expect(lastUpdate(i)).toMatchObject({ status: 'completed', judgeVerdict: 'unknown' });
    });

    it('judge 판정·사유는 스텝으로 영속되고 WS 로도 나간다 (오판 사후 규명용)', async () => {
        judgeMock.mockResolvedValue({ achieved: false, reason: '입력 파일이 없음', raw: '' });
        const emit = jest.fn();
        const i = input({ path: 'terminate', terminateSummary: '', emitStep: emit });
        await finalizeTask(i);
        expect(judgeStepMock).toHaveBeenCalledWith(expect.any(String), expect.any(Number), 'not_achieved', '입력 파일이 없음', '', 'ctx', { shadow: false });
        const emitted = emit.mock.calls.find((c: unknown[]) => c[0] === 'judge');
        expect(emitted?.[2]).toContain('입력 파일이 없음');
    });

    it('아티팩트가 있으면 판정을 적용하지 않는다 — verdict=skipped, 완료 유지', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: '산출물 확인', raw: '' });
        const i = input({ rawContent: WITH_ARTIFACT });

        const out = await finalizeTask(i);

        expect(out.kind).toBe('completed');
        // 적용 조건은 종전 그대로 — 컬럼에는 셰도우 판정이 새지 않는다.
        expect(lastUpdate(i)).toMatchObject({ status: 'completed', judgeVerdict: 'skipped' });
    });

    it('아티팩트가 있어도 셰도우로 판정만 돌려 기록한다 (표본 확보)', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: '산출물 확인', raw: '' });
        const i = input({ rawContent: WITH_ARTIFACT });

        await finalizeTask(i);

        expect(judgeMock).toHaveBeenCalledTimes(1);
        // 마지막 인자로 shadow:true 가 넘어가 step_type='judge_shadow' 로 갈린다.
        expect(judgeStepMock).toHaveBeenCalledWith(
            'task-1', expect.any(Number), 'achieved', '산출물 확인', '', 'ctx', { shadow: true });
    });

    it('셰도우 판정에는 산출물 본문을 함께 싣는다 (ANSWER 에서 떨어져 나가므로)', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: '산출물 확인', raw: '' });
        const i = input({ rawContent: WITH_ARTIFACT });

        await finalizeTask(i);

        // 6번째 인자 = 산출물 렌더. 실제 코드 본문이 judge 에 도달해야 한다
        // (2026-08-27 첫 셰도우 표본 오판: "코드가 제출되지 않고 아티팩트 참조만 있습니다").
        const summary = judgeMock.mock.calls[0][5];
        expect(summary).toContain('print(1)');
        expect(summary).toContain('[code/python]');
    });

    it('적용 경로(아티팩트 0)는 산출물 인자가 없다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: '수행 확인', raw: '' });
        const i = input({ rawContent: '작업을 마쳤습니다.' });

        await finalizeTask(i);

        expect(judgeMock.mock.calls[0][5]).toBeUndefined();
    });

    it('셰도우 판정이 미달성이어도 완료를 뒤집지 않는다 (fail-open 계약)', async () => {
        judgeMock.mockResolvedValue({ achieved: false, reason: '목표와 무관한 산출물', raw: '' });
        const i = input({ rawContent: WITH_ARTIFACT });

        const out = await finalizeTask(i);

        expect(out.kind).toBe('completed');
        expect(lastUpdate(i)).toMatchObject({ status: 'completed', judgeVerdict: 'skipped' });
    });

    it('적용 판정에는 shadow 플래그가 붙지 않는다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: '파일 생성', raw: '' });
        const i = input({ rawContent: '작업을 마쳤습니다.' });

        await finalizeTask(i);

        expect(judgeStepMock).toHaveBeenCalledWith(
            'task-1', expect.any(Number), 'achieved', '파일 생성', '', 'ctx', { shadow: false });
    });

    it('미달성 마커는 judge 없이 failed(goal_incomplete) — 마커는 결과 본문에서 제거', async () => {
        const i = input({ rawContent: `${AGENT_TASK_INCOMPLETE_MARKER}\n권한이 없어 수행하지 못했습니다.` });

        const out = await finalizeTask(i);

        expect(judgeMock).not.toHaveBeenCalled();
        expect(out.kind).toBe('goal_incomplete');
        const u = lastUpdate(i);
        expect(u).toMatchObject({ status: 'failed', error: 'goal_incomplete', judgeVerdict: 'skipped' });
        expect(String(u.result)).not.toContain(AGENT_TASK_INCOMPLETE_MARKER);
        expect(String(u.result)).toContain('권한이 없어');
    });

    it('산출물 검증 실패는 완료시키지 않고 자가수정 nudge 를 돌려준다', async () => {
        verifyMock.mockResolvedValue({ ok: false, status: 'failed', report: 'SyntaxError' });
        const i = input({ rawContent: WITH_ARTIFACT });

        const out = await finalizeTask(i);

        expect(out.kind).toBe('verify_retry');
        expect(out.kind === 'verify_retry' && out.nudge).toContain('SyntaxError');
        const us = (i as FinalizeInput & { _updates: unknown[] })._updates;
        expect(us).toHaveLength(0); // 상태 전이 없음 — 루프가 계속된다
    });

    it('작업 공간에 결과 파일이 있으면 코드 전문이 아니라 그 파일로 마치게 한다 — 없으면 종전처럼 코드를 다시 받는다', async () => {
        verifyMock.mockResolvedValue({ ok: false, status: 'failed', report: 'ValueError' });
        const nudgeWith = async (files: string[]): Promise<string> => {
            const out = await finalizeTask(input({
                rawContent: WITH_ARTIFACT, taskRuntime: {
                    getPlanSnapshot: () => [], localWorkdir: '/w', listWorkspace: async () => files,
                    execRaw: async () => ({ stdout: files.filter((f) => f.endsWith('.pptx')).join('\n'), stderr: '', exitCode: 0 }),
                } as unknown as TaskRuntime,
            }));
            return out.kind === 'verify_retry' ? out.nudge : '';
        };

        const withFile = await nudgeWith(['build.py', 'worship.pptx']);
        expect(withFile).toContain('ValueError');
        expect(withFile).toContain('worship.pptx');
        expect(withFile).toContain('코드를 다시 싣지 마세요');
        const codeOnly = await nudgeWith(['build.py']);
        expect(codeOnly).toContain('완전한 코드 산출물 전문을 다시');
        expect(codeOnly).not.toContain('결과 파일이 있습니다');
    });

    // 하네스 A1 — 계약 변경: 수정 요청 한도에 닿아도 검사는 돌리고(종전: 건너뜀), 그 결과가 실패면 더 되돌려 보내지 않고 failed.
    it('수정 요청 한도에 닿으면 검사는 다시 돌리되 더 되돌려 보내지 않는다(무한루프 방지) — 실패면 failed', async () => {
        verifyMock.mockResolvedValue({ ok: false, status: 'failed', report: 'SyntaxError' });
        const i = input({ rawContent: WITH_ARTIFACT, verifyRetries: { deliverable: 1, workspace_tests: 0, spreadsheet: 0 } });

        const out = await finalizeTask(i);

        expect(verifyMock).toHaveBeenCalledTimes(1);
        expect(out.kind).toBe('goal_incomplete');
        expect(lastUpdate(i)).toMatchObject({ status: 'failed', error: 'verification_failed' });
    });

    it('수정 한도에 닿은 검증 실패는 그 사실을 스텝으로 남기고 WS 로도 알린다 (조용한 통과 금지)', async () => {
        verifyMock.mockResolvedValue({ ok: false, status: 'failed', report: 'SyntaxError' });
        const emitted: string[] = [];
        const i = input({ rawContent: WITH_ARTIFACT, verifyRetries: { deliverable: 1, workspace_tests: 0, spreadsheet: 0 }, emitStep: (t) => { emitted.push(t); } });

        const out = await finalizeTask(i);

        expect(out.kind).toBe('goal_incomplete');
        expect(skippedStepMock).toHaveBeenCalledTimes(1);
        expect(skippedStepMock.mock.calls[0][2]).toEqual(['deliverable']);
        expect(emitted).toContain('verify_skipped');
    });

    it('수정 한도에 닿았어도 고친 제출이 검사를 통과하면 완료한다(하네스 A1)', async () => {
        const i = input({ rawContent: WITH_ARTIFACT, verifyRetries: { deliverable: 1, workspace_tests: 2, spreadsheet: 0 } });

        const out = await finalizeTask(i);

        expect(verifyMock).toHaveBeenCalledTimes(1);
        expect(out.kind).toBe('completed');
        expect(skippedStepMock).not.toHaveBeenCalled();
    });

    it('검증을 건너뛰지 않은 완료에는 건너뜀 스텝이 없다', async () => {
        const i = input({ rawContent: WITH_ARTIFACT });

        await finalizeTask(i);

        expect(verifyMock).toHaveBeenCalledTimes(1);
        expect(skippedStepMock).not.toHaveBeenCalled();
    });

    it('산출물이 없으면 산출물 검증은 대상이 아니므로 건너뜀으로 적지 않는다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });
        const i = input({ verifyRetries: { deliverable: 1, workspace_tests: 0, spreadsheet: 0 } });

        await finalizeTask(i);

        expect(skippedStepMock).not.toHaveBeenCalled();
    });

    it('terminate summary 가 결과 본문이 된다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: '파일이 생성됨', raw: '' });
        const i = input({ path: 'terminate', terminateSummary: '3개 파일을 생성했습니다.', rawContent: '' });

        await finalizeTask(i);

        expect(lastUpdate(i).result).toBe('3개 파일을 생성했습니다.');
    });
});

describe('finalizeTask — workspace 테스트 게이트(2026-09-06)', () => {
    it('테스트 실패면 completed 대신 verify_retry 로 수정 턴을 준다(러너 출력이 nudge 에 실림)', async () => {
        testsMock.mockResolvedValueOnce({ ran: true, ok: false, status: 'failed', runner: 'npm', report: 'FAIL src/x.test.ts\n[exit=1]', stepNumber: 6 });
        const i = input({ path: 'terminate', terminateSummary: '완료' });

        const out = await finalizeTask(i);

        expect(out.kind).toBe('verify_retry');
        expect(out.stepNumber).toBe(6);
        expect((out as { nudge: string }).nudge).toContain('FAIL src/x.test.ts');
        expect((out as { nudge: string }).nudge).toContain('npm');
        expect(judgeMock).not.toHaveBeenCalled();
        expect(lastUpdate(i)).toBeUndefined();
    });

    // 하네스 A1 — 계약 변경: 한도(WORKSPACE_TEST_MAX_RETRIES)에 닿아도 마지막 제출의 테스트는 돌린다(종전: 건너뜀).
    it('수정 요청 한도에 닿으면 게이트를 다시 돌리고, 여전히 실패면 되돌려 보내지 않고 failed', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });
        testsMock.mockResolvedValueOnce({ ran: true, ok: false, status: 'failed', runner: 'npm', report: 'FAIL', stepNumber: 6 });
        const i = input({ path: 'terminate', terminateSummary: '완료', verifyRetries: { deliverable: 0, workspace_tests: 2, spreadsheet: 0 } });

        const out = await finalizeTask(i);

        expect(testsMock).toHaveBeenCalledTimes(1);
        expect(out.kind).toBe('goal_incomplete');
        expect(lastUpdate(i)).toMatchObject({ status: 'failed', error: 'verification_failed', verificationStatus: 'failed' });
    });

    it('테스트 수정 요청 횟수는 산출물 검증 횟수와 따로 센다 — 산출물 쪽이 한도여도 테스트 실패는 되돌려 보낸다', async () => {
        testsMock.mockResolvedValueOnce({ ran: true, ok: false, status: 'failed', runner: 'npm', report: 'FAIL', stepNumber: 6 });
        const i = input({ path: 'terminate', terminateSummary: '완료', verifyRetries: { deliverable: 1, workspace_tests: 0, spreadsheet: 0 } });

        const out = await finalizeTask(i);

        expect(out).toMatchObject({ kind: 'verify_retry', gate: 'workspace_tests' });
    });

    it('러너가 없으면(ran=false) 통과해 종전 흐름 그대로 완료한다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });
        const i = input({ path: 'terminate', terminateSummary: '완료' });

        const out = await finalizeTask(i);

        expect(testsMock).toHaveBeenCalledTimes(1);
        expect(out.kind).toBe('completed');
    });
});

// 하네스 V1 — 외부 판정 모델 403 세 건(12-03)이 판정 불가로 남고 스텝에는 "(파싱 실패)" 로 기록됐다
describe('finalizeTask — 판정 호출 실패를 내부 판정 모델로 한 번 다시 묻는다(V1)', () => {
    const external = { client: { tag: 'ext' }, label: 'openrouter:judge-x', internalFallback: jest.fn(() => ({ tag: 'int' })) };
    const http = (status: number) => ({ achieved: null, reason: '', raw: 'error: forbidden', failure: { kind: 'call_error' as const, status } });

    beforeEach(() => { jest.mocked(judgeClientsFor).mockResolvedValue(external as never); external.internalFallback.mockClear(); });
    // 남은 1회용 응답이 다음 describe 로 새지 않게(되돌려 보기에서 소비되지 않은 값) 비운다
    afterEach(() => { jest.mocked(judgeClientsFor).mockResolvedValue({ client: {}, label: 'local-llm:judge' } as never); judgeMock.mockReset(); });

    it('외부 판정 403 → 내부 재판정 달성 → passed, 스텝에 첫 실패(403·모델)가 남는다', async () => {
        judgeMock.mockResolvedValueOnce(http(403)).mockResolvedValueOnce({ achieved: true, reason: '파일 확인', raw: '' });
        const i = input();
        await finalizeTask(i);
        expect(external.internalFallback).toHaveBeenCalledTimes(1);
        expect(judgeMock.mock.calls[1][0]).toEqual({ tag: 'int' });
        expect(lastUpdate(i)).toMatchObject({ status: 'completed', judgeVerdict: 'achieved', verificationStatus: 'passed' });
        expect(judgeStepMock.mock.calls[0][6]).toMatchObject({ retriedFrom: { kind: 'call_error', status: 403, model: 'openrouter:judge-x' } });
    });

    it('재판정도 실패하면 fail-open — completed + inconclusive, 스텝에는 호출 실패로 남는다', async () => {
        judgeMock.mockResolvedValueOnce(http(403)).mockResolvedValueOnce(http(503));
        const i = input();
        await finalizeTask(i);
        expect(lastUpdate(i)).toMatchObject({ status: 'completed', judgeVerdict: 'unknown', verificationStatus: 'inconclusive' });
        expect(judgeStepMock.mock.calls[0][6]).toMatchObject({ failure: { kind: 'call_error', status: 503 }, retriedFrom: { status: 403 } });
    });

    it.each([
        ['429(잠시 몰림)', http(429)],
        ['응답 파싱 실패', { achieved: null, reason: '', raw: 'blah', failure: { kind: 'parse_error' as const } }],
    ])('%s 는 다시 묻지 않는다', async (_label, first) => {
        judgeMock.mockResolvedValueOnce(first);
        await finalizeTask(input());
        expect(external.internalFallback).not.toHaveBeenCalled();
        expect(judgeMock).toHaveBeenCalledTimes(1);
    });

    it('내부 판정 모델(대체 없음)은 종전대로 한 번만 묻는다 — 실패 원인에 판정 모델 이름을 채운다', async () => {
        jest.mocked(judgeClientsFor).mockResolvedValueOnce({ client: {}, label: 'local-llm:judge' } as never);
        judgeMock.mockResolvedValueOnce(http(500));
        await finalizeTask(input());
        expect(judgeMock).toHaveBeenCalledTimes(1);
        expect(judgeStepMock.mock.calls[0][6]).toMatchObject({ failure: { status: 500, model: 'local-llm:judge' } });
    });
});

describe('finalizeTask — 검증 결과 4상태(하네스 P1-4)', () => {
    it('러너 없음·판정 달성 → passed (judge 가 실제 확인)', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });
        const i = input({ path: 'terminate', terminateSummary: '완료' });
        await finalizeTask(i);
        expect(lastUpdate(i)).toMatchObject({ status: 'completed', verificationStatus: 'passed' });
    });

    it('검증할 것이 없으면 not_run — 아티팩트 있는 완료(셰도우 판정은 세지 않는다)·러너 없음', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });
        verifyMock.mockResolvedValue({ ok: true, status: 'not_run', report: '' });
        const i = input({ rawContent: '정리했습니다.\n<artifact kind="markdown" title="t">본문</artifact>' });
        await finalizeTask(i);
        expect(lastUpdate(i)).toMatchObject({ status: 'completed', verificationStatus: 'not_run' });
    });

    it('judge 판정 불가 → inconclusive (완료는 유지)', async () => {
        judgeMock.mockResolvedValue({ achieved: null, reason: '', raw: 'error' });
        const i = input();
        await finalizeTask(i);
        expect(lastUpdate(i)).toMatchObject({ status: 'completed', verificationStatus: 'inconclusive' });
    });

    it('테스트 인프라 오류 → inconclusive', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });
        testsMock.mockImplementationOnce(async (_r, _t, _u, n) => ({ ran: false, ok: true, status: 'inconclusive', report: '', stepNumber: n }));
        const i = input({ path: 'terminate', terminateSummary: '완료' });
        await finalizeTask(i);
        expect(lastUpdate(i)).toMatchObject({ verificationStatus: 'inconclusive' });
    });

    it('검증 strict — 수정 한도를 다 쓰고도 검증에 실패한(실패를 못 고친) 완료는 failed(verification_failed), 산출물은 남긴다', async () => {
        verifyMock.mockResolvedValue({ ok: false, status: 'failed', report: 'SyntaxError' });
        const i = input({ rawContent: WITH_ARTIFACT, verifyRetries: { deliverable: 1, workspace_tests: 0, spreadsheet: 0 } });
        const out = await finalizeTask(i);
        expect(out.kind).toBe('goal_incomplete');
        expect(lastUpdate(i)).toMatchObject({ status: 'failed', error: 'verification_failed', verificationStatus: 'failed', checkpoint: null });
        expect(persistArtifactSteps).toHaveBeenCalled();
    });

    it('검증 strict 여도 판정 불가(inconclusive)·미실시는 막지 않는다', async () => {
        judgeMock.mockResolvedValue({ achieved: null, reason: '', raw: 'error' });
        const i = input();
        expect((await finalizeTask(i)).kind).toBe('completed');
    });

    it('judge 미달성 종료에도 verificationStatus=failed 를 남긴다', async () => {
        judgeMock.mockResolvedValue({ achieved: false, reason: '없음', raw: '' });
        const i = input();
        await finalizeTask(i);
        expect(lastUpdate(i)).toMatchObject({ status: 'failed', error: 'goal_incomplete', verificationStatus: 'failed' });
    });
});

describe('finalizeTask — 파일 변경 실패 각주', () => {
    const failedEdit: ChatMessage[] = [
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'str_replace_editor', arguments: { command: 'str_replace', path: 'src/a.ts', old_str: 'x', new_str: 'y' } } }] },
        { role: 'tool', content: 'Error: old_str 를 찾을 수 없습니다: src/a.ts', tool_name: 'str_replace_editor', tool_call_id: 'c1' },
    ];

    it('끝까지 실패한 쓰기가 있으면 완료 결과 뒤에 경로를 덧붙인다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });
        const i = input({ path: 'terminate', terminateSummary: '수정했습니다.', conversation: failedEdit });

        expect((await finalizeTask(i)).kind).toBe('completed');

        const result = String(lastUpdate(i).result);
        expect(result.startsWith('수정했습니다.')).toBe(true);
        expect(result).toContain('src/a.ts');
    });

    it('실패한 쓰기가 없으면 결과는 그대로다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });
        const i = input({ path: 'terminate', terminateSummary: '수정했습니다.', conversation: [] });

        await finalizeTask(i);

        expect(lastUpdate(i).result).toBe('수정했습니다.');
    });
});

describe('finalizeTask — 검증 증거 원장', () => {
    let n = 0;
    const call = (name: string, args: Record<string, unknown>, result: string): ChatMessage[] => {
        const id = `e${++n}`;
        return [
            { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: args } }] },
            { role: 'tool', content: result, tool_name: name, tool_call_id: id },
        ];
    };
    const ls = (): ChatMessage[] => call('bash', { command: 'ls -la' }, '[stdout]\na.ts\n[exit=0 3ms]');
    const edit = (): ChatMessage[] => call('str_replace_editor', { command: 'create', path: 'a.ts', file_text: 'x' }, '생성됨: a.ts');
    const testPass = (): ChatMessage[] => call('bash', { command: 'npm test' }, '[stdout]\nPASS\n[exit=0 900ms]');
    const setEnabled = (on: boolean): void => { (VERIFY_EVIDENCE as { ENABLED: boolean }).ENABLED = on; };
    const run = async (conversation: ChatMessage[] | undefined, emitStep: FinalizeInput['emitStep'] = () => { /* noop */ }) => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });
        return finalizeTask(input({ path: 'terminate', terminateSummary: '완료', conversation, emitStep }));
    };
    afterEach(() => setEnabled(false));

    describe('꺼짐(기본) — 종전 동작', () => {
        it('bash 로 ls 만 한 작업도 테스트 게이트를 부른다', async () => {
            await run(ls());
            expect(testsMock).toHaveBeenCalledTimes(1);
        });
        it('편집 뒤 테스트가 통과한 기록이 있어도 다시 돌린다(증거를 넘기지 않는다)', async () => {
            await run([...edit(), ...testPass()]);
            expect(testsMock).toHaveBeenCalledTimes(1);
            expect(testsMock.mock.calls[0][5]).toBeUndefined();
        });
    });

    describe('켜짐', () => {
        beforeEach(() => setEnabled(true));

        it('파일을 바꾼 흔적이 없으면 테스트 게이트를 돌리지 않고 완료한다', async () => {
            const out = await run(ls());
            expect(testsMock).not.toHaveBeenCalled();
            expect(out.kind).toBe('completed');
        });
        it('마지막 편집 이후 전체 테스트가 통과했으면 그 러너를 게이트에 넘기고, 게이트가 건너뛰면 그 사실을 진행 표시로 남긴다', async () => {
            const emitStep = jest.fn();
            testsMock.mockImplementationOnce(async (_r, _t, _u, n) => ({ ran: false, ok: true, status: 'passed', report: '', stepNumber: n, runner: 'npm', provenSkip: true }));
            const out = await run([...edit(), ...testPass()], emitStep);
            expect(testsMock.mock.calls[0][5]).toBe('npm');
            expect(out.kind).toBe('completed');
            expect(emitStep).toHaveBeenCalledWith('test_verify', undefined, expect.stringContaining('npm test'));
        });
        it('증거가 있어도 게이트가 다른 러너를 감지해 돌렸고 실패했으면 수정 턴을 준다', async () => {
            testsMock.mockImplementationOnce(async (_r, _t, _u, n) => ({ ran: true, ok: false, status: 'failed', report: 'FAIL', stepNumber: n + 1, runner: 'pytest' }));
            const out = await run([...edit(), ...testPass()]);
            expect(out.kind).toBe('verify_retry');
        });
        it('일부 테스트만 돌린 기록은 증거로 넘기지 않는다', async () => {
            await run([...edit(), ...call('bash', { command: 'npx jest a.test.ts' }, '[stdout]\nPASS\n[exit=0 900ms]')]);
            expect(testsMock).toHaveBeenCalledTimes(1);
            expect(testsMock.mock.calls[0][5]).toBeUndefined();
        });
        it('테스트 뒤에 다시 편집했으면(낡은 증거) 돌린다', async () => {
            await run([...edit(), ...testPass(), ...edit()]);
            expect(testsMock).toHaveBeenCalledTimes(1);
        });
        it('편집만 하고 테스트 기록이 없으면 돌린다', async () => {
            await run(edit());
            expect(testsMock).toHaveBeenCalledTimes(1);
        });
        it('대화를 받지 못했으면 종전대로 돌린다', async () => {
            await run(undefined);
            expect(testsMock).toHaveBeenCalledTimes(1);
        });
    });
});

describe('finalizeTask — 사용자가 거절한 동작은 판정에서 제외', () => {
    const execCtxOf = (): string => judgeMock.mock.calls[0][4] as string;

    it('거절 1건이 있으면 judge 입력(EXECUTION)에 그 도구·인자·사유와 제외 지시가 실린다', async () => {
        mockListRejected.mockResolvedValue([
            { tool_name: 'browser_type', args: { selector: '#name', text: '홍길동' }, answer_text: '입력하지 말고 제목만 읽어서 알려 줘' },
        ]);
        judgeMock.mockResolvedValue({ achieved: true, reason: '거절된 입력 제외 후 수행', raw: '' });

        const out = await finalizeTask(input({ path: 'terminate', terminateSummary: '제목은 "로그인"입니다.' }));

        expect(mockListRejected).toHaveBeenCalledWith('task-1');
        const ctx = execCtxOf();
        expect(ctx.startsWith('ctx\n')).toBe(true);
        expect(ctx).toContain('사용자가 거절한 동작');
        expect(ctx).toContain('browser_type');
        expect(ctx).toContain('홍길동');
        expect(ctx).toContain('거절 사유: 입력하지 말고 제목만 읽어서 알려 줘');
        expect(ctx).toContain('목표에서 제외');
        // 판정 기록(persistJudgeStep)에도 같은 입력이 남는다 — 사후 규명용.
        expect(judgeStepMock.mock.calls[0][5]).toBe(ctx);
        expect(out.kind).toBe('completed');
    });

    it('거절 0건이면 judge 입력은 종전과 같다', async () => {
        judgeMock.mockResolvedValue({ achieved: true, reason: 'ok', raw: '' });

        await finalizeTask(input());

        expect(mockListRejected).toHaveBeenCalledWith('task-1');
        expect(execCtxOf()).toBe('ctx');
    });

    it('거절 조회가 던져도 판정은 종전 입력으로 진행된다(fail-open)', async () => {
        mockListRejected.mockRejectedValue(new Error('db down'));
        judgeMock.mockResolvedValue({ achieved: false, reason: '미달성', raw: '' });
        const i = input();

        const out = await finalizeTask(i);

        expect(judgeMock).toHaveBeenCalledTimes(1);
        expect(execCtxOf()).toBe('ctx');
        expect(out.kind).toBe('goal_incomplete');
        expect(lastUpdate(i)).toMatchObject({ status: 'failed', error: 'goal_incomplete', judgeVerdict: 'not_achieved' });
    });
});
