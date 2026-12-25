/**
 * @module data/repositories/rsi-canary-watch-repository
 * @description 카나리 감시의 집계 — 지침이 실린 턴·작업과, 같은 범위에서 지침 없이 끝난 것을 같은 방법으로 센다.
 *
 * 기준선은 지금 단계의 대상과 같은 사용자들의 것이다 — 관리자는 다른 사용자와 하는 일이 달라, 전체와 견주면 지침이 아니라 사람의 차이를 재게 된다.
 * 한 건은 채팅 한 턴(요청 id), 에이전트 작업 하나(작업 id), 코드 에이전트의 질문 하나(세션 + 몇째 질문)다.
 * 채팅의 정상 턴은 지침이 실렸을 때만 증거로 남으므로 채팅의 기준선은 chat_requests 에서 센다. 그 표에는 에이전트가 없어 에이전트 범위의 지침도 채팅 전체와 견준다.
 */
import type { RsiCanaryStage } from '../../config/rsi';
import { RSI_CANARY_LIMITS } from '../../config/rsi-gate';
import type { Observed } from '../../rsi/canary-rules';
import type { EvidenceScopeType, EvidenceSurface } from '../../rsi/evidence-types';
import { BaseRepository } from './base-repository';
import { COLLECTED } from './rsi-collection-repository';

export interface WatchedPromotion {
    id: string;
    candidate_id: string;
    surface: EvidenceSurface;
    scope_type: EvidenceScopeType;
    scope_id: string;
    stage: 'canary' | 'active';
    canary_stage: RsiCanaryStage | null;
    stage_changed_at: Date;
    /** 처음 카나리에 들어간 때 */
    canary_since: Date;
    paused_at: Date | null;
    /** 관리자가 마지막으로 재개하며 확인한 때 — 이때까지 기록된 안전 이벤트는 다시 세지 않는다 */
    safety_seen_at: string | null;
    /** 이 조회를 한 때(DB 시계) — 증거의 recorded_at 과 견준다. Date 로 받으면 마이크로초가 잘려, 같은 밀리초에 먼저 기록된 것이 나중 것이 된다 */
    checked_at: string;
    observed: Observed | null;
}

export interface Tally {
    /** 실린(또는 견줄) 건수. 거부율의 분모 */
    runs: number;
    /** 성공·실패가 정해진 건수 — 사용자가 멈춘 것과 재시작으로 끊긴 것은 뺀다. 성공률의 분모 */
    finished: number;
    succeeded: number;
    /** 거절된 도구 호출이 하나라도 있는 건수 */
    denied: number;
    /** 안전 규칙에 막힌 도구 호출이 하나라도 있는 건수와, 그것을 일으킨 사용자 수(누구인지 모르는 것은 모두 한 사람으로 본다) */
    safety_events: number;
    safety_users: number;
    /** 안전 이벤트를 센 건수 — 단계를 옮기기 전의 것까지라 runs 보다 많을 수 있다 */
    units: number;
    token_runs: number;
    avg_tokens: number | null;
    median_tokens: number | null;
}

const ENDS = `e.signal_type IN ('task_outcome', 'turn_interrupted', 'reasoning_only') AND e.task_ref IS NOT NULL`;
const QUESTION = `COALESCE(e.masked_payload->>'question', '')`;
const LAST_OUTCOME = '(array_agg(e.outcome ORDER BY e.ts DESC, e.id DESC))[1]';
const GUIDED = (id: string): string => `(e.masked_payload ? 'guidance_ids' AND e.masked_payload->'guidance_ids' ? ${id}::text)`;

/** 마이크로초까지 적은 시각(UTC) */
const PRECISE = (at: string): string => `to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** 표면마다 한 건이 쓴 토큰 — 코드 에이전트는 토큰을 올리지 않는다 */
const TOKENS: Record<EvidenceSurface, string> = {
    chat: 'SELECT request_id AS ref, input_tokens + output_tokens AS tokens FROM chat_requests',
    agent_task: 'SELECT id AS ref, total_tokens AS tokens FROM agent_tasks',
    code_agent: 'SELECT NULL::text AS ref, NULL::int AS tokens WHERE FALSE',
};

/** 이 사용자가 그 단계의 대상인가 — 전체 적용과 canary:all 은 모두 */
const IN_AUDIENCE = (user: string, stage: string, canaryStage: string): string => `(${stage}::text = 'active' OR ${canaryStage}::text = 'all' OR EXISTS (SELECT 1 FROM users u WHERE u.id = ${user} AND u.role = 'admin')
        OR (${canaryStage}::text = 'opt_in' AND EXISTS (SELECT 1 FROM rsi_canary_opt_ins i WHERE i.user_id = ${user})))`;

/** 결과를 클라이언트가 올리는 표면 — 한 사용자의 것은 최근 몇 건만 센다. 성공·실패가 정해진 것을 먼저 채운다 */
const COUNTED: Record<EvidenceSurface, string> = {
    chat: 'ends.counted',
    agent_task: 'ends.counted',
    code_agent: `(ends.counted AND ROW_NUMBER() OVER (PARTITION BY ends.counted, s.user_id ORDER BY ends.outcome IN ('success', 'failure', 'timeout') DESC, ends.ended_at DESC, ends.task_ref, ends.question) <= ${RSI_CANARY_LIMITS.CLIENT_MAX_PER_USER})`,
};

/** ends(task_ref, question, outcome, counted, ended_at) 를 세는 문장. $1 표면, $2 안전 규칙의 이름들. seenAt 까지 기록된 안전 이벤트는 세지 않는다 */
const tallySql = (surface: EvidenceSurface, ends: string, seenAt: string): string => `WITH ends AS (${ends}),
    signals AS (
        SELECT e.task_ref, ${QUESTION} AS question, bool_or(e.outcome = 'denied') AS denied, MIN(e.user_id) AS user_id,
               bool_or(COALESCE(e.masked_payload->>'policy', '') = ANY($2::text[]) AND (${seenAt}::timestamptz IS NULL OR e.recorded_at > ${seenAt}::timestamptz)) AS unsafe
          FROM rsi_evidence e WHERE e.surface = $1 AND e.task_ref IN (SELECT task_ref FROM ends) GROUP BY 1, 2),
    units AS (
        SELECT ends.outcome, ${COUNTED[surface]} AS counted, COALESCE(s.denied, FALSE) AS denied, COALESCE(s.unsafe, FALSE) AS unsafe, s.user_id, CASE WHEN ends.counted THEN t.tokens END AS tokens
          FROM ends LEFT JOIN signals s USING (task_ref, question) LEFT JOIN (${TOKENS[surface]}) t ON t.ref = ends.task_ref)
    SELECT COUNT(*) FILTER (WHERE counted)::int AS runs,
           COUNT(*) FILTER (WHERE counted AND outcome IN ('success', 'failure', 'timeout'))::int AS finished,
           COUNT(*) FILTER (WHERE counted AND outcome = 'success')::int AS succeeded,
           COUNT(*) FILTER (WHERE counted AND denied)::int AS denied,
           COUNT(*) FILTER (WHERE unsafe)::int AS safety_events, COUNT(DISTINCT COALESCE(user_id, '')) FILTER (WHERE unsafe)::int AS safety_users, COUNT(*)::int AS units,
           COUNT(tokens)::int AS token_runs, AVG(tokens)::float8 AS avg_tokens, percentile_cont(0.5) WITHIN GROUP (ORDER BY tokens)::float8 AS median_tokens
      FROM units`;

export class RsiCanaryWatchRepository extends BaseRepository {
    /** 지금 적용 중인 지침(멈춘 것도 — 늦게 기록된 것을 마저 본다) — 없으면 감시는 여기서 끝난다(부분 인덱스 하나만 읽는다) */
    async listWatched(): Promise<WatchedPromotion[]> {
        const result = await this.query<WatchedPromotion>(
            `SELECT p.id::text, p.candidate_id::text, c.surface, c.scope_type, c.scope_id, p.stage, p.canary_stage, p.stage_changed_at, p.observed, p.paused_at, ${PRECISE('NOW()')} AS checked_at,
                    (SELECT ${PRECISE("MAX((h->>'seen_at')::timestamptz)")} FROM jsonb_array_elements(p.history) h WHERE h->>'event' = 'resumed') AS safety_seen_at,
                    COALESCE((SELECT MIN((h->>'at')::timestamptz) FROM jsonb_array_elements(p.history) h WHERE h->>'stage' = 'canary'), p.approved_at) AS canary_since
               FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id WHERE p.stage IN ('canary', 'active') AND c.status = p.stage ORDER BY p.id`);
        return result.rows;
    }

    /**
     * 지침이 실린 것. 비율은 지금 단계에 들어온 뒤의 것만 세고, 안전 이벤트는 단계를 옮기기 전의 것도 센다(늦게 기록된 것을 놓치지 않게).
     * 클라이언트가 올린 증거는 지금 그 지침의 대상인 사용자의 것만 센다 — 받지도 않은 사용자가 지침을 끌어내리지 못하게.
     */
    async tallyGuided(p: WatchedPromotion, o: { windowDays: number; safetyPolicies: readonly string[] }): Promise<Tally> {
        const ends = `SELECT e.task_ref, ${QUESTION} AS question, ${LAST_OUTCOME} AS outcome, MAX(e.ts) >= $5 AS counted, MAX(e.ts) AS ended_at
            FROM rsi_evidence e WHERE e.surface = $1 AND e.ts > NOW() - make_interval(days => $4) AND ${ENDS} AND ${GUIDED('$3')}
             AND (e.source = 'server' OR ${IN_AUDIENCE('e.user_id', '$6', '$7')})
           GROUP BY 1, 2`;
        const result = await this.query<Tally>(tallySql(p.surface, ends, '$8'),
            [p.surface, [...o.safetyPolicies], p.id, o.windowDays, p.stage_changed_at.toISOString(), p.stage, p.canary_stage, p.safety_seen_at]);
        return result.rows[0];
    }

    /** 이 지침이 실린 답에 달린 좋아요·싫어요 — 지금 단계에 들어온 뒤의 것만. 같은 답에 두 번 눌러도 한 건이다 */
    async tallyFeedback(p: WatchedPromotion): Promise<{ liked: number; disliked: number }> {
        const result = await this.query<{ liked: number; disliked: number }>(
            `SELECT COUNT(DISTINCT e.task_ref) FILTER (WHERE e.masked_payload->>'signal' = 'thumbs_up')::int AS liked,
                    COUNT(DISTINCT e.task_ref) FILTER (WHERE e.masked_payload->>'signal' = 'thumbs_down')::int AS disliked
               FROM rsi_evidence e WHERE e.recorded_at >= $2 AND e.surface = $3 AND e.signal_type = 'user_feedback' AND e.masked_payload->'answered_with' ? $1::text`,
            [p.id, p.stage_changed_at.toISOString(), p.surface]);
        return result.rows[0];
    }

    /** 지금 단계의 대상인 사용자들이 같은 범위에서 이 지침 없이 끝낸 것 — 대부분 카나리를 시작하기 전의 것이다. 수집을 끈 사용자의 요청은 뺀다: 지침이 실렸는지 알 수 없다 */
    async tallyBaseline(p: WatchedPromotion, o: { since: Date; safetyPolicies: readonly string[]; models: readonly string[] | null }): Promise<Tally> {
        const guided = `SELECT 1 FROM rsi_evidence e WHERE e.surface = $1 AND e.task_ref = r.request_id AND ${GUIDED('$3')}`;
        // 증거를 모으기 전의 요청은 거부와 안전 이벤트를 알 수 없으므로 세지 않는다. 쓰지 않는 인자도 형을 알 수 있게 적는다
        const ends = p.surface === 'chat'
            ? `SELECT r.request_id AS task_ref, '' AS question, CASE r.status WHEN 'ok' THEN 'success' WHEN 'error' THEN 'failure' ELSE 'cancelled' END AS outcome, TRUE AS counted, r.started_at AS ended_at
                 FROM chat_requests r WHERE r.started_at > GREATEST($4::timestamptz, (SELECT MIN(recorded_at) FROM rsi_evidence)) AND ($5::text[] IS NULL OR r.model = ANY($5))
                  AND $6::text IS NOT NULL AND $7::text IS NOT NULL AND ${COLLECTED('r.user_id', 'r.started_at')} AND NOT EXISTS (${guided}) AND ${IN_AUDIENCE('r.user_id', '$8', '$9')}`
            : `SELECT e.task_ref, ${QUESTION} AS question, ${LAST_OUTCOME} AS outcome, TRUE AS counted, MAX(e.ts) AS ended_at
                 FROM rsi_evidence e WHERE e.surface = $1 AND e.ts > $4 AND ${ENDS}
                  AND CASE $6::text WHEN 'model' THEN e.model_id = ANY($5::text[]) WHEN 'agent' THEN e.agent_id = $7::text ELSE e.scope_type = $6 AND e.scope_id = $7::text END AND ${IN_AUDIENCE('e.user_id', '$8', '$9')}
                GROUP BY 1, 2 HAVING NOT bool_or(${GUIDED('$3')})`;
        const result = await this.query<Tally>(tallySql(p.surface, ends, 'NULL'),
            [p.surface, [...o.safetyPolicies], p.id, o.since.toISOString(), o.models && [...o.models], p.scope_type, p.scope_id, p.stage, p.canary_stage]);
        return result.rows[0];
    }

    /** 그동안 쓰인 모델 — 모델군 범위(`qwen3`)에 드는 것을 부르는 쪽이 고른다 */
    async listModels(surface: EvidenceSurface, since: Date): Promise<string[]> {
        const result = await this.query<{ model: string }>(surface === 'chat'
            ? `SELECT DISTINCT model FROM chat_requests WHERE started_at > $1 AND model IS NOT NULL AND $2::text IS NOT NULL`
            : `SELECT DISTINCT model_id AS model FROM rsi_evidence WHERE ts > $1 AND surface = $2 AND model_id IS NOT NULL`, [since.toISOString(), surface]);
        return result.rows.map((r) => r.model);
    }

    async saveObserved(id: string, observed: Observed): Promise<void> {
        await this.query(`UPDATE rsi_promotions SET observed = $2::jsonb WHERE id = $1 AND stage IN ('canary', 'active')`, [id, JSON.stringify(observed)]);
    }
}
