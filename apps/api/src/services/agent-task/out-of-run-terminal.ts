/**
 * 실행 밖 종료 — 실행 루프(AgentTaskService.execute 의 update)를 거치지 않고 작업을 종료 상태로 쓰는 자리의 공용 지점.
 *
 * 실행 안 종료는 update() 가 종료 상태를 쓰면서 실행 입력의 onTerminal(예약 결과 반영, schedule-outcome)을 부르고 그 판단으로 종료 알림을
 * 보낸다. 실행 밖 종료는 종료 알림 표식(174)만 남기고 주기 점검(terminal-notify)이 일반 알림을 보냈다 — 예약 작업이면 연속 실패로 세지지
 * 않고, 같은 실패 알림 억제·연속 실패면 예약 끄기도 돌지 않았다(처음 실행·다시 도는 실행 공통).
 * 여기서 그 자리들을 실행 안 종료와 같은 후처리로 잇는다: 행의 예약 id 로 다시 도는 실행과 같은 함수(resolveScheduleRunInputs)가 만든
 * onTerminal 을 실행 안과 같은 모양의 값(상태·오류·결과·누적 토큰)으로 부르고, 그 판단을 실행 안과 같은 notifyTaskTerminal 에 넘긴다 —
 * 알림을 보내고(또는 같은 실패라 생략하고) 표식을 지우므로 주기 점검의 일반 알림과 겹치지 않는다(점검은 쓴 지 GRACE_MS 가 지난 표식만 가져간다).
 *
 * 거치는 자리(구문 트리 시험 out-of-run-terminal-wiring 이 목록을 고정한다):
 * - 주차 만료 — 질문·승인(hitl_park_expired)·기기 대기·브라우저 인계(hitl-park), 모델 대기(model-wait). 모두 failParkedTask.
 * - 부팅 복구·지난 소유권 점검이 포기한 중단 — 체크포인트 없는 중단(interrupted)·로컬 실행 보류(interrupted_local_device)·복구 상한(recovery_limit).
 * - 소유권을 잡지 못해 시작하지 못한 claim 닫기(task-lease, lease_held_elsewhere).
 * 중단 분류(interrupted)는 결과 반영의 규칙대로 예약의 실패로 세지 않는다(SCHEDULE_UNCOUNTED_FAILURE_CLASSES) — 같은 함수가 판단한다.
 *
 * 거치지 않는 실행 밖 종료:
 * - 사용자 취소(routes/agent-task-cancel)·삭제 — 사람이 일부러 끊었다. 결과 반영으로도 '무시'이고, 종전에도 알림이 없다.
 * - 서버 종료 중단·부팅 좀비 마킹('server restarted') — 다음 부팅의 복구가 이어 실행하면 그 실행의 종료가 반영한다(지금 반영하면 한 회차가 두 번).
 * - 이어가기 후속 준비 실패(continuation abandon) — 후속은 돌지 않았고 앞 세그먼트가 종전대로 마무리해 그 종료가 반영한다.
 *
 * @module services/agent-task/out-of-run-terminal
 */
import { getUnifiedDatabase } from '../../data/models/unified-database';
import { createLogger } from '../../utils/logger';
import { resolveScheduleRunInputs } from './schedule-run-inputs';
import { isTerminalStatus, notifyTaskTerminal } from './terminal-notify';

const logger = createLogger('AgentTaskOutOfRunTerminal');

/**
 * 실행 밖에서 작업을 종료 상태로 쓴다 — write 는 조건부 전이이고 실제로 종료를 썼으면 true. 쓴 경우에만 종료 후처리를 한 번 한다
 * (0행이면 그 사이 재개·다른 경로가 행을 가져간 것이라 그쪽이 맡는다). write 의 예외는 종전대로 호출부로, 후처리는 던지지 않는다.
 */
export async function endTaskOutOfRun(taskId: string, write: () => Promise<boolean>): Promise<boolean> {
    const ended = await write();
    if (ended) await settleOutOfRunTerminal(taskId);
    return ended;
}

/**
 * 실행 밖 종료의 후처리 — 예약 작업이면 결과 반영 + 그 판단대로 종료 알림. 예약이 아닌 작업(예약 id 없음)·예약이 지워진 작업·결과 반영을
 * 끈 설정이면 아무것도 하지 않는다(표식이 남아 주기 점검이 종전대로 알린다). 읽은 행이 이미 종료 상태가 아니면(곧바로 다시 실행됨) 그 실행이 맡는다.
 * 던지지 않는다 — 반영이 실패해도 본 처리(만료·복구)는 그대로고, 표식이 남아 주기 점검이 알린다.
 */
async function settleOutOfRunTerminal(taskId: string): Promise<void> {
    try {
        const task = await getUnifiedDatabase().getAgentTask(taskId);
        if (!task?.schedule_id || !isTerminalStatus(task.status)) return;
        const onTerminal = (await resolveScheduleRunInputs(task))?.input.onTerminal;
        if (!onTerminal) return;
        // 실행 안 종료(update 의 u)와 같은 모양 — 누적 토큰은 행의 값(실행이 매 갱신에 남긴다). 모델 미도달 재실행은 오류 문구로도 거르므로
        // 실행 밖 종료 코드(…_expired·interrupted·recovery_limit 등)는 재실행되지 않는다(schedule-outcome 의 SCHEDULE_UNREACHABLE_ERROR_RE).
        const push = onTerminal({ status: task.status, error: task.error ?? null, result: task.result ?? null, totalTokens: Number(task.total_tokens ?? 0) });
        notifyTaskTerminal({
            userId: String(task.user_id), taskId, goal: task.goal, status: task.status, progress: task.progress ?? 0, currentTurn: task.current_turn ?? 0,
        }, undefined, { push });
        await push.catch(() => true); // 결과 반영이 끝난 뒤 돌려준다 — 호출부의 다음 처리와 겹치지 않게(반영은 던지지 않는다)
    } catch (e) {
        logger.warn(`[${taskId}] 실행 밖 종료의 예약 결과 반영 실패 — 주기 점검이 종전대로 알린다: ${e instanceof Error ? e.message : e}`);
    }
}
