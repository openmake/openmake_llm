/**
 * @module data/repositories/rsi-event-repository
 * @description 주기 작업이 지침에 한 일 — 감사 기록(audit_logs)에서 읽는다. 따로 적는 표는 없다. 읽기만 한다.
 */
import { BaseRepository } from './base-repository';

export interface SystemChangeRow {
    candidate_id: string;
    action: string;
    by: string;
    /** 그 일이 있기 직전의 단계 */
    step: string | null;
    reasons: string[] | null;
    /** 마이크로초까지 적은 시각 — 본 것을 가르는 값으로 되돌아오므로 자르지 않는다 */
    at: string;
}

export class RsiEventRepository extends BaseRepository {
    /** `since` 뒤에 일어난 것을 새것부터. 없으면 최근 `days` 일. `total` 은 자르기 전의 수다 */
    async listSystemChanges(p: { actions: readonly string[]; actors: readonly string[]; since: string | null; days: number; limit: number }): Promise<{ rows: SystemChangeRow[]; total: number }> {
        const { rows } = await this.query<SystemChangeRow & { total: number }>(
            `SELECT resource_id AS candidate_id, action, details->>'by' AS by, COALESCE(details->>'from', details->>'step') AS step, details->'reasons' AS reasons,
                    to_char(timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at, COUNT(*) OVER ()::int AS total
               FROM audit_logs
              WHERE action = ANY($1) AND resource_type = 'rsi' AND details->>'by' = ANY($2)
                AND timestamp > COALESCE($3::timestamptz, NOW() - make_interval(days => $4))
              ORDER BY timestamp DESC, id DESC LIMIT $5`,
            [[...p.actions], [...p.actors], p.since, p.days, p.limit]);
        return { rows: rows.map(({ total: _total, ...row }) => row), total: rows[0]?.total ?? 0 };
    }
}
