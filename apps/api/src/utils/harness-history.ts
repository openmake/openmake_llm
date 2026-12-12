import { createHash } from 'node:crypto';
import { createLogger } from './logger';

const log = createLogger('HarnessHistory');
type Stage = 'chat_start' | 'chat_done' | 'chat_error' | 'chat_cancelled' | 'chat_duplicate'
    | 'task_created' | 'task_delegated' | 'task_duplicate' | 'task_transition' | 'task_expired'
    | 'model_fallback' | 'model_retry';
type Link = { requestId?: string | null; taskId?: string; status?: string };

/** 요청 키를 직접 저장하지 않는다. 연결 이벤트의 taskId로 재기동 이후 DB 전이 이력까지 조회한다. */
export function historyRecord(stage: Stage, link: Link) {
    return {
        event: 'harness_history', stage,
        ...(link.requestId ? { requestRef: createHash('sha256').update(link.requestId).digest('hex').slice(0, 32) } : {}),
        ...(link.taskId ? { taskId: link.taskId } : {}),
        ...(link.status ? { status: link.status } : {}),
    };
}

export function historyEvent(stage: Stage, link: Link): void {
    if (!link.requestId && !link.taskId) return;
    try { log.info(JSON.stringify(historyRecord(stage, link))); } catch { /* 로깅 실패가 실행 결과에 영향을 주지 않는다. */ }
}
