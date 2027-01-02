/**
 * 동봉 파일로 실행하는 MCP 서버의 설치 — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용). 가짜 플러그인(demo)을 쓴다.
 *
 * 고정하는 것: 새 설치(계획 본문에는 목록만, 내용은 내용 해시 표 → 적용 때 서버 파일 표로) / 스킬만 설치돼 있던 확장을 같은 커밋으로
 * 다시 계획하면 서버가 새 구성요소로 추가된다 / 업데이트로 파일이 바뀌면 교체하고 다시 띄운다 / 확장을 지우면 서버 파일도 지워진다 /
 * 계획이 받은 파일이 정리됐으면 적용을 거절한다.
 */
import { Pool } from 'pg';
import { validateExtensionManifest } from '../../agents/git-ingest/extension-manifest-validator';
import { latest } from '../../install/__tests__/stubs';
import { buildInstallPlan, countAddedComponents } from '../../install/plan';
import { InstallPlanRepository } from '../../install/plan-repository';
import { removeExtension } from '../../install/remove';
import { InstallService } from '../../install/service';
import type { InstallSource } from '../../install/source';
import type { InstallPlan, PlanMcpServer } from '../../install/types';
import { sha256Hex } from '../../runtime-ports/mcp-bundle';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

let mockPool: Pool;
jest.mock('../../data/models/unified-database', () => ({
    getPool: () => mockPool,
    getUnifiedDatabase: () => ({ getPool: () => mockPool, logAudit: async () => undefined }),
}));
const mockRuntime = { supported: true, released: [] as string[], connected: [] as string[], disposed: [] as string[] };
jest.mock('../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        releaseServers: async (_u: string, ids: string[]) => { mockRuntime.released.push(...ids); return ids.length; },
        connectServers: async (_u: string, ids: string[], _since: number, changed: string[]) => { mockRuntime.released.push(...changed); mockRuntime.connected.push(...ids); },
        disposeServers: async (_u: string, ids: string[]) => { mockRuntime.disposed.push(...ids); },
        describeServers: async (_u: string, ids: string[]) => ids.map((id) => ({ id, name: id, state: 'connected', toolCount: 1 })),
        bundledServerSupport: () => (mockRuntime.supported ? { supported: true } : { supported: false, reason: 'sandbox off' }),
    }),
}));

const USER = 'install-bundled-mcp-user';
const URL = 'https://github.com/acme/demo-tools';
const ROOT = '${CLAUDE_PLUGIN_ROOT}';
const BINARY = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x0a]);
const skillMd = `---\nname: demo-skill\ndescription: 데모 스킬\n---\n\n# demo\n\nmcp__demo__ctx_run 과 mcp__plugin_demo-tools_demo__ctx_stats 를 부른다.\n`;
const pluginJson = JSON.stringify({ name: 'demo-tools', version: '1.0.0', mcpServers: { demo: { command: 'node', args: [`${ROOT}/server.mjs`, '--agent', 'x'] } } });

type Files = Record<string, string | Buffer>;
const V1: Files = {
    '.claude-plugin/plugin.json': pluginJson,
    'skills/demo/SKILL.md': skillMd,
    'server.mjs': '// v1 server',
    'lib/util.js': 'module.exports = 1',
    'assets/blob.bin': BINARY,
};
const V2: Files = { ...V1, 'server.mjs': '// v2 server', 'lib/new.js': 'module.exports = 2' };
delete V2['lib/util.js'];

function source(files: Files, commit: string): InstallSource {
    const v = validateExtensionManifest(pluginJson);
    if (!v.ok) throw new Error(v.errors.join());
    const buf = (p: string): Buffer => { const c = files[p]; if (c === undefined) throw new Error(`FILE_NOT_FOUND: ${p}`); return Buffer.isBuffer(c) ? c : Buffer.from(c); };
    return {
        kind: 'git', address: URL, url: URL, commit, path: '.claude-plugin/plugin.json', trackingRef: null, owner: 'acme', repo: 'demo-tools',
        request: { url: URL, ref: null, path: null, choice: null, catalogSubpath: null, pinEntrySha: false },
        files: {
            entries: Object.keys(files).map((path) => ({ path, type: 'blob' as const, sha: 's', size: buf(path).length })),
            root: '', read: async (p) => buf(p).toString('utf8'), readBytes: async (p) => buf(p),
        },
        manifest: v.manifest, isDeclared: () => true, servers: [], addonPermissions: undefined, addonScope: undefined, warnings: [],
    };
}

describeOrSkip('동봉 MCP 서버 설치', () => {
    const service = () => new InstallService(mockPool);
    const planOf = async (s: InstallSource): Promise<{ id: string; plan: InstallPlan }> => {
        const plan = await buildInstallPlan(mockPool, s, { userId: USER, packages: latest('9.9.9') });
        const stored = await new InstallPlanRepository(mockPool).create(USER, plan);
        return { id: stored.id, plan: stored.plan! };
    };
    const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await mockPool.query(sql, params)).rows as T[];
    const servers = () => q<{ id: string; name: string; status: string; command: string; args: string[]; manifest_meta: { bundle?: { digest: string; script: string } } }>(
        `SELECT id, name, status, command, args, manifest_meta FROM mcp_servers WHERE user_id = $1 ORDER BY name`, [USER]);
    const serverFiles = (id: string) => q<{ rel_path: string; sha256: string; content: Buffer }>(
        `SELECT rel_path, sha256, content FROM mcp_server_files WHERE server_id = $1 ORDER BY rel_path COLLATE "C"`, [id]);
    const mcpOf = (p: InstallPlan) => p.components.find((c): c is PlanMcpServer => c.kind === 'mcp')!;
    const blobsOf = (p: InstallPlan) => mcpOf(p).bundle!.files.map((f) => f.sha256);

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN });
        await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user') ON CONFLICT DO NOTHING`, [USER]);
    });
    beforeEach(() => {
        mockRuntime.supported = true;
        mockRuntime.released.length = 0; mockRuntime.connected.length = 0; mockRuntime.disposed.length = 0;
    });
    afterEach(async () => {
        await mockPool.query(`DELETE FROM addon_installations WHERE addon_id IN (SELECT 'ext:' || id FROM user_extensions WHERE user_id = $1)`, [USER]);
        await mockPool.query(`DELETE FROM agent_skills WHERE created_by = $1`, [USER]);
        for (const t of ['mcp_servers', 'user_agents', 'extension_install_plans', 'user_extensions']) await mockPool.query(`DELETE FROM ${t} WHERE user_id = $1`, [USER]);
        await mockPool.query(`DELETE FROM extension_install_blobs`);
    });
    afterAll(async () => {
        await mockPool.query(`DELETE FROM users WHERE id = $1`, [USER]);
        await mockPool.end();
    });

    it('새 설치 — 계획 본문에는 목록만, 적용하면 서버 파일 표에 바이트 그대로', async () => {
        const { id, plan } = await planOf(source(V1, 'sha-1'));
        expect(JSON.stringify(plan)).not.toContain('v1 server');
        expect((await q(`SELECT plan::text AS t FROM extension_install_plans WHERE id = $1`, [id]))[0]).not.toMatchObject({ t: expect.stringContaining('v1 server') });
        expect((await q<{ n: string }>(`SELECT count(*) AS n FROM extension_install_blobs WHERE sha256 = ANY($1)`, [blobsOf(plan)]))[0].n).toBe('5');

        const applied = await service().applyPlan({ userId: USER, planId: id });
        const [srv] = await servers();
        expect(srv).toMatchObject({ status: 'active', command: 'node', args: [`${ROOT}/server.mjs`, '--agent', 'x'] });
        expect(srv.manifest_meta.bundle).toMatchObject({ digest: mcpOf(plan).bundle!.digest, script: 'server.mjs' });
        const files = await serverFiles(srv.id);
        expect(files.map((f) => f.rel_path)).toEqual(['.claude-plugin/plugin.json', 'assets/blob.bin', 'lib/util.js', 'server.mjs', 'skills/demo/SKILL.md']);
        expect(files.find((f) => f.rel_path === 'assets/blob.bin')!.content.equals(BINARY)).toBe(true);
        expect(files.every((f) => sha256Hex(f.content) === f.sha256)).toBe(true);
        expect(applied.activeServerIds).toEqual([srv.id]);
        expect(mockRuntime.connected).toEqual([srv.id]);
    });

    it('스킬만 설치돼 있던 확장 — 같은 커밋으로 다시 계획하면 서버가 새 구성요소로 추가된다', async () => {
        mockRuntime.supported = false;
        const first = await planOf(source(V1, 'sha-1'));
        expect(mcpOf(first.plan).blocked?.code).toBe('MCP_BUNDLE_SANDBOX_REQUIRED');
        await service().applyPlan({ userId: USER, planId: first.id });
        expect(await servers()).toEqual([]);

        mockRuntime.supported = true;
        // 업데이트 확인 — 같은 커밋이어도 새로 들어올 서버를 센다. 아무것도 저장하지 않는다
        const [{ id: extensionId }] = await q<{ id: string }>(`SELECT id FROM user_extensions WHERE user_id = $1`, [USER]);
        const count = () => countAddedComponents(mockPool, source(V1, 'sha-1'), { userId: USER, packages: latest('9.9.9'), extensionId });
        const stored = async () => (await q<{ blobs: string; plans: string }>(
            `SELECT (SELECT count(*) FROM extension_install_blobs) AS blobs, (SELECT count(*) FROM extension_install_plans WHERE user_id = $1) AS plans`, [USER]))[0];
        const before = await stored();
        expect(await count()).toBe(1);
        expect(await stored()).toEqual(before);

        const again = await planOf(source(V1, 'sha-1'));
        expect(again.plan.mode).toBe('update');
        expect(mcpOf(again.plan)).toMatchObject({ change: 'new', selected: true });
        const applied = await service().applyPlan({ userId: USER, planId: again.id });
        const [srv] = await servers();
        expect(srv).toMatchObject({ status: 'active' });
        expect(await serverFiles(srv.id)).toHaveLength(5);
        expect(applied.result.mcpServers).toEqual([expect.objectContaining({ id: srv.id, change: 'new' })]);
        // 그 뒤로는 같은 커밋이면 current — 업데이트 확인도 더 알리지 않는다
        expect(await count()).toBe(0);
        expect((await planOf(source(V1, 'sha-1'))).plan.mode).toBe('current');
    });

    it('업데이트 — 실행 명령이 같아도 파일이 바뀌면 교체하고 다시 띄운다', async () => {
        const first = await planOf(source(V1, 'sha-1'));
        await service().applyPlan({ userId: USER, planId: first.id });
        const [before] = await servers();

        const next = await planOf(source(V2, 'sha-2'));
        expect(mcpOf(next.plan)).toMatchObject({ change: 'changed', existingId: before.id });
        const applied = await service().applyPlan({ userId: USER, planId: next.id });
        const [after] = await servers();
        expect(after.id).toBe(before.id);
        expect(after.manifest_meta.bundle!.digest).toBe(mcpOf(next.plan).bundle!.digest);
        expect(after.manifest_meta.bundle!.digest).not.toBe(before.manifest_meta.bundle!.digest);
        const files = await serverFiles(after.id);
        expect(files.map((f) => f.rel_path)).toEqual(['.claude-plugin/plugin.json', 'assets/blob.bin', 'lib/new.js', 'server.mjs', 'skills/demo/SKILL.md']);
        expect(files.find((f) => f.rel_path === 'server.mjs')!.content.toString()).toBe('// v2 server');
        expect(applied.changedServerIds).toEqual([after.id]);
        expect(mockRuntime.released).toEqual([after.id]);
    });

    it('제거 — 확장을 지우면 서버와 그 파일이 함께 지워지고 자원 정리를 부른다', async () => {
        const { id } = await planOf(source(V1, 'sha-1'));
        const applied = await service().applyPlan({ userId: USER, planId: id });
        const [srv] = await servers();
        await removeExtension(mockPool, applied.result.extensionId, USER);
        expect(await servers()).toEqual([]);
        expect(await serverFiles(srv.id)).toEqual([]);
        expect(mockRuntime.disposed).toContain(srv.id);
    });

    it('계획이 받은 파일이 그 사이 정리됐으면 적용을 거절한다(원본을 다시 읽지 않는다)', async () => {
        const { id, plan } = await planOf(source(V1, 'sha-1'));
        await mockPool.query(`DELETE FROM extension_install_blobs WHERE sha256 = $1`, [blobsOf(plan)[0]]);
        await expect(service().applyPlan({ userId: USER, planId: id })).rejects.toMatchObject({ code: 'INSTALL_PLAN_STALE' });
        expect(await servers()).toEqual([]);
    });
});
