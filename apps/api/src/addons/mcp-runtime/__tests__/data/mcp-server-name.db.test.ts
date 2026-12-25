/**
 * McpServerNameRepository.locate — 설정에 이름으로 적힌 서버가 이 사용자에게 어떤 처지인지. 실제 Postgres(TEMP 표).
 * TEST_DATABASE_URL 이 없으면 skip(파라미터와 응답 모양은 mcp-server-name.test.ts 가 DB 없이 본다).
 */
import { Pool, type PoolClient } from 'pg';
import { McpServerNameRepository } from '../../data/mcp-server-name-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('McpServerNameRepository.locate (TEMP 표)', () => {
    let pool: Pool;
    let client: PoolClient;
    let repo: McpServerNameRepository;

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 1 });
        client = await pool.connect();
        await client.query(`CREATE TEMP TABLE mcp_servers (
            id TEXT PRIMARY KEY, user_id TEXT, name TEXT NOT NULL, visibility TEXT NOT NULL DEFAULT 'user_private',
            auto_spawn BOOLEAN NOT NULL DEFAULT TRUE, enabled BOOLEAN NOT NULL DEFAULT TRUE, status TEXT)`);
        await client.query(`INSERT INTO mcp_servers (id, user_id, name, visibility, auto_spawn, enabled, status) VALUES
            ('1', 'u1', 'mine-on', 'user_private', TRUE, TRUE, 'active'),
            ('2', 'u1', 'mine-legacy', 'user_private', TRUE, TRUE, NULL),
            ('3', 'u1', 'mine-off', 'user_private', TRUE, FALSE, 'active'),
            ('4', 'u1', 'mine-draft', 'user_private', TRUE, TRUE, 'draft'),
            ('5', 'u1', 'mine-manual', 'user_private', FALSE, TRUE, 'active'),
            ('6', 'u2', 'theirs', 'user_private', TRUE, TRUE, 'active'),
            ('7', 'u2', 'mine-off', 'user_private', TRUE, TRUE, 'active'),
            ('8', NULL, 'shared', 'global', FALSE, TRUE, 'active'),
            ('9', NULL, 'shared-off', 'global', FALSE, FALSE, 'active')`);
        repo = new McpServerNameRepository(client as unknown as Pool);
    });
    afterAll(async () => { client?.release(true); await pool?.end(); });

    it('본인·전역 서버는 켜짐과 꺼짐을, 남의 서버는 있다는 것만, 없는 이름은 없다고 답한다', async () => {
        const names = ['mine-on', 'mine-legacy', 'mine-off', 'mine-draft', 'mine-manual', 'theirs', 'shared', 'shared-off', 'nope'];
        expect(await repo.locate('u1', names)).toEqual({
            'mine-on': 'on', 'mine-legacy': 'on', 'mine-off': 'off', 'mine-draft': 'off', 'mine-manual': 'off',
            theirs: 'elsewhere', shared: 'on', 'shared-off': 'off', nope: 'unknown',
        });
    });
});
