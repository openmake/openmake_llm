/**
 * RSI 예측 리포트 CLI.
 *
 *   npm run eval:rsi:predictions     # 봉인 결과를 얼마나 맞혔나, 거르기 시작했나, 게이트에 올릴 후보 하나에 토큰이 얼마나 들었나
 *
 * 모델을 부르지 않는다. 전제: .env 의 DATABASE_URL, 마이그레이션 245·251.
 *
 * @module evaluation/rsi/run-rsi-predictions
 */
import * as path from 'path';

if (require.main === module) require('dotenv').config({ path: path.resolve(__dirname, '../../../../../.env'), quiet: true });

import type { EvaluationCost, PredictionOutcome } from '../../data/repositories/rsi-prediction-repository';
import { isTrusted, scorePredictions, type PredictionScore } from './outcome-prediction';
import { isCurrentPredictor } from './outcome-filter';
import { RSI_PREDICTION } from './settings';

const percent = (x: number): string => `${(x * 100).toFixed(1)}%`;

const scoreLine = (name: string, s: PredictionScore | null): string => (s
    ? `  ${name}: 결과 ${s.outcomes}건 · 향상 ${percent(s.baseRate)} · Brier ${s.brier.toFixed(3)} · 평균만 말할 때보다 ${s.skill >= 0 ? '+' : ''}${s.skill.toFixed(2)}`
        + ` · 문턱 위 ${s.kept.improved}/${s.kept.improved + s.kept.notImproved} 향상, 문턱 아래 ${s.dropped.improved}/${s.dropped.improved + s.dropped.notImproved} 향상`
    : `  ${name}: 아직 결과가 없다`);

/** PURE: 사람이 읽는 리포트 */
export function renderPredictions(rows: readonly PredictionOutcome[], cost: EvaluationCost): string[] {
    // 거르기 시작하는지는 표면과 예측기마다 따로 정해진다
    const groups = new Map<string, PredictionOutcome[]>();
    for (const r of rows.filter((x) => isCurrentPredictor(x.predictor))) {
        const name = `${r.surfaces.join('·')} · ${r.predictor}`;
        groups.set(name, [...(groups.get(name) ?? []), r]);
    }
    // 같은 후보를 다시 물었거나 나중에 사람이 열었을 수 있다 — 후보마다 마지막 결정만 센다
    const latest = [...new Map(rows.map((r) => [r.candidateHash, r])).values()];
    const skipped = latest.filter((r) => r.decision === 'skip');
    const spent = cost.tokens.pilot + cost.tokens.sealed + cost.tokens.anchor;
    return [
        `예측한 후보 ${latest.length}개 — 봉인을 연 것 ${latest.length - skipped.length}개, 평가 안 함 ${skipped.length}개(거부가 아니다)`,
        ...[...groups].flatMap(([g, mine]) => {
            const score = scorePredictions(mine, (r) => r.probability);
            const low = score ? score.dropped.improved + score.dropped.notImproved : 0;
            return [
                `[${g}] ${isTrusted(score) ? '거르는 중' : `거르지 않음 — 확률이 ${percent(RSI_PREDICTION.skipBelow)} 아래인 후보의 결과 ${low}/${RSI_PREDICTION.minLowOutcomes}건, 놓친 비율 ${percent(score?.missRate ?? 0)}(${percent(RSI_PREDICTION.maxMissRate)} 이하여야 한다)`}`,
                scoreLine('합친 확률', score), scoreLine('규칙만', scorePredictions(mine, (r) => r.ruleProbability)), scoreLine('LLM 판정만', scorePredictions(mine, (r) => r.judgeProbability)),
            ];
        }),
        `비용: 탐색 ${cost.tokens.pilot.toLocaleString('en-US')} · 봉인 ${cost.tokens.sealed.toLocaleString('en-US')} · 앵커 ${cost.tokens.anchor.toLocaleString('en-US')} 토큰`
            + ` · 걸러서 아낀 어림 ${skipped.reduce((n, r) => n + r.estimatedTokens, 0).toLocaleString('en-US')}`,
        `후보: 탐색 ${cost.candidates.pilot} → 봉인 ${cost.candidates.sealed} → 게이트에 올릴 수 있음 ${cost.candidates.ready}`
            + ` · 하나에 ${cost.candidates.ready ? `${Math.round(spent / cost.candidates.ready).toLocaleString('en-US')} 토큰` : '아직 셀 수 없음'}`,
    ];
}

async function main(): Promise<void> {
    if (!process.env.DATABASE_URL) throw new Error('평가 기록을 읽으려면 DATABASE_URL 이 필요합니다');
    const { Pool } = await import('pg');
    const { RsiPredictionRepository } = await import('../../data/repositories/rsi-prediction-repository');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    try {
        const repo = new RsiPredictionRepository(pool);
        for (const line of renderPredictions(await repo.listOutcomes(), await repo.cost())) console.log(line);
    } finally {
        await pool.end();
    }
}

if (require.main === module) {
    main().catch((e) => {
        console.error('[eval-rsi-predictions] 실패:', e instanceof Error ? e.message : e);
        process.exit(1);
    });
}
