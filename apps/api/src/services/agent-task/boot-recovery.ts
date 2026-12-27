/**
 * Agent Task 부팅 자동 복구 (Phase 1 / 1-A) — durability.
 *
 * 프로세스 재시작 시 AgentTaskService 의 in-process 루프가 소멸한다. 부팅의 정리(data/models/interrupted-work)가
 * running/paused 를 failed('server restarted') 로 마킹해 좀비는 막지만(수동 resume 가능),
 * 사용자가 개입하기 전까지 작업은 멈춘 채다. 이 모듈은 부팅 직후 1회 호출되어 그 중
 * checkpoint 가 유효한 task 를 **자동 resume** 한다:
 *   - 복구 대상: ①잔존 running/paused(마킹 실패 대비) ②restart 마킹 + 최근 window 내
 *     (과거 재시작이 남긴 오래된 failed 는 수동 resume 대상으로 남긴다).
 *   - checkpoint 유효 → 원자적 claim(pending 전이 + error/completed_at 정리) 후 자동 resume(detached).
 *   - checkpoint 없음 + 아무것도 실행하지 않음(도구 결과·실행 중 표식·실행 영수증 없음) → 처음부터 다시 실행(하네스 R1).
 *   - checkpoint 없음 + 실행 흔적 있음 → 잔존 running/paused 만 failed(interrupted) 로 정리,
 *     restart 마킹은 이미 failed 이므로 그대로 둔다(수동 재실행 — 부작용이 겹칠 수 있다).
 *   - 되살리려는 작업의 주인 계정이 닫혔음 → 되살리지 않고 cancelled 로 적는다.
 *
 * ⚠️ 호출 순서: reapOrphanTaskSandboxes()(고아 컨테이너 무조건 제거) **이후**에 호출할 것 —
 *    먼저 실행하면 resume 이 만든 fresh 컨테이너를 reap 이 곧바로 죽인다.
 *
 * @module services/agent-task/boot-recovery
 */
import { getUnifiedDatabase, getPool } from '../../data/models/unified-database';
import { AgentTaskRepository } from '../../data/repositories/agent-task-repository';
import { AgentTaskRunRepository } from '../../data/repositories/agent-task-run-repository';
import { AgentTaskParkRepository } from '../../data/repositories/agent-task-park-repository';
import { AgentTaskLeaseRepository } from '../../data/repositories/agent-task-lease-repository';
import { AccountInactiveError } from '../../data/active-account-lock';
import { withTransaction } from '../../data/retry-wrapper';
import { cancelInterruptedTaskOfClosedAccount } from '../../data/user-delegated-access';
import { LOCAL_BRIDGE } from '../../config/local-bridge';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';
import { AgentTaskService, type AgentTaskInputFile } from '../AgentTaskService';
import { dispatchAgentTask, getAgentTaskQueue } from './task-queue';
import { withOrgApprovalFloor } from './org-approval-floor';
import { storedApprovalPolicy } from './approval-policy-restore';
import { storedThinkingLevel } from './thinking-level-restore';
import { nextAgentTaskStepNumber } from './step-number';
import { unattendedOriginOf } from '../../config/role-model-fallback';
import { resolveScheduleRunInputs } from './schedule-run-inputs';
import { endTaskOutOfRun } from './out-of-run-terminal';
import type { ChatMessage } from '../../llm/types';
import type { AgentTaskUserRole } from './types';
import { leaseOwner } from './task-lease';
import { isAgentTaskShutdown } from './shutdown-drain';
import { markLoopRun } from './background-liveness';
import { sendAgentTaskAlert, ALERT_TEXT } from '../../monitoring/agent-task-alerts';
import type { AgentTask } from '../../data/models/unified-database.types';
import { redispatchUnleasedSuccessor } from './continuation';

const logger = createLogger('AgentTaskBootRecovery');

/**
 * 되살리는 claim 이 주인 계정이 닫혔다고 거절한 작업을 취소로 적는다. 다른 오류는 그대로 던진다.
 * 확인과 claim 은 한 트랜잭션이라(data/active-account-lock) 여기 온 작업은 되살아나지 않았다.
 */
async function cancelIfAccountClosed(taskId: string, error: unknown): Promise<'skipped'> {
    if (!(error instanceof AccountInactiveError)) throw error;
    if (await withTransaction(getPool(), (tx) => cancelInterruptedTaskOfClosedAccount(tx, taskId))) {
        logger.info(`[BootRecovery] 닫힌 계정의 작업 → 되살리지 않고 취소: ${taskId}`);
    }
    return 'skipped';
}

/**
 * 중단된 작업 하나를 복구한다 — 체크포인트가 있으면 원자적 claim 후 재개, 없으면 실행 중이던 것만 failed(interrupted).
 * 부팅 복구와 지난 소유권 점검(176)이 같이 쓴다. 예외는 호출부로.
 */
async function recoverTask(
    task: AgentTask,
    db: ReturnType<typeof getUnifiedDatabase>,
    taskRepo: AgentTaskRepository,
    lease: { owner: string; leaseMs: number } | undefined,
): Promise<'resumed' | 'failed' | 'skipped' | 'parked'> {
    const cp = task.checkpoint as { conversation?: unknown[]; completedTurn?: number } | null | undefined;
    const hasCheckpoint = !!cp && Array.isArray(cp.conversation) && cp.conversation.length > 0;
    // 'queued' 는 인메모리 대기열에 있다가 재시작으로 증발한 것 — 시작한 적이 없으니
    // checkpoint 도 없다. 처음부터 다시 디스패치한다(로컬 실행은 아래 규칙대로 보류).
    // 체크포인트 없는 pending(소유권 있는 claim 고아)도 같다 — 대기·처음부터 재개를 claim 한 뒤 running 전에 죽은 것이다(2026-10-22 R2).
    const wasQueued = task.status === 'queued' || (task.status === 'pending' && !hasCheckpoint);
    // (하네스 R1) 체크포인트 없이 끊겼어도 아무것도 실행하지 않았으면(샌드박스 준비·첫 모델 호출 중) 처음부터 다시 실행한다 — 종전에는
    // 재시작 마킹(failed)으로 남아 사용자가 직접 다시 실행해야 했다(운영 16:07 접수 → 16:07 배포 중단). 무엇이든 실행했으면 종전 그대로.
    const freshRestart = !hasCheckpoint && !wasQueued && await safeToRestartFresh(task);
    if (!hasCheckpoint && !wasQueued && !freshRestart) {
        // 재개 지점이 없음. restart 마킹(failed)은 이미 정리된 상태이므로 건드리지 않고,
        // 잔존 running/paused 만 실패(interrupted)로 정리(완료 오표시·영구 polling 방지).
        // 복구가 포기한 중단은 실행 밖 종료 — 예약 작업이면 실행 안 종료와 같은 결과 반영·알림(out-of-run-terminal; 중단 분류라 실패로 세지 않는다)
        if (task.status === 'running' || task.status === 'paused') {
            await endTaskOutOfRun(task.id, async () => { await db.updateAgentTask(task.id, { status: 'failed', error: 'interrupted', checkpoint: null, terminalNotifyPending: true }); return true; });
            logger.info(`[BootRecovery] checkpoint 없음 → failed(interrupted): ${task.id}`);
        }
        return task.status === 'running' || task.status === 'paused' || wasQueued ? 'failed' : 'skipped';
    }

    // 로컬 실행 작업 — 부팅 시점엔 브리지 디바이스가 아직 연결되지 않아(CLI/데스크톱은 서버 기동 후 재접속) 바로 재개하면
    // RemoteExecutor.create 가 미연결로 실패한다. 기기 대기를 쓰면 아래에서 주차하고(기기가 붙으면 이어진다), 쓰지 않으면
    // 종전대로 failed(interrupted)로 정리해 사용자가 디바이스 재연결 후 /resume 으로 수동 재개하게 한다.
    const parkLocal = task.executor === 'local' && LOCAL_BRIDGE.ENABLED && LOCAL_BRIDGE.DEVICE_WAIT_ENABLED;
    if (task.executor === 'local' && !parkLocal) {
        if (task.status === 'running' || task.status === 'paused' || task.status === 'pending' || wasQueued) {
            await endTaskOutOfRun(task.id, async () => { await db.updateAgentTask(task.id, { status: 'failed', error: 'interrupted_local_device', terminalNotifyPending: true }); return true; });
            logger.info(`[BootRecovery] 로컬 실행 작업 자동재개 보류 → failed(디바이스 재연결 후 수동 resume): ${task.id}`);
        }
        return task.status === 'running' || task.status === 'paused' || task.status === 'pending' || wasQueued ? 'failed' : 'skipped';
    }

    // 이 프로세스의 큐에 이미 있으면(조회 뒤 /execute·/resume 가 먼저 제출) 건드리지 않는다 — claim 하면 디스패치는
    // 'duplicate' 로 버려지고 실행 중인 작업의 행만 pending 으로 덮인다(pending→completed 는 표 밖이라 종료 기록이 거부된다).
    if (getAgentTaskQueue().has(task.id)) return 'skipped';

    // 진행 없이 되풀이되는 복구 끊기 — 작업 하나가 프로세스를 죽이면(메모리 한도 재시작 등) 재시작 → 자동 재개 → 다시 죽음이 끝없이 돈다.
    // 새 턴 체크포인트 없이 상한만큼 복구된 작업은 더 재개하지 않고 닫는다(체크포인트는 남아 사용자가 이어 할 수 있다).
    // 실행한 적 없는 대기(queued) 재제출은 해당 없다 — 체크포인트 없는 pending 고아는 센다(claim → running 전 죽음이 끝없이 돌지 않게, R2).
    // 횟수 조회 실패는 복구를 막지 않는다.
    if (task.status !== 'queued' && await recoveryLimitReached(task.id)) {
        if (!(await endTaskOutOfRun(task.id, () => new AgentTaskRunRepository(getPool()).failRecoveryLimit(task.id, task.status, lease?.owner)))) return 'skipped';
        logger.warn(`[BootRecovery] 진행 없는 복구가 ${AGENT_TASK_LIMITS.RECOVERY_MAX_ATTEMPTS}회 되풀이됨 → 자동 재개 중단(recovery_limit): ${task.id}`);
        const limitAlert = { taskId: task.id, attempts: AGENT_TASK_LIMITS.RECOVERY_MAX_ATTEMPTS };
        void sendAgentTaskAlert('agent_task_recovery_limit', ALERT_TEXT.agent_task_recovery_limit.title, ALERT_TEXT.agent_task_recovery_limit.message(limitAlert), limitAlert);
        return 'failed';
    }

    // 로컬 실행 작업은 기기 대기로 주차한다 — 종전엔 재시작(배포)마다 실패로 남아 사용자가 직접 이어 해야 했다.
    // 기기가 등록되면 device-wait 가, 놓친 것은 주차 스윕이 재개하고, 대기 상한을 넘기면 실패로 끝난다. 이미 붙어 있으면 바로 재개를 시도한다.
    if (parkLocal) {
        if (!(await new AgentTaskParkRepository(getPool()).parkForDeviceRecovery(task.id, task.status, lease?.owner))) return 'skipped';
        logger.info(`[BootRecovery] 로컬 실행 작업 → 기기 대기로 주차(기기가 연결되면 이어서 실행): ${task.id}`);
        try {
            // hitl-park 는 이 모듈을 끌어온다(resolveUserRole) — 정적으로 묶지 않는다
            const { resumeParkedTask } = await import('./hitl-park');
            if (await resumeParkedTask(task.id)) return 'resumed';
        } catch (e) {
            logger.warn(`[BootRecovery] 주차 직후 재개 시도 실패(스윕이 다시 시도): ${task.id} — ${e instanceof Error ? e.message : e}`);
        }
        return 'parked';
    }

    // 원자적 소유권 획득 — 실패(rowCount=0)면 다른 프로세스가 이미 복구 중이므로 건너뜀. 읽을 때의 상태를 넘긴다: 위 확인은 이미
    // 디스패치된 것만 잡으므로, 목록을 읽은 뒤 /execute·/resume 가 claim 만 하고 아직 디스패치 전인 행(queued)도 여기서 걸러야 한다.
    // 소유권도 같은 문장에서 쓴다 — claim 과 running 사이에서 죽어도 pending 고아로 남지 않고 소유권 점검·부팅 복구가 다시 잡는다(2026-10-22 R2).
    const claimed = await taskRepo.claimAgentTaskForRecovery(task.id, task.status, lease);
    if (!claimed) return 'skipped';

    const role = await resolveUserRole(db, task.user_id);
    const fromStep = await nextAgentTaskStepNumber(task.id);
    // 저장된 정책에 조직 하한(129)을 건다 — 처음부터 다시 시작하는 첫 체크포인트 전 중단·대기열 증발분도 저장값을 쓴다(대기열 작업은
    // 디스패치가 대기열에 넣을 때 요청 정책을 남겼다). 저장값이 없을 때만 실행기 기본값. 종전엔 처음부터면 저장값을 무시했다.
    const approvalPolicy = await withOrgApprovalFloor(String(task.user_id), storedApprovalPolicy(task.approval_policy), task.executor);
    // 추론 수준도 저장값으로 — 처음부터 다시 실행하면 실행이 저장값을 보지 않으므로(재개가 아니다) 입력으로 넘긴다. 종전엔 'off' 로 돌았다.
    const thinkingLevel = storedThinkingLevel(task.thinking_level);
    // 예약 작업이면 처음 실행과 같은 예약 전용 입력(목표 안내·예약 총 예산·종료 결과 반영·완료 게시) — 아니면 null 이라 종전 그대로
    const scheduleRun = await resolveScheduleRunInputs(task);

    // detached 재개 — /resume 라우트와 동일 계약. 큐(3-B) 활성 시 상한 초과분은 'queued' 로 대기.
    const service = new AgentTaskService();
    await dispatchAgentTask({
        taskId: task.id,
        userId: String(task.user_id),
        priority: task.priority, // 증발한 대기열의 순위를 그대로(131)
        // 증발한 대기열의 등록 시각 — 'queued' 로 바뀐 뒤엔 행이 갱신되지 않아 updated_at 이 곧 대기 등록 시각이다(pg 는 Date 로 줄 수 있다)
        ...(wasQueued && Number.isFinite(new Date(task.updated_at).getTime()) ? { enqueuedAt: new Date(task.updated_at).getTime() } : {}),
        persist: { approvalPolicy, thinkingLevel, resume: hasCheckpoint },
        run: async () => { await service.execute({
            taskId: task.id,
            goal: task.goal,
            userId: String(task.user_id),
            userRole: role,
            maxTurns: task.max_turns,
            files: Array.isArray(task.input_files) ? task.input_files as AgentTaskInputFile[] : undefined,
            images: Array.isArray(task.input_images) ? task.input_images as string[] : undefined,
            approvalPolicy,
            thinkingLevel,
            unattendedOrigin: unattendedOriginOf(task.unattended_origin), // 예약 작업이면 무인 표시를 되살린다(메모리 표시는 재시작에 사라진다)
            ...(hasCheckpoint ? {
                resume: {
                    conversation: cp!.conversation as ChatMessage[],
                    fromTurn: (cp!.completedTurn ?? 0) + 1,
                    fromStep,
                    plan: task.plan,
                },
            } : {}),
            ...scheduleRun?.input, // 모델 장애 즉시 실패(failOnModelOutage)는 싣지 않는다 — 다시 도는 실행은 모델 대기 주차(schedule-run-inputs)
        }); await scheduleRun?.afterRun(); },
    });
    logger.info(hasCheckpoint
        ? `[BootRecovery] 자동 재개: ${task.id} (turn ${(cp!.completedTurn ?? 0) + 1})`
        : freshRestart
            ? `[BootRecovery] 첫 체크포인트 전 중단 — 실행한 동작이 없어 처음부터 다시 실행: ${task.id}`
            : `[BootRecovery] 대기열 증발분 재디스패치: ${task.id}`);
    return 'resumed';
}

/**
 * 체크포인트 없이 끊긴 작업을 처음부터 다시 실행해도 되는가(하네스 R1) — 재시작 마킹(failed('server restarted'))·잔존 running/paused 이고,
 * 도구 결과·실행 중 표식·실행 영수증이 없을 때만. 조회가 실패하면 false(다시 실행하지 않는 쪽 — 종전 동작).
 */
async function safeToRestartFresh(task: AgentTask): Promise<boolean> {
    const interrupted = task.status === 'running' || task.status === 'paused'
        || (task.status === 'failed' && task.error === 'server restarted');
    if (!interrupted) return false;
    try {
        return !(await new AgentTaskRunRepository(getPool()).hasExecutionTrace(task.id));
    } catch (e) {
        logger.warn(`[BootRecovery] 실행 흔적 조회 실패 — 처음부터 다시 실행하지 않는다: ${task.id} — ${e instanceof Error ? e.message : e}`);
        return false;
    }
}

/** 이 작업이 진행 없이 상한만큼 복구됐는가 — 꺼져 있거나(0 이하) 조회가 실패하면 false. */
async function recoveryLimitReached(taskId: string): Promise<boolean> {
    const max = AGENT_TASK_LIMITS.RECOVERY_MAX_ATTEMPTS;
    if (!(max > 0)) return false;
    try {
        return (await new AgentTaskRunRepository(getPool()).countRecoveriesWithoutProgress(taskId)) >= max;
    } catch (e) {
        logger.warn(`[BootRecovery] 복구 횟수 조회 실패 — 상한 없이 복구한다: ${taskId} — ${e instanceof Error ? e.message : e}`);
        return false;
    }
}

/**
 * 부팅 시 중단된 task 복구. 실패해도 서버 기동을 막지 않도록 절대 throw 하지 않는다.
 * @returns { resumed, failed, skipped, parked } 처리 건수 — skipped: 복구하지 않은 것(체크포인트 없는 재시작 마킹·이미 큐에 있음·claim 경합·닫힌 계정이라 취소함 등),
 *          parked: 로컬 실행 작업을 기기 대기로 주차한 것
 */
export async function recoverInterruptedAgentTasks(): Promise<{ resumed: number; failed: number; skipped: number; parked: number }> {
    if (!AGENT_TASK_LIMITS.BOOT_RECOVERY_ENABLED) return { resumed: 0, failed: 0, skipped: 0, parked: 0 };
    const db = getUnifiedDatabase();
    const taskRepo = new AgentTaskRepository(getPool());

    let interrupted;
    let lease = AGENT_TASK_LIMITS.LEASE_ENABLED ? { owner: leaseOwner(), leaseMs: AGENT_TASK_LIMITS.LEASE_MS } : undefined;
    try {
        const windowMs = AGENT_TASK_LIMITS.BOOT_RECOVERY_WINDOW_MS;
        // 소유권(176)이 켜져 있으면 다른 서버의 실행 중 작업을 뺀다. 컬럼이 아직 없으면(176 적용 전) 종전 조회로 다시 시도하고, claim 도 소유권 없이 한다.
        interrupted = lease
            ? await taskRepo.getInterruptedAgentTasks(windowMs, lease.owner).catch(() => { lease = undefined; return taskRepo.getInterruptedAgentTasks(windowMs); })
            : await taskRepo.getInterruptedAgentTasks(windowMs);
    } catch (e) {
        logger.warn(`[BootRecovery] 중단 task 조회 실패 — 건너뜀: ${e instanceof Error ? e.message : e}`);
        return { resumed: 0, failed: 0, skipped: 0, parked: 0 };
    }
    let resumed = await recoverUnleasedSuccessors(db);
    let failed = 0;
    let skipped = 0;
    let parked = 0;
    if (interrupted.length === 0) return { resumed, failed, skipped, parked };
    logger.info(`[BootRecovery] 중단된 task ${interrupted.length}건 발견 — 복구 시작`);

    for (const task of interrupted) {
        try {
            const outcome = await recoverTask(task, db, taskRepo, lease).catch((e) => cancelIfAccountClosed(task.id, e));
            if (outcome === 'resumed') resumed++;
            else if (outcome === 'failed') failed++;
            else if (outcome === 'skipped') skipped++;
            else parked++;
        } catch (e) {
            logger.warn(`[BootRecovery] task 복구 실패(건너뜀): ${task.id} — ${e instanceof Error ? e.message : e}`);
        }
    }
    logger.info(`[BootRecovery] 복구 완료 — 재개 ${resumed}건, 실패정리 ${failed}건, 건너뜀 ${skipped}건, 기기대기 ${parked}건`);
    return { resumed, failed, skipped, parked };
}

/**
 * 디스패치되지 못한 소유권 없는 이어가기 후속(#1473) — 이어가기가 후속을 커밋한 뒤(또는 R3 가 claim 한 뒤) 디스패치 전에 이전 프로세스가
 * 죽은 것. 소유권이 꺼져 있으면 R2 가 없고, 부팅이 되살린 부모의 R3 는 갓 갱신된 후속을 "디스패치 중" 으로 보고 마무리하므로 여기서
 * 회수한다. 이 프로세스가 뜬 **고정 시각** 이전에 마지막으로 갱신된 행만 본다 — 이 프로세스가 만든 후속은 스스로 디스패치하고, 다른
 * 복구자(부모 R3·다른 부팅)가 claim 한 행은 updated_at 이 그 뒤라 다시 잡지 않는다(대기·앞선 디스패치로 시간이 흘러도 기준이 그대로다).
 * R3 와 같은 원자 claim 이라 한 곳만 디스패치한다. id keyset 페이지로 끝까지 훑는다 — 복구하지 못한 행이 있어도 커서는 앞으로만 간다.
 * 실패는 건너뛴다(부팅을 막지 않는다).
 */
async function recoverUnleasedSuccessors(db: ReturnType<typeof getUnifiedDatabase>): Promise<number> {
    const startedAt = new Date(Date.now() - process.uptime() * 1000);
    const repo = new AgentTaskLeaseRepository(getPool());
    let resumed = 0;
    let afterId: string | null = null;
    for (;;) {
        let rows: AgentTask[];
        try {
            rows = await repo.listUnleasedPendingSuccessors(startedAt, afterId);
        } catch (e) {
            logger.warn(`[BootRecovery] 소유권 없는 후속 조회 실패 — 건너뜀: ${e instanceof Error ? e.message : e}`);
            return resumed;
        }
        if (rows.length === 0) return resumed;
        afterId = rows[rows.length - 1].id;
        for (const task of rows) {
            const seeded = (task.checkpoint as { conversation?: unknown } | null | undefined)?.conversation;
            if (!Array.isArray(seeded) || getAgentTaskQueue().has(task.id)) continue;
            try {
                const userRole = await resolveUserRole(db, task.user_id);
                if (await redispatchUnleasedSuccessor(task, seeded as ChatMessage[], userRole, { updatedBefore: startedAt })
                    .catch((e) => cancelIfAccountClosed(task.id, e).then(() => false))) {
                    resumed++;
                    logger.info(`[BootRecovery] 디스패치되지 못한 이어가기 후속 재디스패치: ${task.id}`);
                }
            } catch (e) {
                logger.warn(`[BootRecovery] 이어가기 후속 재디스패치 실패(건너뜀): ${task.id} — ${e instanceof Error ? e.message : e}`);
            }
        }
    }
}

/**
 * 지난 소유권 점검(176, 주기) — 실행 중(running·paused, 주차 제외)이거나 claim 중(pending)인데 소유권이 지난 작업은 그 서버가 죽은 것이다.
 * 소유권을 원자적으로 가져온 뒤 부팅 복구와 같은 규칙으로 이어 실행한다. 이 프로세스가 실행 중인 작업은 건너뛴다
 * (연장이 잠깐 밀렸을 뿐 — 다음 연장이 소유권을 되살린다). 절대 throw 하지 않는다.
 */
export async function sweepExpiredTaskLeases(): Promise<{ resumed: number; failed: number }> {
    markLoopRun('lease_sweep'); // readiness 가 보는 생존 기록(R9-b) — 꺼짐·종료 검사보다 앞
    const out = { resumed: 0, failed: 0 };
    if (!AGENT_TASK_LIMITS.LEASE_ENABLED || isAgentTaskShutdown()) return out; // 종료 중엔 가져오지 않는다 — 가져와도 실행을 시작하지 못한다
    const db = getUnifiedDatabase();
    let taskRepo: AgentTaskRepository;
    let leaseRepo: AgentTaskLeaseRepository;
    let expired: AgentTask[];
    try {
        taskRepo = new AgentTaskRepository(getPool());
        leaseRepo = new AgentTaskLeaseRepository(getPool());
        expired = await leaseRepo.listExpiredLeaseTasks();
    } catch (e) {
        logger.warn(`[LeaseSweep] 지난 소유권 조회 실패 — 건너뜀: ${e instanceof Error ? e.message : e}`);
        return out;
    }
    for (const task of expired) {
        try {
            if (AgentTaskService.isRunning(task.id)) continue;
            if (!(await leaseRepo.takeOverExpiredLease(task.id, leaseOwner(), AGENT_TASK_LIMITS.LEASE_MS))) continue;
            logger.info(`[LeaseSweep] 소유권이 지난 작업을 가져옴: ${task.id} (이전 소유자 ${task.lease_owner ?? '-'})`);
            const takeoverAlert = { taskId: task.id, previousOwner: task.lease_owner ?? null };
            void sendAgentTaskAlert('agent_task_lease_takeover', ALERT_TEXT.agent_task_lease_takeover.title, ALERT_TEXT.agent_task_lease_takeover.message(takeoverAlert), takeoverAlert);
            const outcome = await recoverTask(task, db, taskRepo, { owner: leaseOwner(), leaseMs: AGENT_TASK_LIMITS.LEASE_MS })
                .catch((e) => cancelIfAccountClosed(task.id, e));
            if (outcome === 'resumed') out.resumed++;
            else if (outcome === 'failed') out.failed++;
        } catch (e) {
            logger.warn(`[LeaseSweep] 작업 복구 실패(다음 주기에 재시도): ${task.id} — ${e instanceof Error ? e.message : e}`);
        }
    }
    if (out.resumed || out.failed) logger.info(`[LeaseSweep] 재개 ${out.resumed}건, 실패정리 ${out.failed}건`);
    return out;
}

/** task 소유자의 역할을 조회 — 부팅 컨텍스트엔 req.user 가 없어 users 테이블에서 직접 조회. */
export async function resolveUserRole(
    db: ReturnType<typeof getUnifiedDatabase>,
    userId: string | undefined,
): Promise<AgentTaskUserRole> {
    if (!userId) return 'user';
    try {
        const u = await db.getUserById(String(userId));
        const r = u?.role;
        return r === 'admin' || r === 'guest' ? r : 'user';
    } catch {
        return 'user';
    }
}
