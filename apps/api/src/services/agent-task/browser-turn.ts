/**
 * 공유 브라우저 호출의 턴 쪽 처리 — 호출 id 부여·호출 기록(planned)·미실행 결과 알아보기.
 *
 * 모델이 보낸 id 는 요약·재실행(/execute) 뒤에 다시 쓰일 수 있어 실행 여부의 열쇠로 쓸 수 없다. 응답을 받은 곳에서 늘 새 id 로
 * 바꾸고 같은 자리에서 planned 행을 넣는다 — 이 id 가 체크포인트·저널·데몬에 그대로 쓰인다.
 *
 * @module services/agent-task/browser-turn
 */
import { randomBytes } from 'crypto';
import type { ToolCall } from '../../llm/types';
import { getPool } from '../../data/models/unified-database';
import { AgentTaskBrowserRepository } from '../../data/repositories/agent-task-browser-repository';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskService');

export const BROWSER_CALL_ID_PREFIX = 'br_';
/** 호출 기록을 쓰는 도구 — 브라우저가 아닌 절차 skill_run 은 id 만 바뀌고 종전 경로를 탄다(행은 planned 로 남는다) */
const RECORDED_TOOLS = new Set(['browser', 'skill_run']);

export function isRecordedBrowserCall(tc: Pick<ToolCall, 'id'> & { function: { name: string } }): boolean {
    return RECORDED_TOOLS.has(tc.function.name) && typeof tc.id === 'string' && tc.id.startsWith(BROWSER_CALL_ID_PREFIX);
}

export const newBrowserCallId = (): string => `${BROWSER_CALL_ID_PREFIX}${randomBytes(16).toString('hex')}`;

type PlanPort = Pick<AgentTaskBrowserRepository, 'planCalls'>;

/**
 * 공유 브라우저를 쓰는 작업의 browser·skill_run 호출 id 를 새로 정하고 planned 행을 한 문장으로 넣는다. 제자리 갱신.
 * 행 저장이 실패해도 던지지 않는다 — 실행 때 행이 없으면 record_failed 로 실행하지 않는다.
 */
export async function assignBrowserCallIds(toolCalls: ToolCall[], taskId: string, repo?: PlanPort): Promise<void> {
    const ids: string[] = [];
    for (const tc of toolCalls) {
        if (!RECORDED_TOOLS.has(tc.function.name)) continue;
        tc.id = newBrowserCallId();
        ids.push(tc.id);
    }
    if (ids.length === 0) return;
    try {
        await (repo ?? new AgentTaskBrowserRepository(getPool())).planCalls(taskId, ids);
    } catch (e) {
        logger.warn(`[${taskId}] 브라우저 호출 기록 저장 실패 — 이 응답의 브라우저 호출은 실행하지 않습니다: ${e instanceof Error ? e.message : String(e)}`);
    }
}
