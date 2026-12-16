/**
 * 에이전트 작업 생성 라우트의 장기 실행 체인(188) 연결 — agent-task.routes.ts 줄 수 상한 때문에 분리.
 * 기능 게이트·역할·절대 상한은 longRunningCreateGate(PURE)가 판정하고, 거절은 ValidationError(400)로 던진다.
 * 통과하면 루트 작업은 자기 id 를 chainRootTaskId 로 갖는다.
 *
 * - GET /api/agent-tasks/long-running/options — 작성창의 "장시간 실행" 토글이 읽는다(켜져 있는지·`{}` 의 기본 예산).
 *   경로를 두 마디로 둔 것은 GET /:taskId 가 한 마디 경로를 작업 id 로 받기 때문이다.
 *
 * @module routes/agent-task-long-running
 */
import { Router, type Request, type Response } from 'express';
import { AGENT_TASK_LONG_RUNNING } from '../config/agent-task-long-running';
import { longRunningCreateGate, longRunningOptions, type LongRunningRequest } from '../services/agent-task/long-running-budget';
import type { LongRunningBudget } from '../services/agent-task/types';
import { success } from '../utils/api-response';
import { ValidationError } from '../utils/error-handler';

export function longRunningCreateFields(
    input: LongRunningRequest | undefined, role: unknown, taskId: string,
): { chainRootTaskId?: string; longRunning?: LongRunningBudget } {
    const lr = longRunningCreateGate(input, String(role ?? 'user'), Date.now(), AGENT_TASK_LONG_RUNNING.ENABLED);
    if (!lr.ok) throw new ValidationError(lr.reason);
    return lr.fields.longRunning ? { chainRootTaskId: taskId, longRunning: lr.fields.longRunning } : {};
}

/** 인증은 마운트하는 agent-task.routes.ts 의 router.use(requireAuthOrApiKeyScope) 가 맡는다. */
export const longRunningRouter = Router();

longRunningRouter.get('/long-running/options', (_req: Request, res: Response) => {
    res.json(success(longRunningOptions(AGENT_TASK_LONG_RUNNING.ENABLED)));
});
