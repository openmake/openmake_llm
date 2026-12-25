/**
 * 끝난 에이전트 작업을 증거로 옮긴다 — 실행 루프를 건드리지 않고, 이미 저장된 결과를 주기적으로 읽는다.
 *
 * 작업이 끝나는 길은 여럿이다(완료 관문·취소·턴 상한·재시작 중단·대기 만료 …). 길마다 기록을 끼우면 하나를 빠뜨리기 쉽고 실행이
 * 느려진다. 모든 길이 agent_tasks 에 상태와 completed_at 을 남기므로 그것을 읽으면 빠지지 않고, 여러 프로세스가 같이 돌아도
 * dedupe_key 가 한 번만 넣는다.
 *
 * 목표·답변·오류 원문은 옮기지 않는다: 정해진 코드(실패 분류·판정·검증 결과)와 도구 이름·오류 종류·횟수만 남긴다.
 *
 * @module rsi/agent-task-evidence
 */
import type { Pool } from 'pg';
import { knownAgentTaskFailureCode } from '../config/agent-task-failure-class';
import { getConfig } from '../config/env';
import { RSI_EVIDENCE } from '../config/rsi';
import { RsiEvidenceRepository, type TerminalTaskRow, type ToolSignalRow } from '../data/repositories/rsi-evidence-repository';
import { classifyToolError } from '../tool-contract/tool-error-classifier';
import { appendEvidence } from './evidence-ledger';
import { collectingSince } from './collecting-since';
import { droppedIdsFromNote, GUIDANCE_STEP_TYPE, guidanceIdsFromNote, MODEL_STEP_TYPE, modelFromNote } from './guidance-note';
import type { EvidenceEvent, EvidenceOutcome, EvidenceSignalType } from './evidence-types';

function taskOutcome(task: TerminalTaskRow): EvidenceOutcome {
    if (task.status === 'completed') return 'success';
    if (task.status === 'cancelled') return 'cancelled';
    if (task.failure_class === 'timeout') return 'timeout';
    // 재시작처럼 실행 기반 사정으로 끊긴 것은 작업의 실패가 아니다
    return task.failure_class === 'interrupted' ? 'unknown' : 'failure';
}

/** 작업에는 담당 에이전트가 없다 — 실행 방식(실행 위치와 사람이 시켰는지·예약인지)으로 범위를 잡는다. 지침을 넣을 때도 같은 값으로 가린다 */
export function agentTaskType(task: { executor?: string | null; unattended_origin?: string | null } | null | undefined): string {
    return `${task?.executor ?? 'sandbox'}:${task?.unattended_origin ?? 'interactive'}`;
}

interface ToolSignal { signalType: EvidenceSignalType; outcome: EvidenceOutcome; payload: Record<string, string> }

function toolSignal(step: ToolSignalRow): ToolSignal {
    const tool = step.tool_name ?? 'unknown';
    const { denial } = step;
    if (denial && 'deniedReason' in denial) {
        return { signalType: 'approval_denied', outcome: denial.deniedReason === 'timeout' ? 'timeout' : 'denied', payload: { tool, reason: denial.deniedReason } };
    }
    if (denial) {
        // 서킷 차단은 거절이 아니라 도구 장애의 결과다
        return { signalType: 'tool_error', outcome: denial.deniedPolicy === 'circuit' ? 'failure' : 'denied', payload: { tool, policy: denial.deniedPolicy } };
    }
    const kind = classifyToolError(step.error_head ?? '').category;
    return { signalType: 'tool_error', outcome: kind === 'timeout' ? 'timeout' : 'failure', payload: { tool, error_kind: kind } };
}

/** PURE: 끝난 작업 하나와 그 도구 신호 → 증거. 같은 도구·같은 사유는 한 건으로 묶고 횟수를 적는다. */
export function agentTaskEvents(task: TerminalTaskRow, steps: readonly ToolSignalRow[]): EvidenceEvent[] {
    const noteOf = (type: string): string[] => steps.filter((s) => s.step_type === type).map((s) => s.error_head ?? '');
    // 도중에 바뀌었으면 마지막에 쓴 것이다
    const modelId = noteOf(MODEL_STEP_TYPE).map(modelFromNote).at(-1) ?? task.model;
    const common = {
        surface: 'agent_task', scope: { type: 'task_type', id: agentTaskType(task) }, userId: task.user_id, modelId, taskRef: task.id,
    } as const;
    const groups = new Map<string, { signal: ToolSignal; count: number; last: Date }>();
    const notes = noteOf(GUIDANCE_STEP_TYPE);
    const [guidanceIds, droppedIds] = [notes.flatMap(guidanceIdsFromNote), notes.flatMap(droppedIdsFromNote)];
    for (const step of steps.filter((s) => s.step_type === 'tool_result')) {
        const signal = toolSignal(step);
        const key = [signal.signalType, ...Object.values(signal.payload)].join('|');
        const group = groups.get(key);
        groups.set(key, { signal, count: (group?.count ?? 0) + 1, last: step.created_at });
    }
    const kept = [...groups].sort(([, a], [, b]) => b.count - a.count).slice(0, RSI_EVIDENCE.MAX_TOOL_GROUPS);
    const failureCode = knownAgentTaskFailureCode(task.error);
    return [
        {
            ...common, signalType: 'task_outcome', outcome: taskOutcome(task), ts: task.completed_at, dedupeKey: task.end_key,
            payload: {
                ...(task.failure_class ? { failure_class: task.failure_class } : {}),
                ...(failureCode ? { failure_code: failureCode } : {}),
                ...(task.completion_path ? { completion_path: task.completion_path } : {}),
                ...(task.judge_verdict ? { judge_verdict: task.judge_verdict } : {}),
                ...(task.verification_status ? { verification_status: task.verification_status } : {}),
                ...(guidanceIds.length > 0 ? { guidance_ids: [...new Set(guidanceIds)] } : {}),
                ...(droppedIds.length > 0 ? { guidance_dropped_ids: [...new Set(droppedIds)] } : {}),
            },
        },
        ...kept.map(([key, { signal, count, last }]): EvidenceEvent => ({
            ...common, signalType: signal.signalType, outcome: signal.outcome, ts: last,
            dedupeKey: `${task.end_key}:${key}`, payload: { ...signal.payload, count },
        })),
    ];
}

/** 아직 옮기지 않은 끝난 작업을 한 묶음 옮긴다. 새로 넣은 증거 수를 돌려준다. 꺼져 있으면 DB 를 읽지 않는다. */
export async function sweepAgentTaskEvidence(pool: Pool): Promise<number> {
    if (!getConfig().rsi.enabled) return 0;
    const repo = new RsiEvidenceRepository(pool);
    const since = await collectingSince(pool);
    const tasks = await repo.listUnrecordedTerminalTasks({ lookbackHours: RSI_EVIDENCE.SWEEP_LOOKBACK_HOURS, limit: RSI_EVIDENCE.SWEEP_BATCH, since });
    const steps = await repo.listToolSignals(tasks.map((t) => t.id), since);
    return appendEvidence(tasks.flatMap((t) => agentTaskEvents(t, steps.filter((s) => s.task_id === t.id))), repo);
}
