/**
 * rsi_holdout_ledger(244) — 실제 Postgres 에서 적기·요약·노출 조회와 표의 제약, 마이그레이션의 멱등·되돌리기를 본다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { CONTROL_CONDITIONS } from '../../../evaluation/rsi/controls';
import { candidateRan } from '../../../rsi/gate';
import { RsiEvaluationRepository, type RsiEvaluationStart } from '../rsi-evaluation-repository';
import { RsiHoldoutLedgerRepository, type HoldoutExposure } from '../rsi-holdout-ledger-repository';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;
const MIGRATIONS = resolve(__dirname, '../../../../../../db/migrations');
const FILE = '244_rsi_holdout_ledger.sql';
const PREFIX = 'rsi-ledger-test';

const entry = (over: Partial<HoldoutExposure> = {}): HoldoutExposure => ({
    split: 'sealed', caseId: `${PREFIX}:a`, caseHash: 'h1', exposedTo: 'eval:rsi', exposure: 'evaluation', purpose: "봉인 평가 'quote'", ...over,
});

describeWithDb('rsi_holdout_ledger (실제 Postgres)', () => {
    let pool: Pool;
    let repo: RsiHoldoutLedgerRepository;
    const clean = async () => {
        await pool.query('DELETE FROM rsi_holdout_ledger WHERE case_id LIKE $1', [`${PREFIX}:%`]);
        await pool.query('DELETE FROM rsi_evaluations WHERE candidate_hash = $1', [PREFIX]);
    };
    const mine = <T extends { caseId: string }>(rows: T[]): T[] => rows.filter((r) => r.caseId.startsWith(PREFIX));

    beforeAll(async () => {
        pool = new Pool({ connectionString });
        repo = new RsiHoldoutLedgerRepository(pool);
        await clean();
    });
    afterEach(clean);
    afterAll(() => pool?.end());

    test('적은 대로 남고 시각은 DB 가 채운다', async () => {
        await repo.record([entry({ candidateId: 'c1', runId: 'r1' }), entry({ split: 'anchor', caseId: `${PREFIX}:b` })]);
        const { rows } = await pool.query('SELECT * FROM rsi_holdout_ledger WHERE case_id LIKE $1 ORDER BY case_id', [`${PREFIX}:%`]);
        expect(rows).toEqual([
            expect.objectContaining({ split: 'sealed', case_hash: 'h1', exposed_to: 'eval:rsi', exposure: 'evaluation', purpose: "봉인 평가 'quote'", candidate_id: 'c1', run_id: 'r1' }),
            expect.objectContaining({ split: 'anchor', candidate_id: null, run_id: null }),
        ]);
        expect(rows[0].exposed_at).toBeInstanceOf(Date);
    });

    test('한 건이라도 어긋나면 아무것도 적지 않는다', async () => {
        await expect(repo.record([entry(), entry({ purpose: '' })])).rejects.toThrow();
        expect(mine(await repo.summarize())).toEqual([]);
    });

    test('본문 노출과 평가를 따로 세고, 같은 실행의 평가는 한 번으로 센다', async () => {
        await repo.record([entry({ runId: 'r1' }), entry({ runId: 'r1' }), entry({ runId: 'r2' }), entry({ caseId: `${PREFIX}:b`, exposure: 'disclosure', exposedTo: 'reviewer' })]);
        expect(mine(await repo.summarize())).toEqual([
            expect.objectContaining({ caseId: `${PREFIX}:b`, disclosures: 1, evaluations: 0 }),
            expect.objectContaining({ caseId: `${PREFIX}:a`, disclosures: 0, evaluations: 2 }),
        ]);
        expect((await repo.listDisclosed()).filter((k) => k.startsWith(PREFIX))).toEqual([`${PREFIX}:b`]);
    });

    test('같은 실행이 이미 연 케이스는 이어 돌려도 한 줄로 남는다. 읽은 것과 글이 바뀐 케이스는 따로 적는다', async () => {
        const run = entry({ runId: 'r9', purpose: 'sealed 쌍 평가' });
        await repo.record([run]);
        await repo.record([{ ...run, purpose: 'sealed 쌍 평가 — 끊긴 실행을 이어 돌림' }, entry({ runId: 'r9', caseId: `${PREFIX}:b` })]);
        await repo.record([{ ...run, exposure: 'disclosure' }, { ...run, caseHash: 'f'.repeat(64) }, { ...run, runId: null }, { ...run, runId: null }]);
        const { rows } = await pool.query('SELECT case_id, exposure, purpose, run_id FROM rsi_holdout_ledger WHERE case_id LIKE $1 ORDER BY id', [`${PREFIX}:%`]);
        expect(rows.map((r) => [r.case_id, r.exposure, r.run_id])).toEqual([
            [`${PREFIX}:a`, 'evaluation', 'r9'], [`${PREFIX}:b`, 'evaluation', 'r9'], [`${PREFIX}:a`, 'disclosure', 'r9'], [`${PREFIX}:a`, 'evaluation', 'r9'],
            [`${PREFIX}:a`, 'evaluation', null], [`${PREFIX}:a`, 'evaluation', null],
        ]);
        expect(rows[0].purpose).toBe('sealed 쌍 평가');
    });

    test('모양이 어긋난 기록이 있어도 그 계보의 열람을 읽고 끝낼 수 있다 — 판정 쪽과 같게 본다', async () => {
        const evaluations = new RsiEvaluationRepository(pool);
        const lineage = { contentKey: `${PREFIX}-odd`, rubricId: `${PREFIX}-odd`, parentVersion: null };
        const [counted, idle] = [[{ key: 'd:a', runs: 0, pairs: '=' }], { resumes: 0, discarded: [], inFlight: null, outages: {} }];
        const odd: Array<[string, unknown, unknown, boolean]> = [
            ['object', {}, idle, false], ['null', null, idle, false], ['text', 'x', idle, false], ['number-in-list', [5], idle, false], ['bad-runs', [{ key: 'd:a', runs: 'x' }], idle, false],
            ['text-runs', [{ key: 'd:a', runs: '2' }], idle, true], ['fraction', [{ key: 'd:a', runs: 0.5 }], idle, true], ['no-discarded', counted, { ...idle, discarded: null }, false],
            ['empty-in-flight', counted, { ...idle, inFlight: '' }, false], ['no-run', counted, null, false],
            ['true-runs', [{ key: 'd:a', runs: true }], idle, false], ['exponent-runs', [{ key: 'd:a', runs: '1e1' }], idle, false], ['spaced-runs', [{ key: 'd:a', runs: ' 2' }], idle, false], ['list-runs', [{ key: 'd:a', runs: [2] }], idle, false],
            ['null-in-list', [null], idle, false], ['list-pairs', [{ key: 'd:a', runs: 0, pairs: ['-'] }], idle, false], ['pairs', [{ key: 'd:a', runs: 0, pairs: '=-' }], idle, true],
            ['false-in-flight', counted, { ...idle, inFlight: false }, false], ['zero-in-flight', counted, { ...idle, inFlight: 0 }, false], ['true-in-flight', counted, { ...idle, inFlight: true }, false], ['in-flight', counted, { ...idle, inFlight: 'd:a#0' }, true],
            ['text-discarded', counted, { ...idle, discarded: 'd:a#0' }, false], ['discarded', counted, { ...idle, discarded: ['d:a#0'] }, true],
        ];
        for (const [name, results, run, ran] of odd) {
            await evaluations.begin({
                runId: `${PREFIX}-${name}`, split: 'sealed', candidateId: name, candidateHash: PREFIX, protocolHash: 'p', protocol: lineage, splitManifestHash: 's', baselinePromptHash: 'b',
                candidatePromptHash: 'c', modelId: name, modelVersion: '1', seed: 1, repeats: 3, budgetTokens: 1, gitHash: null, conditions: CONTROL_CONDITIONS,
            });
            await pool.query(`UPDATE rsi_evaluations SET case_results = $2::jsonb, protocol = jsonb_set(protocol, '{run}', $3::jsonb) WHERE run_id = $1`, [`${PREFIX}-${name}`, JSON.stringify(results), JSON.stringify(run)]);
            await repo.record([entry({ runId: `${PREFIX}-${name}` })]);
            const saved = (await evaluations.listByCandidate(PREFIX)).find((r) => r.runId === `${PREFIX}-${name}`)!;
            expect([name, candidateRan(saved)]).toEqual([name, ran]);
        }
        expect((await repo.listOpenings(lineage)).map((o) => [o.runId, o.candidateRan])).toEqual(odd.map(([name, , , ran]) => [`${PREFIX}-${name}`, ran]));
        await evaluations.voidUnfinished([`${PREFIX}-object`], '끝낼 수 있다');
        expect(await evaluations.abandon(PREFIX, 'null', '사람이 끝냄')).toEqual([{ runId: `${PREFIX}-null`, split: 'sealed', candidateRan: false }]);
    });

    test('후보를 한 번이라도 돌린 실행은 끝나지 않았어도 결과를 본 것으로 표시한다 — 판정 쪽과 같은 기준이다', async () => {
        const evaluations = new RsiEvaluationRepository(pool);
        const lineage = { contentKey: `${PREFIX}-ab`, rubricId: `${PREFIX}-ab`, parentVersion: null };
        const idle = { resumes: 0, discarded: [] as string[], inFlight: null as string | null, outages: {} };
        const cases: Array<[string, { runs: number; pairs: string }, typeof idle, boolean]> = [
            ['a-measured', { runs: 1, pairs: 'P' }, idle, true], ['b-untouched', { runs: 0, pairs: '==' }, idle, false], ['c-baseline-lost', { runs: 0, pairs: '=-' }, idle, true],
            ['d-in-flight', { runs: 0, pairs: '' }, { ...idle, inFlight: 'd:a#0' }, true], ['e-discarded', { runs: 0, pairs: '=' }, { ...idle, discarded: ['d:a#0'] }, true],
        ];
        for (const [name, result, run, ran] of cases) {
            await evaluations.begin({
                runId: `${PREFIX}-${name}`, split: 'sealed', candidateId: name, candidateHash: PREFIX, protocolHash: 'p', protocol: lineage, splitManifestHash: 's', baselinePromptHash: 'b',
                candidatePromptHash: 'c', modelId: name, modelVersion: '1', seed: 1, repeats: 3, budgetTokens: 1, gitHash: null, conditions: CONTROL_CONDITIONS,
            });
            await evaluations.progress(`${PREFIX}-${name}`, 'sealed', { plannedCases: 2, comparedCases: result.runs, excludedPairs: 0, spentTokens: 1, caseResults: [{ key: 'd:a', ...result }], run });
            const [saved] = await evaluations.listByCandidate(PREFIX).then((all) => all.filter((r) => r.runId === `${PREFIX}-${name}`));
            expect(candidateRan(saved)).toBe(ran);
            await repo.record([entry({ runId: `${PREFIX}-${name}` })]);
            expect((await repo.listOpenings(lineage)).at(-1)?.candidateRan).toBe(ran);
            expect(await evaluations.abandon(PREFIX, name, '사람이 끝냄: 이을 수 없다')).toEqual([{ runId: `${PREFIX}-${name}`, split: 'sealed', candidateRan: ran }]);
        }
        expect((await repo.listOpenings(lineage)).map((o) => [o.runId, o.status, o.candidateRan])).toEqual(cases.map(([name, , , ran]) => [`${PREFIX}-${name}`, 'invalid', ran]));
    });

    test('같은 글이거나 같은 계보인 후보가 연 실행만, 끝난 상태와 함께 찾는다', async () => {
        const evaluations = new RsiEvaluationRepository(pool);
        const id = (name: string): string => `${PREFIX}-${name}`;
        const open = async (name: string, protocol: Record<string, unknown>, over: Partial<RsiEvaluationStart> = {}, read = true): Promise<void> => {
            const row: RsiEvaluationStart = {
                runId: id(name), split: 'sealed', candidateId: name, candidateHash: PREFIX, protocolHash: 'p', protocol, splitManifestHash: 's', baselinePromptHash: 'b', candidatePromptHash: 'c',
                modelId: 'm', modelVersion: '1', seed: 1, repeats: 3, budgetTokens: 1, gitHash: null, conditions: CONTROL_CONDITIONS, ...over,
            };
            await evaluations.begin(row);
            if (read && row.split !== 'pilot') await repo.record([entry({ runId: row.runId, split: row.split }), entry({ runId: row.runId, split: row.split, caseId: `${PREFIX}:b` })]);
        };
        const other = { contentKey: id('other'), rubricId: id('other'), parentVersion: null };
        await open('same-content', { ...other, contentKey: id('k') });
        await open('same-rubric', { ...other, rubricId: id('r') }, { split: 'anchor' });
        await open('same-parent', { ...other, parentVersion: id('v') });
        await open('again', { ...other, contentKey: id('k'), reevaluation: { expiresAt: '2027-03-25T00:00:00.000Z' } });
        await open('unrelated', other);
        await open('pilot-only', { ...other, contentKey: id('k') }, { split: 'pilot' });
        await open('never-read', { ...other, contentKey: id('k') }, {}, false); // 원장에 적지 못해 케이스를 열지 못한 실행
        await open('old-plan', {}); // 계보를 적지 않던 때의 계획
        await evaluations.finish(id('same-content'), 'sealed', { status: 'invalid', statusReason: '끊김', plannedCases: 1, comparedCases: 0, excludedPairs: 1, spentTokens: 0, metrics: null, caseResults: [] });

        expect(await repo.listOpenings({ contentKey: id('k'), rubricId: id('r'), parentVersion: id('v') })).toEqual([
            { runId: id('same-content'), split: 'sealed', status: 'invalid', sameContent: true, protocolHash: 'p', modelId: 'm', reevaluation: null, candidateRan: false },
            { runId: id('same-rubric'), split: 'anchor', status: 'running', sameContent: false, protocolHash: 'p', modelId: 'm', reevaluation: null, candidateRan: false },
            { runId: id('same-parent'), split: 'sealed', status: 'running', sameContent: false, protocolHash: 'p', modelId: 'm', reevaluation: null, candidateRan: false },
            { runId: id('again'), split: 'sealed', status: 'running', sameContent: true, protocolHash: 'p', modelId: 'm', reevaluation: '2027-03-25T00:00:00.000Z', candidateRan: false },
        ]);
        // 부모가 없는 후보끼리는 부모가 같은 것이 아니다
        expect(await repo.listOpenings({ contentKey: id('none'), rubricId: id('none'), parentVersion: null })).toEqual([]);
    });

    test('마이그레이션은 두 번 돌려도 되고, 되돌리면 표가 사라진다', async () => {
        const client: PoolClient = await pool.connect();
        const exists = async (): Promise<boolean> => (await client.query("SELECT to_regclass('rsi_holdout_ledger') AS t")).rows[0].t !== null;
        try {
            await client.query('BEGIN');
            await client.query(readFileSync(resolve(MIGRATIONS, FILE), 'utf8'));
            await client.query(readFileSync(resolve(MIGRATIONS, FILE), 'utf8'));
            await client.query(readFileSync(resolve(MIGRATIONS, 'rollbacks', FILE), 'utf8'));
            expect(await exists()).toBe(false);
            await client.query(readFileSync(resolve(MIGRATIONS, FILE), 'utf8'));
            expect(await exists()).toBe(true);
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });
});
