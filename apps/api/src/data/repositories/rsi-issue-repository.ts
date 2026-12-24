/**
 * @module data/repositories/rsi-issue-repository
 * @description 이슈 초안(rsi/issue)의 재료 — 지침으로 풀리지 않은 루브릭과, 그 실패가 요즘 얼마나 나는지. 읽기만 한다. 초안을 넣는 것은 rsi-suggestion-repository 가 한다.
 */
import { LIVE_STATUSES, PENDING_STATUSES } from '../../rsi/candidate-types';
import type { EvidenceScopeType, EvidenceSurface } from '../../rsi/evidence-types';
import type { SuggestionReason } from '../../rsi/sleep-rules';
import { BaseRepository } from './base-repository';
import { WITHIN_ONE_ORG } from './rsi-candidate-repository';

/** 실패 신호 하나 — 이름과 건수만. 도구 신호면 tool 과 그 오류 종류, 작업의 실패면 tool 은 null 이고 실패 코드 */
export interface IssueSignal { tool: string | null; error: string; occurrences: number; users: number; models: number }

export interface IssueRubric {
    id: string;
    surface: EvidenceSurface;
    scope_type: EvidenceScopeType;
    scope_id: string;
    behavior: string;
    context: string;
    boundary: string;
    reasons: SuggestionReason[];
    /** 많이 난 것부터 */
    signals: IssueSignal[];
}

/** 증거 하나의 신호 이름 — 서버는 error_kind, 클라이언트는 reason, 작업의 실패는 failure_code 로 적는다 */
const TOOL = (e: string): string => `CASE WHEN ${e}.signal_type = 'tool_error' THEN ${e}.masked_payload->>'tool' END`;
const ERROR = (e: string): string => `CASE WHEN ${e}.signal_type = 'tool_error' THEN COALESCE(${e}.masked_payload->>'error_kind', ${e}.masked_payload->>'reason') WHEN ${e}.signal_type = 'task_outcome' THEN ${e}.masked_payload->>'failure_code' END`;
const FAILED = (e: string): string => `${e}.outcome IN ('failure', 'timeout') AND ${e}.signal_type IN ('tool_error', 'task_outcome')`;

export class RsiIssueRepository extends BaseRepository {
    /**
     * 코드 결함으로 볼 만한 까닭이 있는 루브릭 — 까닭이 많고 많이 난 것부터.
     *   proposal_failed: 지침을 maxAttempts 번 만들지 못했다. guidance_failed: 만든 지침이 게이트나 카나리에서 물러났고 남은 것이 없다.
     *   widespread_error: 같은 도구의 같은 오류가 wideUsers 명, wideModels 가지 모델에서 났다.
     * 신호는 요즘(lookbackDays) minUsers 명 이상에게서 난 것만 싣고, 하나도 없으면 루브릭을 내지 않는다. 사용자가 붙인 MCP 도구는 우리 코드가 아니므로 뺀다.
     * 다른 조직의 말이 새어 나가지 않게 후보와 같은 조건으로 거른다(WITHIN_ONE_ORG). 이미 물어본 루브릭은 나오지 않는다.
     */
    async listDefectRubrics(p: { surfaces: readonly EvidenceSurface[]; lookbackDays: number; minUsers: number; allowSingleOrg: boolean; maxAttempts: number; wideUsers: number; wideModels: number; wideErrors: readonly string[]; maxSignals: number; limit: number }): Promise<IssueRubric[]> {
        const result = await this.query<IssueRubric>(
            `WITH base AS (
                SELECT r.id, r.surface, r.scope_type, r.scope_id, r.behavior, r.context, r.boundary, r.status, COALESCE(ARRAY_AGG(DISTINCT e.user_id) FILTER (WHERE e.user_id IS NOT NULL), '{}') AS user_ids
                  FROM rsi_rubrics r JOIN rsi_rubric_evidence l ON l.rubric_id = r.id JOIN rsi_evidence e ON e.id = l.evidence_id
                 WHERE r.status IN ('draft', 'accepted') AND r.surface = ANY($11::text[]) AND NOT EXISTS (SELECT 1 FROM rsi_suggestions s WHERE s.rubric_id = r.id)
                   AND NOT EXISTS (SELECT 1 FROM rsi_cycles y WHERE y.result->'issues'->'reviewed' ? r.id::text)
                 GROUP BY r.id),
             kinds AS (
                SELECT DISTINCT b.id AS rubric_id, b.surface, ${TOOL('e')} AS tool, ${ERROR('e')} AS error
                  FROM base b JOIN rsi_rubric_evidence l ON l.rubric_id = b.id JOIN rsi_evidence e ON e.id = l.evidence_id
                 WHERE ${FAILED('e')} AND (b.status = 'accepted' OR (cardinality(b.user_ids) >= $2 AND ($3::boolean OR NOT ${WITHIN_ONE_ORG('b.user_ids')})))),
             recent AS (
                SELECT k.rubric_id, k.tool, k.error, COUNT(*)::int AS occurrences, COUNT(DISTINCT e.user_id)::int AS users, COUNT(DISTINCT e.model_id)::int AS models,
                       ROW_NUMBER() OVER (PARTITION BY k.rubric_id ORDER BY COUNT(*) DESC, k.tool, k.error) AS n
                  FROM kinds k JOIN rsi_evidence e ON e.surface = k.surface AND ${FAILED('e')} AND e.recorded_at > NOW() - make_interval(days => $1)
                       AND ${TOOL('e')} IS NOT DISTINCT FROM k.tool AND ${ERROR('e')} = k.error
                 WHERE (k.tool IS NULL OR (k.tool ~ '^[A-Za-z0-9_.-]{1,64}$' AND k.tool <> 'unknown' AND k.tool NOT LIKE 'mcp\\_\\_%')) AND k.error ~ '^[a-z0-9_.-]{1,64}$'
                 GROUP BY k.rubric_id, k.tool, k.error HAVING COUNT(DISTINCT e.user_id) >= $2),
             judged AS (
                SELECT b.*, (SELECT SUM(occurrences) FROM recent x WHERE x.rubric_id = b.id) AS total,
                       (SELECT jsonb_agg(jsonb_build_object('tool', x.tool, 'error', x.error, 'occurrences', x.occurrences, 'users', x.users, 'models', x.models) ORDER BY x.n) FROM recent x WHERE x.rubric_id = b.id AND x.n <= $4) AS signals,
                       ARRAY_REMOVE(ARRAY[
                           CASE WHEN NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = b.id)
                                 AND (SELECT COUNT(*) FROM rsi_cycles y WHERE y.result->'failed_rubrics' ? b.id::text) >= $5 THEN 'proposal_failed' END,
                           CASE WHEN EXISTS (SELECT 1 FROM rsi_candidates c JOIN rsi_rejections j ON j.candidate_hash = c.candidate_hash WHERE c.rubric_id = b.id AND j.stage IN ('gate', 'canary'))
                                 AND NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = b.id AND c.status = ANY($6::text[])) THEN 'guidance_failed' END,
                           CASE WHEN EXISTS (SELECT 1 FROM recent x WHERE x.rubric_id = b.id AND x.tool IS NOT NULL AND x.error = ANY($7::text[]) AND x.users >= $8 AND x.models >= $9) THEN 'widespread_error' END], NULL) AS reasons
                  FROM base b WHERE EXISTS (SELECT 1 FROM recent x WHERE x.rubric_id = b.id))
             SELECT id::text, surface, scope_type, scope_id, behavior, context, boundary, signals, reasons FROM judged
              WHERE cardinality(reasons) > 0 ORDER BY cardinality(reasons) DESC, total DESC, id LIMIT $10`,
            [p.lookbackDays, p.minUsers, p.allowSingleOrg, p.maxSignals, p.maxAttempts, [...PENDING_STATUSES, ...LIVE_STATUSES], [...p.wideErrors], p.wideUsers, p.wideModels, p.limit, [...p.surfaces]],
        );
        return result.rows;
    }
}
