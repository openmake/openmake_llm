/**
 * 턴 중간 재개(re-entry) + 턴 체크포인트 — Durable Task Runtime 1단계.
 *
 * 턴 중간 checkpoint(도구 결과 단위) 로 재개하면 conversation 의 마지막 assistant 메시지에
 * 결과(tool 메시지)가 없는 tool_call 이 남는다. 종전엔 그 상태로 LLM 을 다시 불러 ① 결과 없는
 * tool_call 이 대화에 매달리고 ② 이미 실행된 도구(bash·파일 쓰기)가 다시 실행됐다. 여기서는
 * 남은 호출만 골라 실행하되, 스텝 저널(agent_task_steps.tool_call_id, 124)에 결과가 있는 호출은
 * 재실행하지 않고 결과를 재사용한다.
 *
 * 한계(문서화): 도구가 끝났지만 스텝 행을 쓰기 전에 프로세스가 죽은 호출은 저널에 없어 다시
 * 실행된다 — 외부 부작용은 최소 1회 보장이다(정확히 1회는 도구 자체의 멱등성 문제).
 *
 * @module services/agent-task/turn-reentry
 */
import { getUnifiedDatabase, getPool } from '../../data/models/unified-database';
import { AGENT_TASK_LIMITS, externalToolPolicy } from '../../config/runtime-limits';
import { snapshotWorkspaceTurn } from './fork-workspace';
import { handoffUsedToolNames } from './context-handoff';
import { createLogger } from '../../utils/logger';
import { AgentTaskCheckpointRepository } from '../../data/repositories/agent-task-checkpoint-repository';
import { getAgentTaskRecordFailedNotice } from '../../prompts/agent-task-prompt';
import { AgentTaskRecordError } from './types';
import type { ChatMessage, ToolCall } from '../../llm/types';

const logger = createLogger('TurnReentry');
import type { TaskRuntime } from '../task-sandbox/runtime';

export interface DanglingTurn {
    /** 결과가 아직 없는 tool_call 들(원래 순서). */
    calls: ToolCall[];
    /** 그 assistant 메시지의 본문 — terminate 경로의 rawContent 로 쓴다. */
    content: string;
}

/**
 * PURE: 체크포인트 대화에서 이미 실행한 도구 이름을 모은다 — 재개한 실행의 usedTools 초깃값.
 * 실행마다 빈 집합으로 시작하면, 재개 전에 파일을 고친 작업이 재개 뒤 테스트 검증(쓰기 도구 사용이 조건)과
 * judge 의 "사용 도구" 증거에서 빠진다.
 */
export function usedToolNamesFrom(conversation: readonly ChatMessage[] | undefined): Set<string> {
    const names = new Set<string>();
    for (const m of conversation ?? []) {
        if (m.role === 'tool' && typeof m.tool_name === 'string' && m.tool_name.length > 0) names.add(m.tool_name);
        // 창 초과로 인계 요약 하나로 바뀐 구간 — tool 메시지는 사라졌고 이름은 요약이 지닌다.
        if (m.role === 'user' && typeof m.content === 'string') for (const name of handoffUsedToolNames(m.content)) names.add(name);
    }
    return names;
}

/**
 * PURE: 마지막 assistant 메시지의 tool_calls 중 이어지는 tool 메시지가 없는 것들.
 * 마지막 assistant 이후에 user 메시지(nudge·steering)가 있으면 이미 다음 턴으로 넘어간
 * 것이므로 null.
 */
export function findDanglingToolCalls(conversation: ChatMessage[]): DanglingTurn | null {
    let i = conversation.length - 1;
    const answered = new Set<string>();
    for (; i >= 0; i--) {
        const m = conversation[i];
        if (m.role === 'tool') { if (m.tool_call_id) answered.add(m.tool_call_id); continue; }
        if (m.role === 'assistant') break;
        return null; // user/system 이 뒤에 있으면 턴이 이미 닫혔다
    }
    if (i < 0) return null;
    const calls = conversation[i].tool_calls ?? [];
    const remaining = calls.filter((tc) => tc.id === undefined || !answered.has(tc.id));
    if (remaining.length === 0) return null;
    return { calls: remaining, content: String(conversation[i].content ?? '') };
}

/**
 * PURE: 새 턴 호출의 id 를 작업 안에서 유일하게 맞춘다. 저널은 task_id + tool_call_id 로만 조회하므로,
 * 턴마다 0 부터 다시 매기는 합성 id(rec_0, pseudo_call_0, call_0 …)가 겹치면 재개 때 이전 턴 결과를 재사용한다.
 * 대화에 이미 쓰였거나 없는 id 만 `<id>_t<turn>` 으로 바꾸고, 겹치지 않는 id(대개 네이티브)는 그대로 둔다.
 */
export function ensureUniqueToolCallIds(calls: ToolCall[], conversation: ChatMessage[], turn: number): ToolCall[] {
    const used = new Set<string>();
    for (const m of conversation) {
        if (m.tool_call_id) used.add(m.tool_call_id);
        for (const tc of m.tool_calls ?? []) if (tc.id) used.add(tc.id);
    }
    return calls.map((tc) => {
        const base = `${tc.id ?? 'call'}_t${turn}`;
        let id = tc.id && !used.has(tc.id) ? tc.id : base;
        for (let n = 1; used.has(id); n++) id = `${base}_${n}`;
        used.add(id);
        return id === tc.id ? tc : { ...tc, id };
    });
}

/**
 * PURE: 실행 중 표식(172)이 결과 없는 호출 중 하나를 가리키고 그 결과가 저널에 없으면 — 실행 도중 끊긴 호출이다.
 * 결과 스텝을 쓴 뒤 표식 해제 전에 끊긴 경우는 저널에 있으므로 제외된다.
 */
export function resolveUnknownOutcome(inFlightId: string | null, calls: ToolCall[], journal: Map<string, string>): string | undefined {
    if (!inFlightId || journal.has(inFlightId)) return undefined;
    return calls.some((tc) => tc.id === inFlightId) ? inFlightId : undefined;
}

/** 실행 중 표식 기록·해제(null) — 기본은 실패해도 실행을 막지 않는다(그 호출만 종전의 최소 1회 재실행으로 돌아간다).
 *  fail-closed 모드에선 기록 실패가 AgentTaskRecordError 를 던진다. */
export async function markToolCallInFlight(taskId: string, toolCallId: string | null, toolName?: string): Promise<void> {
    try {
        await new AgentTaskCheckpointRepository(getPool()).setInFlightToolCall(taskId, toolCallId);
    } catch (e) {
        // fail-closed(RECORD_FAIL_CLOSED): 표식 기록 실패는 실행을 막는다 — 표식 없는 부작용은 재개 때 다시 실행된다.
        // 해제 실패는 막지 않는다(남은 표식은 다음 재개에서 결과 불명으로 묻게 될 뿐 — 보수적인 쪽).
        if (toolCallId && AGENT_TASK_LIMITS.RECORD_FAIL_CLOSED) {
            logger.error(`[${taskId}] 실행 중 표식 기록 실패 — 실행하지 않음 (${toolName ?? toolCallId}):`, e);
            throw new AgentTaskRecordError(getAgentTaskRecordFailedNotice(toolName ?? 'tool'));
        }
        logger.warn(`[${taskId}] 실행 중 표식 ${toolCallId ? '기록' : '해제'} 실패 (무시):`, e);
    }
}

/** 턴 중간 재개에 필요한 상태 — 저널 + 결과 불명 호출 id(표식 조회 실패는 없음으로 본다). */
export async function loadReentryState(taskId: string, calls: ToolCall[]): Promise<{ journal: Map<string, string>; unknownOutcomeId?: string }> {
    const journal = await loadToolCallJournal(taskId, calls);
    if (!AGENT_TASK_LIMITS.REENTRY_UNKNOWN_OUTCOME_ENABLED) return { journal };
    const inFlight = await new AgentTaskCheckpointRepository(getPool()).getInFlightToolCall(taskId).catch(() => null);
    return { journal, unknownOutcomeId: resolveUnknownOutcome(inFlight, calls, journal) };
}

/** 저널 조회 — tool_call_id → 결과 본문. 행이 없으면 빈 Map(전부 실행). */
export async function loadToolCallJournal(taskId: string, calls: ToolCall[]): Promise<Map<string, string>> {
    const ids = calls.map((tc) => tc.id).filter((id): id is string => typeof id === 'string');
    if (ids.length === 0) return new Map();
    return new AgentTaskCheckpointRepository(getPool()).getToolCallJournal(taskId, ids);
}

/** 같은 작업의 최신 체크포인트에만 보관한다. 대화·모델 입력·fork 이력에는 싣지 않는다. */
export interface ExecutionProof { executedTool?: boolean; requireExecutionProof?: boolean }
export function proofFields(taskId: string, state?: ExecutionProof) {
    if (!state?.executedTool && !state?.requireExecutionProof) return {};
    return { executionProof: { taskId, executedTool: state.executedTool === true, required: state.requireExecutionProof === true } };
}

export function restoreExecutionProof(taskId: string, checkpoint: unknown, state: ExecutionProof): void {
    const proof = (checkpoint as { executionProof?: { taskId?: unknown; executedTool?: unknown; required?: unknown } } | null)?.executionProof;
    if (!proof || proof.taskId !== taskId) return;
    state.executedTool = proof.executedTool === true;
    state.requireExecutionProof = proof.required === true && externalToolPolicy().mode === 'enforce';
}

/** end-of-turn 체크포인트 — 완전한 conversation + 완료 턴 + 계획 스냅샷(재개 시 복원). */
export async function writeTurnCheckpoint(taskId: string, conversation: ChatMessage[], completedTurn: number, taskRuntime: TaskRuntime | null, proof?: ExecutionProof): Promise<void> {
    const plan = taskRuntime?.getPlanSnapshot();
    await getUnifiedDatabase().updateAgentTask(taskId, {
        checkpoint: { conversation, completedTurn, ...proofFields(taskId, proof) },
        ...(plan && plan.length > 0 ? { plan } : {}),
    });
    // 이력(141) — fork 원천. 실패해도 최신 체크포인트(위)는 남는다(fail-open).
    try {
        await new AgentTaskCheckpointRepository(getPool()).insertCheckpointHistory(taskId, completedTurn, conversation, plan && plan.length > 0 ? plan : null, AGENT_TASK_LIMITS.CHECKPOINT_KEEP);
    } catch (e) {
        logger.warn(`[${taskId}] 체크포인트 이력 기록 실패 (무시):`, e);
    }
    // 작업 공간도 같은 턴 번호로 남긴다 — fork 가 그 시점 파일로 시작할 수 있게(플래그 OFF·기준점 없음이면 no-op).
    if (taskRuntime) await snapshotWorkspaceTurn(taskRuntime, completedTurn);
}
