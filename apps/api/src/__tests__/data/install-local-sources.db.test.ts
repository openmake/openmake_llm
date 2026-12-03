/**
 * 카탈로그 템플릿·올린 스킬 파일의 설치 — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용).
 *
 * 고정하는 것: 템플릿 연결(도구 노출 범위)과 접속 값이 저장된다 / 이름을 달리해 여러 번 설치한다 / 관리자가 고치면 같은 행을
 * 업데이트하고 값을 이어 쓴다 / 지운 뒤 다시 설치할 수 있다 / 다시 올린 스킬은 같은 행이 바뀌고 도구 규칙도 따라온다.
 */
import { Pool } from 'pg';
import { sourceDeps } from '../../install/__tests__/stubs';
import { InstallService, type InstallTarget } from '../../install/service';
import type { InstallPlan } from '../../install/types';
import { getComponentStore } from '../../addon-host/addon-data';
import { decryptToken } from '../../utils/token-crypto';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

let mockPool: Pool;
const mockAudits: unknown[] = [];
jest.mock('../../data/models/unified-database', () => ({
    getPool: () => mockPool,
    getUnifiedDatabase: () => ({ getPool: () => mockPool, logAudit: async (a: unknown) => { mockAudits.push(a); } }),
}));
jest.mock('../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        releaseServers: async () => 0, connectServers: async () => undefined, disposeServers: async () => undefined, describeServers: async () => [],
        listLLMTools: async () => [{ function: { name: 'web_search' } }, { function: { name: 'code_review' } }],
    }),
}));

const USER = 'install-local-user';
const actor = { userId: USER, isAdmin: false };
const TEMPLATE = 'install-local-docs';

describeOrSkip('카탈로그·업로드 설치', () => {
    const service = () => new InstallService(mockPool, () => sourceDeps({
        serverTemplate: async (id, args) => await getComponentStore('mcpServers', mockPool).renderCatalogTemplate!(id, args),
    }));
    const planOf = async (target: InstallTarget): Promise<{ id: string; plan: InstallPlan }> => {
        const r = await service().createPlan(target, actor);
        if (r.kind === 'choices') throw new Error('고를 목록');
        return { id: r.stored.id, plan: r.stored.plan! };
    };
    const apply = (planId: string, over: Record<string, unknown> = {}) => service().applyPlan({ userId: USER, planId, ...over });
    const template = (name: string, args: Record<string, string> = { region: 'kr' }): InstallTarget => ({ template: { id: TEMPLATE, name, args } });
    const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await mockPool.query(sql, params)).rows as T[];
    const servers = () => q<{ id: string; name: string; command: string; args: string[]; env: Record<string, string>; catalog_template_id: string; status: string; enabled: boolean; auto_spawn: boolean; visibility: string; user_id: string }>(
        `SELECT * FROM mcp_servers WHERE user_id = $1 ORDER BY name`, [USER]);
    const key = (name: string, value: string) => ({ env: { [`mcp:${name}`]: { DOCS_KEY: value } } });

    const cleanup = async () => {
        await mockPool.query(`DELETE FROM addon_installations WHERE addon_id IN (SELECT 'ext:' || id FROM user_extensions WHERE user_id = $1)`, [USER]);
        await mockPool.query(`DELETE FROM agent_skills WHERE created_by = $1`, [USER]);
        for (const t of ['mcp_servers', 'extension_install_plans', 'user_extensions']) await mockPool.query(`DELETE FROM ${t} WHERE user_id = $1`, [USER]);
        await mockPool.query(`DELETE FROM mcp_server_catalog WHERE id = $1`, [TEMPLATE]);
    };
    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN });
        await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user') ON CONFLICT DO NOTHING`, [USER]);
    });
    beforeEach(async () => {
        await cleanup();
        mockAudits.length = 0;
        await mockPool.query(
            `INSERT INTO mcp_server_catalog (id, display_name, description, transport_type, command_template, args_schema, env_schema, is_enabled, tool_allowlist)
             VALUES ($1, 'Docs', '문서', 'stdio', 'uvx --with mcp<2 docs-mcp', $2::jsonb, $3::jsonb, TRUE, $4::jsonb)`,
            [TEMPLATE, JSON.stringify({ required: ['region'], properties: { region: { type: 'string' } } }),
                JSON.stringify({ required: ['DOCS_KEY'], properties: { DOCS_KEY: { secret: true }, HOME: { default: '/cache' } } }), JSON.stringify(['search'])]);
    });
    afterAll(async () => {
        await cleanup();
        await mockPool.query(`DELETE FROM users WHERE id = $1`, [USER]);
        await mockPool.end();
    });

    it('템플릿 — 관리자의 명령·입력 값·기본값·템플릿 연결이 저장된다', async () => {
        const { id } = await planOf(template('Team_Docs'));
        await expect(apply(id)).rejects.toMatchObject({ installCode: 'REQUIRED_INPUT_MISSING' });
        const { result } = await apply(id, key('Team_Docs', 'first-secret'));
        const [row] = await servers();
        expect(row).toMatchObject({
            name: 'Team_Docs', command: 'uvx', args: ['--with', 'mcp<2', 'docs-mcp', '--region=kr'], catalog_template_id: TEMPLATE,
            status: 'active', enabled: true, auto_spawn: true, visibility: 'user_private', env: { HOME: '/cache' },
        });
        expect(row.env.DOCS_KEY).toMatch(/^v1:/);
        expect(decryptToken(row.env.DOCS_KEY)).toBe('first-secret');
        expect(mockAudits).toEqual([expect.objectContaining({ action: 'extension.installed', userId: USER, details: expect.objectContaining({ source: `template:${TEMPLATE}`, mcpServers: ['Team_Docs'] }) })]);
        expect(JSON.stringify(mockAudits)).not.toMatch(/first-secret|region/);
        expect(await q(`SELECT source FROM addon_installations WHERE addon_id = $1`, [`ext:${result.extensionId}`])).toEqual([{ source: 'marketplace' }]);
        const [ext] = await q<{ source_url: string; manifest: unknown }>(`SELECT source_url, manifest FROM user_extensions WHERE id = $1`, [result.extensionId]);
        expect(ext.source_url).toBe(`template:${TEMPLATE}`);
        expect(JSON.stringify(ext.manifest)).not.toContain('first-secret');
    });

    it('미리보기 뒤에 폐기된 템플릿은 보관 중인 계획으로도 새로 설치할 수 없다', async () => {
        const { id } = await planOf(template('retired'));
        await mockPool.query('UPDATE mcp_server_catalog SET retired_at = NOW(), is_enabled = false WHERE id = $1', [TEMPLATE]);
        await expect(apply(id, key('retired', 'fixture-secret'))).rejects.toMatchObject({ installCode: 'TEMPLATE_NOT_FOUND' });
        expect(await servers()).toEqual([]);
    });

    it('같은 템플릿을 이름을 달리해 여러 번, 같은 이름이면 제자리 업데이트', async () => {
        await apply((await planOf(template('a'))).id, key('a', 'secret-a'));
        await apply((await planOf(template('b', { region: 'us' }))).id, key('b', 'secret-b'));
        const before = await servers();
        expect(before.map((s) => [s.name, s.args.at(-1)])).toEqual([['a', '--region=kr'], ['b', '--region=us']]);
        // 그대로
        const same = await planOf(template('a'));
        expect([same.plan.mode, same.plan.components[0].change]).toEqual(['current', 'same']);
        // 관리자가 명령을 고쳤다 — 업데이트로 보이고 값은 이어 쓴다
        await mockPool.query(`UPDATE mcp_server_catalog SET command_template = 'uvx --with mcp<2 docs-mcp==2.0.0' WHERE id = $1`, [TEMPLATE]);
        const [extA] = await q<{ id: string }>(`SELECT extension_id AS id FROM mcp_servers WHERE id = $1`, [before[0].id]);
        const next = await planOf({ extensionId: extA.id });
        expect([next.plan.mode, next.plan.components[0].change]).toEqual(['update', 'changed']);
        await apply(next.id, next.plan.components[0].kind === 'mcp' && next.plan.components[0].keepEnvKeys.includes('DOCS_KEY') ? {} : key('a', 'secret-a'));
        const after = await servers();
        expect(after[0]).toMatchObject({ id: before[0].id, name: 'a', catalog_template_id: TEMPLATE, args: ['--with', 'mcp<2', 'docs-mcp==2.0.0', '--region=kr'] });
        expect(decryptToken(after[0].env.DOCS_KEY)).toBe('secret-a');
        expect(after[1]).toEqual(before[1]);
    });

    it('인자를 바꿔 다시 설치하면 저장된 접속 값을 이어 쓰지 않는다', async () => {
        await apply((await planOf(template('a'))).id, key('a', 'secret-a'));
        const { id, plan } = await planOf(template('a', { region: 'us' }));
        expect(plan.components[0].notes.map((n) => n.code)).toContain('MCP_VALUES_RESET');
        await expect(apply(id)).rejects.toMatchObject({ installCode: 'REQUIRED_INPUT_MISSING' });
    });

    it('기본값이 있는 칸 — 넣은 값이 이기고 업데이트에도 남는다', async () => {
        await apply((await planOf(template('a'))).id, { env: { 'mcp:a': { DOCS_KEY: 'k', HOME: '/mine' } } });
        expect((await servers())[0].env.HOME).toBe('/mine');
        const again = await planOf(template('a'));
        expect(again.plan.components[0].change).toBe('same');
        await apply(again.id, key('a', 'k2'));
        expect((await servers())[0].env.HOME).toBe('/mine');
    });

    it('커넥터에서 지운 뒤 다시 설치할 수 있다', async () => {
        await apply((await planOf(template('a'))).id, key('a', 'k'));
        await mockPool.query(`DELETE FROM mcp_servers WHERE user_id = $1`, [USER]);
        const { id, plan } = await planOf(template('a'));
        expect([plan.mode, plan.components[0].selected, plan.components[0].change]).toEqual(['install', true, 'new']);
        await apply(id, key('a', 'k'));
        expect((await servers()).map((s) => s.name)).toEqual(['a']);
    });

    it('꺼진 템플릿은 설치할 수 없다', async () => {
        await mockPool.query(`UPDATE mcp_server_catalog SET is_enabled = FALSE WHERE id = $1`, [TEMPLATE]);
        await expect(planOf(template('a'))).rejects.toMatchObject({ installCode: 'TEMPLATE_NOT_FOUND' });
    });

    it('올린 스킬 — 다시 올리면 같은 행이 바뀌고 도구 규칙도 따라온다', async () => {
        const md = (body: string, tool: string | null, version: string | null) => `---\nname: alpha\ndescription: d\n${version ? `version: ${version}\n` : ''}${tool ? `tool_bindings:\n  - tool_name: ${tool}\n    mode: denied\n` : ''}---\n\n${body}\n`;
        const upload = async (body: string, tool: string | null, version: string | null) => {
            const { id, plan } = await planOf({ file: { name: 'alpha.md', content: md(body, tool, version) } });
            await apply(id);
            return plan;
        };
        const skills = () => q<{ id: string; status: string; content: string; is_public: boolean }>(`SELECT id, status, content, is_public FROM agent_skills WHERE created_by = $1`, [USER]);
        const bindings = async () => (await q<{ tool_name: string; binding_mode: string }>(
            `SELECT b.tool_name, b.binding_mode FROM skill_tool_bindings b JOIN agent_skills s ON s.id = b.skill_id WHERE s.created_by = $1`, [USER]));
        expect((await upload('첫 번째 본문이다.', 'web_search', null)).mode).toBe('install');
        const [first] = await skills();
        expect(first).toMatchObject({ status: 'active', is_public: false, content: expect.stringContaining('첫 번째') });
        expect(await bindings()).toEqual([{ tool_name: 'web_search', binding_mode: 'denied' }]);
        expect((await upload('두 번째 본문이다.', 'code_review', '1.1.0')).mode).toBe('update');
        expect(await skills()).toEqual([{ ...first, content: expect.stringContaining('두 번째') }]);
        expect(await bindings()).toEqual([{ tool_name: 'code_review', binding_mode: 'denied' }]);
        await upload('세 번째 본문이다.', null, '1.2.0');
        expect(await bindings()).toEqual([]);
        // 규칙만 바뀐 업로드도 반영된다
        await upload('세 번째 본문이다.', 'web_search', '1.3.0');
        expect(await bindings()).toEqual([{ tool_name: 'web_search', binding_mode: 'denied' }]);
        // 같은 파일은 그대로다
        expect((await planOf({ file: { name: 'alpha.md', content: md('세 번째 본문이다.', 'web_search', '1.3.0') } })).plan.mode).toBe('current');
        // 한 판의 내용은 하나다 — 지금 판도, 지난 판도, 판을 적지 않은 파일(1.0.0)도
        for (const version of ['1.3.0', '1.1.0', '1.0.0', null]) {
            await expect(planOf({ file: { name: 'alpha.md', content: md('다른 본문이다, 열 글자.', null, version) } })).rejects.toMatchObject({ installCode: 'SKILL_VERSION_EXISTS', statusCode: 409 });
        }
        await expect(planOf({ file: { name: 'alpha.md', content: md('세 번째 본문이다.', null, '1.3.0') } })).rejects.toMatchObject({ installCode: 'SKILL_VERSION_EXISTS' });
        // 지난 판을 그때 내용 그대로 올리는 것은 된다
        expect((await upload('두 번째 본문이다.', 'code_review', '1.1.0')).mode).toBe('update');
        expect(await skills()).toEqual([{ ...first, content: expect.stringContaining('두 번째') }]);
        const [{ extension_id }] = await q<{ extension_id: string }>(`SELECT extension_id FROM agent_skills WHERE created_by = $1`, [USER]);
        await expect(planOf({ extensionId: extension_id })).rejects.toMatchObject({ installCode: 'UPLOAD_NOT_STORED' });
    });

    it('라이브러리에서 지운 스킬도 다시 올릴 수 있다', async () => {
        const file = { name: 'a.md', content: '---\nname: beta\ndescription: d\n---\n\n본문은 열 글자를 넘는다.\n' };
        await apply((await planOf({ file })).id);
        await mockPool.query(`DELETE FROM agent_skills WHERE created_by = $1`, [USER]);
        const { id, plan } = await planOf({ file });
        expect([plan.mode, plan.components[0].selected]).toEqual(['install', true]);
        await apply(id);
        expect(await q(`SELECT name FROM agent_skills WHERE created_by = $1`, [USER])).toEqual([{ name: 'beta' }]);
    });
});
