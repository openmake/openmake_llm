/**
 * 예약 전용 실행 입력 — 예약 실행기의 처음 실행과 다시 도는 실행(부팅 복구·주차 재개·후속 세그먼트)이 이 한 곳으로 만든다.
 *
 * 예약이 만든 작업의 실행에만 붙는 것: 목표 뒤 "보고할 것 없음" 안내, 예약 총 예산(기본 20분), 종료 결과 반영(연속 실패·모델 미도달
 * 재실행·알림 생략, schedule-outcome), 실행 뒤 완료 산출물 게시. 처음 실행은 발화한 예약으로, 다시 도는 실행은 작업 행의 예약 id
 * (agent_tasks.schedule_id, 235)로 찾은 예약으로 만든다 — 종전에는 행에 어느 예약의 실행인지가 없어 다시 도는 실행에 모두 빠졌다
 * (복구된 실행의 결과가 예약에 반영되지 않고, 게시가 없고, 예산이 대화형 10분이었다).
 * 실행 밖 종료(주차 만료·복구가 포기한 중단 — update 를 거치지 않는다)도 resolveScheduleRunInputs 의 onTerminal 로 반영한다(out-of-run-terminal).
 *
 * 여기에 없는 것(처음 실행에만 붙는다):
 * - 발화 기록(markRun·recordRun) — 발화 한 번에 한 번. 다시 도는 실행은 발화가 아니다.
 * - 모델 장애 즉시 실패(failOnModelOutage, model-wait) — 다시 도는 실행은 모델 대기 주차를 한다. 결과 반영의 재실행은 모델 응답이
 *   0회인 실행만 받으므로, 체크포인트에서 이어 가는 실행(누적 토큰이 있다)이 실패하면 그 회차를 잃는다. 주차하면 같은 실행이 이어 간다.
 * 행에서 이미 되살아나는 것: 승인 정책·추론 수준(디스패치가 남김)·무인 출처(233)·턴 상한·우선순위·사용자 역할.
 *
 * @module services/agent-task/schedule-run-inputs
 */
import { getPool, getUnifiedDatabase } from '../../data/models/unified-database';
import { AgentTaskScheduleRepository, type AgentTaskSchedule } from '../../data/repositories/agent-task-schedule-repository';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { AGENT_TASK_SCHEDULE } from '../../config/agent-task-schedule';
import { getScheduleSilentNote } from '../../prompts/agent-task-schedule';
import { getPushService } from '../PushService';
import { createLogger } from '../../utils/logger';
import { publishScheduleOutput } from './schedule-publish';
import { applyScheduleRunOutcome, type ScheduleRunOutcomeRepo } from './schedule-outcome';
import type { AgentTaskRunInput } from './types';

const logger = createLogger('AgentTaskSchedule');

/** 예약 전용 입력 — execute 입력 끝에 펼칠 값(input)과 execute 가 끝난 뒤 할 일(afterRun). */
export interface ScheduleRunInputs {
    input: Pick<AgentTaskRunInput, 'goal' | 'totalTimeoutMs' | 'onTerminal'>;
    afterRun: () => Promise<void>;
}

/**
 * 예약 s 가 만든 작업(taskId, 행의 목표 goal)의 예약 전용 입력. 목표는 행의 값을 쓴다 — 발화 뒤 예약의 목표가 바뀌어도 그 회차의 목표로 돈다.
 * 총 예산은 실행마다 처음부터 센다 — 모든 작업의 재개와 같다(실행 시작 시각 기준, 앞 실행이 쓴 시간은 남지 않는다).
 */
export function buildScheduleRunInputs(repo: ScheduleRunOutcomeRepo, s: AgentTaskSchedule, run: { taskId: string; goal: string }): ScheduleRunInputs {
    const outcome = AGENT_TASK_SCHEDULE.RUN_OUTCOME_ENABLED;
    return {
        input: {
            // "보고할 것 없음" 선언(기본 켜짐) — 목표 뒤에 표식 안내를 붙인다. 결과 반영이 꺼져 있으면 표식을 읽을 곳이 없어 붙이지 않는다.
            goal: outcome && AGENT_TASK_SCHEDULE.SILENT_ENABLED ? run.goal + getScheduleSilentNote() : run.goal,
            // 무거운 리포트 생성은 대화형 10분을 넘길 수 있어 예약 전용 총 예산(기본 20분)
            totalTimeoutMs: AGENT_TASK_LIMITS.SCHEDULE_TOTAL_TIMEOUT_MS,
            // 종료 결과를 예약에 반영 — 같은 실패는 한 번만 알리고 연속 실패면 예약을 끈다. 그 뒤 다른 발화가 있었으면 새 회차가 맡는다
            ...(outcome ? { onTerminal: (t) => applyScheduleRunOutcome(repo, s.id, run.taskId, t) } : {}),
        },
        // 산출물 게시 — 무인 실행은 채팅 세션도 아티팩트도 없어 이 경로가 유일한 도달 수단이다.
        afterRun: () => publishCompleted(repo, run.taskId, s),
    };
}

/**
 * 다시 도는 실행의 예약 전용 입력 — 작업 행의 예약 id 로 예약을 찾아 처음 실행과 같은 입력을 만든다.
 * 예약 id 가 없는 작업은 조회하지 않고 null(종전 그대로). 예약이 지워졌거나 조회가 실패해도 null — 입력 없이 종전처럼 돌고, 실패시키지 않는다.
 * 꺼진 예약도 붙인다 — 처음 실행도 도중에 꺼져도 끝까지 같은 입력으로 돈다(결과 반영은 꺼진 예약을 켜지 않는다). 던지지 않는다.
 */
export async function resolveScheduleRunInputs(task: { id: string; goal: string; schedule_id?: string | null }): Promise<ScheduleRunInputs | null> {
    if (!task.schedule_id) return null;
    try {
        const repo = new AgentTaskScheduleRepository(getPool());
        const s = await repo.get(task.schedule_id);
        if (!s) {
            logger.info(`[Schedule] 다시 도는 예약 작업의 예약이 없음(지워짐) — 예약 전용 입력 없이 실행: ${task.id} (${task.schedule_id})`);
            return null;
        }
        return buildScheduleRunInputs(repo, s, { taskId: task.id, goal: task.goal });
    } catch (e) {
        logger.warn(`[Schedule] 다시 도는 예약 작업의 예약 조회 실패 — 예약 전용 입력 없이 실행: ${task.id} — ${e instanceof Error ? e.message : e}`);
        return null;
    }
}

/**
 * 완료된 예약 작업의 산출물을 게시하고, 소유자에게 링크를 push 한다. 게시 대상이 아니거나(publish_slug 없음) 실패해도 작업 결과에는 영향 없음
 * (산출물은 workspace 에 그대로 남는다). 그 뒤 다른 발화가 작업을 만들었으면 게시하지 않는다 — 늦게 끝난 앞 회차가 새 회차의 리포트를 덮지 않게.
 */
async function publishCompleted(repo: Pick<AgentTaskScheduleRepository, 'isSupersededRun'>, taskId: string, s: AgentTaskSchedule): Promise<void> {
    if (!s.publish_slug) return;
    try {
        const task = await getUnifiedDatabase().getAgentTask(taskId);
        if (task?.status !== 'completed') return;
        if (await repo.isSupersededRun(s.id, taskId).catch(() => false)) {
            logger.info(`[Schedule] 앞 회차의 늦은 완료 — 게시하지 않음(새 회차가 게시한다): ${s.id} ← ${taskId}`);
            return;
        }
        const url = await publishScheduleOutput(s.publish_slug, (task as { workspace_path?: string }).workspace_path);
        if (!url) return;
        // 완료 push 는 AgentTaskService 가 이미 보냈지만 목적지가 /agent-tasks 라 무인 실행에는
        // 쓸모가 적다. 게시된 리포트로 바로 열리는 링크를 한 번 더 보낸다.
        void getPushService().sendPush(String(s.user_id), {
            title: 'OpenMake 예약 리포트',
            body: `오늘의 리포트가 준비되었습니다: ${s.goal.slice(0, 40)}`,
            url,
        }).catch(() => { /* noop */ });
    } catch (e) {
        logger.warn(`[Schedule] 산출물 게시 실패: ${taskId} — ${e instanceof Error ? e.message : e}`);
    }
}
