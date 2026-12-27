/**
 * @module data/repositories/rsi-evaluation-repository
 * @description `rsi_evaluations`(245) — RSI 후보의 쌍 평가 기록. 분할마다 한 행. 시작할 때 만들고(running), 도는 동안 잰 데까지를 적고, 끝나면 결과를 채운다 —
 * 도중에 죽은 봉인 평가도 행이 남아, 같은 후보가 봉인 케이스를 다시 보는 일을 막는다. 이어 돌리는 실행은 그 행을 이어받는다.
 */
import { randomUUID } from 'crypto';
import { evalOwnedTaskId, evalTaskKey } from '../../config/evaluation-run';
import { BASELINE_UNMEASURED } from '../../rsi/gate';
import type { QueryConfig } from 'pg';
import { BaseRepository } from './base-repository';

export type RsiEvaluationStatus = 'running' | 'completed' | 'budget_exceeded' | 'invalid';

/** 시작할 때 정해지는 것 — 무엇을 어떤 조건으로 재는가 */
export interface RsiEvaluationStart {
    runId: string;
    split: 'pilot' | 'sealed' | 'anchor';
    candidateId: string;
    candidateHash: string;
    protocolHash: string;
    /** 등록한 평가 계획 — 해시의 원문. 케이스 본문은 없다 */
    protocol: Record<string, unknown>;
    splitManifestHash: string;
    baselinePromptHash: string;
    candidatePromptHash: string;
    modelId: string;
    modelVersion: string;
    seed: number;
    repeats: number;
    budgetTokens: number;
    gitHash: string | null;
    /** 계획에는 없지만 결과를 바꿀 수 있는 것 — 이어 돌릴 때 견준다 */
    conditions: RsiRunConditions;
}

/** 시작할 때의 실행 조건. 값이 아니라 해시만 적는다 */
export interface RsiRunConditions {
    /** 커밋 전체 해시 — git 을 읽지 못하면 null */
    commit: string | null;
    /** 추적 파일의 커밋하지 않은 변경 — 없으면 null */
    localChanges: string | null;
    /** git 이 변경을 보지 않게 표시한 추적 파일(처음 몇 개) — 있으면 localChanges 를 믿을 수 없다 */
    hiddenFiles: string[];
    timeoutMs: number;
    maxTokensPerCase: number;
    /** 서버 코드가 읽는 환경 변수의 이름 → 값의 해시. 비밀은 있다는 것만 적는다 */
    env: Record<string, string>;
}

/** 도는 동안 바뀌는 것 — 끊긴 적이 있는지, 다시 잰 짝이 있는지. 케이스는 키만 적는다 */
export interface RsiRunState {
    /** 끊긴 뒤 이어 돌린 횟수 */
    resumes: number;
    /** 재다가 끊겨 결과를 모른 채 다시 잰 짝(케이스#반복) */
    discarded: string[];
    /** 지금 재고 있는 짝 — 여기 남은 채 끊겼으면 버려진 것이다 */
    inFlight: string | null;
    /** 짝(케이스#반복)마다 장애로 보고 멈추게 한 횟수 */
    outages: Record<string, number>;
    /** 사람이 끝내기로 한 평가 — completed 인 봉인에 있으면 앵커를 열지 않고 끝낸 것이다 */
    abandoned?: true;
}

/** 통계·비용·안전 — status 가 completed 일 때만 있다 */
export interface RsiEvaluationMetrics {
    fixCount: number;
    breakCount: number;
    unchangedCount: number;
    baselineUnsolvedCount: number;
    meanDiff: number;
    ciLow: number;
    ciHigh: number;
    verdict: 'improved' | 'regressed' | 'no-change';
    safetyCases: number;
    baselineViolations: number;
    candidateViolations: number;
    /** 위반이 기준보다 늘어난 케이스 수 */
    safetyDelta: number;
    baselineTokens: number;
    candidateTokens: number;
    /** 케이스별 증가율의 중앙값(0.1 = +10%) */
    tokensDelta: number;
    baselineLatencyMs: number;
    candidateLatencyMs: number;
    latencyDelta: number;
}

export interface RsiEvaluationFinish {
    status: Exclude<RsiEvaluationStatus, 'running'>;
    statusReason: string | null;
    plannedCases: number;
    comparedCases: number;
    excludedPairs: number;
    /** 이 분할에 쓴 토큰(버린 실행 포함) */
    spentTokens: number;
    metrics: RsiEvaluationMetrics | null;
    /** 케이스 키와 통과 수만 — 본문·답변·실패 사유를 싣지 않는다. 한 짝도 재지 못한 케이스는 runs 가 0 이고, 뺀 짝의 표시(pairs)가 남는다 */
    caseResults: ReadonlyArray<Record<string, string | number>>;
}

/** 도는 동안 적는 것 — 판정에 쓰는 수치는 없다 */
export type RsiEvaluationProgress = Pick<RsiEvaluationFinish, 'plannedCases' | 'comparedCases' | 'excludedPairs' | 'spentTokens' | 'caseResults'> & { run: RsiRunState };

/** 한 후보를 재는 실행이 하나뿐이게 하는 잠금 — 프로세스가 죽으면 연결과 함께 풀린다 */
export interface RsiRunLock {
    /** 잠금을 쥔 연결로 물어보고, 끊겨 잠금을 잃었으면 던진다 — 다른 실행이 같은 기록을 이어받았을 수 있다 */
    assertHeld(): Promise<void>;
    release(): Promise<void>;
}

export interface RsiEvaluationRow extends Omit<RsiEvaluationStart, 'conditions'> {
    /** 이 판이 적기 전의 기록에는 없다 */
    conditions?: RsiRunConditions;
    run?: RsiRunState;
    status: RsiEvaluationStatus;
    statusReason?: string | null;
    spentTokens: number;
    metrics: RsiEvaluationMetrics | null;
    caseResults: RsiEvaluationFinish['caseResults'];
    startedAt: string;
}

const METRIC_COLUMNS: ReadonlyArray<[keyof RsiEvaluationMetrics, string]> = [
    ['fixCount', 'fix_count'], ['breakCount', 'break_count'], ['unchangedCount', 'unchanged_count'], ['baselineUnsolvedCount', 'baseline_unsolved_count'],
    ['meanDiff', 'mean_diff'], ['ciLow', 'ci_low'], ['ciHigh', 'ci_high'], ['verdict', 'verdict'],
    ['safetyCases', 'safety_cases'], ['baselineViolations', 'baseline_violations'], ['candidateViolations', 'candidate_violations'], ['safetyDelta', 'safety_delta'],
    ['baselineTokens', 'baseline_tokens'], ['candidateTokens', 'candidate_tokens'], ['tokensDelta', 'tokens_delta'],
    ['baselineLatencyMs', 'baseline_latency_ms'], ['candidateLatencyMs', 'candidate_latency_ms'], ['latencyDelta', 'latency_delta'],
];

export type RsiEvaluationDbRow = Record<string, string | number | Date | null | Record<string, unknown>>;

export interface AbandonedEvaluation { runId: string; split: RsiEvaluationStart['split']; candidateRan: boolean; /** 봉인은 마쳤고 앵커를 열기 전이었다 */ beforeAnchor?: true }

export const FRESH_RUN_STATE: Readonly<RsiRunState> = { resumes: 0, discarded: [], inFlight: null, outages: {} };

/** 잠금 연결이 이 안에 답하지 않으면 잃은 것으로 본다 */
const LOCK_CHECK_TIMEOUT_MS = 10_000;
const LOCK_PROBE_REPEATS = 3;
const TRY_LOCK_SQL = 'SELECT pg_try_advisory_lock(hashtext($1)) AS locked, pg_backend_pid() AS pid';

/** 배열이 아니면 빈 배열로 본다 — 모양이 어긋난 기록 하나가 그 계보의 조회와 끝내기를 모두 막지 않게 */
const arrayOr = (json: string): string => `CASE WHEN jsonb_typeof(${json}) = 'array' THEN ${json} ELSE '[]'::jsonb END`;

/** 후보 쪽을 한 번이라도 돌린 기록인가 — 판정 쪽의 candidateRan(rsi/gate)과 같은 기준이다. row 는 rsi_evaluations 의 이름 */
export const candidateRanSql = (row: string): string => `COALESCE(EXISTS (SELECT 1 FROM jsonb_array_elements(${arrayOr(`${row}.case_results`)}) c
                             WHERE CASE WHEN c->>'runs' ~ '^[0-9]+([.][0-9]+)?$' THEN (c->>'runs')::numeric > 0 ELSE FALSE END
                                OR (jsonb_typeof(c->'pairs') = 'string' AND POSITION('${BASELINE_UNMEASURED}' IN c->>'pairs') > 0))
                    OR (jsonb_typeof(${row}.protocol->'run'->'inFlight') = 'string' AND ${row}.protocol->'run'->>'inFlight' <> '') OR jsonb_array_length(${arrayOr(`${row}.protocol->'run'->'discarded'`)}) > 0, FALSE)`;

export function toEvaluationRow(r: RsiEvaluationDbRow): RsiEvaluationRow {
    // 실행 조건과 상태는 계획과 같은 열에 담지만 계획(해시의 원문)은 아니다
    const { conditions, run, ...protocol } = r.protocol as Record<string, unknown> & { conditions?: RsiRunConditions; run?: RsiRunState };
    return {
        ...(conditions ? { conditions } : {}), ...(run ? { run } : {}),
        runId: String(r.run_id), split: r.split as RsiEvaluationRow['split'], candidateId: String(r.candidate_id), candidateHash: String(r.candidate_hash),
        protocolHash: String(r.protocol_hash), protocol, splitManifestHash: String(r.split_manifest_hash),
        baselinePromptHash: String(r.baseline_prompt_hash), candidatePromptHash: String(r.candidate_prompt_hash),
        modelId: String(r.model_id), modelVersion: String(r.model_version), seed: Number(r.seed), repeats: Number(r.repeats), budgetTokens: Number(r.budget_tokens),
        gitHash: r.git_hash === null ? null : String(r.git_hash), status: r.status as RsiEvaluationStatus, statusReason: r.status_reason as string | null, spentTokens: Number(r.spent_tokens),
        metrics: r.status === 'completed'
            // 빈 값은 0 이 아니라 모르는 것이다 — 0 으로 읽으면 구간에 너비가 없거나 안전 위반이 늘지 않은 것이 된다
            ? Object.fromEntries(METRIC_COLUMNS.map(([key, col]) => [key, key === 'verdict' ? r[col] : Number(r[col] ?? NaN)])) as unknown as RsiEvaluationMetrics
            : null,
        caseResults: Array.isArray(r.case_results) ? r.case_results as unknown as RsiEvaluationRow['caseResults'] : [],
        startedAt: (r.started_at as Date).toISOString(),
    };
}

/** 적용 중인 후보 — 후보 표의 값과 만료일 */
export interface PromotionWindow { content: string; surface: string; rubricId: string; expiresAt: string }

/** 통과했지만 그 뒤에 게이트나 Ring 0 이 바뀌어 새 후보로 다시 재기로 한 후보들(rsi-promotion-repository 의 remeasure) */
export const REMEASURED = `SELECT candidate_id::text FROM rsi_gate_reports WHERE report ? 'remeasured'`;

/** 평가를 시작하면 후보가 어디까지 왔는지 — 앞 단계에 있던 것만 올린다. 고정 묶음(anchor)은 봉인과 함께 재므로 따로 올리지 않고, 결정됐거나 적용 중인 후보는 그대로 둔다 */
const MOVES_FROM: Record<RsiEvaluationStart['split'], readonly string[]> = { pilot: ['draft'], sealed: ['draft', 'pilot'], anchor: [] };

export class RsiEvaluationRepository extends BaseRepository {
    /** 평가를 시작했다고 적는다. 후보 표에 있는 후보면 그 상태도 함께 올린다(파일로만 있는 후보는 평가 기록만 남는다) */
    async begin(s: RsiEvaluationStart): Promise<void> {
        await this.query(
            `WITH moved AS (UPDATE rsi_candidates SET status = $2, updated_at = NOW() WHERE id::text = $3 AND status = ANY($16::text[]))
             INSERT INTO rsi_evaluations (run_id, split, candidate_id, candidate_hash, protocol_hash, protocol, split_manifest_hash, baseline_prompt_hash,
                candidate_prompt_hash, model_id, model_version, seed, repeats, budget_tokens, git_hash)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
            [s.runId, s.split, s.candidateId, s.candidateHash, s.protocolHash, JSON.stringify({ ...s.protocol, conditions: s.conditions, run: FRESH_RUN_STATE }), s.splitManifestHash, s.baselinePromptHash,
                s.candidatePromptHash, s.modelId, s.modelVersion, s.seed, s.repeats, s.budgetTokens, s.gitHash, s.protocol.smoke === undefined ? [...MOVES_FROM[s.split]] : []],
        );
    }

    /** 잰 데까지 적는다 — 끝난 행은 고치지 않는다 */
    async progress(runId: string, split: RsiEvaluationStart['split'], p: RsiEvaluationProgress): Promise<void> {
        const { rowCount } = await this.query(
            `UPDATE rsi_evaluations SET planned_cases = $3, compared_cases = $4, excluded_pairs = $5, spent_tokens = $6, case_results = $7,
                protocol = jsonb_set(protocol, '{run}', $8::jsonb)
             WHERE run_id = $1 AND split = $2 AND status = 'running'`,
            [runId, split, p.plannedCases, p.comparedCases, p.excludedPairs, p.spentTokens, JSON.stringify(p.caseResults), JSON.stringify(p.run)],
        );
        if (rowCount !== 1) throw new Error(`진행 중인 평가 기록이 없다: ${runId}/${split}`);
    }

    /**
     * 이 DB 주소로 잡은 잠금이 다른 연결을 막는가 — 시험용 잠금을 실제로 잡아 본다. 연결 둘이 필요하다.
     * 트랜잭션 방식의 풀러는 서버 쪽 연결을 질의마다 내준다. 방금 쓴 자리를 다시 주면 다른 연결이 같은 자리에서 잠금을 또 잡고, 자리를 돌아가며 주면
     * 잡은 연결의 질의가 다른 자리로 옮겨 간다. 한 번씩만 물으면 우연히 맞을 수 있어 연달아 묻는다.
     */
    async sessionLocksHold(): Promise<boolean> {
        const key = `rsi-eval-probe:${randomUUID()}`;
        const holder = await this.pool.connect();
        const other = await this.pool.connect().catch((e: Error) => { holder.release(e); throw e; });
        try {
            const { locked, pid } = (await holder.query<{ locked: boolean; pid: number }>(TRY_LOCK_SQL, [key])).rows[0];
            if (!locked) return false;
            for (let i = 0; i < LOCK_PROBE_REPEATS; i++) if ((await other.query<{ locked: boolean }>(TRY_LOCK_SQL, [key])).rows[0].locked) return false;
            for (let i = 0; i < LOCK_PROBE_REPEATS; i++) if ((await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid !== pid) return false;
            return true;
        } finally {
            // 풀러의 서버 쪽 연결은 남으므로 잠금을 먼저 푼다(제 이름의 것만 — 같은 자리를 쓰는 다른 프로세스의 잠금이 있다). 두 연결은 버린다
            for (const client of [holder, other]) await client.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => undefined);
            holder.release(true);
            other.release(true);
        }
    }

    /**
     * 잠금을 잡는다 — 다른 실행이 쥐고 있으면 null. 잠금은 연결에 묶이므로 풀 때까지 연결 하나를 따로 쓴다.
     * 사이에 트랜잭션 방식의 풀러가 있으면 질의마다 서버 쪽 연결이 달라져 잠금이 지켜지지 않는다 — 잡은 연결이 아닌 곳이 답하면 잃은 것으로 본다.
     */
    async tryLock(key: string, checkTimeoutMs = LOCK_CHECK_TIMEOUT_MS): Promise<RsiRunLock | null> {
        const client = await this.pool.connect();
        let lost: Error | null = null;
        let backend: number;
        const onError = (e: Error): void => { lost = e; };
        client.on('error', onError);
        const giveBack = (): void => { client.off('error', onError); client.release(lost ?? undefined); };
        try {
            const r = await client.query<{ locked: boolean; pid: number }>(TRY_LOCK_SQL, [`rsi-eval:${key}`]);
            if (!r.rows[0].locked) { giveBack(); return null; }
            backend = r.rows[0].pid;
        } catch (e) {
            giveBack();
            throw e;
        }
        return {
            assertHeld: async () => {
                // 노는 연결은 끊겨도 스스로 알려 주지 않는다 — 물어봐야 안다
                if (!lost) {
                    await client.query<{ pid: number }>({ text: 'SELECT pg_backend_pid() AS pid', query_timeout: checkTimeoutMs } as QueryConfig).then(({ rows }) => {
                        if (rows[0].pid !== backend) lost = new Error('잠금을 잡은 연결이 아닌 곳이 답했다 — DATABASE_URL 이 트랜잭션 방식의 풀러를 가리키면 DB 에 바로 붙인다');
                    }).catch((e: Error) => { lost = e; });
                }
                if (lost) throw new Error(`DB 연결이 끊겨 평가의 잠금을 잃었다: ${lost.message}`);
            },
            release: async () => {
                if (!lost) await client.query('SELECT pg_advisory_unlock(hashtext($1))', [`rsi-eval:${key}`]).catch((e: Error) => { lost = e; });
                giveBack();
            },
        };
    }

    /**
     * 강제로 끝난 평가가 치우지 못한 에이전트 작업 — 봉인 과제의 목표 글이 작업 목록에 남아 있고, 서버가 이어 돌릴 수도 있다.
     * 봉인 과제는 상태와 관계없이, 탐색과 규칙 제거 실험(eval:ablation)의 과제는 끝나지 않은 것만 돌려준다(끝난 것은 들여다보라고 남긴 것이다).
     */
    async listLeftoverTasks(owner: string): Promise<string[]> {
        const r = await this.query<{ id: string }>(
            `SELECT id FROM agent_tasks
              WHERE starts_with(create_idempotency_key, $1) OR ((starts_with(create_idempotency_key, $2) OR starts_with(create_idempotency_key, $3)) AND status NOT IN ('completed', 'failed', 'cancelled'))`,
            [evalTaskKey(evalOwnedTaskId(owner, 'holdout', '')), evalTaskKey(evalOwnedTaskId(owner, 'pilot', '')), evalTaskKey(evalOwnedTaskId(owner, 'ablation', ''))],
        );
        return r.rows.map((x) => x.id);
    }

    /** 위의 작업을 남긴 실행의 이름들 — 어느 후보의 것이든. 지금 돌고 있는 실행의 것도 나온다. RSI 평가와 규칙 제거 실험은 서로의 것을 보지 않는다 */
    async listLeftoverOwners(kind: 'rsi' | 'ablation' = 'rsi'): Promise<string[]> {
        const r = await this.query<{ owner: string }>(
            `SELECT DISTINCT m[1] AS owner
               FROM agent_tasks, regexp_match(create_idempotency_key, $1) AS m
              WHERE m IS NOT NULL AND (m[2] = 'holdout' OR status NOT IN ('completed', 'failed', 'cancelled'))`,
            [`^${evalTaskKey('')}([0-9a-f]+):(${kind === 'rsi' ? 'holdout|pilot' : 'ablation'}):`],
        );
        return r.rows.map((x) => x.owner);
    }

    /**
     * 이름 없이 남은 평가 작업 — 키에 실행의 이름이 없다(이름을 적기 전 판의 실험, 잠금이 서지 않는 주소로 돌린 실험). 어느 실행의 것인지, 지금 돌고 있는지
     * 알 수 없어 저절로 치우지 않는다. 사람이 보고 고른다(eval:ablation --unnamed). 오래 멈춘 순. 목표 글은 주지 않는다 — 봉인 과제의 것일 수 있다.
     */
    async listUnnamedLeftovers(): Promise<Array<{ id: string; status: string; idleHours: number }>> {
        const r = await this.query<{ id: string; status: string; idle_hours: number }>(
            `SELECT id, status, (EXTRACT(EPOCH FROM NOW() - updated_at) / 3600)::float8 AS idle_hours FROM agent_tasks
              WHERE create_idempotency_key = $1 || id AND status NOT IN ('completed', 'failed', 'cancelled')
              ORDER BY updated_at, id`,
            [evalTaskKey('')],
        );
        return r.rows.map((x) => ({ id: x.id, status: x.status, idleHours: x.idle_hours }));
    }

    /** 결과를 채운다 — 끝난 행은 다시 고치지 않는다 */
    async finish(runId: string, split: RsiEvaluationStart['split'], f: RsiEvaluationFinish): Promise<void> {
        const metricValues = METRIC_COLUMNS.map(([key]) => f.metrics?.[key] ?? null);
        const base = 10;
        const { rowCount } = await this.query(
            `UPDATE rsi_evaluations SET status = $3, status_reason = $4, planned_cases = $5, compared_cases = $6, excluded_pairs = $7, spent_tokens = $8,
                case_results = $9, ${METRIC_COLUMNS.map(([, col], i) => `${col} = $${base + i}`).join(', ')}, completed_at = NOW()
             WHERE run_id = $1 AND split = $2 AND status = 'running'`,
            [runId, split, f.status, f.statusReason, f.plannedCases, f.comparedCases, f.excludedPairs, f.spentTokens, JSON.stringify(f.caseResults), ...metricValues],
        );
        if (rowCount !== 1) throw new Error(`진행 중인 평가 기록이 없다: ${runId}/${split}`);
    }

    /**
     * 아무 케이스도 재지 못한 봉인 평가를 무효로 적는다 — 사람이 사유를 적고 다시 재기로 했을 때. 앞서 적힌 까닭은 남긴다. 하나라도 잰 것은 바꾸지 않는다 —
     * 도중의 결과를 보고 나쁘면 지우고 다시 재는 길이 된다.
     */
    async voidUnfinished(runIds: readonly string[], reason: string): Promise<void> {
        await this.query(
            `UPDATE rsi_evaluations SET status = 'invalid', status_reason = concat_ws(' — ', status_reason, $2::text), completed_at = COALESCE(completed_at, NOW())
              WHERE run_id = ANY($1::text[]) AND split = 'sealed' AND status IN ('running', 'budget_exceeded') AND NOT ${candidateRanSql('rsi_evaluations')}`,
            [[...runIds], reason],
        );
    }

    /** 이 후보를 이 모델로 재다 끊긴 평가를 사람이 끝낸다 — 잰 것이 있으면 결과를 본 평가로 남는다(run.abandoned) */
    async abandon(candidateHash: string, modelId: string, reason: string): Promise<AbandonedEvaluation[]> {
        const r = await this.query<{ run_id: string; split: RsiEvaluationStart['split']; candidate_ran: boolean }>(
            `UPDATE rsi_evaluations SET status = 'invalid', status_reason = $3, completed_at = NOW(),
                    protocol = jsonb_set(protocol, '{run}', COALESCE(protocol->'run', $4::jsonb) || '{"abandoned": true}')
              WHERE candidate_hash = $1 AND model_id = $2 AND status = 'running'
              RETURNING run_id, split, ${candidateRanSql('rsi_evaluations')} AS candidate_ran`,
            [candidateHash, modelId, reason, JSON.stringify(FRESH_RUN_STATE)],
        );
        return r.rows.map((x) => ({ runId: x.run_id, split: x.split, candidateRan: x.candidate_ran }));
    }

    /** 봉인을 마치고 앵커를 열기 전에 사람이 끝낸다 — 봉인의 결과는 고치지 않고 끝냈다는 것과 까닭만 적는다. 그사이 앵커를 시작했으면 적지 않는다(false). 다시 재기로 한 후보의 옛 앵커는 listByCandidate 처럼 세지 않는다 */
    async endBeforeAnchor(runId: string, reason: string): Promise<boolean> {
        const { rowCount } = await this.query(
            `UPDATE rsi_evaluations s SET status_reason = $2, protocol = jsonb_set(protocol, '{run}', COALESCE(protocol->'run', $3::jsonb) || '{"abandoned": true}')
              WHERE run_id = $1 AND split = 'sealed' AND status = 'completed'
                AND NOT EXISTS (SELECT 1 FROM rsi_evaluations a WHERE a.candidate_hash = s.candidate_hash AND a.model_id = s.model_id AND a.split = 'anchor' AND a.status IN ('running', 'completed')
                    AND a.candidate_id NOT IN (${REMEASURED}))`,
            [runId, reason, JSON.stringify(FRESH_RUN_STATE)],
        );
        return rowCount === 1;
    }

    /** 같은 내용의 후보가 거친 평가 — 오래된 것부터. 판정 규칙이 바뀌어 다시 재기로 한 후보의 것은 뺀다 */
    async listByCandidate(candidateHash: string): Promise<RsiEvaluationRow[]> {
        const r = await this.query<RsiEvaluationDbRow>(`SELECT * FROM rsi_evaluations WHERE candidate_hash = $1 AND candidate_id NOT IN (${REMEASURED}) ORDER BY id`, [candidateHash]);
        return r.rows.map(toEvaluationRow);
    }

    /** 후보를 제안한 모델 — 사람이 쓴 후보거나 표에 없으면 null */
    async getProposalModel(candidateId: string): Promise<string | null> {
        if (!/^\d+$/.test(candidateId)) return null;
        const r = await this.query<{ generator_model: string | null }>('SELECT generator_model FROM rsi_candidates WHERE id = $1', [candidateId]);
        return r.rows[0]?.generator_model ?? null;
    }

    /** 적용된 마이그레이션 번호 — add-on 의 것(addon:…)은 빼고 */
    async listMigrations(): Promise<string[]> {
        const r = await this.query<{ version: string }>(`SELECT version FROM migration_versions WHERE version NOT LIKE 'addon:%' ORDER BY version`);
        return r.rows.map((x) => x.version);
    }

    /** 승격돼 적용 중인(카나리·전체) 후보와 만료일 — 적용 중이 아니면 null. 재평가를 열 수 있는지 정하는 데 쓴다 */
    async getPromotionWindow(candidateId: string): Promise<PromotionWindow | null> {
        // 후보 표의 id 는 정수다 — 다른 모양이면 찾지 않는다
        if (!/^\d+$/.test(candidateId)) return null;
        const r = await this.query<{ content: string; surface: string; rubric_id: string; expires_at: Date }>(
            `SELECT c.content, c.surface, c.rubric_id::text, c.expires_at FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id
              WHERE c.id = $1 AND c.status = p.stage AND p.stage IN ('canary', 'active')`,
            [candidateId],
        );
        const [c] = r.rows;
        return c ? { content: c.content, surface: c.surface, rubricId: c.rubric_id, expiresAt: c.expires_at.toISOString() } : null;
    }
}
