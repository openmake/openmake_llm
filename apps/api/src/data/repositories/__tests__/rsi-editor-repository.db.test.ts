/** rsi_editor_evaluations(252) — 실제 Postgres 에서 시도 횟수를 옳게 세는지(동시 시작 포함), 시작·끝이 이어지는지, 표의 제약과 마이그레이션의 멱등·되돌리기를 본다. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { RsiEditorRepository, type EditorEvaluationFinish } from '../rsi-editor-repository';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;
const MIGRATIONS = resolve(__dirname, '../../../../../../db/migrations');
const FILE = '252_rsi_editor_evaluations.sql';
const TAG = 'rsi-editor-test';

describeWithDb('rsi_editor_evaluations (실제 Postgres)', () => {
    let pool: Pool;
    let repo: RsiEditorRepository;
    const clean = () => pool.query("DELETE FROM rsi_editor_evaluations WHERE run_id LIKE $1", [`${TAG}-%`]);
    const begin = (name: string, initial = 'v1', revised = 'v2') =>
        repo.begin({ runId: `${TAG}-${name}`, initialEditor: `${TAG}-${initial}`, revisedEditor: `${TAG}-${revised}`, plan: { seed: 1 }, gitHash: null });
    const finish = (name: string, over: Partial<EditorEvaluationFinish> = {}) => repo.finish(`${TAG}-${name}`, {
        status: 'completed', decision: 'keep_frozen', reason: "이득 'x' 없음", comparedTargets: 16, advantage: { mean: 0.01, ciLow: -0.02, ciHigh: 0.04 }, violationsDelta: 0,
        editorTokens: { initial: 1, revised: 2 }, spentTokens: 5_000_000_000, targets: [{ id: 't', note: null }], ...over,
    });

    beforeAll(async () => {
        pool = new Pool({ connectionString });
        repo = new RsiEditorRepository(pool);
        await clean();
    });
    afterEach(clean);
    afterAll(() => pool?.end());

    test('같은 초기 editor 의 시도를 센다 — 죽은 실행과 재지 못한 실행도 시도다', async () => {
        expect(await begin('dead')).toBe(1);
        expect(await begin('invalid', 'v1', 'v3')).toBe(2);
        await finish('invalid', { status: 'invalid', advantage: null });
        expect(await begin('third')).toBe(3);
        expect(await begin('other', 'v2', 'v3')).toBe(1);
        const together = await Promise.all(['a', 'b', 'c'].map((n) => begin(n, 'shared')));
        expect(together.sort()).toEqual([1, 2, 3]);
    });

    test('끝을 적으면 목록에 나오고, 한 번만 적을 수 있다', async () => {
        await begin('run');
        await finish('run');
        const row = (await repo.list()).find((r) => r.runId === `${TAG}-run`);
        expect(row).toMatchObject({ attempt: 1, status: 'completed', decision: 'keep_frozen', reason: "이득 'x' 없음", comparedTargets: 16, advantage: { mean: 0.01, ciLow: -0.02, ciHigh: 0.04 } });
        await expect(finish('run', { decision: 'adopt_candidate' })).rejects.toThrow(/이미 끝난/);
        const stored = await pool.query('SELECT editor_tokens, targets, spent_tokens, finished_at FROM rsi_editor_evaluations WHERE run_id = $1', [`${TAG}-run`]);
        expect(stored.rows[0]).toMatchObject({ editor_tokens: { initial: 1, revised: 2 }, targets: [{ id: 't', note: null }], spent_tokens: '5000000000', finished_at: expect.any(Date) });
    });

    test('재지 못한 비교로 바꾸자고 적을 수 없고, 같은 editor 끼리는 견주지 않는다', async () => {
        await begin('bad');
        await expect(finish('bad', { status: 'invalid', decision: 'adopt_candidate' })).rejects.toThrow(/check/i);
        await expect(begin('same', 'v1', 'v1')).rejects.toThrow(/check/i);
        await expect(begin('bad')).rejects.toThrow(/unique|duplicate/i);
    });

    test('마이그레이션은 두 번 돌려도 되고, 되돌리면 표가 사라진다', async () => {
        const client = await pool.connect();
        const exists = async (): Promise<boolean> => (await client.query("SELECT to_regclass('rsi_editor_evaluations') AS t")).rows[0].t !== null;
        const run = (...parts: string[]) => client.query(readFileSync(resolve(MIGRATIONS, ...parts), 'utf8'));
        try {
            await client.query('BEGIN');
            await run(FILE);
            await run(FILE);
            await run('rollbacks', FILE);
            expect(await exists()).toBe(false);
            await run(FILE);
            expect(await exists()).toBe(true);
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });
});
