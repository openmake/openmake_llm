/**
 * @module data/repositories/rsi-prediction-repository
 * @description `rsi_outcome_predictions`(251) — 봉인을 열기 전에 적은 예측. 실제 결과는 `rsi_evaluations`(245)의 같은 실행에서 읽는다.
 * 예측의 재료에 봉인 결과가 들어 있으므로 제안기 쪽(src/rsi)은 이 저장소를 쓰지 않는다.
 */
import { BaseRepository } from './base-repository';

/** evaluate — 연다 · audit — 걸렀을 후보를 확인하려고 연다 · override — 사람이 거름을 무시하고 연다 · skip — 평가하지 않는다(거부가 아니다) */
export type PredictionDecision = 'evaluate' | 'audit' | 'override' | 'skip';

export interface OutcomePrediction {
    runId: string;
    candidateId: string;
    candidateHash: string;
    protocolHash: string;
    surfaces: readonly string[];
    predictor: string;
    features: Record<string, number>;
    ruleProbability: number;
    judgeProbability: number | null;
    probability: number;
    decision: PredictionDecision;
    reason: string;
    estimatedTokens: number;
}

export interface PredictionOutcome extends OutcomePrediction {
    /** 봉인 결과 — 열지 않았거나 재지 못했으면 null */
    sealedVerdict: 'improved' | 'regressed' | 'no-change' | null;
}

/** 후보 하나를 한 분할에서 잰 효과와 그 계보 */
export interface MeasuredEffect {
    split: 'pilot' | 'sealed';
    contentKey: string | null;
    rubricId: string | null;
    parentVersion: string | null;
    meanDiff: number;
    ciLow: number;
    ciHigh: number;
}

export interface EvaluationCost {
    /** 분할마다 쓴 토큰(버린 실행 포함) */
    tokens: Record<'pilot' | 'sealed' | 'anchor', number>;
    /** 탐색을 시작한 후보, 봉인을 연 후보, 봉인에서 향상으로 나오고 앵커까지 마쳐 게이트에 올릴 수 있는 후보 */
    candidates: { pilot: number; sealed: number; ready: number };
}

type DbRow = Record<string, unknown>;
const text = (v: unknown): string | null => (v === null ? null : String(v));

export class RsiPredictionRepository extends BaseRepository {
    async record(p: OutcomePrediction): Promise<void> {
        await this.query(
            `INSERT INTO rsi_outcome_predictions (run_id, candidate_id, candidate_hash, protocol_hash, surfaces, predictor, features, rule_probability, judge_probability,
                probability, decision, reason, estimated_tokens)
             VALUES ($1, $2, $3, $4, $5::text[], $6, $7, $8, $9, $10, $11, $12, $13)`,
            [p.runId, p.candidateId, p.candidateHash, p.protocolHash, [...p.surfaces], p.predictor, JSON.stringify(p.features), p.ruleProbability, p.judgeProbability,
                p.probability, p.decision, p.reason, p.estimatedTokens],
        );
    }

    /** 이 표면의 예측과 그 뒤에 나온 봉인 결과 — 오래된 것부터. surfaces 를 생략하면 모두 */
    async listOutcomes(surfaces?: readonly string[]): Promise<PredictionOutcome[]> {
        const r = await this.query<DbRow>(
            `SELECT p.*, CASE WHEN e.status = 'completed' THEN e.verdict END AS sealed_verdict
               FROM rsi_outcome_predictions p LEFT JOIN rsi_evaluations e ON e.run_id = p.run_id AND e.split = 'sealed'
              WHERE $1::text[] IS NULL OR p.surfaces = $1::text[]
              ORDER BY p.id`,
            [surfaces ? [...surfaces] : null],
        );
        return r.rows.map((x) => ({
            runId: String(x.run_id), candidateId: String(x.candidate_id), candidateHash: String(x.candidate_hash), protocolHash: String(x.protocol_hash), surfaces: x.surfaces as string[],
            predictor: String(x.predictor), features: x.features as Record<string, number>, ruleProbability: Number(x.rule_probability),
            judgeProbability: x.judge_probability === null ? null : Number(x.judge_probability), probability: Number(x.probability), decision: x.decision as PredictionDecision,
            reason: String(x.reason), estimatedTokens: Number(x.estimated_tokens), sealedVerdict: x.sealed_verdict as PredictionOutcome['sealedVerdict'],
        }));
    }

    /** 같은 표면의 후보들이 남긴 효과 — 계획에 적은 모델의 끝난 처음 평가만(승격 뒤의 재평가와 연기 시험은 빼고), 후보·분할마다 가장 나중 것 */
    async listEffects(surfaces: readonly string[]): Promise<MeasuredEffect[]> {
        const r = await this.query<DbRow>(
            `SELECT DISTINCT ON (candidate_hash, split) split, protocol->>'contentKey' AS content_key, protocol->>'rubricId' AS rubric_id, protocol->>'parentVersion' AS parent_version,
                    mean_diff, ci_low, ci_high
               FROM rsi_evaluations
              WHERE status = 'completed' AND split IN ('pilot', 'sealed') AND protocol->'surfaces' = $1::jsonb AND protocol->'reevaluation' IS NULL AND protocol->'smoke' IS NULL
                AND model_id = protocol #>> ARRAY[CASE split WHEN 'pilot' THEN 'pilot' ELSE 'holdout' END, 'model', 'id']
              ORDER BY candidate_hash, split, id DESC`,
            [JSON.stringify(surfaces)],
        );
        return r.rows.map((x) => ({
            split: x.split as MeasuredEffect['split'], contentKey: text(x.content_key), rubricId: text(x.rubric_id), parentVersion: text(x.parent_version),
            meanDiff: Number(x.mean_diff), ciLow: Number(x.ci_low), ciHigh: Number(x.ci_high),
        }));
    }

    /** 처음 평가에 쓴 토큰과, 그것으로 게이트에 올릴 수 있게 된 후보의 수 — 승격 뒤의 재평가와 연기 시험은 후보를 찾는 비용이 아니라 뺀다 */
    async cost(): Promise<EvaluationCost> {
        const r = await this.query<DbRow>(
            `SELECT split, SUM(spent_tokens) AS tokens, COUNT(DISTINCT candidate_hash) AS candidates FROM rsi_evaluations
              WHERE protocol->'reevaluation' IS NULL AND protocol->'smoke' IS NULL GROUP BY split`,
        );
        const ready = await this.query<DbRow>(
            `SELECT COUNT(DISTINCT s.candidate_hash) AS n FROM rsi_evaluations s
              WHERE s.split = 'sealed' AND s.status = 'completed' AND s.verdict = 'improved' AND s.safety_delta <= 0
                AND EXISTS (SELECT 1 FROM rsi_evaluations a WHERE a.candidate_hash = s.candidate_hash AND a.split = 'anchor' AND a.status = 'completed')`,
        );
        const of = (split: string, key: 'tokens' | 'candidates'): number => Number(r.rows.find((x) => x.split === split)?.[key] ?? 0);
        return {
            tokens: { pilot: of('pilot', 'tokens'), sealed: of('sealed', 'tokens'), anchor: of('anchor', 'tokens') },
            candidates: { pilot: of('pilot', 'candidates'), sealed: of('sealed', 'candidates'), ready: Number(ready.rows[0].n) },
        };
    }
}
