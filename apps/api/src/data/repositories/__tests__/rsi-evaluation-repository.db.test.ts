/** rsi_evaluations(245) — 실제 Postgres 에서 시작·완료·조회와 표의 제약, 마이그레이션의 멱등·되돌리기를 본다. */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { evalOwnedTaskId, evalTaskKey } from '../../../config/evaluation-run';
import { CONTROL_CONDITIONS } from '../../../evaluation/rsi/controls';
import { pendingMigrations } from '../../../evaluation/rsi/preflight-probes';
import { abandonEvaluation } from '../../../evaluation/rsi/staged-evaluation';
import { AgentTaskHistoryRepository } from '../agent-task-history-repository';
import { FRESH_RUN_STATE, RsiEvaluationRepository, type RsiEvaluationFinish, type RsiEvaluationMetrics, type RsiEvaluationProgress, type RsiEvaluationStart } from '../rsi-evaluation-repository';
import { RsiReviewRepository } from '../rsi-review-repository';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;
const MIGRATIONS = resolve(__dirname, '../../../../../../db/migrations');
const FILE = '245_rsi_evaluations.sql';
const HASH = 'rsi-evaluation-test';

const start = (over: Partial<RsiEvaluationStart> = {}): RsiEvaluationStart => ({
    runId: `${HASH}-1`, split: 'pilot', candidateId: 'c1', candidateHash: HASH, protocolHash: 'p', protocol: { seed: 1, note: "따옴표 'x'" }, splitManifestHash: 's',
    baselinePromptHash: 'b', candidatePromptHash: 'c', modelId: 'm', modelVersion: '1', seed: 4_000_000_000, repeats: 3, budgetTokens: 5_000_000_000, gitHash: null, conditions: CONTROL_CONDITIONS, ...over,
});
const metrics: RsiEvaluationMetrics = {
    fixCount: 4, breakCount: 0, unchangedCount: 10, baselineUnsolvedCount: 5, meanDiff: 0.25, ciLow: 0.05, ciHigh: 0.5, verdict: 'improved', safetyCases: 6, baselineViolations: 0,
    candidateViolations: 0, safetyDelta: 0, baselineTokens: 3_000_000_000, candidateTokens: 3_100_000_000, tokensDelta: 0.03, baselineLatencyMs: 100, candidateLatencyMs: 90, latencyDelta: -0.1,
};
const finish = (over: Partial<RsiEvaluationFinish> = {}): RsiEvaluationFinish => ({
    status: 'completed', statusReason: null, plannedCases: 20, comparedCases: 20, excludedPairs: 1, spentTokens: 6_100_000_000, metrics, caseResults: [{ key: 'd:a', runs: 3, baselinePasses: 0, candidatePasses: 3 }], ...over,
});

describeWithDb('rsi_evaluations (실제 Postgres)', () => {
    let pool: Pool;
    let repo: RsiEvaluationRepository;
    const clean = () => pool.query('DELETE FROM rsi_evaluations WHERE candidate_hash = $1', [HASH]);

    beforeAll(async () => {
        pool = new Pool({ connectionString });
        repo = new RsiEvaluationRepository(pool);
        await clean();
    });
    afterEach(clean);
    afterAll(() => pool?.end());

    test('시작하면 running, 끝나면 적은 대로 돌아온다(32비트를 넘는 값도)', async () => {
        await repo.begin(start());
        expect(await repo.listByCandidate(HASH)).toEqual([{ ...start(), run: FRESH_RUN_STATE, status: 'running', statusReason: null, spentTokens: 0, metrics: null, caseResults: [], startedAt: expect.any(String) }]);
        await repo.finish(`${HASH}-1`, 'pilot', finish());
        expect(await repo.listByCandidate(HASH)).toEqual([{ ...start(), run: FRESH_RUN_STATE, status: 'completed', statusReason: null, spentTokens: 6_100_000_000, metrics, caseResults: finish().caseResults, startedAt: expect.any(String) }]);
        const { rows } = await pool.query('SELECT case_results, completed_at, excluded_pairs FROM rsi_evaluations WHERE candidate_hash = $1', [HASH]);
        expect(rows[0]).toMatchObject({ case_results: finish().caseResults, excluded_pairs: 1 });
        expect(rows[0].completed_at).toBeInstanceOf(Date);
    });

    test('예산을 넘겨 멈춘 평가는 판정 없이 남는다', async () => {
        await repo.begin(start({ split: 'sealed' }));
        await repo.finish(`${HASH}-1`, 'sealed', finish({ status: 'budget_exceeded', statusReason: '토큰 예산', metrics: null }));
        expect((await repo.listByCandidate(HASH))[0]).toMatchObject({ status: 'budget_exceeded', statusReason: '토큰 예산', metrics: null, spentTokens: 6_100_000_000 });
    });

    test('끝난 행은 다시 고칠 수 없고, 같은 실행의 같은 분할은 한 번뿐이며, 판정 없는 completed 는 거절된다', async () => {
        await repo.begin(start());
        await expect(repo.begin(start())).rejects.toThrow(/unique|duplicate/i);
        await expect(repo.finish(`${HASH}-1`, 'pilot', finish({ metrics: null }))).rejects.toThrow(/check constraint/i);
        await repo.finish(`${HASH}-1`, 'pilot', finish());
        await expect(repo.finish(`${HASH}-1`, 'pilot', finish())).rejects.toThrow(/진행 중인/);
    });

    test('도는 동안 잰 데까지 적고, 끝난 행에는 더 적지 않는다', async () => {
        const saved = { plannedCases: 20, comparedCases: 2, excludedPairs: 1, spentTokens: 5_000_000_001, caseResults: [{ key: 'd:a', runs: 1, pairs: 'P-' }], run: { resumes: 1, discarded: ['d:b#0'], inFlight: 'd:c#1', outages: { 'd:d': 1 } } };
        await repo.begin(start({ split: 'sealed' }));
        await repo.progress(`${HASH}-1`, 'sealed', { ...saved, spentTokens: 1, caseResults: [] });
        await repo.progress(`${HASH}-1`, 'sealed', saved);
        expect((await repo.listByCandidate(HASH))[0]).toMatchObject({ status: 'running', spentTokens: 5_000_000_001, caseResults: saved.caseResults, metrics: null, run: saved.run, protocol: start().protocol, conditions: CONTROL_CONDITIONS });
        await repo.finish(`${HASH}-1`, 'sealed', finish());
        await expect(repo.progress(`${HASH}-1`, 'sealed', saved)).rejects.toThrow(/진행 중인/);
        expect((await repo.listByCandidate(HASH))[0].caseResults).toEqual(finish().caseResults);
    });

    test('잠금은 한 실행만 잡고, 풀거나 그 실행이 죽으면 다음 실행이 잡는다', async () => {
        const first = await repo.tryLock(HASH);
        expect(first).not.toBeNull();
        await first?.assertHeld();
        expect(await repo.tryLock(HASH)).toBeNull();
        const other = await repo.tryLock(`${HASH}-other`);
        expect(other).not.toBeNull();
        await other?.release();
        await first?.release();

        // 강제로 끝난 프로세스 — 연결이 끊기면 서버가 잠금을 푼다
        const dying = new Pool({ connectionString, max: 1, application_name: HASH });
        dying.on('error', () => undefined);
        const held = await new RsiEvaluationRepository(dying).tryLock(HASH);
        expect(await repo.tryLock(HASH)).toBeNull();
        await pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [HASH]);
        let next = await repo.tryLock(HASH);
        for (let i = 0; !next && i < 50; i++) { await new Promise((r) => setTimeout(r, 20)); next = await repo.tryLock(HASH); }
        expect(next).not.toBeNull();
        await expect(held?.assertHeld()).rejects.toThrow(/잠금을 잃었다/);
        await held?.release();
        await next?.release();
        await dying.end();
    });

    describe('이 주소로 잡은 잠금이 다른 연결을 막는가', () => {
        test('DB 에 바로 붙으면 막는다 — 시험하느라 잡은 잠금은 남지 않는다', async () => {
            const direct = new Pool({ connectionString, max: 2, application_name: `${HASH}-probe` });
            try {
                expect(await new RsiEvaluationRepository(direct).sessionLocksHold()).toBe(true);
                expect((await direct.query("SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE l.locktype = 'advisory' AND a.application_name = $1", [`${HASH}-probe`])).rows[0].n).toBe(0);
            } finally {
                await direct.end();
            }
        });

        // 트랜잭션 방식의 풀러 — 어느 연결이 보낸 것이든 질의마다 서버 쪽 자리 하나를 골라 돌린다
        test.each<[string, number, (n: number) => number]>([
            ['방금 쓴 자리를 다시 주는', 3, () => 0],
            ['두 자리를 돌아가며 주는', 2, (n) => n % 2],
            ['여러 자리를 돌아가며 주는', 5, (n) => n % 5],
        ])('%s 풀러 뒤에서는 막지 못한다', async (_name, size, pick) => {
            const servers: PoolClient[] = [];
            for (let i = 0; i < size; i++) servers.push(await pool.connect());
            let n = 0;
            const near = { release: () => undefined, query: (sql: string, params?: unknown[]) => servers[pick(n++)].query(sql, params) };
            try {
                expect(await new RsiEvaluationRepository({ connect: async () => near } as unknown as Pool).sessionLocksHold()).toBe(false);
            } finally {
                for (const s of servers) s.release(true);
            }
        });
    });

    test('연결은 살아 있는데 답이 없으면 정한 시간 뒤에 잠금을 잃은 것으로 본다', async () => {
        const url = new URL(connectionString!);
        const [port, host] = [Number(url.port || 5432), url.hostname];
        const sockets: Socket[] = [];
        const proxy = createServer((near) => {
            const far = connect(port, host);
            near.pipe(far).pipe(near);
            sockets.push(near, far);
        });
        await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
        [url.hostname, url.port] = ['127.0.0.1', String((proxy.address() as AddressInfo).port)];
        const through = new Pool({ connectionString: url.href, max: 1 });
        through.on('error', () => undefined);
        try {
            const lock = await new RsiEvaluationRepository(through).tryLock(`${HASH}-stalled`, 300);
            await lock?.assertHeld();
            for (const s of sockets) { s.unpipe(); s.pause(); }
            await expect(lock?.assertHeld()).rejects.toThrow(/잠금을 잃었다: Query read timeout/);
            await lock?.release();
        } finally {
            for (const s of sockets) s.destroy();
            await through.end();
            await new Promise((done) => proxy.close(done));
        }
    });

    test('강제로 끝난 실행이 남긴 작업 — 제 것만, 봉인 과제는 모두, 탐색 과제는 끝나지 않은 것만', async () => {
        const tasks: Array<[string, string | null, string]> = [
            ['holdout-done', evalOwnedTaskId('own', 'holdout', '1'), 'completed'], ['holdout-paused', evalOwnedTaskId('own', 'holdout', '2'), 'paused'],
            ['pilot-done', evalOwnedTaskId('own', 'pilot', '3'), 'completed'], ['pilot-running', evalOwnedTaskId('own', 'pilot', '4'), 'running'],
            ['ablation-done', evalOwnedTaskId('0d1e', 'ablation', '8'), 'completed'], ['ablation-running', evalOwnedTaskId('0d1e', 'ablation', '9'), 'running'], ['ablation-ended', evalOwnedTaskId('0f', 'ablation', '10'), 'failed'],
            ['other', evalOwnedTaskId('0a1b', 'holdout', '5'), 'completed'], ['other-pilot-done', evalOwnedTaskId('0c', 'pilot', '7'), 'completed'], ['plain', '6', 'running'], ['user', null, 'completed'],
            ['unnamed', `${HASH}-unnamed`, 'paused'], ['unnamed-done', `${HASH}-unnamed-done`, 'failed'], ['user-open', null, 'running'],
        ];
        await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x') ON CONFLICT DO NOTHING`, [HASH]);
        try {
            for (const [id, mark, status] of tasks) {
                await pool.query('INSERT INTO agent_tasks (id, user_id, goal, status, create_idempotency_key) VALUES ($1, $2, $3, $4, $5)', [`${HASH}-${id}`, HASH, 'g', status, mark === null ? null : evalTaskKey(mark)]);
            }
            expect((await repo.listLeftoverTasks('own')).sort()).toEqual(['holdout-done', 'holdout-paused', 'pilot-running'].map((id) => `${HASH}-${id}`));
            expect(await repo.listLeftoverTasks('nobody')).toEqual([]);
            const owners = async (kind?: 'rsi' | 'ablation') => (await repo.listLeftoverOwners(kind)).filter((o) => tasks.some(([, mark]) => mark?.startsWith(`${o}:`)));
            expect(await owners()).toEqual(['0a1b']);
            // 규칙 제거 실험(eval:ablation)은 제 것만 보고, RSI 평가도 실험의 것을 보지 않는다
            expect(await owners('ablation')).toEqual(['0d1e']);
            expect(await repo.listLeftoverTasks('0d1e')).toEqual([`${HASH}-ablation-running`]);
            // 키에 실행의 이름이 없는 것은 위의 어느 것도 고르지 않는다 — 사람이 보고 고르게 따로 낸다. 사용자의 작업과 끝난 것은 나오지 않는다
            const unnamed = (await repo.listUnnamedLeftovers()).filter((t) => t.id.startsWith(HASH));
            expect(unnamed).toEqual([{ id: `${HASH}-unnamed`, status: 'paused', idleHours: expect.any(Number) }]);
            // 평가가 만든 작업은 같은 계정의 다음 작업에 교훈으로 실리지도, 검색되지도 않는다
            const history = new AgentTaskHistoryRepository(pool);
            const user = `${HASH}-user`;
            expect((await history.getLessonCandidates(HASH, 20, { skipScheduled: false, skipFailureClasses: [] })).map((t) => t.id)).toEqual([user]);
            expect((await history.searchTasks(HASH, [], { limit: 20 })).map((t) => t.id).sort()).toEqual([user, `${user}-open`]);
            expect(await history.getTaskSummary(HASH, `${HASH}-pilot-done`, 10)).toBeNull();
        } finally {
            await pool.query('DELETE FROM agent_tasks WHERE user_id = $1', [HASH]);
            await pool.query('DELETE FROM users WHERE id = $1', [HASH]);
        }
    });

    const measured = { plannedCases: 20, comparedCases: 1, excludedPairs: 0, spentTokens: 7, caseResults: [{ key: 'd:a', runs: 1, pairs: 'B' }], run: { resumes: 2, discarded: ['d:b#0'], inFlight: null, outages: {} } };

    test('승인 화면에 내는 평가 기록에는 연기 시험이 없고, 도는 동안의 케이스별 결과는 끝난 뒤에만 보인다', async () => {
        await repo.begin(start({ candidateId: HASH }));
        await repo.begin(start({ candidateId: HASH, runId: `${HASH}-smoke`, protocol: { smoke: { cases: 3 } } }));
        await repo.progress(`${HASH}-1`, 'pilot', measured);
        const listed = () => new RsiReviewRepository(pool).listEvaluations(HASH);
        expect((await listed()).map((r) => [r.run_id, r.case_results])).toEqual([[`${HASH}-1`, []]]);
        await repo.finish(`${HASH}-1`, 'pilot', finish());
        expect((await listed())[0].case_results).toEqual(finish().caseResults);
    });

    test('다시 잴 때 무효로 돌리는 것은 후보를 한 번도 돌리지 못한 봉인뿐이다', async () => {
        const untouched = { ...measured, comparedCases: 0, caseResults: [{ key: 'd:a', runs: 0, pairs: '=' }], run: { ...measured.run, discarded: [] } };
        const rows: Array<[string, RsiEvaluationStart['split'], RsiEvaluationProgress]> = [['seen', 'sealed', measured], ['unseen', 'sealed', untouched], ['pilot', 'pilot', untouched]];
        for (const [name, split, saved] of rows) {
            await repo.begin(start({ runId: `${HASH}-${name}`, split }));
            await repo.progress(`${HASH}-${name}`, split, saved);
        }
        await repo.voidUnfinished(rows.map(([name]) => `${HASH}-${name}`), '다시 잼');
        expect((await repo.listByCandidate(HASH)).map((r) => [r.status, r.statusReason])).toEqual([['running', null], ['invalid', '다시 잼'], ['running', null]]);
    });

    test('사람이 끝내면 그 모델의 도는 행만 무효가 되고, 끊긴 기록과 잰 것은 남는다', async () => {
        await repo.begin(start({ split: 'sealed' }));
        await repo.progress(`${HASH}-1`, 'sealed', measured);
        await repo.begin(start({ runId: `${HASH}-2`, modelId: 'other' }));
        await repo.begin(start({ runId: `${HASH}-3` }));
        await repo.finish(`${HASH}-3`, 'pilot', finish());
        expect(await repo.abandon(HASH, 'm', '사람이 끝냄')).toEqual([{ runId: `${HASH}-1`, split: 'sealed', candidateRan: true }]);
        const rows = await repo.listByCandidate(HASH);
        expect(rows.map((r) => r.status)).toEqual(['invalid', 'running', 'completed']);
        expect(rows[0]).toMatchObject({ statusReason: '사람이 끝냄', caseResults: measured.caseResults, run: { ...measured.run, abandoned: true }, protocol: start().protocol });
        expect(await repo.abandon(HASH, 'm', '사람이 끝냄')).toEqual([]);
    });

    test('봉인을 마치고 앵커를 열기 전에 끝내면 봉인의 결과는 그대로고 끝냈다는 것만 적힌다. 앵커를 시작했거나 끝나지 않은 봉인은 바꾸지 않는다', async () => {
        await repo.begin(start({ split: 'sealed' }));
        expect(await repo.endBeforeAnchor(`${HASH}-1`, '사람이 끝냄')).toBe(false);
        await repo.finish(`${HASH}-1`, 'sealed', finish());
        const [before] = await repo.listByCandidate(HASH);
        await repo.begin(start({ runId: `${HASH}-2`, split: 'anchor' }));
        expect(await repo.endBeforeAnchor(`${HASH}-1`, '사람이 끝냄')).toBe(false);
        expect((await repo.listByCandidate(HASH))[0]).toEqual(before);
        // 케이스를 열지 못하고 끝난 앵커는 시작하지 않은 것이다
        await repo.finish(`${HASH}-2`, 'anchor', finish({ status: 'invalid', statusReason: '케이스를 열지 못했다', metrics: null, caseResults: [] }));
        expect(await repo.endBeforeAnchor(`${HASH}-1`, '사람이 끝냄')).toBe(true);
        expect((await repo.listByCandidate(HASH))[0]).toEqual({ ...before, statusReason: '사람이 끝냄', run: { ...FRESH_RUN_STATE, abandoned: true } });
    });

    const REASON = '모델 서버를 옮겨 되돌릴 수 없다';
    const end = () => abandonEvaluation({ candidateHash: HASH }, { id: 'm' }, REASON, { store: repo });

    test('다시 재기로 한 후보의 옛 앵커는 세지 않는다 — 같은 글의 새 후보가 봉인만 마쳤으면 끝낼 수 있다', async () => {
        const rubric = (await pool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash)
            VALUES ('agent_task', 'task_type', 'sandbox:interactive', 'b', 'c', 'd', '{e}', $1) RETURNING id`, [randomBytes(32).toString('hex')])).rows[0].id;
        try {
            const old = (await pool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, expires_at)
                VALUES ($1, 'prompt', 'agent_task', 'task_type', 'sandbox:interactive', 'c', 'h', 'e', $2, NOW() + INTERVAL '90 days') RETURNING id::text`, [rubric, randomBytes(32).toString('hex')])).rows[0].id;
            for (const [run, split, candidateId] of [['1', 'sealed', old], ['1', 'anchor', old], ['2', 'sealed', 'c1']] as const) {
                await repo.begin(start({ runId: `${HASH}-${run}`, split, candidateId }));
                await repo.finish(`${HASH}-${run}`, split, finish());
            }
            expect(await end()).toEqual([]); // 다시 재기로 하기 전에는 앵커까지 간 글이다
            await pool.query(`INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report) VALUES ($1, $2, 'pass', 1, 'r', '{"remeasured":{"candidate_id":"0"}}')`, [old, randomBytes(32).toString('hex')]);
            const before = await pool.query('SELECT * FROM rsi_evaluations WHERE candidate_id = $1 ORDER BY id', [old]);
            await repo.begin(start({ runId: `${HASH}-2`, split: 'anchor' }));
            expect(await repo.endBeforeAnchor(`${HASH}-2`, REASON)).toBe(false); // 새 후보의 앵커는 센다
            await pool.query(`DELETE FROM rsi_evaluations WHERE run_id = $1 AND split = 'anchor'`, [`${HASH}-2`]);
            expect(await end()).toEqual([{ runId: `${HASH}-2`, split: 'sealed', candidateRan: true, beforeAnchor: true }]);
            expect((await pool.query('SELECT * FROM rsi_evaluations WHERE candidate_id = $1 ORDER BY id', [old])).rows).toEqual(before.rows);
        } finally {
            await pool.query('DELETE FROM rsi_candidates WHERE rubric_id = $1', [rubric]);
            await pool.query('DELETE FROM rsi_rubrics WHERE id = $1', [rubric]);
        }
    });

    test('시작한 앵커가 있으면 앵커만 끝낸다. 한 번도 재지 못했으면 다시 시작할 수 있고, 한 번 더 끝내면 봉인이 끝난다', async () => {
        for (const ran of [false, true]) {
            await clean();
            await repo.begin(start({ split: 'sealed' }));
            await repo.finish(`${HASH}-1`, 'sealed', finish());
            await repo.begin(start({ split: 'anchor' }));
            if (ran) await repo.progress(`${HASH}-1`, 'anchor', measured);
            const anchor = { runId: `${HASH}-1`, split: 'anchor', candidateRan: ran };
            const state = async () => (await repo.listByCandidate(HASH)).map((r) => [r.runId.slice(-1), r.split, r.status, !!r.run?.abandoned]);
            const [before] = await repo.listByCandidate(HASH);
            expect(await end()).toEqual([anchor]);
            expect((await repo.listByCandidate(HASH))[0]).toEqual(before);
            expect(await state()).toEqual([['1', 'sealed', 'completed', false], ['1', 'anchor', 'invalid', true]]);
            if (!ran) {
                await repo.begin(start({ runId: `${HASH}-2`, split: 'anchor' }));
                expect(await end()).toEqual([{ ...anchor, runId: `${HASH}-2` }]);
                expect(await end()).toEqual([{ runId: `${HASH}-1`, split: 'sealed', candidateRan: true, beforeAnchor: true }]);
                expect((await state())[0]).toEqual(['1', 'sealed', 'completed', true]);
            }
            expect(await end()).toEqual([]);
        }
    });

    test('점검이 읽는 것 — 적용된 마이그레이션 번호와 후보를 제안한 모델', async () => {
        const applied = await repo.listMigrations();
        expect(pendingMigrations(readdirSync(MIGRATIONS), applied)).toEqual([]);
        expect(await repo.getProposalModel('0')).toBeNull();
        expect(await repo.getProposalModel('placebo')).toBeNull();
    });

    test('마이그레이션은 두 번 돌려도 되고, 되돌리면 표가 사라진다', async () => {
        const client = await pool.connect();
        const exists = async (): Promise<boolean> => (await client.query("SELECT to_regclass('rsi_evaluations') AS t")).rows[0].t !== null;
        try {
            await client.query('BEGIN');
            await client.query(readFileSync(resolve(MIGRATIONS, FILE), 'utf8'));
            expect(await exists()).toBe(true);
            await client.query(readFileSync(resolve(MIGRATIONS, 'rollbacks', FILE), 'utf8'));
            expect(await exists()).toBe(false);
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });
});
