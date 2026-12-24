/** 쌍 평가 기록 저장소 — 값의 순서와 돌려주는 모양(DB 없이). 실제 SQL 은 .db.test 가 본다. */
import type { Pool } from 'pg';
import { RsiEvaluationRepository, type RsiEvaluationFinish, type RsiEvaluationMetrics } from '../rsi-evaluation-repository';

const repoWith = (result: { rows?: unknown[]; rowCount?: number }) => {
    const query = jest.fn().mockResolvedValue({ rows: [], rowCount: 1, ...result });
    return { query, repo: new RsiEvaluationRepository({ query } as unknown as Pool) };
};
const metrics: RsiEvaluationMetrics = {
    fixCount: 1, breakCount: 2, unchangedCount: 3, baselineUnsolvedCount: 4, meanDiff: 0.5, ciLow: 0.1, ciHigh: 0.9, verdict: 'improved', safetyCases: 5, baselineViolations: 6,
    candidateViolations: 7, safetyDelta: 8, baselineTokens: 9, candidateTokens: 10, tokensDelta: 0.11, baselineLatencyMs: 12, candidateLatencyMs: 13, latencyDelta: 0.14,
};
const finish: RsiEvaluationFinish = { status: 'completed', statusReason: null, plannedCases: 6, comparedCases: 6, excludedPairs: 0, spentTokens: 19, metrics, caseResults: [{ key: 'd:a', runs: 1 }] };

test('결과의 값마다 자리 번호와 열이 맞는다', async () => {
    const { query, repo } = repoWith({});
    await repo.finish('r1', 'sealed', finish);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    const at = (column: string): unknown => params[Number(new RegExp(`\\b${column} = \\$(\\d+)`).exec(sql)?.[1]) - 1];
    expect([at('run_id'), at('split'), at('status'), at('spent_tokens'), at('fix_count'), at('mean_diff'), at('verdict'), at('safety_delta'), at('latency_delta')])
        .toEqual(['r1', 'sealed', 'completed', 19, 1, 0.5, 'improved', 8, 0.14]);
    expect(Math.max(...[...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))).toBe(params.length);
});

test('판정이 없는 평가는 통계를 비워 둔다', async () => {
    const { query, repo } = repoWith({});
    await repo.finish('r1', 'pilot', { ...finish, status: 'budget_exceeded', statusReason: '예산', metrics: null });
    expect((query.mock.calls[0][1] as unknown[]).slice(9)).toEqual(Object.keys(metrics).map(() => null));
});

test('진행 중인 행이 없으면 던진다 — 끝난 평가를 덮어쓰지 않는다', async () => {
    await expect(repoWith({ rowCount: 0 }).repo.finish('r1', 'sealed', finish)).rejects.toThrow('r1/sealed');
});
