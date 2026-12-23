/**
 * DB 에서 이미 취소로 바꾼 작업들의 실행을 이 프로세스에서 멈춘다 — 자격증명 폐기(services/AuthService)가 커밋한 뒤 부른다.
 * 취소 라우트(routes/agent-task-cancel.routes)와 같은 순서다: 실행 중이면 중단 신호만 보내고(정리는 실행 루프가 한다), 아니면
 * 대기열에서 빼고 남은 승인과 브라우저를 닫는다. 한 작업의 실패가 나머지를 막지 않는다 — 행은 이미 취소라 다시 실행되지 않는다.
 *
 * @module services/agent-task/stop-cancelled-tasks
 */
import { AgentTaskService } from '../AgentTaskService';
import { getApprovalRegistry } from '../task-sandbox/approval-gate';
import { stopTaskBrowser } from '../task-sandbox/browser-lifecycle';
import { getAgentTaskQueue } from './task-queue';
import { createLogger } from '../../utils/logger';

const logger = createLogger('StopCancelledTasks');

export async function stopCancelledTasks(taskIds: readonly string[]): Promise<void> {
    for (const taskId of taskIds) {
        try {
            if (AgentTaskService.cancel(taskId)) continue;
            getAgentTaskQueue().cancelPending(taskId);
            await getApprovalRegistry().closeTask(taskId);
            await stopTaskBrowser(taskId);
        } catch (err) {
            logger.warn(`취소한 작업 정리 실패(task=${taskId}): ${err instanceof Error ? err.message : String(err)}`);
        }
    }
}
