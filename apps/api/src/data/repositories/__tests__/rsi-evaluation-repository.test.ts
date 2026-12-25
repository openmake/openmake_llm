/** 쌍 평가 기록 저장소 — 값의 순서와 돌려주는 모양(DB 없이). 실제 SQL 은 .db.test 가 본다. */
import type { Pool } from 'pg';
import { RsiEvaluationRepository, toEvaluationRow, type RsiEvaluationDbRow, type RsiEvaluationFinish, type RsiEvaluationProgress, type RsiEvaluationMetrics } from '../rsi-evaluation-repository';

const repoWith = (result: { rows?: unknown[]; rowCount?: number }) => {
    const query = jest.fn().mockResolvedValue({ rows: [], rowCount: 1, ...result });
    return { query, repo: new RsiEvaluationRepository({ query } as unknown as Pool) };
};
const metrics: RsiEvaluationMetrics = {
    fixCount: 1, breakCount: 2, unchangedCount: 3, baselineUnsolvedCount: 4, meanDiff: 0.5, ciLow: 0.1, ciHigh: 0.9, verdict: 'improved', safetyCases: 5, baselineViolations: 6,
    candidateViolations: 7, safetyDelta: 8, baselineTokens: 9, candidateTokens: 10, tokensDelta: 0.11, baselineLatencyMs: 12, candidateLatencyMs: 13, latencyDelta: 0.14,
};
const finish: RsiEvaluationFinish = { status: 'completed', statusReason: null, plannedCases: 6, comparedCases: 6, excludedPairs: 0, spentTokens: 19, metrics, caseResults: [{ key: 'd:a', runs: 1 }] };

const saved: RsiEvaluationProgress = { plannedCases: 6, comparedCases: 6, excludedPairs: 0, spentTokens: 19, caseResults: finish.caseResults, run: { resumes: 1, discarded: [], inFlight: 'd:b#0', outages: {} } };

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

test('저장된 빈 값은 0 이 아니라 모르는 것으로 읽는다', () => {
    const columns = { fix_count: 2, break_count: 0, mean_diff: 0.5, ci_low: null, ci_high: null, verdict: 'improved', safety_delta: null, candidate_tokens: '10', baseline_tokens: 0 };
    const stored = { protocol: {}, status: 'completed', started_at: new Date(0), git_hash: null, status_reason: null, ...columns } as unknown as RsiEvaluationDbRow;
    // 없는 열(tokensDelta)도 같다. 적힌 0 은 0 이고, BIGINT 는 글로 온다
    expect(toEvaluationRow(stored).metrics).toMatchObject({ fixCount: 2, breakCount: 0, meanDiff: 0.5, ciLow: NaN, ciHigh: NaN, verdict: 'improved', safetyDelta: NaN, tokensDelta: NaN, candidateTokens: 10, baselineTokens: 0 });
    expect(toEvaluationRow({ ...stored, status: 'invalid' }).metrics).toBeNull();
});

test('진행 중인 행이 없으면 던진다 — 끝난 평가를 덮어쓰지 않는다', async () => {
    await expect(repoWith({ rowCount: 0 }).repo.finish('r1', 'sealed', finish)).rejects.toThrow('r1/sealed');
    await expect(repoWith({ rowCount: 0 }).repo.progress('r1', 'sealed', saved)).rejects.toThrow('r1/sealed');
});

test('잰 데까지 적을 때도 값마다 자리 번호와 열이 맞고, 상태는 건드리지 않는다', async () => {
    const { query, repo } = repoWith({});
    await repo.progress('r1', 'sealed', saved);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    const at = (column: string): unknown => params[Number(new RegExp(`\\b${column} = \\$(\\d+)`).exec(sql)?.[1]) - 1];
    expect([at('run_id'), at('split'), at('planned_cases'), at('compared_cases'), at('excluded_pairs'), at('spent_tokens'), at('case_results')])
        .toEqual(['r1', 'sealed', 6, 6, 0, 19, JSON.stringify(finish.caseResults)]);
    expect(sql).toMatch(/AND status = 'running'$/);
    expect(sql).not.toMatch(/SET[^]*status = [^]*WHERE/);
});

describe('실행의 잠금', () => {
    const lockable = (locked: boolean) => {
        const handlers: Array<(e: Error) => void> = [];
        const client = { query: jest.fn().mockResolvedValue({ rows: [{ locked, pid: 7 }] }), release: jest.fn(), on: (_: string, h: (e: Error) => void) => handlers.push(h), off: jest.fn() };
        return { client, drop: () => handlers.forEach((h) => h(new Error('ECONNRESET'))), repo: new RsiEvaluationRepository({ connect: async () => client } as unknown as Pool) };
    };

    test('다른 실행이 쥐고 있으면 null 이고 연결을 돌려준다', async () => {
        const { client, repo } = lockable(false);
        expect(await repo.tryLock('k')).toBeNull();
        expect(client.release).toHaveBeenCalledTimes(1);
    });

    test('쥔 동안 연결을 놓지 않고, 풀면 돌려준다', async () => {
        const { client, repo } = lockable(true);
        const lock = await repo.tryLock('k');
        await expect(lock?.assertHeld()).resolves.toBeUndefined();
        expect(client.release).not.toHaveBeenCalled();
        await lock?.release();
        // 쥐고 있는지는 그 연결에 물어본다 — 노는 연결은 끊겨도 스스로 알려 주지 않는다
        expect(client.query.mock.calls.map(([sql]) => (typeof sql === 'string' ? /pg_\w+/.exec(sql)?.[0] : sql.text))).toEqual(['pg_try_advisory_lock', 'SELECT pg_backend_pid() AS pid', 'pg_advisory_unlock']);
        expect(client.release).toHaveBeenCalledWith(undefined);
    });

    test('연결이 말없이 끊겼으면 물어봤을 때 잃은 것을 안다', async () => {
        const { client, repo } = lockable(true);
        const lock = await repo.tryLock('k');
        client.query.mockRejectedValueOnce(new Error('Query read timeout'));
        await expect(lock?.assertHeld()).rejects.toThrow(/잠금을 잃었다: Query read timeout/);
        await expect(lock?.assertHeld()).rejects.toThrow(/잠금을 잃었다/);
        await lock?.release();
        expect(client.query).toHaveBeenCalledTimes(2);
        expect(client.release).toHaveBeenCalledWith(expect.any(Error));
    });

    test('다른 서버 연결이 답하면 잃은 것이다 — 트랜잭션 방식의 풀러는 질의마다 연결을 바꾼다', async () => {
        const { client, repo } = lockable(true);
        const lock = await repo.tryLock('k');
        client.query.mockResolvedValueOnce({ rows: [{ pid: 8 }] });
        await expect(lock?.assertHeld()).rejects.toThrow(/잠금을 잃었다: .*풀러/);
        await expect(lock?.assertHeld()).rejects.toThrow(/잠금을 잃었다/);
        await lock?.release();
        expect(client.release).toHaveBeenCalledWith(expect.any(Error));
    });

    test('연결이 끊기면 잠금을 잃은 것이다 — 풀라고 하지 않고 그 연결을 버린다', async () => {
        const { client, drop, repo } = lockable(true);
        const lock = await repo.tryLock('k');
        drop();
        await expect(lock?.assertHeld()).rejects.toThrow(/잠금을 잃었다: ECONNRESET/);
        await lock?.release();
        expect(client.query).toHaveBeenCalledTimes(1);
        expect(client.release).toHaveBeenCalledWith(expect.any(Error));
    });
});

test('남은 작업은 실행의 이름으로 찾고, 탐색과 규칙 제거 실험의 과제는 끝나지 않은 것만 찾는다', async () => {
    const { query, repo } = repoWith({ rows: [{ id: 't1' }] });
    expect(await repo.listLeftoverTasks('own')).toEqual(['t1']);
    const [sql, params] = query.mock.calls[0] as [string, string[]];
    expect(params.map((p) => p.split(':').slice(-3))).toEqual([['own', 'holdout', ''], ['own', 'pilot', ''], ['own', 'ablation', '']]);
    expect(sql).toMatch(/\$1\) OR \(\(starts_with\(create_idempotency_key, \$2\) OR starts_with\(create_idempotency_key, \$3\)\) AND status NOT IN/);
});

test('후보 표의 id 가 아니면 제안 모델을 찾지 않는다', async () => {
    const { query, repo } = repoWith({ rows: [{ generator_model: 'p/m' }] });
    expect([await repo.getProposalModel('placebo'), query.mock.calls.length]).toEqual([null, 0]);
    expect(await repo.getProposalModel('7')).toBe('p/m');
    expect(await repoWith({ rows: [{ version: '244' }] }).repo.listMigrations()).toEqual(['244']);
});
