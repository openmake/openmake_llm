/**
 * 추론 수준의 저장·복원(184) — 재개·분기된 작업이 처음의 선택을 잃지 않게 한다. approval-policy-restore(183)와 같은 모양.
 *
 * 재개 경로(hitl-park 의 resumeParkedTask, boot-recovery, /resume)는 요청 본문 없이 DB 행만으로 실행 입력을 다시 만든다.
 * 행에 남기지 않으면 'off' 로 돌아가, 사용자가 '높음'으로 시작한 작업이 주차 뒤 추론 없이 이어진다.
 * 행에 남기는 것은 실행 디스패치(task-queue dispatchAgentTask) 한 곳이다 — 대기열에 넣는 시점이라 재시작으로 대기열이 사라져도
 * 복구가 같은 수준으로 돈다(종전엔 실행 시작 때 남겨, 대기 중 증발한 작업은 요청 수준이 행에 없었다).
 *
 * @module services/agent-task/thinking-level-restore
 */
import { getPool } from '../../data/models/unified-database';
import { AgentTaskParkRepository } from '../../data/repositories/agent-task-park-repository';
import { createLogger } from '../../utils/logger';
import { AGENT_TASK_THINKING_LEVELS, type AgentTaskThinkingLevel } from './types';

const logger = createLogger('AgentTaskService');

type LevelInput = { thinkingLevel?: AgentTaskThinkingLevel; resume?: unknown };

/** PURE: 행에 남은 수준 원값 — 알려진 값만, 그 밖(NULL·옛 값)은 undefined. 복구 진입점이 실행 입력을 다시 만들 때 쓴다. */
export function storedThinkingLevel(stored: unknown): AgentTaskThinkingLevel | undefined {
    return typeof stored === 'string' && (AGENT_TASK_THINKING_LEVELS as readonly string[]).includes(stored) ? stored as AgentTaskThinkingLevel : undefined;
}

/** PURE: 이번 실행에 쓸 수준 — 요청값이 먼저, 재개면 저장값, 그 밖에는 'off'(종전 동작). */
export function effectiveThinkingLevel(input: LevelInput, stored: string | null | undefined): AgentTaskThinkingLevel {
    if (input.thinkingLevel) return input.thinkingLevel;
    return (input.resume ? storedThinkingLevel(stored) : undefined) ?? 'off';
}

/**
 * PURE: 행에 저장할 수준 — undefined 면 쓰지 않는다, null 이면 비운다(지정 없음 = 'off', 화면은 배지를 보이지 않는다).
 * - 처음 시작(재개 아님)은 이 실행의 수준 그대로 — 정하지 않았으면 비운다. 처음부터 다시 시작하는 복구(주차 재개·부팅 복구)가
 *   저장값으로 도므로, 수준 없이 다시 실행한 작업에 이전 실행의 값이 남아 있으면 복구가 이번 실행과 다른 수준으로 돈다(화면도 그 값을 보인다).
 * - 재개는 처음 값을 덮지 않는다.
 */
export function thinkingLevelToPersist(input: LevelInput): AgentTaskThinkingLevel | null | undefined {
    if (input.resume) return undefined;
    return input.thinkingLevel ?? null;
}

/** 실행의 수준을 행에 남긴다({@link thinkingLevelToPersist}) — 부르는 곳은 디스패치 하나. 저장 실패는 실행을 막지 않는다(복구 때 'off' 로 돌아갈 뿐). */
export async function persistThinkingLevel(taskId: string, input: LevelInput): Promise<void> {
    const level = thinkingLevelToPersist(input);
    if (level === undefined) return;
    await new AgentTaskParkRepository(getPool()).setThinkingLevel(taskId, level).catch((e: unknown) => {
        logger.warn(`[AgentTask] ${taskId} 추론 수준 저장 실패 (무시): ${e instanceof Error ? e.message : String(e)}`);
    });
}
