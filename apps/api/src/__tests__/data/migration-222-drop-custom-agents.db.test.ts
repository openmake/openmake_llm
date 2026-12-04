import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const repoRoot = resolve(__dirname, '../../../../..');
const migration = readFileSync(resolve(repoRoot, 'db/migrations/222_drop_custom_agents.sql'), 'utf8');
const agentDraft = readFileSync(resolve(repoRoot, 'db/migrations/026_agent_draft.sql'), 'utf8');
const baseline = readFileSync(resolve(repoRoot, 'db/init/002-schema.sql'), 'utf8');
const userId = 'test-drop-custom-agents';

/** 222 적용 전 모양 — 002-schema 정의 + 026 의 status·manifest_meta */
const OLD_TABLE = `
    CREATE TABLE custom_agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        system_prompt TEXT NOT NULL,
        created_by TEXT REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'active',
        manifest_meta JSONB
    )`;

describeIfDatabase('migration 222', () => {
    let pool: Pool;
    let client: PoolClient;

    const tableExists = async () =>
        (await client.query<{ name: string | null }>("SELECT to_regclass('custom_agents')::text AS name")).rows[0].name !== null;

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query("INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')", [userId]);
    });

    afterAll(async () => {
        if (client) {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        await pool?.end();
    });

    beforeEach(async () => { await client.query('SAVEPOINT each_case'); });
    afterEach(async () => { await client.query('ROLLBACK TO SAVEPOINT each_case'); });

    it('drops the table and every foreign key pointing at it by any name, keeping agent_feedback rows', async () => {
        await client.query(OLD_TABLE);
        await client.query("INSERT INTO custom_agents (id, name, system_prompt, created_by) VALUES ('ca-1', 'old', 'p', $1)", [userId]);
        await client.query(
            "INSERT INTO agent_feedback (id, agent_id, user_id, rating) VALUES ('fb-custom', 'ca-1', $1, 5), ('fb-general', 'general', $1, 4)",
            [userId],
        );
        // baseline 경로(010)의 이름과 legacy-schema 폴백 경로(인라인 REFERENCES)의 자동 이름 — 099 는 앞의 것만 지웠다.
        await client.query(
            `ALTER TABLE agent_feedback
                 ADD CONSTRAINT fk_agent_feedback_agent_id FOREIGN KEY (agent_id) REFERENCES custom_agents(id) ON DELETE CASCADE NOT VALID,
                 ADD CONSTRAINT agent_feedback_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES custom_agents(id) ON DELETE CASCADE NOT VALID`,
        );

        await client.query(migration);
        await client.query(migration);

        expect(await tableExists()).toBe(false);
        const constraints = await client.query<{ conname: string }>(
            "SELECT conname FROM pg_constraint WHERE conrelid = 'agent_feedback'::regclass AND conname IN ('fk_agent_feedback_agent_id', 'agent_feedback_agent_id_fkey')",
        );
        expect(constraints.rows).toEqual([]);
        const feedback = await client.query<{ id: string }>(
            "SELECT id FROM agent_feedback WHERE id IN ('fb-custom', 'fb-general') ORDER BY id",
        );
        expect(feedback.rows.map(row => row.id)).toEqual(['fb-custom', 'fb-general']);
        // 산업 에이전트 id 피드백이 더는 거부되지 않는다
        await client.query("INSERT INTO agent_feedback (id, agent_id, user_id, rating) VALUES ('fb-after', 'some-addon-agent', $1, 3)", [userId]);
    });

    it('fails instead of silently dropping an object that is not a foreign key (no CASCADE)', async () => {
        await client.query(OLD_TABLE);
        await client.query('CREATE VIEW custom_agents_probe AS SELECT id FROM custom_agents');

        await expect(client.query(migration)).rejects.toThrow(/depend/);
    });

    // 부팅은 매번 baseline 을 다시 돌린다 — baseline 이 표를 만들면 222 뒤 다음 부팅에 빈 표로 되살아난다(090 의 교훈).
    it('stays dropped on the next boot: the baseline does not recreate the table, and 026 and 222 skip it', async () => {
        expect(await tableExists()).toBe(false);

        await client.query(baseline);
        expect(await tableExists()).toBe(false);
        const indexes = await client.query("SELECT indexname FROM pg_indexes WHERE indexname LIKE 'idx_custom_agents%'");
        expect(indexes.rows).toEqual([]);

        // 새 DB 의 마이그레이션 순서: 026 은 표가 없으면 건너뛰고, 222 는 할 일이 없다
        await client.query(agentDraft);
        await client.query(migration);
        expect(await tableExists()).toBe(false);
    });
});
