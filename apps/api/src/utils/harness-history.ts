import { createHash } from 'node:crypto';
import { createLogger } from './logger';

const log = createLogger('HarnessHistory');
type Stage = 'chat_start' | 'chat_done' | 'chat_error' | 'chat_cancelled' | 'chat_duplicate'
    | 'task_created' | 'task_delegated' | 'task_duplicate' | 'task_transition' | 'task_expired'
    | 'model_fallback' | 'model_retry' | 'tool_route';
/** 외부 도구 판정·전환 기록(하네스 P1) — 모델 ID·사유 코드·횟수·결과만. 본문·도구 인자·비밀·사용자 ID 원문은 싣지 않는다 */
export type ToolRouteHistory = {
    path: 'chat' | 'agent'; via?: 'gateway' | 'direct'; requested: string; served?: string; reason: string;
    requirement?: string; /** requirement 의 구조화 근거(Agent: pending_plan·first_action 등) — 요청 원문은 남기지 않는다 */ basis?: string;
    /** observe 기록만 — enforce 였다면의 라우터 판정(llm/external-tool-policy ToolRoute: normal·text-only·local·blocked). 실제로 일어난 일은 outcome */
    decision?: string;
    switches: number; outcome: string; latencyMs?: number;
};
type Link = { requestId?: string | null; taskId?: string; status?: string; route?: ToolRouteHistory };

/** 요청 키를 직접 저장하지 않는다. 연결 이벤트의 taskId로 재기동 이후 DB 전이 이력까지 조회한다. */
export function historyRecord(stage: Stage, link: Link) {
    return {
        event: 'harness_history', stage,
        ...(link.requestId ? { requestRef: createHash('sha256').update(link.requestId).digest('hex').slice(0, 32) } : {}),
        ...(link.taskId ? { taskId: link.taskId } : {}),
        ...(link.status ? { status: link.status } : {}),
        ...(link.route ? { route: link.route } : {}),
    };
}

export function historyEvent(stage: Stage, link: Link): void {
    if (!link.requestId && !link.taskId) return;
    try { log.info(JSON.stringify(historyRecord(stage, link))); } catch { /* 로깅 실패가 실행 결과에 영향을 주지 않는다. */ }
}
