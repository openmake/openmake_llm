/** Pareto 보관 저장소 — 한 트랜잭션에서 잠그고 넣는지, 탐색 조회가 봉인을 고를 수 없는지(DB 없이). 실제 SQL 은 .db.test 가 본다. */
import type { Pool } from 'pg';
import { RsiParetoRepository, type ParetoPoint } from '../rsi-pareto-repository';

const point: ParetoPoint = {
    runId: 'r1', split: 'pilot', candidateId: 'c', candidateHash: 'h', contextKey: 'k',
    context: { split: 'pilot', surfaces: ['chat'], taskTypes: null, excludeStrata: [], modelId: 'm', modelVersion: '1', splitManifestHash: 's', baselinePromptHash: 'b' },
    gains: { accuracy: 0.1, safety: 0, tokens: 0.2, latency: 0 }, headroom: { accuracy: true, safety: false }, eligible: true,
};

function setup(pending: unknown[]) {
    const query = jest.fn(async (sql: string, _params?: unknown[]) => ({ rows: /FROM rsi_evaluations/.test(sql) ? pending : [] }));
    const pool = { query, connect: async () => ({ query, release: jest.fn() }) } as unknown as Pool;
    return { query, repo: new RsiParetoRepository(pool), sent: () => query.mock.calls.map(([sql]) => sql.trim().split(/\s+/).slice(0, 2).join(' ')) };
}

test('잠근 뒤에 읽고, 밀려난 것을 고친 다음 새 점을 넣는다', async () => {
    const { query, repo, sent } = setup([{ protocol: {}, started_at: new Date(0) }]);
    expect(await repo.archivePending(() => point, () => ({ status: 'front', dominatedBy: null, displaced: ['old'] }))).toBe(1);
    expect(sent()).toEqual(['BEGIN', 'SELECT pg_advisory_xact_lock(hashtext($1))', 'SELECT e.*', 'SELECT *', 'UPDATE rsi_pareto_archive', 'INSERT INTO', 'COMMIT']);
    expect(query.mock.calls[4][1]).toEqual(['k', ['old'], 'r1']);
    expect(query.mock.calls[5][1]).toEqual(['r1', 'pilot', 'c', 'h', 'k', JSON.stringify(point.context), 0.1, 0, 0.2, 0, true, false, 'front', null]);
});

test('넣을 것이 없으면 아무것도 쓰지 않는다', async () => {
    const { repo, sent } = setup([]);
    expect(await repo.archivePending(() => point, () => { throw new Error('부르지 않아야 한다'); })).toBe(0);
    expect(sent()).toEqual(['BEGIN', 'SELECT pg_advisory_xact_lock(hashtext($1))', 'SELECT e.*', 'COMMIT']);
});

test.each(['accuracy', 'safety', 'tokens', 'latency'] as const)('%s 를 모르는 점은 넣지 않고 세지도 않는다 — 나머지는 넣는다', async (key) => {
    const { query, repo, sent } = setup([{ protocol: {}, started_at: new Date(0), run_id: 'unknown' }, { protocol: {}, started_at: new Date(0), run_id: 'known' }]);
    const toPoint = ({ runId }: { runId: string }) => ({ ...point, runId, gains: { ...point.gains, ...(runId === 'unknown' ? { [key]: NaN } : {}) } });
    expect(await repo.archivePending(toPoint, () => ({ status: 'front', dominatedBy: null, displaced: [] }))).toBe(1);
    expect(sent().filter((s) => s === 'INSERT INTO')).toHaveLength(1);
    expect(query.mock.calls.flatMap(([sql, params]) => (/INSERT INTO/.test(sql) ? [params?.[0]] : []))).toEqual(['known']);
});

test('탐색 조회는 분할을 인자로 받지 않는다', async () => {
    const { query, repo } = setup([]);
    await repo.listPilot('s');
    expect(query.mock.calls[0]).toEqual([expect.stringContaining("split = 'pilot'"), ['s']]);
});
