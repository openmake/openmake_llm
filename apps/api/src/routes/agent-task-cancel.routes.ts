/**
 * 작업 취소 라우트 — agent-task.routes.ts 가 600줄 상한이라 핸들러를 그대로 옮겼다(188). router.use 로 마운트.
 *   POST /api/agent-tasks/:taskId/cancel
 * 체인(188) 세그먼트면 취소 신호 전에 루트에 체인 취소 표식을 남겨, 중단 직전의 이어가기도 막는다.
 * 루트·앞 세그먼트(이미 '이어짐'으로 끝난 행)로 요청해도 실제로 돌고 있는 세그먼트를 찾아 그것을 취소한다(설계 §2.4).
 * @module routes/agent-task-cancel
 */
import { Router, Request, Response } from 'express';
import { success, badRequest, conflict } from '../utils/api-response';
import { asyncHandler } from '../utils/error-handler';
import { getUnifiedDatabase } from '../data/models/unified-database';
import { AgentTaskService } from '../services/AgentTaskService';
import { getApprovalRegistry } from '../services/task-sandbox/approval-gate';
import { stopTaskBrowser } from '../services/task-sandbox/browser-lifecycle';
import { getAgentTaskQueue } from '../services/agent-task/task-queue';
import { AgentTaskTransitionError } from '../services/agent-task/task-state';
import type { AgentTaskStatus } from '../data/models/unified-database.types';
import { loadOwnedTask } from './agent-task.helpers';
import { cancelChainIfAny, cancelTargetOf } from './agent-task-chain';

export const cancelRouter = Router();

/**
 * POST /api/agent-tasks/:taskId/cancel
 * 실행 중 작업 취소
 */
cancelRouter.post('/:taskId/cancel', asyncHandler(async (req: Request, res: Response) => {
    const requested = await loadOwnedTask(req, res, req.params.taskId);
    if (!requested) return;
    await cancelChainIfAny(requested);
    const task = await cancelTargetOf(requested); // 체인이면 끝나지 않은 세그먼트 — 아래 취소 경로는 이 행에 적용

    const signaled = AgentTaskService.cancel(task.id);
    if (signaled) {
        // AbortController 신호됨 — execute 루프가 cancelled 로 상태 갱신
        return res.json(success({ message: '작업 취소를 요청했습니다.', taskId: task.id }));
    }

    // 실행 전 대기열(queued)에 있으면 큐에서 제거 후 상태 정리(아직 execute 미시작이라 AbortController 없음).
    const dequeued = getAgentTaskQueue().cancelPending(task.id);

    // 레지스트리에 없음: DB 상 running/queued/pending·paused(질문 응답 대기 주차 F16.7 — 남은 질문 승인도 만료) 이면 상태 정리
    if (dequeued || ['running', 'pending', 'queued', 'paused'].includes(task.status)) {
        // 질문 대기 주차(paused)의 남은 pending 과, 자리가 없어 주차로 넘긴 뒤 재개 대기열(queued)에 든 작업의 미소비 승인을 먼저 닫는다 —
        // 재실행 가능한 상태(cancelled)는 무효화가 끝난 뒤 공개한다(저장이 늦는 사이 병렬 /resume 이 옛 승인을 이어받지 않게)
        await getApprovalRegistry().closeTask(task.id);
        // 조건부 쓰기 — 정리를 기다리는 사이 승인 라우트·자리 반납 재시도·스윕이 주차 행을 claim 해 실행했으면 덮어쓰지 않고(화면만 취소로 보이는 실행 방지) 그 실행에 취소 신호를 보낸다
        // 대기열에서 꺼냈으면(dequeued) 읽은 뒤 주차 재개가 claim(pending)·dispatch(queued)한 행일 수 있다 — 그 항목은 이미 꺼냈으므로
        // pending·queued 에서도 취소한다(거부되면 실행·대기 항목 없는 고아 queued 행이 남는다)
        const onlyFrom: AgentTaskStatus[] = dequeued ? [...new Set<AgentTaskStatus>([task.status, 'pending', 'queued'])] : [task.status];
        try {
            await getUnifiedDatabase().updateAgentTask(task.id, { status: 'cancelled', onlyFrom });
        } catch (e) {
            if (!(e instanceof AgentTaskTransitionError)) throw e;
            if (AgentTaskService.cancel(task.id)) return res.json(success({ message: '작업 취소를 요청했습니다.', taskId: task.id }));
            return res.status(409).json(conflict('작업 상태가 바뀌었습니다. 다시 취소해 주세요.'));
        }
        // 실행 루프가 없어 정리할 곳이 없다. 응답을 붙잡지 않는다 — 못 내리면 주기 정리가 다시 내린다
        void stopTaskBrowser(task.id, { saveState: true });
        return res.json(success({ message: '작업이 취소되었습니다.', taskId: task.id }));
    }
    return res.status(400).json(badRequest('실행 중이거나 대기 중인 작업이 아닙니다.'));
}));
