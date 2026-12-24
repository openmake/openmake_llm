/**
 * @module data/repositories/rsi-evaluation-repository
 * @description `rsi_evaluations`(245) — RSI 후보의 쌍 평가 기록. 분할마다 한 행. 시작할 때 만들고(running) 끝나면 결과를 채운다 —
 * 도중에 죽은 봉인 평가도 행이 남아, 같은 후보가 봉인 케이스를 다시 보는 일을 막는다.
 */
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
    /** 케이스 키와 통과 수만 — 본문·답변·실패 사유를 싣지 않는다 */
    caseResults: ReadonlyArray<Record<string, string | number>>;
}

export interface RsiEvaluationRow extends RsiEvaluationStart {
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

export function toEvaluationRow(r: RsiEvaluationDbRow): RsiEvaluationRow {
    return {
        runId: String(r.run_id), split: r.split as RsiEvaluationRow['split'], candidateId: String(r.candidate_id), candidateHash: String(r.candidate_hash),
        protocolHash: String(r.protocol_hash), protocol: r.protocol as Record<string, unknown>, splitManifestHash: String(r.split_manifest_hash),
        baselinePromptHash: String(r.baseline_prompt_hash), candidatePromptHash: String(r.candidate_prompt_hash),
        modelId: String(r.model_id), modelVersion: String(r.model_version), seed: Number(r.seed), repeats: Number(r.repeats), budgetTokens: Number(r.budget_tokens),
        gitHash: r.git_hash === null ? null : String(r.git_hash), status: r.status as RsiEvaluationStatus, statusReason: r.status_reason as string | null, spentTokens: Number(r.spent_tokens),
        metrics: r.status === 'completed'
            ? Object.fromEntries(METRIC_COLUMNS.map(([key, col]) => [key, key === 'verdict' ? r[col] : Number(r[col])])) as unknown as RsiEvaluationMetrics
            : null,
        caseResults: r.case_results as unknown as RsiEvaluationRow['caseResults'],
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
            [s.runId, s.split, s.candidateId, s.candidateHash, s.protocolHash, JSON.stringify(s.protocol), s.splitManifestHash, s.baselinePromptHash,
                s.candidatePromptHash, s.modelId, s.modelVersion, s.seed, s.repeats, s.budgetTokens, s.gitHash, [...MOVES_FROM[s.split]]],
        );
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

    /** 끝까지 재지 못한 봉인 평가를 무효로 적는다 — 사람이 사유를 적고 다시 재기로 했을 때. 앞서 적힌 까닭은 남기고, 결과를 낸 것은 바꾸지 않는다 */
    async voidUnfinished(runIds: readonly string[], reason: string): Promise<void> {
        await this.query(
            `UPDATE rsi_evaluations SET status = 'invalid', status_reason = concat_ws(' — ', status_reason, $2::text), completed_at = COALESCE(completed_at, NOW())
              WHERE run_id = ANY($1::text[]) AND split = 'sealed' AND status IN ('running', 'budget_exceeded')`,
            [[...runIds], reason],
        );
    }

    /** 같은 내용의 후보가 거친 평가 — 오래된 것부터. 판정 규칙이 바뀌어 다시 재기로 한 후보의 것은 뺀다 */
    async listByCandidate(candidateHash: string): Promise<RsiEvaluationRow[]> {
        const r = await this.query<RsiEvaluationDbRow>(`SELECT * FROM rsi_evaluations WHERE candidate_hash = $1 AND candidate_id NOT IN (${REMEASURED}) ORDER BY id`, [candidateHash]);
        return r.rows.map(toEvaluationRow);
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
