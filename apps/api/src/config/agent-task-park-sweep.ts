/**
 * 주차 스윕 조회 한도(하네스 A3·A4, 2026-12-12).
 *
 * 종전에는 주차 작업을 모든 사유를 합쳐 오래된 200건만 읽었다 — 앞에 다른 사유가 200건 있으면 모델 대기 작업은 재개도 만료도
 * 되지 않았고, 계속 대기하는 행은 갱신되지 않아 늘 앞에 남았다. 이제 사유를 SQL 에서 거르고 (updated_at, id) 순으로 끝까지 읽는다.
 *
 * @module config/agent-task-park-sweep
 */
const num = (v: string | undefined, d: number): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : d;
};

export const AGENT_TASK_PARK_SWEEP = {
    /** 한 번에 읽는 주차 작업 수. AGENT_TASK_PARK_SWEEP_PAGE_SIZE(기본 200) */
    PAGE_SIZE: num(process.env.AGENT_TASK_PARK_SWEEP_PAGE_SIZE, 200),
    /** 스윕 한 번에 읽는 주차 작업 총량 — 넘으면 경고를 남기고 나머지는 다음 주기에. AGENT_TASK_PARK_SWEEP_MAX_ROWS(기본 5000) */
    MAX_ROWS: num(process.env.AGENT_TASK_PARK_SWEEP_MAX_ROWS, 5000),
    /** 모델 대기 스윕 한 번에 확인하는 모델 수(작업 모델별 확인, A4) — 넘는 모델의 작업은 이번 주기에 재개하지 않는다(만료는 그대로). AGENT_TASK_MODEL_WAIT_MAX_PROBES(기본 8) */
    MODEL_WAIT_MAX_PROBES: num(process.env.AGENT_TASK_MODEL_WAIT_MAX_PROBES, 8),
} as const;
