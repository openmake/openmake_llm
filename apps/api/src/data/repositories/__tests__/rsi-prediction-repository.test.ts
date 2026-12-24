/** 예측 저장소 — 인자의 순서와 돌려주는 모양(DB 없이). 실제 SQL 은 .db.test 가 본다. */
import type { Pool } from 'pg';
import { RsiPredictionRepository, type OutcomePrediction } from '../rsi-prediction-repository';

const setup = (...results: unknown[][]) => {
    const query = jest.fn(async (_sql: string, _params?: unknown[]) => ({ rows: results.shift() ?? [] }));
    return { query, repo: new RsiPredictionRepository({ query } as unknown as Pool) };
};
const prediction: OutcomePrediction = {
    runId: 'r', candidateId: 'c', candidateHash: 'h', protocolHash: 'p', surfaces: ['chat'], predictor: 'rule-v1', features: { pilotEffect: 0.1 }, ruleProbability: 0.3, judgeProbability: null,
    probability: 0.3, decision: 'skip', reason: '낮다', estimatedTokens: 5,
};

test('예측을 적고, 결과와 함께 돌려준다', async () => {
    const { query, repo } = setup([]);
    await repo.record(prediction);
    expect(query.mock.calls[0][1]).toEqual(['r', 'c', 'h', 'p', ['chat'], 'rule-v1', '{"pilotEffect":0.1}', 0.3, null, 0.3, 'skip', '낮다', 5]);
    const row = {
        run_id: 'r', candidate_id: 'c', candidate_hash: 'h', protocol_hash: 'p', surfaces: ['chat'], predictor: 'rule-v1', features: { pilotEffect: 0.1 }, rule_probability: 0.3, judge_probability: null,
        probability: 0.3, decision: 'skip', reason: '낮다', estimated_tokens: '5', sealed_verdict: null,
    };
    const read = setup([row], [row]);
    expect(await read.repo.listOutcomes()).toEqual([{ ...prediction, sealedVerdict: null }]);
    await read.repo.listOutcomes(['agent_task']);
    expect(read.query.mock.calls.map((c) => c[1])).toEqual([[null], [['agent_task']]]);
});

test('비용 — 없는 분할은 0 이다', async () => {
    const { repo } = setup([{ split: 'pilot', tokens: '3000000000', candidates: '7' }], [{ n: '2' }]);
    expect(await repo.cost()).toEqual({ tokens: { pilot: 3_000_000_000, sealed: 0, anchor: 0 }, candidates: { pilot: 7, sealed: 0, ready: 2 } });
});

test('효과 — 표면은 JSON 으로 견주고 숫자로 돌려준다', async () => {
    const { query, repo } = setup([{ split: 'sealed', content_key: 'k', rubric_id: null, parent_version: null, mean_diff: '0.1', ci_low: 0, ci_high: 0.2 }]);
    expect(await repo.listEffects(['chat'])).toEqual([{ split: 'sealed', contentKey: 'k', rubricId: null, parentVersion: null, meanDiff: 0.1, ciLow: 0, ciHigh: 0.2 }]);
    expect(query.mock.calls[0][1]).toEqual(['["chat"]']);
});
