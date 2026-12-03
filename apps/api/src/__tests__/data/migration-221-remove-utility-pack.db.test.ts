import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const migration = readFileSync(resolve(__dirname, '../../../../../db/migrations/221_remove_utility_pack.sql'), 'utf8');
const userId = 'test-utility-removal';
const extensionId = 'test-utility-removal-superpowers';
const active = 'utility-skill-superpowers-systematic-debugging';
const archived = 'utility-skill-report-writer';
const orphan = 'utility-skill-translation-expert';
const base = 'test-utility-removal-base';
const official = 'test-utility-removal-systematic-debugging';
const personal = 'utility-skill-test-personal';

describeIfDatabase('migration 221', () => {
    let pool: Pool;
    let client: PoolClient;

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
    });

    afterAll(async () => {
        if (client) {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        await pool?.end();
    });

    it('removes bundled skills and orphaned prompts and preserves other skills and audit records', async () => {
        await client.query("INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')", [userId]);
        await client.query(
            `INSERT INTO user_extensions (id, user_id, name, version, source_url, source_ref, source_path, source_hash, manifest)
             VALUES ($1, $2, 'superpowers', '7.0.2', 'https://github.com/obra/superpowers', '22f0b46', '.claude-plugin/plugin.json', 'test', '{}')`,
            [extensionId, userId],
        );
        await client.query(
            `INSERT INTO addon_installations (addon_id, source, name, version, state, desired_state)
             VALUES ('utility-pack', 'builtin', 'Utility Pack', '1.0.0', 'disabled', 'disabled'),
                    ($1, 'git', 'superpowers', '7.0.2', 'enabled', 'enabled')`,
            [`ext:${extensionId}`],
        );
        await client.query(
            `INSERT INTO agent_skills (id, name, content, status, addon_id, source_path, created_by, extension_id) VALUES
             ($1, 'Bundled debugging', 'bundle', 'active', 'utility-pack', 'agents/utility-skills/debugging.md', NULL, NULL),
             ($2, 'Legacy report writer', 'bundle', 'archived', NULL, 'agents/utility-skills/report-writer.md', NULL, NULL),
             ($3, 'Base skill', 'base', 'active', NULL, 'agents/prompts/general-agent.md', NULL, NULL),
             ($4, 'systematic-debugging', 'official', 'active', NULL, NULL, $6, $7),
             ($5, 'Personal skill', 'personal', 'active', NULL, 'agents/utility-skills/personal.md', $6, NULL)`,
            [active, archived, base, official, personal, userId, extensionId],
        );
        const expectedSkills = [base, official, personal].sort();
        const ids = [active, archived, orphan, ...expectedSkills];
        await client.query(
            `INSERT INTO skill_manifests (id, version, manifest_yaml, prompt_md, checksum)
             SELECT id, '1.0.0', '', 'prompt', 'test' FROM unnest($1::text[]) AS items(id)`,
            [ids],
        );
        await client.query(
            `INSERT INTO agent_skill_assignments (agent_id, skill_id)
             VALUES ('general', $1), ('general', $2), ('general', $3), ($4, $5)`,
            [active, archived, base, `user:${userId}`, official],
        );
        await client.query(
            `INSERT INTO skill_tool_bindings (skill_id, skill_version, tool_name, binding_mode)
             VALUES ($1, '1.0.0', 'test-tool', 'allowed')`, [active],
        );
        await client.query(
            `INSERT INTO skill_audit_log (user_id, skill_id, skill_version, tool_called, args_hash, result_status)
             VALUES ($1, $2, '1.0.0', 'load_skill', 'test', 'ok')`, [userId, active],
        );

        await client.query(migration);
        await client.query(migration);

        const survivingIds = async (sql: string) => (await client.query<{ id: string }>(sql, [ids])).rows.map(row => row.id);
        expect(await survivingIds('SELECT id FROM agent_skills WHERE id = ANY($1) ORDER BY id')).toEqual(expectedSkills);
        expect(await survivingIds('SELECT id FROM skill_manifests WHERE id = ANY($1) ORDER BY id')).toEqual(expectedSkills);
        expect(await survivingIds('SELECT skill_id AS id FROM agent_skill_assignments WHERE skill_id = ANY($1) ORDER BY id')).toEqual([base, official].sort());
        expect(await survivingIds('SELECT skill_id AS id FROM skill_tool_bindings WHERE skill_id = ANY($1)')).toEqual([]);
        expect(await survivingIds('SELECT skill_id AS id FROM skill_audit_log WHERE skill_id = ANY($1)')).toContain(active);
        const installations = await client.query(
            'SELECT addon_id FROM addon_installations WHERE addon_id IN ($1, $2)',
            ['utility-pack', `ext:${extensionId}`],
        );
        expect(installations.rows).toEqual([{ addon_id: `ext:${extensionId}` }]);
    });
});
