/**
 * 에이전트 작업 실행 종료 정리 — AgentTaskService.execute 의 finally 에서 분리(파일 크기 가드).
 *
 * - 승인: 자동승인 해제 + 저장소의 남은 pending 만료. 주차(F16.7)는 질문 승인을 **남긴다**(답이 오면 재개 근거).
 * - steering: 미소비 지시 정리(다음 동명 실행으로 새지 않게).
 * - 실행 환경 없음 표식(sandbox-unavailable): 지운다(다음 실행의 결과에 각주가 따라붙지 않게).
 * - 샌드박스: 완료·실패·주차는 workspace 보존(다운로드·재개, 기존 TTL 적용). 실패·취소는 코드 diff 를 캡처한다.
 * - 서버 종료로 끊긴 실행(interrupted)은 주차와 같이 남긴다: 저장소의 승인 기록을 만료시키지 않고 workspace 를 지우지 않는다
 *   (비정상 종료 때 남는 것과 같다 — 부팅 복구가 체크포인트에서 이어받는다). 컨테이너만 내린다.
 * - 공유 브라우저: 완료·실패·취소·이어가기면 내리고, 주차·서버 종료면 남긴다.
 * - worktree 격리(200): 종료 상태면 정리 결과(kept·removed)를 작업 행에 쓰고 알린다(agent-task/isolation-state). 주차·중단은 쓰지 않는다.
 *
 * @module services/agent-task/run-cleanup
 */
import { getApprovalRegistry } from '../task-sandbox/approval-gate';
import { stopTaskBrowser } from '../task-sandbox/browser-lifecycle';
import { getSteeringRegistry } from './steering';
import { captureDiffOnCleanup } from './code-diff';
import { clearSandboxUnavailable } from './sandbox-unavailable';
import { recordIsolationOutcome } from './isolation-state';
import { createLogger } from '../../utils/logger';
import type { TaskRuntime } from '../task-sandbox/runtime';

const logger = createLogger('AgentTaskRunCleanup');

export async function cleanupTaskRun(opts: {
    taskId: string;
    /** 작업 소유자 — 격리 정리 결과 이벤트(200)의 대상 */
    userId: string;
    taskRuntime: TaskRuntime | null;
    /** 종료 시점의 상태(curStatus) */
    status: string;
    /** 질문 응답 대기로 주차됐는가 */
    parked: boolean;
    stepNumber: number;
    /** 종료 시점의 진행률·턴 — 격리 정리 결과 이벤트(200)가 상태를 그대로 싣는다 */
    progress: number;
    currentTurn: number;
    /** 서버 종료로 끊겼는가(agent-task/shutdown-drain) — 부팅 복구가 체크포인트에서 이어받는다 */
    interrupted?: boolean;
    /** 이어가기(188)로 끝남 — 후속 작업이 작업 공간을 복원해 가므로 보존 */
    keepWorkspace?: boolean;
}): Promise<void> {
    const { taskId, taskRuntime, stepNumber } = opts;
    const parked = opts.parked || !!opts.interrupted || !!opts.keepWorkspace;
    if (parked) getApprovalRegistry().clearAutoApprove(taskId);
    else await getApprovalRegistry().closeTask(taskId);
    getSteeringRegistry().clear(taskId);
    clearSandboxUnavailable(taskId);
    // 끝난 실행만 브라우저를 내린다 — 주차·서버 종료는 사용자가 조작 중이거나 재개해 이어 쓸 때다
    const stopBrowser = !opts.parked && !opts.interrupted;
    if (!taskRuntime) {
        // 실행 환경을 만들지 못하고 끝났다 — 앞 실행(주차·재시작 전)이 남긴 브라우저가 있을 수 있다
        if (stopBrowser) await stopTaskBrowser(taskId, { saveState: true });
        return;
    }
    const keepWorkspace = opts.status === 'completed' || opts.status === 'failed' || parked;
    if (opts.status !== 'completed' && !parked) await captureDiffOnCleanup(taskRuntime, taskId, stepNumber).catch(() => { /* fail-open */ });
    await taskRuntime.cleanup(!keepWorkspace, { handover: !!opts.keepWorkspace, stopBrowser }).catch((e) => logger.warn(`[AgentTask] 샌드박스 정리 실패: ${taskId} — ${e}`));
    await recordIsolationOutcome({
        taskId, userId: opts.userId, status: opts.status, progress: opts.progress, currentTurn: opts.currentTurn,
        parked: opts.parked || !!opts.interrupted, isolation: taskRuntime.isolation,
    });
}
