/**
 * 마이그레이션 216 — 구 열 discussion_intent(086) 제거, 실제 Postgres 의미 검증.
 * TEST_DATABASE_URL 이 없으면 skip 한다(로컬 본 DB·운영에 붙지 않는다).
 * 한 연결 안의 TEMP 표가 같은 이름의 실제 표를 가린다(196 테스트와 같은 방식).
 */
import { Pool, type PoolClient } from 'pg';
import * as fs from 'fs';
import * as path from 'path';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const MIGRATIONS = path.resolve(__dirname, '../../../../../db/migrations');
const FILE = '216_orchestration_drop_discussion_intent.sql';
const FORWARD = fs.readFileSync(path.join(MIGRATIONS, FILE), 'utf8');
const ROLLBACK = fs.readFileSync(path.join(MIGRATIONS, 'rollbacks', FILE), 'utf8');

describeOrSkip('마이그레이션 216 — 구 열 제거 (TEMP 표)', () => {
    let pool: Pool;
    let client: PoolClient;

    async function columns(): Promise<string[]> {
        const r = await client.query(
            `SELECT attname FROM pg_attribute
              WHERE attrelid = 'orchestration_dispatch_decisions'::regclass AND attnum > 0 AND NOT attisdropped`,
        );
        return r.rows.map((row: { attname: string }) => row.attname);
    }

    async function neutral(): Promise<Array<{ request_id: string; neutral: boolean }>> {
        const r = await client.query(
            `SELECT request_id, addon_tool_intent AS neutral FROM orchestration_dispatch_decisions ORDER BY id`,
        );
        return r.rows;
    }

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 1 });
        client = await pool.connect();
        await client.query(`CREATE TEMP TABLE orchestration_dispatch_decisions (
            id BIGSERIAL PRIMARY KEY,
            request_id TEXT,
            discussion_intent BOOLEAN NOT NULL DEFAULT false,
            addon_tool_intent BOOLEAN NOT NULL DEFAULT false
        )`);
        // b: 구 코드로 되돌린 동안 구 열만 기록된 행, c: 새 코드가 중립 열만 기록한 행
        await client.query(
            `INSERT INTO orchestration_dispatch_decisions (request_id, discussion_intent, addon_tool_intent)
             VALUES ('a', true, true), ('b', true, false), ('c', false, true), ('d', false, false)`,
        );
    });

    afterAll(async () => {
        client?.release();
        await pool?.end();
    });

    const expected = [
        { request_id: 'a', neutral: true },
        { request_id: 'b', neutral: true },
        { request_id: 'c', neutral: true },
        { request_id: 'd', neutral: false },
    ];

    it('남은 값을 옮긴 뒤 열을 지우고, 다시 돌아도 같다', async () => {
        await client.query(FORWARD);
        expect(await columns()).not.toContain('discussion_intent');
        expect(await neutral()).toEqual(expected);
        await client.query(FORWARD);
        expect(await neutral()).toEqual(expected);
    });

    it('롤백은 열과 값을 되살리고, 다시 적용할 수 있다', async () => {
        await client.query(ROLLBACK);
        await client.query(ROLLBACK);
        const r = await client.query(
            `SELECT request_id, discussion_intent AS neutral FROM orchestration_dispatch_decisions ORDER BY id`,
        );
        expect(r.rows).toEqual(expected);
        await client.query(FORWARD);
        expect(await columns()).not.toContain('discussion_intent');
    });
});
