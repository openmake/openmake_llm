/**
 * 설치 엔진이 쓰는 MCP 서버 저장 연산 — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용).
 *
 * 고정하는 것: 이름은 지운 뒤 다시 설치해도 같다 / 비밀 값은 암호화해 저장하고 저장소 밖으로 나오지 않는다 /
 * 회수한 서버의 접속 값·로그인 토큰은 남지 않는다 / 업데이트는 id·이름·로그인·사용자가 끈 상태를 유지한다 / 제어 env 키는 저장하지 않는다.
 */
import { Pool } from 'pg';
import { McpCatalogRepository } from '../data/mcp-catalog-repository';
import { mcpServerComponentStore } from '../data/mcp-server-component-store';
import { decryptToken } from '../../../utils/token-crypto';
import type { InstalledMcpServerInput, ReplacedMcpServerInput } from '../../../runtime-ports/component-stores';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

const USER = 'install-store-mcp-user';
const EXT = 'user-ext-install-store-mcp';

const input = (over: Partial<InstalledMcpServerInput> = {}): InstalledMcpServerInput => ({
    extensionId: EXT, userId: USER, serverKey: 'docs', name: 'docs',
    transportType: 'stdio', command: 'npx', args: ['-y', 'docs-mcp@1.0.0'], url: null,
    env: { TOKEN: 'secret-value', MODE: 'fast' }, sensitiveKeys: ['TOKEN'],
    sandboxNetwork: 'full', catalogTemplateId: null, manifestMeta: { version: '1.0', source: 'install' }, activate: true,
    ...over,
});

/** 업데이트 입력 — 저장된 값을 남기지 않고, 실행 대상은 같다 */
const next = (over: Partial<ReplacedMcpServerInput> = {}): ReplacedMcpServerInput => {
    const { name: _name, activate: _activate, ...rest } = input();
    return { ...rest, keepEnvKeys: [], sameTarget: true, ...over };
};

describeOrSkip('mcpServerComponentStore — 설치 연산', () => {
    let pool: Pool;
    const row = async (id: string) => (await pool.query(`SELECT * FROM mcp_servers WHERE id = $1`, [id])).rows[0];
    const signIn = (id: string) => pool.query(`INSERT INTO mcp_oauth_credentials (mcp_server_id, user_id, tokens_enc) VALUES ($1, $2, 'v1:token')`, [id, USER]);
    const signedIn = async () => (await pool.query(`SELECT mcp_server_id FROM mcp_oauth_credentials WHERE user_id = $1`, [USER])).rows.map((r) => r.mcp_server_id);
    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN });
        await pool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user') ON CONFLICT DO NOTHING`, [USER]);
        await pool.query(
            `INSERT INTO user_extensions (id, user_id, name, version, source_url, source_ref, source_path, source_hash, manifest)
             VALUES ($1, $2, 'install-store-mcp', '1.0.0', 'https://github.com/o/r', 'sha', 'plugin.json', 'h', '{}') ON CONFLICT DO NOTHING`,
            [EXT, USER],
        );
    });
    afterEach(async () => { await pool.query(`DELETE FROM mcp_servers WHERE user_id = $1`, [USER]); });
    afterAll(async () => {
        await pool.query(`DELETE FROM user_extensions WHERE id = $1`, [EXT]);
        await pool.query(`DELETE FROM users WHERE id = $1`, [USER]);
        await pool.end();
    });

    it('설치 확인이 곧 승인이다 — 바로 켜진 상태로 저장하고 비밀 값만 암호화한다', async () => {
        const store = mcpServerComponentStore(pool);
        const { id } = await store.insertInstalled(input());
        const r = await row(id);
        expect(r).toMatchObject({ name: 'docs', status: 'active', enabled: true, auto_spawn: true, visibility: 'user_private', sandbox_network: 'full', extension_id: EXT });
        expect(r.env.MODE).toBe('fast');
        expect(r.env.TOKEN).not.toContain('secret-value');
        expect(decryptToken(r.env.TOKEN)).toBe('secret-value');
        // 비밀 값은 암호문으로만 나온다
        const [listed] = await store.listInstalled(EXT);
        expect(listed).toEqual({
            id, name: 'docs', status: 'active', enabled: true, serverKey: 'docs', transport: 'stdio', command: 'npx',
            args: ['-y', 'docs-mcp@1.0.0'], url: null, env: r.env, sandboxNetwork: 'full', offByPermission: false,
        });
        expect(JSON.stringify(listed)).not.toContain('secret-value');
    });

    it('activate=false 는 승인 대기(draft)로 — 꺼진 채, 자동 연결 없음', async () => {
        const { id } = await mcpServerComponentStore(pool).insertInstalled(input({ activate: false }));
        expect(await row(id)).toMatchObject({ status: 'draft', enabled: false, auto_spawn: false });
    });

    it('이름 — 보관된 행이 잡은 이름은 비켜 주고, 살아 있으면 번호를 붙인다', async () => {
        const store = mcpServerComponentStore(pool);
        expect(await store.claimName(USER, ['docs', 'ext-docs'])).toBe('docs');
        const { id } = await store.insertInstalled(input());
        expect(await store.claimName(USER, ['docs', 'ext-docs'])).toBe('ext-docs');
        await store.insertInstalled(input({ name: 'ext-docs', serverKey: 'docs2' }));
        expect(await store.claimName(USER, ['docs', 'ext-docs'])).toBe('ext-docs-2');

        await store.removeByIds([id]);
        expect(await store.claimName(USER, ['docs', 'ext-docs'])).toBe('docs');

        // 승인을 거절해 보관된 행이 잡고 있어도 그 이름을 되찾는다
        await pool.query(`INSERT INTO mcp_servers (id, name, transport_type, user_id, visibility, status, enabled) VALUES ('mcp-old-archived', 'docs', 'stdio', $1, 'user_private', 'archived', FALSE)`, [USER]);
        expect(await store.claimName(USER, ['docs'])).toBe('docs');
        expect((await row('mcp-old-archived')).name).toMatch(/^docs-archived-/);
    });

    it('업데이트 — id·이름·끈 상태·남길 값은 그대로, 실행 명령과 새 값만 바뀐다', async () => {
        const store = mcpServerComponentStore(pool);
        const { id } = await store.insertInstalled(input());
        const before = (await row(id)).env.TOKEN;
        await pool.query(`UPDATE mcp_servers SET enabled = FALSE WHERE id = $1`, [id]);
        await store.replaceInstalled(id, next({ args: ['-y', 'docs-mcp@2.0.0'], env: { TOKEN: '${TOKEN}', MODE: 'slow', EXTRA: 'x' }, keepEnvKeys: ['TOKEN'] }));
        const r = await row(id);
        expect(r).toMatchObject({ id, name: 'docs', status: 'active', enabled: false, auto_spawn: true, args: ['-y', 'docs-mcp@2.0.0'] });
        expect(r.env).toEqual({ TOKEN: before, MODE: 'slow', EXTRA: 'x' });
    });

    it('실행 설정이 그대로면 연결을 다시 맺지 않아도 된다고 알린다', async () => {
        const store = mcpServerComponentStore(pool);
        const { id } = await store.insertInstalled(input());
        const replace = async (over: Parameters<typeof next>[0]) => (await store.replaceInstalled(id, next({ keepEnvKeys: ['TOKEN'], ...over }))).launchChanged;
        const same = { env: { TOKEN: '${TOKEN}', MODE: 'fast' } };
        // 값을 새로 넣으면 같은 값이어도 바뀐 것이다(암호문을 비교하지 않는다)
        expect(await replace({ keepEnvKeys: [] })).toBe(true);
        expect(await replace(same)).toBe(false);
        expect(await replace({ ...same, manifestMeta: { gitPath: 'other.json' } })).toBe(false);
        expect(await replace({ env: { TOKEN: '${TOKEN}', MODE: 'slow' } })).toBe(true);
        expect(await replace({ ...same, args: ['-y', 'docs-mcp@2.0.0'] })).toBe(true);
        expect(await replace({ ...same, args: ['-y', 'docs-mcp@2.0.0'], sandboxNetwork: 'none' })).toBe(true);
        const remote = { transportType: 'streamable-http' as const, command: null, args: null, url: 'https://mcp.example.com/mcp', env: null, keepEnvKeys: [] };
        expect([await replace(remote), await replace(remote), await replace({ ...remote, url: 'https://mcp.example.com/v2' })]).toEqual([true, false, true]);
    });

    it('승인 대기였던 서버를 확인하고 다시 설치하면 켜진다', async () => {
        const store = mcpServerComponentStore(pool);
        const { id } = await store.insertInstalled(input({ activate: false }));
        await store.replaceInstalled(id, next());
        expect(await row(id)).toMatchObject({ status: 'active', enabled: true, auto_spawn: true });
    });

    it('권한이 없어 꺼진 서버는 업데이트로 다시 켜지고, 사용자가 끈 서버는 꺼진 채다', async () => {
        const store = mcpServerComponentStore(pool);
        const { id } = await store.insertInstalled(input());
        await pool.query(`UPDATE mcp_servers SET enabled = FALSE, auto_spawn = FALSE WHERE id = $1`, [id]);
        await store.replaceInstalled(id, next());
        expect(await row(id)).toMatchObject({ enabled: false, auto_spawn: false });
        await pool.query(`UPDATE mcp_servers SET manifest_meta = manifest_meta || '{"disabledByPermission":true}' WHERE id = $1`, [id]);
        await store.replaceInstalled(id, next());
        const r = await row(id);
        expect(r.enabled).toBe(true);
        expect(r.manifest_meta.disabledByPermission).toBeUndefined();

        // 권한 때문에 꺼졌던 것을 사용자가 켰다가 직접 끄면, 업데이트가 다시 켜지 않는다
        const repo = new McpCatalogRepository(pool);
        const off = async () => (await store.listInstalled(EXT)).find((s) => s.id === id)!.offByPermission;
        await pool.query(`UPDATE mcp_servers SET enabled = FALSE, manifest_meta = manifest_meta || '{"disabledByPermission":true}' WHERE id = $1`, [id]);
        await repo.setServerEnabled(id, false);
        expect(await off()).toBe(true);
        await repo.setServerEnabled(id, true);
        await repo.setServerEnabled(id, false);
        expect(await off()).toBe(false);
        await store.replaceInstalled(id, next());
        expect((await row(id)).enabled).toBe(false);
    });

    it('실행 대상이 달라지면 로그인과 샌드박스 허용을 이어 쓰지 않는다', async () => {
        const store = mcpServerComponentStore(pool);
        const { id } = await store.insertInstalled(input());
        const other = await store.insertInstalled(input({ name: 'other', serverKey: 'other' }));
        for (const s of [id, other.id]) await signIn(s);
        await pool.query(`UPDATE mcp_servers SET sandbox_bridge_allowed = TRUE WHERE user_id = $1`, [USER]);

        await store.replaceInstalled(id, next());
        expect((await signedIn()).sort()).toEqual([id, other.id].sort());
        expect((await row(id)).sandbox_bridge_allowed).toBe(true);

        await store.replaceInstalled(id, next({ args: ['-y', 'another-mcp@1.0.0'], sameTarget: false }));
        expect(await signedIn()).toEqual([other.id]);
        expect((await row(id)).sandbox_bridge_allowed).toBe(false);
        expect((await row(other.id)).sandbox_bridge_allowed).toBe(true);
    });

    it('자리표시자는 암호화하지 않는다 — 값이 비었다는 것을 알 수 있다', async () => {
        const store = mcpServerComponentStore(pool);
        await store.insertInstalled(input({ env: { TOKEN: '${TOKEN}', MODE: 'fast' } }));
        expect((await store.listInstalled(EXT))[0].env).toEqual({ TOKEN: '${TOKEN}', MODE: 'fast' });
    });

    it('제어 env 키는 저장하지 않고, 남의 서버는 바꾸지 못한다', async () => {
        const store = mcpServerComponentStore(pool);
        await expect(store.insertInstalled(input({ env: { NODE_OPTIONS: '--require x' } }))).rejects.toThrow(/NODE_OPTIONS/);
        const { id } = await store.insertInstalled(input());
        await expect(store.replaceInstalled(id, next({ userId: 'someone-else' }))).rejects.toThrow(/MCP_SERVER_NOT_FOUND/);
    });

    it('게시 후보는 쓰고 있는 서버뿐이다 — 승인 대기·거절해 보관된 것은 빠진다', async () => {
        const store = mcpServerComponentStore(pool);
        for (const status of ['active', 'draft', 'archived']) {
            await pool.query(`INSERT INTO mcp_servers (id, name, transport_type, user_id, visibility, status, enabled) VALUES ($1, $1, 'stdio', $2, 'user_private', $3, FALSE)`, [`mcp-pub-${status}`, USER, status]);
        }
        expect((await store.listExportCandidates(USER)).map((x) => x.id)).toEqual(['mcp-pub-active']);
        expect((await store.getForExport(USER, ['mcp-pub-active', 'mcp-pub-draft', 'mcp-pub-archived'])).map((x) => x.id)).toEqual(['mcp-pub-active']);
    });

    it('선택을 푼 서버는 접속 값과 로그인 토큰까지 지우고 다른 서버는 그대로 둔다', async () => {
        const store = mcpServerComponentStore(pool);
        const { id } = await store.insertInstalled(input());
        const kept = await store.insertInstalled(input({ name: 'kept', serverKey: 'kept' }));
        for (const s of [id, kept.id]) await signIn(s);
        await store.removeByIds([]);
        expect(await signedIn()).toHaveLength(2);
        await store.removeByIds([id]);
        expect(await row(id)).toBeUndefined();
        expect(await signedIn()).toEqual([kept.id]);
        expect((await row(kept.id)).env.MODE).toBe('fast');
    });

    it('확장을 제거하면 그 확장의 서버(거절해 보관한 것 포함)를 토큰까지 지운다', async () => {
        const store = mcpServerComponentStore(pool);
        const { id } = await store.insertInstalled(input());
        const rejected = await store.insertInstalled(input({ name: 'rejected', serverKey: 'rejected', activate: false }));
        await pool.query(`UPDATE mcp_servers SET status = 'archived' WHERE id = $1`, [rejected.id]);
        await pool.query(`INSERT INTO mcp_servers (id, name, transport_type, user_id, visibility) VALUES ('mcp-own', 'own', 'stdio', $1, 'user_private')`, [USER]);
        for (const s of [id, 'mcp-own']) await signIn(s);
        await store.removeLinked(EXT);
        expect((await pool.query(`SELECT id FROM mcp_servers WHERE user_id = $1`, [USER])).rows).toEqual([{ id: 'mcp-own' }]);
        expect(await signedIn()).toEqual(['mcp-own']);
        expect(await store.claimName(USER, ['docs'])).toBe('docs');
    });
});
