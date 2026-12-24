/** editor 비교 저장소 — 인자의 순서와 돌려주는 모양(DB 없이). 실제 SQL 은 .db.test 가 본다. */
import type { Pool } from 'pg';
import { RsiEditorRepository, type EditorEvaluationFinish } from '../rsi-editor-repository';

const finish: EditorEvaluationFinish = {
    status: 'completed', decision: 'keep_frozen', reason: '이득 없음', comparedTargets: 16, advantage: { mean: 0.01, ciLow: -0.02, ciHigh: 0.04 }, violationsDelta: 0,
    editorTokens: { initial: 1, revised: 2 }, spentTokens: 30, targets: [{ id: 't' }],
};

test('끝을 적는다 — 판정하지 못했으면 이득은 비우고, 시작 기록이 없으면 던진다', async () => {
    const query = jest.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [], rowCount: 1 }));
    const repo = new RsiEditorRepository({ query } as unknown as Pool);
    await repo.finish('r', finish);
    expect(query.mock.calls[0][1]).toEqual(['r', 'completed', 'keep_frozen', '이득 없음', 16, 0.01, -0.02, 0.04, 0, '{"initial":1,"revised":2}', 30, '[{"id":"t"}]']);
    await repo.finish('r', { ...finish, status: 'invalid', advantage: null });
    expect(query.mock.calls[1][1]!.slice(5, 8)).toEqual([null, null, null]);
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(repo.finish('r', finish)).rejects.toThrow(/이미 끝난/);
});

test('목록 — 끝나지 않은 비교는 결정이 비어 있다', async () => {
    const createdAt = new Date(0);
    const row = {
        run_id: 'r', initial_editor: 'k1', revised_editor: 'k2', editors: { initial: 'v1', revised: 'v2' }, attempt: 2, status: 'running', decision: null, reason: null, compared_targets: null, mean_advantage: null, ci_low: null, ci_high: null, created_at: createdAt,
    };
    const query = jest.fn(async () => ({ rows: [row, { ...row, status: 'completed', decision: 'keep_frozen', reason: 'x', compared_targets: 16, mean_advantage: 0, ci_low: -1, ci_high: 1 }] }));
    const base = { runId: 'r', initial: { name: 'v1', key: 'k1' }, revised: { name: 'v2', key: 'k2' }, attempt: 2, createdAt };
    expect(await new RsiEditorRepository({ query } as unknown as Pool).list(5)).toEqual([
        { ...base, status: 'running', decision: null, reason: null, comparedTargets: null, advantage: null },
        { ...base, status: 'completed', decision: 'keep_frozen', reason: 'x', comparedTargets: 16, advantage: { mean: 0, ciLow: -1, ciHigh: 1 } },
    ]);
    expect(query).toHaveBeenCalledWith(expect.any(String), [5]);
});
