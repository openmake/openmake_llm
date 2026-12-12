/**
 * 주차 작업 끝까지 읽기(하네스 A3) — 주차 스윕(hitl-park)·만료 점검·모델 대기 스윕이 같이 쓴다.
 *
 * 종전 스윕은 `listParkedTasks()` 한 번(모든 사유 합쳐 오래된 200건)만 읽었다. 계속 대기하는 행은 갱신되지 않아 늘 앞에 남으므로,
 * 앞에 다른 사유가 200건 있으면 뒤 작업은 영영 재개·만료되지 않았다. 이제 사유를 SQL 에서 거르고 (updated_at, id) 커서로 쪽을 넘긴다.
 * 한 스윕의 총량 상한(MAX_ROWS)을 넘으면 경고를 남기고 나머지는 다음 주기에 읽는다.
 *
 * @module services/agent-task/parked-pages
 */
import { AGENT_TASK_PARK_SWEEP } from '../../config/agent-task-park-sweep';
import type { ParkedListOptions, ParkedTaskRow } from '../../data/repositories/agent-task-park-repository';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskParkedPages');

/** 주차 목록을 읽는 쪽 — AgentTaskRepository(시험에서는 대역). */
export interface ParkedLister {
    listParkedTasks(limit?: number, opts?: ParkedListOptions): Promise<ParkedTaskRow[]>;
}

/**
 * 주차 작업을 끝까지(총량 상한까지) 읽는다. reason 을 주면 그 사유만. 같은 id 는 한 번만 돌려준다.
 * 커서(cursor_updated_at)가 없는 행(대역·구버전)을 만나면 그 쪽에서 멈춘다 — 같은 쪽을 되풀이해 읽지 않게.
 */
export async function listParkedTasksPaged(
    lister: ParkedLister,
    opts: { reason?: string; pageSize?: number; maxRows?: number } = {},
): Promise<ParkedTaskRow[]> {
    const pageSize = opts.pageSize ?? AGENT_TASK_PARK_SWEEP.PAGE_SIZE;
    const maxRows = opts.maxRows ?? AGENT_TASK_PARK_SWEEP.MAX_ROWS;
    const out: ParkedTaskRow[] = [];
    const seen = new Set<string>();
    let after: ParkedListOptions['after'];
    while (out.length < maxRows) {
        const rows = await lister.listParkedTasks(pageSize, { ...(opts.reason ? { reason: opts.reason } : {}), ...(after ? { after } : {}) });
        for (const row of rows) {
            if (seen.has(row.id)) continue;
            seen.add(row.id);
            out.push(row);
        }
        const last = rows[rows.length - 1];
        if (rows.length < pageSize || !last?.cursor_updated_at) break;
        after = { updatedAt: last.cursor_updated_at, id: last.id };
    }
    if (out.length >= maxRows) {
        logger.warn(`주차 작업이 한 스윕 상한(${maxRows})을 넘었다 — 나머지는 다음 주기에 읽는다${opts.reason ? ` (사유 ${opts.reason})` : ''}`);
    }
    return out.slice(0, maxRows);
}
