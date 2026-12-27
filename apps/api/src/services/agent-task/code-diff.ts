/**
 * 코드 작업 diff 캡처 (openmake_code v1) — workspace git baseline + 완료 시 변경분 diff.
 *
 * 실행 시작 시(입력 첨부 기록 후) workspace 를 baseline 커밋으로 스냅샷하고, 작업 완료 시
 * 에이전트가 만든 변경분만 `git diff` 로 캡처해 step_type='diff' 스텝으로 영속화한다.
 * git 은 task-runtime 이미지에 상시 설치되어 있으며, 모든 호출은 컨테이너 내부 execRaw
 * (승인 게이트 비대상 — 에이전트 도구 호출이 아닌 시스템 산출물 기록)로 수행한다.
 *
 * 모두 fail-open: git 실패는 작업을 실패시키지 않는다 (diff 는 부가 산출물).
 *
 * @module services/agent-task/code-diff
 */
import { getUnifiedDatabase } from '../../data/models/unified-database';
import { getTaskSandboxConfig } from '../../config/task-sandbox';
import type { TaskRuntime } from '../task-sandbox/runtime';
import { restoreForkedWorkspace, type ForkOrigin } from './fork-workspace';
import { writeInternalExcludeCmd } from './git-internal-exclude';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskService');

/**
 * git 공통 옵션 — bind-mount workspace 는 호스트 uid 소유라 컨테이너 uid 와 다를 수 있어
 * safe.directory 필수. 커밋 identity 는 전역 config 없이 인라인(-c) 지정(루트 read-only).
 */
const GIT = 'git -c safe.directory=/workspace -c user.email=agent@openmake.local -c user.name=openmake-agent';

/**
 * workspace 를 git baseline 으로 스냅샷 — 멱등: .git 이 이미 있으면 아무것도 하지 않는다.
 * (resume 재진입 시 이전 실행의 에이전트 변경분이 baseline 에 흡수되어 diff 에서 사라지는
 * 것을 막는다.) 입력 첨부(uploads/) 기록 후에 호출해 첨부가 baseline 에 포함되게 한다.
 */
export async function initWorkspaceBaseline(runtime: TaskRuntime, forkOrigin?: ForkOrigin, opts: { forceRestore?: boolean } = {}): Promise<boolean> {
    // 로컬 실행기(D1a): 사용자 폴더에 git init/commit 을 만들면 안 된다 — diff 캡처 자체를 생략.
    if (runtime.localWorkdir === null) return false;
    // fork 한 작업이면 기준점을 만들기 전에 원 작업의 그 시점 파일을 복원한다 — 복원분이 기준점에 들어가 diff 가 자기 변경분만 담는다.
    // 반환값: 복원 성공 여부 — 장기 실행 후속(forceRestore)은 전역 플래그와 무관하게 복원한다(188).
    const restored = await restoreForkedWorkspace(runtime, forkOrigin, { force: !!opts.forceRestore });
    try {
        const r = await runtime.execRaw(
            // 내부 파일은 기준점부터 추적하지 않는다(git-internal-exclude 참고).
            `[ -d .git ] || { ${GIT} init -q && ${writeInternalExcludeCmd()} && ${GIT} add -A && ${GIT} commit -q --allow-empty -m baseline; }`,
        );
        if (r.exitCode !== 0) {
            logger.warn(`[AgentTask] git baseline 실패 (${runtime.workspacePath}): ${r.stderr || r.stdout}`);
        }
    } catch (e) {
        logger.warn(`[AgentTask] git baseline 실패: ${e instanceof Error ? e.message : e}`);
    }
    return restored;
}

/**
 * baseline 이후 에이전트 변경분 diff 캡처 — 신규 파일 포함(add -A 후 --cached).
 * 변경 없음/git 미초기화/실패는 null (diff 스텝 미기록). 출력 캡은 sandbox exec 공통
 * outputCap 이 적용되며, 잘린 경우 말미에 표식을 덧붙인다.
 */
export async function captureWorkspaceDiff(runtime: TaskRuntime): Promise<string | null> {
    // 실행기가 자체 diff 를 제공하면 우선(로컬 브리지 worktree — 레포 HEAD 기준 변경분).
    try {
        const fromExecutor = await runtime.captureExecutorDiff();
        if (fromExecutor) return fromExecutor;
    } catch (e) {
        logger.warn(`[AgentTask] 실행기 diff 캡처 실패: ${e instanceof Error ? e.message : e}`);
    }
    // 로컬 실행기(D1a): baseline 미생성(위 가드) — 사용자 폴더에 git 명령을 대지 않는다.
    if (runtime.localWorkdir === null) return null;
    try {
        const r = await runtime.execRaw(
            // 내부 파일은 추적하지 않게 제외 목록에 적은 뒤 add 한다(매번 덮어써 멱등 — 재개·옛 작업 공간에도 적용된다).
            `[ -d .git ] && ${writeInternalExcludeCmd()} && ${GIT} add -A && ${GIT} diff --cached --no-color`,
        );
        if (r.exitCode !== 0) return null;
        const diff = r.stdout.trim();
        if (!diff) return null;
        return r.truncated ? `${diff}\n...[diff 가 길어 잘렸습니다]` : diff;
    } catch (e) {
        logger.warn(`[AgentTask] diff 캡처 실패: ${e instanceof Error ? e.message : e}`);
        return null;
    }
}

/**
 * 완료 직전 diff 캡처+영속+WS 발행 일괄 처리 — AgentTaskService 의 3개 completed 경로 공용.
 * 샌드박스 없음/기능 OFF/빈 diff 는 no-op 으로 stepNumber 그대로 반환.
 */
export async function maybePersistCodeDiff(
    runtime: TaskRuntime | null,
    cfg: { codeDiffEnabled: boolean },
    taskId: string,
    stepNumber: number,
    emit: (stepType: string, toolName?: string, content?: string | null) => void,
): Promise<number> {
    if (!runtime || !cfg.codeDiffEnabled) return stepNumber;
    const diff = await captureWorkspaceDiff(runtime);
    if (!diff) return stepNumber;
    const next = await persistDiffStep(taskId, diff, stepNumber);
    emit('diff', 'git_diff', diff);
    return next;
}

/**
 * 실패/취소 종료 직전(workspace 삭제 전) diff 캡처 — 완료 경로는 maybePersistCodeDiff 로 이미
 * 캡처되지만, goal_incomplete·에러·취소로 끝난 코드 작업은 workspace 가 삭제돼 변경분을 볼 수 없었다.
 * diff 스텝은 DB 에 남으므로 workspace 삭제와 무관하게 실패한 작업의 변경분도 검토 가능해진다.
 * AgentTaskService finally 에서 !keepWorkspace 일 때 호출(fail-open, WS emit 불요 — 종료 후 재조회).
 *
 * 스텝 번호는 실행이 센 값을 받지 않고 저장된 스텝에서 읽는다. 턴 실행기·마무리는 번호를 안에서 올리며 저장하고 끝에 돌려주는데,
 * 도중에 예외(취소·시간 초과·오류)로 끝나면 그 값이 돌아오지 않는다 — 옛 번호로 저장하면 (task_id, step_number) 가 겹쳐 diff 를 잃는다.
 * 마무리가 이미 같은 diff 를 남긴 실행(턴 상한·검증 실패)은 다시 남기지 않는다.
 */
export async function captureDiffOnCleanup(runtime: TaskRuntime, taskId: string): Promise<void> {
    if (!getTaskSandboxConfig().codeDiffEnabled) return;
    const diff = await captureWorkspaceDiff(runtime);
    if (!diff) return;
    try {
        const db = getUnifiedDatabase();
        if ((await db.getLatestAgentTaskStep(taskId, 'diff'))?.content === diff) return;
        const latest = await db.getLatestAgentTaskStep(taskId);
        await persistDiffStep(taskId, diff, latest ? latest.step_number + 1 : 0);
    } catch (e) {
        logger.warn(`[AgentTask] diff 스텝 번호 조회 실패: ${taskId} — ${e}`);
    }
}

/**
 * diff 를 step_type='diff' 스텝으로 영속화 — 프론트 상세가 +/− 색상으로 렌더.
 * 저장 실패는 작업을 실패시키지 않는다 (persistArtifactSteps 와 동일 계약).
 */
export async function persistDiffStep(taskId: string, diff: string, stepNumber: number): Promise<number> {
    try {
        await getUnifiedDatabase().addAgentTaskStep({
            taskId,
            stepNumber: stepNumber++,
            stepType: 'diff',
            toolName: 'git_diff',
            content: diff,
        });
    } catch (e) {
        logger.warn(`[AgentTask] diff 스텝 저장 실패: ${taskId} — ${e}`);
    }
    return stepNumber;
}
