/**
 * 모델 대기 (2026-10-13) — 모델 서버가 한동안 응답하지 못해도 작업을 실패시키지 않고 주차한다.
 *
 * 종전에는 일시적 모델 오류가 짧은 재시도(2회)와 소진 뒤 대기(최대 약 3분 45초)를 넘기면 작업이 failed(llm_error) 로 끝났다.
 * 예약 실행에는 5·15·30분 뒤 재실행이 있지만 사용자가 시작한 작업에는 없어, 모델 서버 재기동이 길어지면 사용자가 직접 이어 해야 했다.
 *
 * 새 상태를 만들지 않는다: `paused` + 주차 표식(agent_task_events.reason = model_wait) — 질문 응답 대기·기기 대기와 같은 장치다.
 * 주차된 작업은 실행을 끝내 대기열 자리를 반납하고, 부팅 복구·좀비 마킹은 건드리지 않는다.
 *
 * - 주차: 턴의 모델 호출이 끝내 모델 서버 쪽 오류로 실패했을 때(`parkForModelOutage`). 재개 지점은 그 턴 앞의 체크포인트이고,
 *   첫 턴이면 체크포인트가 없어 처음부터 다시 시작한다(아직 아무 일도 하지 않았다).
 * - 재개·만료: 전용 스윕(`sweepModelWaitTasks`)이 대기 중인 작업이 있을 때만 모델에 짧게 물어 보고(`probeAgentModel`),
 *   응답하면 재개하고, 상한(`MODEL_WAIT_MAX_MS`)을 넘기면 실패(model_wait_expired)로 끝낸다.
 *   주차 스윕(hitl-park)은 이 사유의 작업을 재개·만료하지 않는다.
 * - 예약 실행기의 처음 실행(무인 + failOnModelOutage)은 대상이 아니다 — 그 실행에는 자체 재실행 규칙이 붙어 있다(schedule-outcome).
 *   다시 도는 예약 실행(부팅 복구·주차 재개·후속 세그먼트)은 무인이어도 재실행을 맡을 쪽이 없어 주차한다. 그 대기가 만료되면 실행 밖 종료로
 *   예약에 반영한다(out-of-run-terminal) — 모델 미도달 재실행 없이 실패로 센다(이미 상한만큼 모델이 돌아오지 않았다).
 *
 * @module services/agent-task/model-wait
 */
import { getUnifiedDatabase, getPool } from '../../data/models/unified-database';
import { AgentTaskRepository } from '../../data/repositories/agent-task-repository';
import type { ParkedTaskRow } from '../../data/repositories/agent-task-park-repository';
import { AGENT_TASK_TURN_LOOP } from '../../config/agent-task-turn-loop';
import { AGENT_TASK_MODEL_WAIT_REASON } from '../../config/agent-task-park-reasons';
import { AGENT_TASK_PARK_SWEEP } from '../../config/agent-task-park-sweep';
import { AGENT_TASK_MODEL_OUTAGE_ERROR } from '../../config/agent-task-failure-class';
import { isBesideServer } from '../../config/beside-server';
import { getModelForRole } from '../../config/model-roles';
import { createClient, type LLMClient } from '../../llm';
import { resolveRoleClientForUser } from '../model-role-resolver';
import { knownExternalVision } from '../chat-service/model-capabilities';
import { getApprovalRegistry } from '../task-sandbox/approval-gate';
import { stopTaskBrowser } from '../task-sandbox/browser-lifecycle';
import { createLogger } from '../../utils/logger';
import { chooseAgentModel, isModelOutageError } from './role-client';
import { decideTaskEgress } from './task-egress';
import { listParkedTasksPaged } from './parked-pages';
import { endTaskOutOfRun } from './out-of-run-terminal';
import { AgentTaskAbort, AgentTaskParked, type AgentTaskInputFile } from './types';

const logger = createLogger('AgentTaskModelWait');

/** 모델이 돌아오지 않아 대기 상한을 넘긴 작업의 error 코드 — config/agent-task-failure-class 에서 llm_error 로 분류 */
export const AGENT_TASK_MODEL_WAIT_EXPIRED_ERROR = 'model_wait_expired';

/**
 * 턴의 모델 호출이 실패했을 때 — 모델 서버 쪽 사정이면 주차하고 AgentTaskParked 를 던진다. 그 밖에는 받은 오류를 그대로 던진다
 * (예산·토큰 상한·취소·서버 종료·모델 탓이 아닌 오류·재실행이 붙은 무인 실행·기능 꺼짐). 항상 던진다.
 * 서버 옆에서 도는 평가(config/beside-server)는 주차하지 않고 실패한다 — 다시 이어 줄 스윕이 그 프로세스에 없다.
 * failOnModelOutage: 이 실행에 실패를 받아 다시 실행할 결과 반영이 붙어 있는가(실행 입력, AgentTaskRunInput.failOnModelOutage).
 */
export async function parkForModelOutage(err: unknown, p: { taskId: string; signal: AbortSignal; update: (u: { status: 'paused' }) => Promise<void>; failOnModelOutage?: boolean }): Promise<never> {
    if (p.signal.aborted || err instanceof AgentTaskAbort || !isModelOutageError(err)) throw err;
    // 정해 둔 코드로 끝낸다 — 평가가 모델 장애를 후보의 실패로 세지 않게
    if (isBesideServer()) throw new Error(AGENT_TASK_MODEL_OUTAGE_ERROR, { cause: err });
    if (!AGENT_TASK_TURN_LOOP.MODEL_WAIT_ENABLED
        || (p.failOnModelOutage && getApprovalRegistry().isUnattended(p.taskId))) throw err;
    await p.update({ status: 'paused' });
    await new AgentTaskRepository(getPool()).markParked(p.taskId, AGENT_TASK_MODEL_WAIT_REASON);
    logger.warn(`[${p.taskId}] 모델 서버 응답 없음 — 모델 대기로 주차: ${err instanceof Error ? err.message : String(err)}`);
    throw new AgentTaskParked(AGENT_TASK_MODEL_WAIT_REASON);
}

/** PURE: 모델 대기 중인 작업을 스윕이 어떻게 다룰지. */
export function modelWaitAction(p: { modelUp: boolean; waitedMs: number; maxMs: number }): 'resume' | 'wait' | 'expire' {
    if (p.modelUp) return 'resume';
    return p.waitedMs > p.maxMs ? 'expire' : 'wait';
}

/**
 * 에이전트 모델이 지금 응답하는가 — 한 토큰짜리 호출로 확인한다. 절대 throw 하지 않는다.
 * 판단을 맡기는 호출이 아니라 상태 확인이다(LLM 판단 경계 A·B·C 형 어느 것도 아님). 대기 중인 작업이 있을 때만 불린다.
 */
export async function probeAgentModel(): Promise<boolean> {
    return probeModelClient(createClient({ model: getModelForRole('agent') }));
}

/** 주어진 모델 클라이언트가 지금 응답하는가 — 한 토큰짜리 호출. 절대 throw 하지 않는다. */
async function probeModelClient(client: LLMClient): Promise<boolean> {
    try {
        await client
            .derive({ timeout: AGENT_TASK_TURN_LOOP.MODEL_WAIT_PROBE_TIMEOUT_MS, maxRetries: 0 })
            .chat([{ role: 'user', content: 'ping' }], { num_predict: 1 });
        return true;
    } catch {
        return false;
    }
}

/**
 * 대기 중인 작업이 실제로 쓸 agent 모델(하네스 A4) — 작업 시작과 같은 규칙(chooseAgentModel): 사용자 역할 배정 모델,
 * 내부 전용 실행·이미지 미지원 외부 모델이면 내부 기본 모델. key 가 같은 작업끼리는 확인을 한 번만 한다.
 * 해석이 실패하거나 사용자를 모르면 기본 모델(종전 동작). 작업 행은 외부 모델로 해석된 경우에만 읽는다(내부 전용 판정에 목표·첨부가 필요).
 */
export async function resolveParkedTaskModel(t: Pick<ParkedTaskRow, 'id' | 'user_id'>): Promise<{ key: string; client: LLMClient }> {
    const fallback = () => { const model = getModelForRole('agent'); return { key: `default:${model}`, client: createClient({ model }) }; };
    if (t.user_id === null || t.user_id === undefined) return fallback();
    try {
        const userId = String(t.user_id);
        const resolved = await resolveRoleClientForUser('agent', userId);
        const external = resolved.providerId !== 'local-llm';
        if (!external) return { key: resolved.fullId, client: resolved.client };
        const task = await getUnifiedDatabase().getAgentTask(t.id);
        const files = Array.isArray(task?.input_files) ? task.input_files as AgentTaskInputFile[] : [];
        const internalOnly = decideTaskEgress({ executor: task?.executor, goal: task?.goal ?? '', files }).internalOnly;
        const hasImages = Array.isArray(task?.input_images) && task.input_images.length > 0;
        const choice = chooseAgentModel({ external, internalOnly, hasImages, vision: knownExternalVision(resolved.providerId, resolved.modelId) });
        return choice === 'resolved' ? { key: resolved.fullId, client: resolved.client } : fallback();
    } catch (e) {
        logger.warn(`[${t.id}] 작업 모델 해석 실패 — 기본 모델로 확인: ${e instanceof Error ? e.message : e}`);
        return fallback();
    }
}

let sweeping = false;
/** 모델 대기 스윕(주기) — 모델이 응답하면 재개, 상한을 넘기면 실패. 대기 중인 작업이 없으면 모델을 확인하지 않는다. 절대 throw 하지 않는다. */
export async function sweepModelWaitTasks(): Promise<{ resumed: number; expired: number }> {
    // 앞 스윕이 끝나지 않았으면 건너뛴다 — 확인 호출이 local-llm 슬롯을 기다리는 동안 주기마다 쌓이지 않게(#1656)
    if (sweeping) return { resumed: 0, expired: 0 };
    sweeping = true;
    try { return await sweepModelWaitTasksOnce(); } finally { sweeping = false; }
}

/** PURE: 대기 시간 — 마지막 표식부터 잰 값과 진행 없이 이어진 첫 모델 대기부터 잰 값 중 긴 쪽(하네스 A4: 재개 → 재대기가 기산점을 되돌리지 않게). */
export function modelWaitElapsedMs(t: Pick<ParkedTaskRow, 'waited_ms' | 'model_wait_total_ms'>): number {
    return Math.max(Number(t.waited_ms ?? 0) || 0, Number(t.model_wait_total_ms ?? 0) || 0);
}

async function sweepModelWaitTasksOnce(): Promise<{ resumed: number; expired: number }> {
    const out = { resumed: 0, expired: 0 };
    const repo = new AgentTaskRepository(getPool());
    let rows;
    try {
        // (A3) 사유를 SQL 에서 거르고 끝까지 읽는다 — 앞에 다른 사유가 200건 있어도 빠지지 않게. 대역이 사유를 무시해도 여기서 한 번 더 거른다.
        rows = (await listParkedTasksPaged(repo, { reason: AGENT_TASK_MODEL_WAIT_REASON })).filter((t) => t.reason === AGENT_TASK_MODEL_WAIT_REASON);
    } catch (e) {
        logger.warn(`모델 대기 작업 조회 실패(건너뜀): ${e instanceof Error ? e.message : e}`);
        return out;
    }
    if (rows.length === 0) return out;
    // (A4) 작업이 실제로 쓸 모델마다 한 번씩 확인한다 — 종전에는 기본 모델 하나로 전체 재개를 판단했다.
    const probes = new Map<string, Promise<boolean>>();
    // hitl-park 는 AgentTaskService 를 끌어온다 — 이 모듈은 실행 루프가 쓰므로 정적으로 묶지 않는다.
    const { resumeParkedTask } = await import('./hitl-park');
    for (const t of rows) {
        try {
            const target = await resolveParkedTaskModel(t);
            let up = probes.get(target.key);
            if (!up) {
                // 확인 수 상한 — 넘는 모델의 작업은 이번 주기에 재개하지 않는다(만료 판단은 그대로)
                up = probes.size < AGENT_TASK_PARK_SWEEP.MODEL_WAIT_MAX_PROBES ? probeModelClient(target.client) : Promise.resolve(false);
                probes.set(target.key, up);
            }
            const action = modelWaitAction({ modelUp: await up, waitedMs: modelWaitElapsedMs(t), maxMs: AGENT_TASK_TURN_LOOP.MODEL_WAIT_MAX_MS });
            if (action === 'resume') { if (await resumeParkedTask(t.id)) out.resumed++; continue; }
            if (action === 'expire') {
                // (A2) 읽은 주차 표식이 그대로일 때만 — 조회·모델 확인 사이에 재개됐거나 다시 대기에 들어간 작업은 덮지 않는다.
                // 실행 밖 종료 — 예약 작업이면 실행 안 종료와 같은 결과 반영·알림(out-of-run-terminal; 재실행 없이 실패로 센다)
                if (await endTaskOutOfRun(t.id, () => repo.failParkedTask(t.id, { parkEventId: t.park_event_id, reason: AGENT_TASK_MODEL_WAIT_REASON, error: AGENT_TASK_MODEL_WAIT_EXPIRED_ERROR }))) {
                    out.expired++;
                    await stopTaskBrowser(t.id, { saveState: true }); // 실행 루프 밖에서 끝난다 — 주차 동안 남겨 둔 브라우저를 내린다
                }
            }
        } catch (e) {
            logger.warn(`[${t.id}] 모델 대기 처리 실패(다음 주기에 재시도): ${e instanceof Error ? e.message : e}`);
        }
    }
    if (out.resumed || out.expired) logger.info(`모델 대기 스윕 — 재개 ${out.resumed} · 만료 ${out.expired}`);
    return out;
}
