/**
 * 설치 적용 — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용).
 *
 * 고정하는 것: 본 계획이 그대로 저장된다 / 하나라도 실패하면 아무것도 바뀌지 않는다(옛 판 유지) / 업데이트는 같은 행을 제자리에서
 * 바꾼다(스킬 배정·서버 이름·접속 값 유지) / 낡은 계획·남의 계획·이미 적용한 계획은 거절 / 필수 입력이 비면 거절 /
 * 제거한 뒤 다시 설치하면 이름이 같다.
 */
import { Pool } from 'pg';
import { validateExtensionManifest } from '../../agents/git-ingest/extension-manifest-validator';
import { applyInstallPlan } from '../../install/apply';
import { synthesizeManifest } from '../../install/declared';
import { digest, sourceOf } from '../../install/serverless-source';
import { fakeGit, latest, packagesOf, sourceDeps, superpowersHookEntries } from '../../install/__tests__/stubs';
import { readInstallRecord } from '../../install/install-record';
import { buildInstallPlan } from '../../install/plan';
import type { UserExtensionRow } from '../../data/repositories/user-extension-repository';
import { InstallPlanRepository } from '../../install/plan-repository';
import { removeExtension } from '../../install/remove';
import { InstallService } from '../../install/service';
import type { InstallSource } from '../../install/source';
import type { InstallPlan, PlanMcpServer } from '../../install/types';
import { clearOrgMembershipCache } from '../../services/org/membership-cache';
import { decryptToken } from '../../utils/token-crypto';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

let mockPool: Pool;
jest.mock('../../data/models/unified-database', () => ({
    getPool: () => mockPool,
    getUnifiedDatabase: () => ({ getPool: () => mockPool, logAudit: async (a: { action: string }) => { mockAudits.push(a.action); } }),
}));
const mockAudits: string[] = [];
const mockRuntime = { released: [] as string[], connected: [] as string[], disposed: [] as string[] };
jest.mock('../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        releaseServers: async (_u: string, ids: string[]) => { mockRuntime.released.push(...ids); return ids.length; },
        connectServers: async (_u: string, ids: string[], _since: number, changed: string[]) => { mockRuntime.released.push(...changed); mockRuntime.connected.push(...ids); },
        disposeServers: async (_u: string, ids: string[]) => { mockRuntime.disposed.push(...ids); },
        describeServers: async (_u: string, ids: string[]) => ids.map((id) => ({ id, name: id, state: 'connected', toolCount: 2 })),
    }),
}));

const USER = 'install-apply-user';
const OTHER = 'install-apply-other';
const URL = 'https://github.com/acme/pack';
const skillMd = (name: string, body: string) => `---\nname: ${name}\ndescription: ${name} 설명\n---\n\n# ${name}\n\n${body}\n`;
const agentMd = (body: string) => `---\nname: reviewer\ndescription: 리뷰어\n---\n${body}\n`;
const mcpJson = (servers: Record<string, unknown>) => JSON.stringify({ mcpServers: servers });
const DOCS = { command: 'npx', args: ['-y', 'docs-mcp@1.0.0'], env: { DOCS_TOKEN: '${DOCS_TOKEN}', MODE: 'fast' } };

const V1: Record<string, string> = {
    'skills/alpha/SKILL.md': skillMd('alpha', '알파 본문은 바뀌지 않는다.'),
    'skills/beta/SKILL.md': skillMd('beta', '베타 첫 번째 본문이다.'),
    'skills/gone/SKILL.md': skillMd('gone', '다음 판에서 사라진다.'),
    'agents/reviewer.md': agentMd('너는 꼼꼼한 코드 리뷰어다. 변경을 검토한다.'),
    '.mcp.json': mcpJson({ docs: DOCS }),
};
const V2: Record<string, string> = {
    'skills/alpha/SKILL.md': V1['skills/alpha/SKILL.md'],
    'skills/beta/SKILL.md': skillMd('beta', '베타 두 번째 본문이다.'),
    'skills/delta/SKILL.md': skillMd('delta', '새로 생긴 스킬이다.'),
    'agents/reviewer.md': agentMd('너는 더 꼼꼼한 코드 리뷰어다. 테스트도 검토한다.'),
    '.mcp.json': mcpJson({ docs: { ...DOCS, args: ['-y', 'docs-mcp@2.0.0'] }, extra: { command: 'uvx', args: ['extra-mcp==1.0.0'] } }),
};

function source(files: Record<string, string>, commit: string, over: Partial<InstallSource> = {}, manifest: Record<string, unknown> = {}): InstallSource {
    const v = validateExtensionManifest(JSON.stringify({ name: 'pack', version: '1.0.0', ...manifest }));
    if (!v.ok) throw new Error(v.errors.join());
    return {
        kind: 'git', address: URL, url: URL, commit, path: '.claude-plugin/plugin.json', trackingRef: null, owner: 'acme', repo: 'pack',
        request: { url: URL, ref: null, path: null, choice: null, catalogSubpath: null, pinEntrySha: false },
        files: {
            entries: Object.entries(files).map(([path, c]) => ({ path, type: 'blob' as const, sha: 's', size: Buffer.byteLength(c) })),
            root: '', read: async (path) => { if (!(path in files)) throw new Error(`FILE_NOT_FOUND: ${path}`); return files[path]; },
        },
        manifest: v.manifest, isDeclared: () => true, servers: [], addonPermissions: undefined, addonScope: undefined, warnings: [], ...over,
    };
}

describeOrSkip('설치 적용', () => {
    const service = () => new InstallService(mockPool);
    const planOf = async (s: InstallSource, userId = USER, extensionId?: string): Promise<{ id: string; plan: InstallPlan }> => {
        const plan = await buildInstallPlan(mockPool, s, { userId, packages: latest('9.9.9'), ...(extensionId ? { extensionId } : {}) });
        const stored = await new InstallPlanRepository(mockPool).create(userId, plan);
        return { id: stored.id, plan: stored.plan! };
    };
    const docsEnv = { 'mcp:docs': { DOCS_TOKEN: 'first-secret' } };
    const install = async (s: InstallSource, over: Record<string, unknown> = {}) => {
        const { id } = await planOf(s);
        return service().applyPlan({ userId: USER, planId: id, env: docsEnv, ...over });
    };
    const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await mockPool.query(sql, params)).rows as T[];
    const skills = () => q<{ id: string; name: string; status: string; content: string; extension_id: string | null }>(
        `SELECT id, name, status, content, extension_id FROM agent_skills WHERE created_by = $1 ORDER BY name`, [USER]);
    const servers = () => q<{ id: string; name: string; status: string; enabled: boolean; args: string[]; env: Record<string, string>; extension_id: string | null }>(
        `SELECT id, name, status, enabled, args, env, extension_id FROM mcp_servers WHERE user_id = $1 ORDER BY name`, [USER]);
    const agents = () => q<{ id: string; name: string; system_prompt: string; is_active: boolean; approval_status: string; extension_id: string | null }>(
        `SELECT id, name, system_prompt, is_active, approval_status, extension_id FROM user_agents WHERE user_id = $1 ORDER BY name`, [USER]);
    const extension = async (id: string) => (await q<{ version: string; source_ref: string; status: string; manifest: Record<string, never> }>(
        `SELECT * FROM user_extensions WHERE id = $1`, [id]))[0];

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN });
        for (const u of [USER, OTHER]) {
            await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user') ON CONFLICT DO NOTHING`, [u]);
        }
    });
    beforeEach(() => {
        mockAudits.length = 0;
        mockRuntime.released.length = 0; mockRuntime.connected.length = 0; mockRuntime.disposed.length = 0;
    });
    afterEach(async () => {
        await mockPool.query(`DELETE FROM addon_installations WHERE addon_id IN (SELECT 'ext:' || id FROM user_extensions WHERE user_id = ANY($1))`, [[USER, OTHER]]);
        await mockPool.query(`DELETE FROM agent_skills WHERE created_by = ANY($1)`, [[USER, OTHER]]);
        for (const t of ['mcp_servers', 'user_agents', 'extension_install_plans', 'user_extensions']) await mockPool.query(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    });
    afterAll(async () => {
        await mockPool.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER]]);
        await mockPool.end();
    });

    it('새 설치 — 확인한 것이 바로 쓸 수 있게 저장되고 연결을 시작한다', async () => {
        const { id } = await planOf(source(V1, 'sha-1'));
        const applied = await service().applyPlan({ userId: USER, planId: id, env: docsEnv });
        expect((await skills()).map((s) => [s.name, s.status, s.extension_id])).toEqual(
            ['alpha', 'beta', 'gone'].map((n) => [n, 'active', applied.result.extensionId]));
        expect(await agents()).toMatchObject([{ name: 'pack-reviewer', is_active: true, approval_status: 'approved' }]);
        const [docs] = await servers();
        expect(docs).toMatchObject({ name: 'docs', status: 'active', enabled: true, env: { MODE: 'fast' } });
        expect(decryptToken(docs.env.DOCS_TOKEN)).toBe('first-secret');
        expect(mockRuntime.connected).toEqual([docs.id]);
        expect(mockAudits).toEqual(['extension.installed']);
        // 주입 본문이 함께 저장된다
        expect((await q(`SELECT prompt_md FROM skill_manifests WHERE id = $1`, [applied.result.skills[0].id]))[0]).toMatchObject({ prompt_md: expect.stringContaining('알파 본문') });
        // 상태 행·계획 행·설치 기록
        expect(await q(`SELECT name, state, source FROM addon_installations WHERE addon_id = $1`, [`ext:${applied.result.extensionId}`])).toEqual([{ name: 'pack', state: 'enabled', source: 'git' }]);
        const stored = await service().getPlan(id, USER);
        expect(stored).toMatchObject({ status: 'applied', plan: null, extensionId: applied.result.extensionId, result: { name: 'pack', mode: 'install' } });
        expect(JSON.stringify((await extension(applied.result.extensionId)).manifest)).not.toContain('first-secret');
        expect(await service().connections(stored)).toEqual([expect.objectContaining({ id: docs.id, state: 'connected', toolCount: 2 })]);
    });

    it('superpowers — 초안 확인 후 소유자에게만 배정하며 업데이트에서는 해제한 설정을 유지한다', async () => {
        const url = 'https://github.com/obra/superpowers';
        const packageAt = (commit: string) => {
            const s = source({
                'skills/using-superpowers/SKILL.md': skillMd('using-superpowers', `세션 시작 지침의 본문입니다. 판 번호 ${commit}.`),
                'skills/alpha/SKILL.md': V1['skills/alpha/SKILL.md'],
            }, commit, { address: url, url, owner: 'obra', repo: 'superpowers' }, { name: 'superpowers', version: '7.0.2' });
            s.files.entries = [...s.files.entries, ...superpowersHookEntries];
            return s;
        };
        const assignedIds = async (userId: string) => (await q<{ skill_id: string }>(
            `SELECT skill_id FROM agent_skill_assignments WHERE agent_id = $1`, [`user:${userId}`])).map((row) => row.skill_id);
        const original = packageAt('sha-1');
        const draftPlan = await planOf(original);
        const draft = await service().applyPlan({ userId: USER, planId: draftPlan.id, activate: false });
        const extensionId = draft.result.extensionId;
        const intro = draft.result.skills.find((s) => s.name === 'using-superpowers')!;
        expect(await assignedIds(USER)).toEqual([]);

        const confirmed = await planOf(original, USER, extensionId);
        await service().applyPlan({ userId: USER, planId: confirmed.id });
        expect(await assignedIds(USER)).toEqual([intro.id]);
        expect(await assignedIds(OTHER)).toEqual([]);
        expect(await skills()).toContainEqual(expect.objectContaining({ id: intro.id, name: 'using-superpowers', status: 'active' }));

        await mockPool.query(`DELETE FROM agent_skill_assignments WHERE agent_id = $1 AND skill_id = $2`, [`user:${USER}`, intro.id]);
        const update = await planOf(packageAt('sha-2'), USER, extensionId);
        expect(update.plan.components.find((c) => c.name === 'using-superpowers')).toMatchObject({ change: 'changed' });
        await service().applyPlan({ userId: USER, planId: update.id });
        expect(await assignedIds(USER)).toEqual([]);

        await mockPool.query(`INSERT INTO agent_skill_assignments (agent_id, skill_id, priority) VALUES ($1, $2, 0)`, [`user:${USER}`, intro.id]);
        const adjust = await planOf(packageAt('sha-2'), USER, extensionId);
        await service().applyPlan({ userId: USER, planId: adjust.id, select: ['skill:skills/alpha/SKILL.md'] });
        expect(await assignedIds(USER)).toEqual([]);
    });

    it('업데이트 — 같은 행을 제자리에서 바꾸고, 저장된 접속 값·배정·이름을 유지한다', async () => {
        const first = await install(source(V1, 'sha-1'));
        const before = await skills();
        const beta = before.find((s) => s.name === 'beta')!;
        await mockPool.query(`INSERT INTO agent_skill_assignments (agent_id, skill_id, priority) VALUES ('agent-x', $1, 0)`, [beta.id]);
        const [docsBefore] = await servers();

        const { id, plan } = await planOf(source(V2, 'sha-2', {}, { version: '2.0.0' }));
        expect(plan.mode).toBe('update');
        expect(plan.components.map((c) => [c.name, c.change, c.selected])).toEqual([
            ['alpha', 'same', true], ['beta', 'changed', true], ['delta', 'new', true], ['reviewer', 'changed', true], ['docs', 'changed', true], ['extra', 'new', true],
        ]);
        // 저장된 값이 있으면 다시 묻지 않는다
        const applied = await service().applyPlan({ userId: USER, planId: id });
        expect(applied.result).toMatchObject({ extensionId: first.result.extensionId, mode: 'update', removed: [{ kind: 'skill', name: 'gone' }] });

        const after = await skills();
        expect(after.filter((s) => s.status === 'active').map((s) => s.name)).toEqual(['alpha', 'beta', 'delta']);
        expect(after.find((s) => s.name === 'beta')).toMatchObject({ id: beta.id, content: expect.stringContaining('두 번째') });
        expect(after.find((s) => s.name === 'gone')).toMatchObject({ status: 'archived', extension_id: null });
        expect(await q(`SELECT agent_id FROM agent_skill_assignments WHERE skill_id = $1`, [beta.id])).toHaveLength(1);
        // 그대로인 스킬은 수정 이력을 늘리지 않는다
        expect(await q(`SELECT 1 FROM skill_revisions WHERE skill_id = $1`, [before.find((s) => s.name === 'alpha')!.id])).toHaveLength(0);
        const docs = (await servers()).find((s) => s.name === 'docs')!;
        expect(docs).toMatchObject({ id: docsBefore.id, args: ['-y', 'docs-mcp@2.0.0'] });
        expect(decryptToken(docs.env.DOCS_TOKEN)).toBe('first-secret');
        expect((await agents())[0]).toMatchObject({ system_prompt: expect.stringContaining('더 꼼꼼한') });
        expect((await extension(first.result.extensionId))).toMatchObject({ version: '2.0.0', source_ref: 'sha-2' });
        expect(mockAudits).toEqual(['extension.installed', 'extension.updated']);
        // 바뀐 서버는 옛 연결을 닫고 다시 띄운다
        expect(mockRuntime.released).toEqual([docs.id]);
    });

    it('구성요소 하나를 빼도 그대로인 서버는 끊지 않는다', async () => {
        await install(source(V2, 'sha-1'));
        const [docs, extra] = await servers();
        mockRuntime.released.length = 0; mockRuntime.disposed.length = 0;
        const { id, plan } = await planOf(source(V2, 'sha-1'));
        expect(plan.mode).toBe('current');
        await service().applyPlan({ userId: USER, planId: id, select: plan.components.map((c) => c.id).filter((c) => c !== 'mcp:extra') });
        expect((await servers()).map((s) => s.name)).toEqual([docs.name]);
        expect([mockRuntime.released, mockRuntime.disposed]).toEqual([[extra.id], [extra.id]]);
    });

    it('새 판을 설치할 수 없는 구성요소는 지금 설치된 것을 그대로 둔다', async () => {
        const first = await install(source(V1, 'sha-1'));
        const before = { skills: await skills(), servers: await servers() };
        const broken = {
            ...V1, 'skills/beta/SKILL.md': '머리말이 없다', 'skills/alpha/SKILL.md': skillMd('alpha', '알파의 새 본문이다.'),
            '.mcp.json': mcpJson({ docs: { command: 'node', args: ['server.js'] } }),
        };
        const { id, plan } = await planOf(source(broken, 'sha-2', {}, { version: '2.0.0' }));
        expect(plan.components.filter((c) => c.blocked).map((c) => [c.id, c.notes.map((n) => n.code)])).toEqual([
            ['skill:skills/beta/SKILL.md', ['INSTALLED_ONE_KEPT']], ['mcp:docs', ['INSTALLED_ONE_KEPT']],
        ]);
        const { result } = await service().applyPlan({ userId: USER, planId: id });
        expect(result).toMatchObject({ extensionId: first.result.extensionId, mode: 'update', removed: [] });
        expect(await servers()).toEqual(before.servers);
        const of = (list: Awaited<ReturnType<typeof skills>>, name: string) => list.find((s) => s.name === name);
        expect(of(await skills(), 'beta')).toEqual(of(before.skills, 'beta'));
        expect(of(await skills(), 'alpha')!.content).toContain('알파의 새 본문');
        expect([mockRuntime.released, mockRuntime.disposed]).toEqual([[], []]);
        const [{ manifest }] = await q<{ manifest: unknown }>(`SELECT manifest FROM user_extensions WHERE id = $1`, [first.result.extensionId]);
        expect(readInstallRecord(manifest).installed.get('mcp:docs')).toBe(before.servers[0].id);
        // 고쳐진 판이 나오면 같은 행을 이어 쓴다
        const fixed = await planOf(source(V2, 'sha-3', {}, { version: '3.0.0' }));
        await service().applyPlan({ userId: USER, planId: fixed.id });
        expect((await servers()).find((s) => s.name === 'docs')).toMatchObject({ id: before.servers[0].id, args: ['-y', 'docs-mcp@2.0.0'] });
    });

    it('네트워크 권한이 없는 판으로 바꾸면 그대로 둔 서버도 막고 끊는다', async () => {
        const CLOUD = { type: 'http', url: 'https://mcp.example.com/mcp' };
        const files = { '.mcp.json': mcpJson({ docs: DOCS, cloud: CLOUD, odd: { command: 'npx', args: ['-y', 'odd-mcp@1.0.0'] } }) };
        await install(source(files, 'sha-1'));
        const row = async (name: string) => (await q<{ id: string; enabled: boolean; sandbox_network: string; manifest_meta: Record<string, unknown> }>(
            `SELECT id, enabled, sandbox_network, manifest_meta FROM mcp_servers WHERE user_id = $1 AND name = $2`, [USER, name]))[0];
        const [cloud, odd] = [await row('cloud'), await row('odd')];
        mockRuntime.released.length = 0; mockRuntime.connected.length = 0;

        const next = { '.mcp.json': mcpJson({ docs: DOCS, cloud: CLOUD, odd: { command: 'node', args: ['server.js'] } }) };
        const { id, plan } = await planOf(source(next, 'sha-2', { addonPermissions: [] }));
        const noted = (cid: string) => { const c = plan.components.find((x) => x.id === cid)!; return [c.blocked?.code, c.notes.map((n) => n.code)]; };
        expect(noted('mcp:cloud')).toEqual(['PERMISSION_DENIED', ['INSTALLED_SERVER_STOPPED']]);
        expect(noted('mcp:odd')).toEqual(['MCP_RUNNER_UNSUPPORTED', ['INSTALLED_ONE_KEPT']]);
        await service().applyPlan({ userId: USER, planId: id });
        expect(await row('cloud')).toMatchObject({ id: cloud.id, enabled: false, manifest_meta: { disabledByPermission: true } });
        expect(await row('odd')).toMatchObject({ id: odd.id, enabled: true, sandbox_network: 'none' });
        expect(mockRuntime.released).toEqual(expect.arrayContaining([cloud.id, odd.id]));
        expect(mockRuntime.connected).not.toContain(cloud.id);

        // 권한을 다시 승인하고, 그 권한을 쓰는 판을 확인해 적용하면 다시 켜진다
        const open = source(files, 'sha-3', { addonPermissions: ['network:internet'] });
        expect((await planOf(open)).plan.components.find((c) => c.id === 'mcp:cloud')!.blocked?.code).toBe('PERMISSION_REVIEW_REQUIRED');
        await mockPool.query(`UPDATE user_extensions SET permissions_granted = '["network:internet"]' WHERE user_id = $1`, [USER]);
        const reopened = await planOf(open);
        expect(reopened.plan.components.find((c) => c.id === 'mcp:cloud')).toMatchObject({ change: 'changed', selected: true });
        await service().applyPlan({ userId: USER, planId: reopened.id });
        expect(await row('cloud')).toMatchObject({ id: cloud.id, enabled: true });
        expect((await row('cloud')).manifest_meta).not.toHaveProperty('disabledByPermission');
        expect((await row('odd')).sandbox_network).toBe('full');
        expect(mockRuntime.connected).toContain(cloud.id);
    });

    it('확인 화면에 나온 것만 지운다 — 계획 뒤에 생긴 것은 건드리지 않는다', async () => {
        const first = await install(source(V1, 'sha-1'));
        const { id, plan } = await planOf(source(V2, 'sha-2'));
        expect(plan.removals.map((r) => [r.kind, r.name])).toEqual([['skill', 'gone']]);
        expect(plan.notices).toContainEqual({ code: 'COMPONENTS_WILL_BE_REMOVED', message: '새 판에 없어 적용하면 지워집니다: gone', detail: 'gone' });
        await mockPool.query(`INSERT INTO agent_skills (id, name, description, content, category, created_by, status, extension_id) VALUES ('install-apply-late', 'late', '', 'x', 'general', $1, 'active', $2)`, [USER, first.result.extensionId]);
        await service().applyPlan({ userId: USER, planId: id });
        expect((await skills()).filter((s) => s.status === 'active').map((s) => s.name)).toEqual(['alpha', 'beta', 'delta', 'late']);
    });

    it('사용자가 고친 에이전트는 업데이트가 덮어쓰지 않는다', async () => {
        await install(source(V1, 'sha-1'));
        const edit = (prompt: string) => mockPool.query(`UPDATE user_agents SET system_prompt = $2 WHERE user_id = $1`, [USER, prompt]);
        const original = (await agents())[0].system_prompt;
        await edit('내가 고친 지침이다.');
        // 설치할 수 없는 판을 거쳐도 고친 것을 안다
        const broken = await planOf(source({ ...V2, 'agents/reviewer.md': agentMd('') }, 'sha-broken'));
        expect(broken.plan.components.find((c) => c.kind === 'agent')).toMatchObject({ blocked: { code: 'AGENT_PROMPT_EMPTY' }, notes: [{ code: 'INSTALLED_ONE_KEPT' }] });
        await service().applyPlan({ userId: USER, planId: broken.id });
        for (const [files, commit] of [[V2, 'sha-2'], [V1, 'sha-3']] as const) {
            const { id, plan } = await planOf(source(files, commit));
            expect(plan.components.find((c) => c.kind === 'agent')).toMatchObject({ change: 'same', selected: true, notes: [{ code: 'AGENT_EDIT_KEPT' }] });
            await service().applyPlan({ userId: USER, planId: id });
            expect((await agents()).map((a) => a.system_prompt)).toEqual(['내가 고친 지침이다.']);
        }
        // 되돌려 놓으면 다시 원본을 따라간다
        await edit(original);
        await service().applyPlan({ userId: USER, planId: (await planOf(source(V2, 'sha-4'))).id });
        expect((await agents())[0].system_prompt).toContain('더 꼼꼼한');
    });

    it('그대로인 서버는 쓰지 않고, 값을 새로 넣었을 때만 바꾼다', async () => {
        await install(source(V1, 'sha-1'));
        const [docs] = await servers();
        const updatedAt = async () => (await q<{ updated_at: Date }>(`SELECT updated_at FROM mcp_servers WHERE id = $1`, [docs.id]))[0].updated_at;
        const before = await updatedAt();
        const next = { ...V2, '.mcp.json': V1['.mcp.json'] };
        await service().applyPlan({ userId: USER, planId: (await planOf(source(next, 'sha-2'))).id });
        expect([await updatedAt(), mockRuntime.released]).toEqual([before, []]);
        await service().applyPlan({ userId: USER, planId: (await planOf(source(next, 'sha-2'))).id, env: { 'mcp:docs': { DOCS_TOKEN: 'second-secret' } } });
        expect(decryptToken((await servers())[0].env.DOCS_TOKEN)).toBe('second-secret');
        expect(mockRuntime.released).toEqual([docs.id]);
    });

    it('원격 서버의 주소가 바뀌면 앞 주소에 한 로그인을 지운다', async () => {
        const remote = (url: string) => ({ ...V1, '.mcp.json': mcpJson({ docs: { type: 'http', url } }) });
        await install(source(remote('https://mcp.example.com/a'), 'sha-1'), { env: {} });
        const [docs] = await servers();
        const signedIn = async () => (await q(`SELECT 1 FROM mcp_oauth_credentials WHERE mcp_server_id = $1`, [docs.id])).length;
        await mockPool.query(`INSERT INTO mcp_oauth_credentials (mcp_server_id, user_id, tokens_enc) VALUES ($1, $2, 'v1:token')`, [docs.id, USER]);
        await service().applyPlan({ userId: USER, planId: (await planOf(source(remote('https://mcp.example.com/a'), 'sha-2'))).id });
        expect(await signedIn()).toBe(1);
        const { id, plan } = await planOf(source(remote('https://mcp.example.com/b'), 'sha-3'));
        expect(plan.components.find((c) => c.id === 'mcp:docs')!.notes.map((n) => n.code)).toEqual(['MCP_VALUES_RESET']);
        await service().applyPlan({ userId: USER, planId: id });
        expect(await signedIn()).toBe(0);
    });

    it('계획 뒤에 서버가 바뀌었으면 저장된 접속 값을 이어 쓰지 않는다', async () => {
        await install(source(V1, 'sha-1'));
        const { id } = await planOf(source(V2, 'sha-2'));
        await mockPool.query(`UPDATE mcp_servers SET args = '["-y","other-mcp@1.0.0"]'::jsonb WHERE user_id = $1`, [USER]);
        await expect(service().applyPlan({ userId: USER, planId: id })).rejects.toMatchObject({ installCode: 'INSTALL_PLAN_STALE' });
    });

    it('중간에 실패하면 아무것도 바뀌지 않는다 — 옛 판이 그대로 남는다', async () => {
        const first = await install(source(V1, 'sha-1'));
        const before = { skills: await skills(), servers: await servers(), agents: await agents(), ext: await extension(first.result.extensionId) };
        const { id, plan } = await planOf(source(V2, 'sha-2', {}, { version: '2.0.0' }));
        // 마지막 구성요소의 저장이 실패하게 — 저장 계층이 거절하는 제어 환경 변수
        const broken: InstallPlan = { ...plan, components: plan.components.map((c) => (c.id === 'mcp:extra' ? { ...(c as PlanMcpServer), env: { NODE_OPTIONS: '--require x' } } : c)) };
        await mockPool.query(`UPDATE extension_install_plans SET plan = $2::jsonb WHERE id = $1`, [id, JSON.stringify(broken)]);
        await expect(service().applyPlan({ userId: USER, planId: id })).rejects.toThrow(/NODE_OPTIONS/);
        expect({ skills: await skills(), servers: await servers(), agents: await agents(), ext: await extension(first.result.extensionId) }).toEqual(before);
        expect((await service().getPlan(id, USER)).status).toBe('ready');
        expect(mockAudits).toEqual(['extension.installed']);
    });

    it('낡은 계획·이미 적용한 계획·남의 계획·만료된 계획은 거절', async () => {
        const first = await install(source(V1, 'sha-1'));
        const a = await planOf(source(V2, 'sha-2'));
        const b = await planOf(source(V2, 'sha-3'));
        await service().applyPlan({ userId: USER, planId: a.id });
        await expect(service().applyPlan({ userId: USER, planId: b.id })).rejects.toMatchObject({ installCode: 'INSTALL_PLAN_STALE', statusCode: 409 });
        await expect(service().applyPlan({ userId: USER, planId: a.id })).rejects.toMatchObject({ installCode: 'INSTALL_PLAN_APPLIED' });
        await expect(service().applyPlan({ userId: OTHER, planId: b.id })).rejects.toMatchObject({ installCode: 'INSTALL_PLAN_NOT_FOUND', statusCode: 404 });
        await expect(service().getPlan(b.id, OTHER)).rejects.toMatchObject({ installCode: 'INSTALL_PLAN_NOT_FOUND' });
        const c = await planOf(source(V2, 'sha-4'));
        await mockPool.query(`UPDATE extension_install_plans SET expires_at = NOW() - interval '1 minute' WHERE id = $1`, [c.id]);
        await expect(service().applyPlan({ userId: USER, planId: c.id })).rejects.toMatchObject({ installCode: 'INSTALL_PLAN_EXPIRED', statusCode: 410 });
        expect((await extension(first.result.extensionId)).source_ref).toBe('sha-2');
    });

    it('같은 이름의 새 설치 두 건 — 먼저 적용한 것만 들어간다', async () => {
        const a = await planOf(source(V1, 'sha-1'));
        const b = await planOf(source(V1, 'sha-1'));
        const settled = await Promise.allSettled([a, b].map((p) => service().applyPlan({ userId: USER, planId: p.id, env: docsEnv })));
        expect(settled.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect((settled.find((s) => s.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ installCode: 'INSTALL_PLAN_STALE' });
        expect(await skills()).toHaveLength(3);
    });

    it('필수 입력이 비면 어느 칸인지 알리고 저장하지 않는다 — 목록에 없는 입력도 거절', async () => {
        const { id } = await planOf(source(V1, 'sha-1'));
        await expect(applyInstallPlan(mockPool, { userId: USER, planId: id })).rejects.toMatchObject({
            installCode: 'REQUIRED_INPUT_MISSING', statusCode: 422, missing: [{ componentId: 'mcp:docs', key: 'DOCS_TOKEN' }],
        });
        await expect(applyInstallPlan(mockPool, { userId: USER, planId: id, env: { 'mcp:docs': { LD_PRELOAD: 'x' } } })).rejects.toMatchObject({ installCode: 'INSTALL_INPUT_INVALID' });
        // 그 서버를 고르지 않으면 묻지 않는다
        const applied = await applyInstallPlan(mockPool, { userId: USER, planId: id, select: ['skill:skills/alpha/SKILL.md'] });
        expect(applied.result.skills.map((s) => s.name)).toEqual(['alpha']);
        expect(await servers()).toEqual([]);
    });

    it('고르지 않은 것은 다음 업데이트에서도 기본으로 빠지고, 고르면 들어온다', async () => {
        await install(source(V1, 'sha-1'), { select: ['skill:skills/alpha/SKILL.md', 'mcp:docs'] });
        const { plan } = await planOf(source(V2, 'sha-2'));
        expect(Object.fromEntries(plan.components.map((c) => [c.name, c.selected]))).toEqual(
            { alpha: true, beta: false, delta: true, reviewer: false, docs: true, extra: true });
    });

    it('막힌 구성요소·모르는 구성요소·빈 선택은 거절', async () => {
        const { id } = await planOf(source({ ...V1, '.mcp.json': mcpJson({ local: { command: 'node', args: ['server.js'] } }) }, 'sha-1'));
        await expect(applyInstallPlan(mockPool, { userId: USER, planId: id, select: ['mcp:local'] })).rejects.toMatchObject({ installCode: 'MCP_RUNNER_UNSUPPORTED' });
        await expect(applyInstallPlan(mockPool, { userId: USER, planId: id, select: ['skill:nope'] })).rejects.toMatchObject({ installCode: 'INSTALL_SELECTION_INVALID' });
        await expect(applyInstallPlan(mockPool, { userId: USER, planId: id, select: [] })).rejects.toMatchObject({ installCode: 'INSTALL_SELECTION_EMPTY' });
    });

    it('사용자가 끈 서버는 업데이트해도 꺼진 채 — 띄우지 않는다', async () => {
        await install(source(V1, 'sha-1'));
        const [docs] = await servers();
        await mockPool.query(`UPDATE mcp_servers SET enabled = FALSE WHERE id = $1`, [docs.id]);
        mockRuntime.connected.length = 0;
        await service().applyPlan({ userId: USER, planId: (await planOf(source(V2, 'sha-2'))).id });
        expect((await servers()).find((s) => s.id === docs.id)).toMatchObject({ enabled: false, status: 'active' });
        expect(mockRuntime.connected).not.toContain(docs.id);
    });

    it('접속 값 — 다른 프로그램을 실행하게 바뀌면 이어 쓰지 않고 다시 묻는다', async () => {
        await install(source(V1, 'sha-1'));
        const { id, plan } = await planOf(source({ ...V1, '.mcp.json': mcpJson({ docs: { ...DOCS, args: ['-y', 'other-mcp@1.0.0'] } }) }, 'sha-2'));
        expect((plan.components.find((c) => c.id === 'mcp:docs') as PlanMcpServer).inputs).toMatchObject([{ key: 'DOCS_TOKEN', satisfied: false }]);
        await expect(service().applyPlan({ userId: USER, planId: id })).rejects.toMatchObject({ installCode: 'REQUIRED_INPUT_MISSING' });
        await service().applyPlan({ userId: USER, planId: id, env: { 'mcp:docs': { DOCS_TOKEN: 'second-secret' } } });
        expect(decryptToken((await servers())[0].env.DOCS_TOKEN)).toBe('second-secret');
    });

    it('조직용 확장은 계획에서 본 활성 조직의 갤러리에 공개하고, 설치 전 안내를 결과로 바꾼다', async () => {
        const ORG = 'install-apply-org';
        const orgCodes = (r: { notices: Array<{ code: string }> }) => r.notices.map((n) => n.code).filter((c) => c.startsWith('ORG_'));
        const activate = async (orgId: string | null) => {
            await q(`UPDATE users SET preferences = jsonb_build_object('activeOrgId', $2::text) WHERE id = $1`, [USER, orgId]);
            clearOrgMembershipCache();
        };
        const scoped = async (commit: string, over: Partial<InstallSource> = {}, beforeApply: () => Promise<void> = async () => undefined) => {
            const { id } = await planOf(source({ 'skills/alpha/SKILL.md': V1['skills/alpha/SKILL.md'] }, commit, { addonScope: 'organization', ...over }));
            await beforeApply();
            const { result } = await service().applyPlan({ userId: USER, planId: id });
            const [row] = await q(`SELECT visibility, org_id FROM user_extensions WHERE id = $1`, [result.extensionId]);
            await removeExtension(mockPool, result.extensionId, USER);
            return [orgCodes(result), row];
        };
        const PRIVATE = { visibility: 'private', org_id: null };
        expect(await scoped('sha-1')).toEqual([['ORG_SCOPE_NO_ACTIVE_ORG'], PRIVATE]);
        await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, $1, $1)`, [ORG]);
        try {
            await q(`INSERT INTO organization_members (org_id, user_id) VALUES ($1, $2)`, [ORG, USER]);
            // 계획을 만든 뒤 조직이 생기거나 바뀌어도 본 것과 다르게 공개하지 않는다
            expect(await scoped('sha-2', {}, () => activate(ORG))).toEqual([['ORG_SCOPE_NO_ACTIVE_ORG'], PRIVATE]);
            expect(await scoped('sha-3')).toEqual([['ORG_SCOPE_PUBLISHED'], { visibility: 'organization', org_id: ORG }]);
            expect(await scoped('sha-4', {}, () => activate(null))).toEqual([['ORG_SCOPE_NO_ACTIVE_ORG'], PRIVATE]);
            await activate(ORG);
            const zip = 'https://files.test/pack.zip?token=secret';
            expect(await scoped('sha-5', { kind: 'archive', url: zip, address: zip })).toEqual([['ORG_SCOPE_NOT_SHAREABLE'], PRIVATE]);
            // 적용한 계획에 주소의 값이 남지 않는다
            expect(await q(`SELECT address FROM extension_install_plans WHERE user_id = $1 AND address LIKE '%files.test%'`, [USER]))
                .toEqual([{ address: 'https://files.test/pack.zip' }]);
        } finally {
            await q(`UPDATE users SET preferences = '{}'::jsonb WHERE id = $1`, [USER]);
            await q(`DELETE FROM organizations WHERE id = $1`, [ORG]);
            clearOrgMembershipCache();
        }
    });

    it('제거하면 전부 거둬지고, 다시 설치하면 같은 이름으로 들어온다', async () => {
        const first = await install(source(V1, 'sha-1'));
        const [docs] = await servers();
        await q(`UPDATE user_extensions SET source_url = source_url || '?key=secret' WHERE id = $1`, [first.result.extensionId]);
        expect(await removeExtension(mockPool, first.result.extensionId, OTHER)).toBeNull();
        expect(await removeExtension(mockPool, first.result.extensionId, USER)).toMatchObject({ status: 'removed' });
        expect((await skills()).every((s) => s.status === 'archived')).toBe(true);
        expect(await servers()).toEqual([]);
        expect(await extension(first.result.extensionId)).toEqual(expect.objectContaining({ manifest: {}, source_url: 'https://github.com/acme/pack' }));
        expect((await agents()).every((a) => !a.is_active)).toBe(true);
        expect(await q(`SELECT 1 FROM addon_installations WHERE addon_id = $1`, [`ext:${first.result.extensionId}`])).toHaveLength(0);
        expect(mockRuntime.disposed).toEqual([docs.id]);
        expect(mockAudits).toEqual(['extension.installed', 'extension.removed']);
        // 두 번째 제거는 아무 일도 하지 않는다
        expect(await removeExtension(mockPool, first.result.extensionId, USER)).toBeNull();

        const again = await install(source(V1, 'sha-1'));
        expect(again.result.mode).toBe('install');
        expect(again.result.mcpServers.map((s) => s.name)).toEqual(['docs']);
        expect(again.result.agents.map((a) => a.name)).toEqual(['pack-reviewer']);
    });

    it('사용자 확인 없이 들어온 설치 — 모두 승인 대기로, 접속 값은 빈 자리로 둔다', async () => {
        const { id } = await planOf(source(V1, 'sha-1'));
        await service().applyPlan({ userId: USER, planId: id, activate: false });
        expect((await skills()).every((s) => s.status === 'draft')).toBe(true);
        expect(await agents()).toMatchObject([{ approval_status: 'pending' }]);
        expect((await servers())[0]).toMatchObject({ status: 'draft', enabled: false, env: { DOCS_TOKEN: '${DOCS_TOKEN}' } });
        expect(mockRuntime.connected).toEqual([]);
        // 그 뒤 사용자가 같은 원본을 확인하고 설치하면 켜진다
        const again = await planOf(source(V1, 'sha-1'));
        await service().applyPlan({ userId: USER, planId: again.id, env: docsEnv });
        expect((await skills()).every((s) => s.status === 'active')).toBe(true);
        expect(await agents()).toMatchObject([{ approval_status: 'approved' }]);
        expect((await servers())[0]).toMatchObject({ status: 'active', enabled: true });
    });

    it('계획을 만드는 것만으로는 아무것도 설치되지 않는다 — 설치된 것도 그대로다', async () => {
        await install(source(V1, 'sha-1'));
        const owned = (sql: string) => q(sql, [USER]);
        const everything = async () => ({
            skills: await owned('SELECT * FROM agent_skills WHERE created_by = $1 ORDER BY id'),
            manifests: await owned('SELECT m.* FROM skill_manifests m JOIN agent_skills s ON s.id = m.id WHERE s.created_by = $1 ORDER BY m.id, m.version'),
            agents: await owned('SELECT * FROM user_agents WHERE user_id = $1 ORDER BY id'),
            servers: await owned('SELECT * FROM mcp_servers WHERE user_id = $1 ORDER BY id'),
            extensions: await owned('SELECT * FROM user_extensions WHERE user_id = $1 ORDER BY id'),
            states: await owned(`SELECT * FROM addon_installations WHERE addon_id IN (SELECT 'ext:' || id FROM user_extensions WHERE user_id = $1) ORDER BY addon_id`),
        });
        const before = await everything();
        expect([before.skills.length, before.agents.length, before.servers.length, before.extensions.length, before.states.length]).toEqual([3, 1, 1, 1, 1]);
        expect(before.manifests.length).toBeGreaterThan(0);
        mockAudits.length = 0;
        mockRuntime.released.length = 0; mockRuntime.connected.length = 0; mockRuntime.disposed.length = 0;

        // 새 판으로의 업데이트 · 같은 판 · 새 확장 · 패키지
        await planOf(source(V2, 'sha-2'));
        await planOf(source(V1, 'sha-1'));
        await planOf(source(V2, 'sha-3', { url: 'https://github.com/acme/other', address: 'https://github.com/acme/other', repo: 'other' }, { name: 'other' }));
        const created = await new InstallService(mockPool, () => sourceDeps({ packages: packagesOf({ 'npm:notes-mcp': { version: '1.0.0', bins: ['notes-mcp'] } }) }))
            .createPlan({ address: 'npx -y notes-mcp' }, { userId: USER, isAdmin: false });
        expect(created.kind).toBe('plan');

        expect(await everything()).toEqual(before);
        expect([mockAudits, mockRuntime]).toEqual([[], { released: [], connected: [], disposed: [] }]);
        expect(await q(`SELECT status, count(*)::int AS n FROM extension_install_plans WHERE user_id = $1 GROUP BY status ORDER BY status`, [USER]))
            .toEqual([{ status: 'applied', n: 1 }, { status: 'ready', n: 4 }]);
    });

    it('확인하지 않은 계획은 사용자당 상한까지만 — 오래된 것부터 지운다', async () => {
        const first = await planOf(source(V1, 'sha-1'));
        await mockPool.query(`UPDATE extension_install_plans SET created_at = NOW() - interval '1 hour' WHERE id = $1`, [first.id]);
        for (let i = 0; i < 30; i++) await new InstallPlanRepository(mockPool).create(USER, first.plan);
        expect(await q(`SELECT id FROM extension_install_plans WHERE user_id = $1`, [USER])).toHaveLength(30);
        await expect(service().getPlan(first.id, USER)).rejects.toMatchObject({ installCode: 'INSTALL_PLAN_NOT_FOUND' });
    });

    describe('주소에서 설치까지', () => {
        const actor = { userId: USER, isAdmin: false };
        const PASTED = (secret: string) => JSON.stringify({ mcpServers: { notes: { command: 'npx', args: ['-y', 'notes-mcp@1.0.0'], env: { NOTES_TOKEN: secret, EMPTY_KEY: '' } } } });
        const viaAddress = async (address: string, deps: Parameters<typeof sourceDeps>[0] = {}) => {
            const created = await new InstallService(mockPool, () => sourceDeps(deps)).createPlan({ address }, actor);
            if (created.kind !== 'plan') throw new Error(`고를 목록: ${created.choices.choices.map((c) => c.name).join()}`);
            return created.stored;
        };

        it('붙여 넣은 설정 — 값은 암호로만 저장되고, 다시 붙여 넣으면 새 값이 이긴다', async () => {
            const deps = { packages: latest('1.0.0') };
            const stored = await viaAddress(PASTED('sk-first-secret'), deps);
            const row = JSON.stringify(await q(`SELECT * FROM extension_install_plans WHERE id = $1`, [stored.id]));
            expect(row).not.toContain('sk-first-secret');
            expect(stored.plan!.source).toMatchObject({ kind: 'config', address: 'config:notes', url: 'config:notes' });
            const server = stored.plan!.components[0] as PlanMcpServer;
            expect(server.inputs).toEqual(expect.arrayContaining([
                expect.objectContaining({ key: 'NOTES_TOKEN', satisfied: true, sensitive: true }), expect.objectContaining({ key: 'EMPTY_KEY', satisfied: false }),
            ]));
            const applied = await service().applyPlan({ userId: USER, planId: stored.id, env: { 'mcp:notes': { EMPTY_KEY: 'filled' } } });
            const ext = await extension(applied.result.extensionId);
            expect(JSON.stringify(ext)).not.toMatch(/sk-first-secret|filled/);
            expect(JSON.stringify(await q(`SELECT * FROM addon_installations WHERE addon_id = $1`, [`ext:${applied.result.extensionId}`]))).not.toContain('sk-first-secret');
            expect(decryptToken((await servers())[0].env.NOTES_TOKEN)).toBe('sk-first-secret');

            const again = await viaAddress(PASTED('sk-second-secret'), deps);
            expect(again.plan).toMatchObject({ mode: 'update', components: [{ change: 'changed', selected: true }] });
            mockRuntime.released.length = 0;
            await service().applyPlan({ userId: USER, planId: again.id });
            const [notes] = await servers();
            expect([decryptToken(notes.env.NOTES_TOKEN), decryptToken(notes.env.EMPTY_KEY)]).toEqual(['sk-second-secret', 'filled']);
            expect(mockRuntime.released).toEqual([notes.id]);

            // 업데이트는 저장된 설정을 다시 읽는다 — 접속 값은 이어 쓴다
            const update = await new InstallService(mockPool, () => sourceDeps(deps)).createPlan({ extensionId: applied.result.extensionId }, actor);
            if (update.kind !== 'plan') throw new Error('계획이 아님');
            expect(update.stored.plan).toMatchObject({ mode: 'current', components: [{ change: 'same' }] });
            expect((update.stored.plan!.components[0] as PlanMcpServer).inputs.map((i) => [i.key, i.satisfied]).sort()).toEqual([['EMPTY_KEY', true], ['NOTES_TOKEN', true]]);
            await service().applyPlan({ userId: USER, planId: update.stored.id });
            expect(decryptToken((await servers())[0].env.NOTES_TOKEN)).toBe('sk-second-secret');
            // 남에게 공유된 설정은 읽지 않는다
            const shared = (await q(`SELECT * FROM user_extensions WHERE id = $1`, [applied.result.extensionId]))[0] as unknown as UserExtensionRow;
            await expect(new InstallService(mockPool, () => sourceDeps()).createPlan({ shared }, { userId: OTHER, isAdmin: false })).rejects.toMatchObject({ installCode: 'SOURCE_NOT_STORED' });
        });

        it('패키지 — 버전을 고정해 설치하고, 새 버전이 나오면 같은 서버를 제자리에서 바꾼다', async () => {
            const at = (version: string) => ({ packages: packagesOf({ 'npm:notes-mcp': { version, bins: ['notes-mcp'] } }) });
            const first = await viaAddress('npx -y notes-mcp', at('1.0.0'));
            const { result } = await service().applyPlan({ userId: USER, planId: first.id });
            const [before] = await servers();
            expect(before).toMatchObject({ name: 'notes-mcp', args: ['-y', 'notes-mcp@1.0.0'], status: 'active' });
            const created = await new InstallService(mockPool, () => sourceDeps(at('1.1.0'))).createPlan({ extensionId: result.extensionId }, actor);
            if (created.kind !== 'plan') throw new Error('계획이 아님');
            expect(created.stored.plan).toMatchObject({ mode: 'update', components: [{ change: 'changed' }] });
            await service().applyPlan({ userId: USER, planId: created.stored.id });
            expect(await servers()).toMatchObject([{ id: before.id, args: ['-y', 'notes-mcp@1.1.0'] }]);
        });

        it('원격 주소 — 이름 짓는 규칙이 바뀌어도 같은 설치·같은 서버를 이어 쓰고, 사람이 바꾼 서버 이름을 되돌리지 않는다', async () => {
            // 운영 2026-12-21 의 상태 — 종전 규칙이 호스트(.go.kr)에서 `go` 를 이름으로 골랐고, 사람이 서버 이름만 `law-mcp` 로 바꿨다
            const REMOTE = 'https://www.example.go.kr/lawmcp';
            const old = sourceOf({ userId: USER, isAdmin: false, url: REMOTE, address: REMOTE }, {
                owner: 'www.example.go.kr', repo: 'go', commit: digest(REMOTE), path: 'mcp.json',
                manifest: synthesizeManifest({ name: 'go', version: '0.0.0', mcpServers: { go: { type: 'http', url: REMOTE } } }),
            });
            const { result } = await service().applyPlan({ userId: USER, planId: (await planOf(old)).id });
            const [before] = await servers();
            expect(before.name).toBe('go');
            await q(`UPDATE mcp_servers SET name = 'law-mcp' WHERE id = $1`, [before.id]);

            // 이제 이름은 서버가 밝힌 것(law-mcp) — 주소로 다시 설치해도 새 설치가 아니다
            const deps = { probeRemote: async () => ({ state: 'mcp' as const, serverInfo: { name: 'law-mcp', version: '1.1.0' } }) };
            const again = await viaAddress(REMOTE, deps);
            expect(again.plan).toMatchObject({ mode: 'current', existing: { extensionId: result.extensionId }, removals: [], extension: { name: 'go', declaredName: 'law-mcp' } });
            expect(again.plan!.components).toMatchObject([{ kind: 'mcp', serverKey: 'law-mcp', name: 'law-mcp', existingId: before.id, change: 'same', selected: true }]);
            await service().applyPlan({ userId: USER, planId: again.id });

            // 업데이트 확인·업데이트도 같은 행 — 새로 들어올 것이 없고, 지우는 것도 없다
            const svc = new InstallService(mockPool, () => sourceDeps(deps));
            expect(await svc.checkUpdate(result.extensionId, actor)).toMatchObject({ updateAvailable: false, addedComponents: 0 });
            const update = await svc.createPlan({ extensionId: result.extensionId }, actor);
            if (update.kind !== 'plan') throw new Error('계획이 아님');
            expect(update.stored.plan).toMatchObject({ mode: 'current', removals: [], components: [{ existingId: before.id, name: 'law-mcp', change: 'same' }] });
            await service().applyPlan({ userId: USER, planId: update.stored.id });

            expect(await servers()).toMatchObject([{ id: before.id, name: 'law-mcp', status: 'active' }]);
            expect(await q(`SELECT id FROM user_extensions WHERE user_id = $1 AND status = 'active'`, [USER])).toEqual([{ id: result.extensionId }]);
        });

        it('원격 주소 — 같은 주소의 설치가 없으면 서버가 밝힌 이름으로 새로 설치한다', async () => {
            const deps = { probeRemote: async () => ({ state: 'mcp' as const, serverInfo: { name: 'law-mcp', version: '1.1.0+build.7' } }) };
            const stored = await viaAddress('https://www.example.go.kr/lawmcp', deps);
            expect(stored.plan).toMatchObject({ mode: 'install', extension: { name: 'law-mcp', version: '1.1.0+build.7' }, components: [{ serverKey: 'law-mcp', name: 'law-mcp', change: 'new' }] });
            await service().applyPlan({ userId: USER, planId: stored.id });
            expect(await servers()).toMatchObject([{ name: 'law-mcp', status: 'active' }]);
            // 다른 주소는 다른 설치 — 같은 이름은 기존 규칙대로 확장·서버 모두 구분을 붙인다(`config/extension-naming`)
            const other = await viaAddress('https://mcp.example.co.kr/lawmcp', deps);
            expect(other.plan).toMatchObject({ mode: 'install', extension: { name: 'law-mcp-mcp-example-co-kr' }, components: [{ change: 'new' }] });
            await service().applyPlan({ userId: USER, planId: other.id });
            const names = (await servers()).map((s) => s.name);
            expect([names.length, new Set(names).size, names[0]]).toEqual([2, 2, 'law-mcp']);
        });

        it('저장소 주소 — 선택 입력은 비워도 설치되고, 채우면 저장된다', async () => {
            const readme = '```json\n{"mcpServers":{"notes":{"command":"npx","args":["-y","notes-mcp"],"env":{"NOTES_API_KEY":"YOUR_KEY","BASE_URL":"<url>"}}}}\n```';
            const deps = {
                git: fakeGit({ 'acme/notes': { files: { 'README.md': readme } } }),
                packages: packagesOf({ 'npm:notes-mcp': { version: '2.0.0', repositories: ['https://github.com/acme/notes'] } }),
            };
            const stored = await viaAddress('https://github.com/acme/notes 설치해줘', deps);
            const server = stored.plan!.components[0] as PlanMcpServer;
            expect(server).toMatchObject({ selected: true, args: ['-y', 'notes-mcp@2.0.0'] });
            expect(server.inputs.map((i) => [i.key, i.required])).toEqual([['NOTES_API_KEY', true], ['BASE_URL', false]]);
            await expect(service().applyPlan({ userId: USER, planId: stored.id })).rejects.toMatchObject({ missing: [{ componentId: 'mcp:notes', key: 'NOTES_API_KEY' }] });
            await service().applyPlan({ userId: USER, planId: stored.id, env: { 'mcp:notes': { NOTES_API_KEY: 'k' } } });
            expect(Object.keys((await servers())[0].env)).toEqual(['NOTES_API_KEY']);
        });

        it('주소가 아니면 사유를 알린다', async () => {
            await expect(viaAddress('https://gitlab.com/a/b')).rejects.toMatchObject({ statusCode: 400 });
            await expect(viaAddress('이것 좀 설치해줘')).rejects.toMatchObject({ statusCode: 400 });
        });
    });

    it('버리기 — 확인하지 않은 자기 계획만', async () => {
        const { id } = await planOf(source(V1, 'sha-1'));
        expect(await service().discardPlan(id, OTHER)).toBe(false);
        expect(await service().discardPlan(id, USER)).toBe(true);
        const applied = await planOf(source(V1, 'sha-1'));
        await service().applyPlan({ userId: USER, planId: applied.id, env: docsEnv });
        expect(await service().discardPlan(applied.id, USER)).toBe(false);
    });
});
