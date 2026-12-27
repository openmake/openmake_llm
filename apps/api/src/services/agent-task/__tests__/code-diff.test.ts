/**
 * code-diff (openmake_code v1) 유닛테스트 — 가짜 TaskRuntime(execRaw 스텁)으로
 * baseline 멱등 가드·diff null 규약·truncation 표식·스텝 영속 fail-open 을 검증.
 */
import { initWorkspaceBaseline, captureWorkspaceDiff, persistDiffStep, captureDiffOnCleanup } from '../code-diff';
import type { TaskRuntime } from '../../task-sandbox/runtime';
import type { ExecResult } from '../../task-sandbox/sandbox';

const restoreForkedWorkspace = jest.fn(async (..._a: unknown[]) => false);
jest.mock('../fork-workspace', () => ({ restoreForkedWorkspace: (...a: unknown[]) => restoreForkedWorkspace(...a) }));
const addAgentTaskStep = jest.fn();
/** 저장된 스텝 가운데 가장 나중 것 — 종류를 주면 그 종류에서 */
const latest: { any: { step_number: number; content?: string } | null; diff: { step_number: number; content?: string } | null } = { any: null, diff: null };
const getLatestAgentTaskStep = jest.fn(async (_taskId: string, stepType?: string) => (stepType === 'diff' ? latest.diff : latest.any));
jest.mock('../../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ addAgentTaskStep, getLatestAgentTaskStep }),
}));
const codeDiffEnabled = { value: true };
jest.mock('../../../config/task-sandbox', () => ({
    getTaskSandboxConfig: () => ({ codeDiffEnabled: codeDiffEnabled.value }),
}));

function ok(stdout: string, extra: Partial<ExecResult> = {}): ExecResult {
    return { stdout, stderr: '', exitCode: 0, truncated: false, timedOut: false, durationMs: 1, ...extra };
}

function fakeRuntime(execRaw: jest.Mock): TaskRuntime {
    return { execRaw, workspacePath: '/tmp/ws/t1' } as unknown as TaskRuntime;
}

describe('code-diff', () => {
    beforeEach(() => addAgentTaskStep.mockReset());

    describe('initWorkspaceBaseline', () => {
        it('.git 부재 시에만 init+commit 하는 멱등 가드 명령을 실행', async () => {
            const execRaw = jest.fn().mockResolvedValue(ok(''));
            await initWorkspaceBaseline(fakeRuntime(execRaw));
            expect(execRaw).toHaveBeenCalledTimes(1);
            const cmd = execRaw.mock.calls[0][0] as string;
            expect(cmd).toContain('[ -d .git ] ||');
            expect(cmd).toContain('git -c safe.directory=/workspace');
            expect(cmd).toContain('commit -q --allow-empty -m baseline');
        });

        it('내부 숨김 파일은 기준점에 넣지 않는다 — init 뒤, add -A 앞에 제외 목록을 쓴다', async () => {
            const execRaw = jest.fn().mockResolvedValue(ok(''));
            await initWorkspaceBaseline(fakeRuntime(execRaw));
            const cmd = execRaw.mock.calls[0][0] as string;
            expect(cmd).toContain('.live-terminal.json');
            expect(cmd.indexOf('init -q')).toBeLessThan(cmd.indexOf('.git/info/exclude'));
            expect(cmd.indexOf('.git/info/exclude')).toBeLessThan(cmd.indexOf('add -A'));
        });

        it('fork 출처를 받으면 기준점을 만들기 전에 작업 공간 복원을 먼저 부른다', async () => {
            const order: string[] = [];
            restoreForkedWorkspace.mockImplementationOnce(async () => { order.push('restore'); return true; });
            const execRaw = jest.fn().mockImplementation(async () => { order.push('baseline'); return ok(''); });
            const origin = { forked_from_task_id: 'src', forked_from_turn: 1 };
            await initWorkspaceBaseline(fakeRuntime(execRaw), origin);
            expect(order).toEqual(['restore', 'baseline']);
            expect(restoreForkedWorkspace).toHaveBeenCalledWith(expect.anything(), origin, { force: false });
        });

        it('forceRestore 면 복원을 강제하고 복원 결과를 돌려준다(장기 실행 후속)', async () => {
            restoreForkedWorkspace.mockResolvedValueOnce(true);
            const origin = { forked_from_task_id: 'src', forked_from_turn: 1 };
            await expect(initWorkspaceBaseline(fakeRuntime(jest.fn().mockResolvedValue(ok(''))), origin, { forceRestore: true })).resolves.toBe(true);
            expect(restoreForkedWorkspace).toHaveBeenCalledWith(expect.anything(), origin, { force: true });
        });

        it('exec 실패는 throw 하지 않음 (fail-open)', async () => {
            const execRaw = jest.fn().mockRejectedValue(new Error('docker down'));
            await expect(initWorkspaceBaseline(fakeRuntime(execRaw))).resolves.toBe(false);
        });
    });

    describe('captureWorkspaceDiff', () => {
        it('변경분 diff 를 반환', async () => {
            const diff = 'diff --git a/x.ts b/x.ts\n+added';
            const execRaw = jest.fn().mockResolvedValue(ok(diff + '\n'));
            await expect(captureWorkspaceDiff(fakeRuntime(execRaw))).resolves.toBe(diff);
        });

        it('내부 파일(브라우저 상태·python_execute 임시 스크립트)은 변경분에 넣지 않는다 — 사용자 산출물이 아니다', async () => {
            const execRaw = jest.fn().mockResolvedValue(ok('diff --git a/a.txt b/a.txt'));
            await captureWorkspaceDiff(fakeRuntime(execRaw));
            const cmd = String(execRaw.mock.calls[0][0]);
            // 추적하지 않게 제외 목록에 적은 뒤에 add 한다.
            expect(cmd).toContain('.git/info/exclude');
            expect(cmd).toContain('.browser-state.json');
            expect(cmd).toContain('_exec.py');
            expect(cmd.indexOf('.git/info/exclude')).toBeLessThan(cmd.indexOf('add -A'));
        });

        it('빈 diff 는 null', async () => {
            const execRaw = jest.fn().mockResolvedValue(ok('\n'));
            await expect(captureWorkspaceDiff(fakeRuntime(execRaw))).resolves.toBeNull();
        });

        it('.git 부재(exit≠0)·exec 예외는 null (fail-open)', async () => {
            const execRaw = jest.fn().mockResolvedValue(ok('', { exitCode: 1 }));
            await expect(captureWorkspaceDiff(fakeRuntime(execRaw))).resolves.toBeNull();
            const boom = jest.fn().mockRejectedValue(new Error('boom'));
            await expect(captureWorkspaceDiff(fakeRuntime(boom))).resolves.toBeNull();
        });

        it('출력 캡 잘림 시 말미 표식 추가', async () => {
            const execRaw = jest.fn().mockResolvedValue(ok('+x', { truncated: true }));
            await expect(captureWorkspaceDiff(fakeRuntime(execRaw))).resolves.toBe('+x\n...[diff 가 길어 잘렸습니다]');
        });
    });

    describe('persistDiffStep', () => {
        it("step_type='diff' 로 영속하고 stepNumber 를 증가", async () => {
            addAgentTaskStep.mockResolvedValue(undefined);
            const next = await persistDiffStep('t1', '+x', 5);
            expect(next).toBe(6);
            expect(addAgentTaskStep).toHaveBeenCalledWith({
                taskId: 't1', stepNumber: 5, stepType: 'diff', toolName: 'git_diff', content: '+x',
            });
        });

        it('저장 실패는 throw 하지 않음 (fail-open)', async () => {
            addAgentTaskStep.mockRejectedValue(new Error('db down'));
            await expect(persistDiffStep('t1', '+x', 5)).resolves.toBe(6);
        });
    });

    describe('captureDiffOnCleanup (실패/취소 종료 시 diff 캡처)', () => {
        beforeEach(() => {
            codeDiffEnabled.value = true; addAgentTaskStep.mockResolvedValue(undefined);
            latest.any = { step_number: 6, content: '결과' }; latest.diff = null;
        });

        it('변경분이 있으면 저장된 마지막 스텝 다음 번호의 diff 스텝으로 영속', async () => {
            const execRaw = jest.fn().mockResolvedValue(ok('diff --git a/x b/x\n+new\n'));
            await captureDiffOnCleanup(fakeRuntime(execRaw), 't1');
            expect(addAgentTaskStep).toHaveBeenCalledWith(
                expect.objectContaining({ taskId: 't1', stepNumber: 7, stepType: 'diff' }));
        });

        it('스텝이 하나도 없으면 0번부터 쓴다', async () => {
            latest.any = null;
            await captureDiffOnCleanup(fakeRuntime(jest.fn().mockResolvedValue(ok('+new'))), 't1');
            expect(addAgentTaskStep).toHaveBeenCalledWith(expect.objectContaining({ stepNumber: 0 }));
        });

        it('마무리가 이미 같은 diff 를 남겼으면 다시 남기지 않고, 그 뒤 더 바뀌었으면 남긴다', async () => {
            latest.any = latest.diff = { step_number: 6, content: '+new' };
            await captureDiffOnCleanup(fakeRuntime(jest.fn().mockResolvedValue(ok('+new'))), 't1');
            expect(addAgentTaskStep).not.toHaveBeenCalled();
            await captureDiffOnCleanup(fakeRuntime(jest.fn().mockResolvedValue(ok('+new\n+more'))), 't1');
            expect(addAgentTaskStep).toHaveBeenCalledWith(expect.objectContaining({ stepNumber: 7, content: '+new\n+more' }));
        });

        it('codeDiffEnabled=false 면 아무것도 안 함', async () => {
            codeDiffEnabled.value = false;
            const execRaw = jest.fn();
            await captureDiffOnCleanup(fakeRuntime(execRaw), 't1');
            expect(execRaw).not.toHaveBeenCalled();
            expect(addAgentTaskStep).not.toHaveBeenCalled();
        });

        it('빈 diff 면 스텝 미영속', async () => {
            const execRaw = jest.fn().mockResolvedValue(ok('\n'));
            await captureDiffOnCleanup(fakeRuntime(execRaw), 't1');
            expect(addAgentTaskStep).not.toHaveBeenCalled();
        });
    });
});
