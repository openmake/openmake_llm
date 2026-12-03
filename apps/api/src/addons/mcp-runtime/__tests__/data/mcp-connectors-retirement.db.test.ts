import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { McpCatalogRepository } from '../../data/mcp-catalog-repository';
import { McpCatalogAdminRepository } from '../../data/mcp-catalog-admin-repository';
import { McpCatalogOAuthClientRepository } from '../../data/mcp-catalog-oauth-client-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeDb = CONN ? describe : describe.skip;
const TEMPLATE_IDS = [
    'mcp-atlassian-remote', 'mcp-circleci', 'mcp-context7', 'mcp-context7-remote',
    'mcp-datago-fsc', 'mcp-datago-nps', 'mcp-datago-nts', 'mcp-datago-pps',
    'mcp-filesystem', 'mcp-github-remote', 'mcp-google-calendar-remote', 'mcp-google-drive-remote',
    'mcp-google-gmail-remote', 'mcp-hubspot', 'mcp-linear-remote', 'mcp-mongodb',
    'mcp-notion', 'mcp-opendart', 'mcp-slack', 'mcp-tavily', 'open-design',
];
const ID = 'mcp-github-remote';
const SOURCE = 'retirement-test-unrelated';
const INSTALLED = 'retirement-test-existing';
const ENV_SCHEMA = { properties: { API_TOKEN: { type: 'string', secret: true } } };

describeDb('Connectors Pack retirement', () => {
    const pool = new Pool({ connectionString: CONN });
    afterAll(() => pool.end());

    it('21개 템플릿만 제거하고 기존 연결과 설치 외 카탈로그는 보존한다', async () => {
        const client = await pool.connect();
        const db = client as unknown as Pool;
        const catalog = new McpCatalogRepository(db);
        const admin = new McpCatalogAdminRepository(db);
        const oauth = new McpCatalogOAuthClientRepository(db);
        try {
            await client.query('BEGIN');
            // 과거 DB에서 아직 설치 가능했던 상태를 재현한다. 테스트의 변경은 트랜잭션 밖으로 나가지 않는다.
            await client.query(`INSERT INTO mcp_server_catalog
                (id, display_name, transport_type, url_template, env_schema, tool_allowlist, is_enabled)
                SELECT id, id, 'streamable-http', 'https://mcp.example.com/', $2::jsonb, '["read_only"]'::jsonb, true
                  FROM unnest($1::text[]) AS ids(id)
                ON CONFLICT (id) DO UPDATE SET is_enabled = true, retired_at = NULL,
                    env_schema = EXCLUDED.env_schema, tool_allowlist = EXCLUDED.tool_allowlist`,
                [[...TEMPLATE_IDS, SOURCE], JSON.stringify(ENV_SCHEMA)]);
            await client.query(`INSERT INTO mcp_servers (id, name, transport_type, url, catalog_template_id, enabled)
                VALUES ($1, $1, 'streamable-http', 'https://mcp.example.com/', $2, true),
                       ('retirement-test-direct', 'retirement-test-direct', 'streamable-http', 'https://other.example.com/', NULL, true)`,
                [INSTALLED, ID]);
            await client.query(`INSERT INTO mcp_catalog_oauth_clients (catalog_id, client_id) VALUES ($1, 'fixture-client')
                ON CONFLICT (catalog_id) DO UPDATE SET client_id = EXCLUDED.client_id, client_secret_enc = NULL`, [ID]);
            expect((await catalog.listCatalog()).filter(t => TEMPLATE_IDS.includes(t.id))).toHaveLength(21);

            const sql = readFileSync(resolve(__dirname, '../../../../../../../db/migrations/219_retire_connectors_pack.sql'), 'utf8');
            // Context7 remote was a pack-only entry and might not have one-time install history.
            await client.query("DELETE FROM addon_installed_items WHERE kind = 'mcp-catalog' AND item_id = 'mcp-context7-remote'");
            await client.query(sql);
            const history = await client.query<{ item_id: string }>(
                "SELECT item_id FROM addon_installed_items WHERE kind = 'mcp-catalog' AND item_id = ANY($1) ORDER BY item_id", [TEMPLATE_IDS],
            );
            expect(history.rows.map(row => row.item_id)).toEqual([...TEMPLATE_IDS].sort());
            const first = await client.query<{ id: string; retired_at: Date }>(
                'SELECT id, retired_at FROM mcp_server_catalog WHERE id = ANY($1) AND NOT is_enabled ORDER BY id', [TEMPLATE_IDS],
            );
            expect(first.rows.map(t => t.id)).toEqual([...TEMPLATE_IDS].sort());
            expect(first.rows.every(t => t.retired_at instanceof Date)).toBe(true);
            await client.query(sql);
            const replay = await client.query('SELECT id, retired_at FROM mcp_server_catalog WHERE id = ANY($1) ORDER BY id', [TEMPLATE_IDS]);
            expect(replay.rows).toEqual(first.rows);

            const publicIds = (await catalog.listCatalog()).map(t => t.id);
            const adminIds = (await admin.listAllForAdmin()).map(t => t.id);
            for (const ids of [publicIds, adminIds]) {
                expect(ids.filter(id => TEMPLATE_IDS.includes(id))).toEqual([]);
                expect(ids).toContain(SOURCE);
                expect(ids).toContain('mcp-notebooklm');
            }
            await expect(catalog.getCatalogTemplate(ID)).resolves.toBeNull();
            await expect(admin.getCatalogTemplateForAdmin(ID)).resolves.toBeNull();
            await expect(admin.updateCatalogTemplate(ID, { is_enabled: true })).resolves.toBeNull();
            await expect(admin.deleteCatalogTemplate(ID)).resolves.toBe(false);
            await expect(catalog.getServerById(INSTALLED)).resolves.toMatchObject({ enabled: true, catalog_template_id: ID });
            await expect(catalog.getServerById('retirement-test-direct')).resolves.toMatchObject({ enabled: true, catalog_template_id: null });
            await expect(catalog.getCatalogToolAllowlist(ID)).resolves.toEqual(['read_only']);
            await expect(catalog.getInstalledCatalogEnvSchema(INSTALLED)).resolves.toEqual({ env_schema: ENV_SCHEMA });
            await expect(oauth.getForServer(INSTALLED)).resolves.toMatchObject({ clientId: 'fixture-client' });
        } finally {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
    });
});
