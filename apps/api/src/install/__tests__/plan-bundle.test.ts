/**
 * 계획 — 플러그인 폴더의 스크립트를 실행하는 MCP 서버(`node ${CLAUDE_PLUGIN_ROOT}/server.mjs`).
 * 고정 커밋에서 플러그인 폴더를 통째로 받아 목록만 계획에 싣고 내용은 내용 해시 저장소에 넣는다. 탈출·링크·상한·샌드박스 부재는 막는다.
 * 가짜 플러그인(demo)으로 시험한다.
 */
import type { Pool } from 'pg';
import { validateExtensionManifest } from '../../agents/git-ingest/extension-manifest-validator';
import type { TreeEntry } from '../../agents/git-ingest/git-fetcher';
import { UserExtensionRepository, type UserExtensionRow } from '../../data/repositories/user-extension-repository';
import { INSTALL_MCP_BUNDLE } from '../../config/install';
import { sha256Hex } from '../../runtime-ports/mcp-bundle';
import { registerToolRuntime, resetToolRuntime, type ToolRuntime } from '../../runtime-ports/tool-runtime';
import { buildInstallPlan, countAddedComponents } from '../plan';
import type { InstallSource } from '../source';
import type { InstallPlan, PlanMcpServer } from '../types';
import { latest } from './stubs';

const mockInstalled: Record<string, unknown[]> = { skills: [], mcpServers: [] };
jest.mock('../../addon-host/addon-data', () => ({
    getComponentStore: (kind: string) => ({ listInstalled: async () => mockInstalled[kind] ?? [], listActiveNamesForUser: async () => [] }),
}));

const ROOT = '${CLAUDE_PLUGIN_ROOT}';
const URL_ = 'https://github.com/acme/demo-tools';
const COMMIT = 'a1b2c3d4e5f6'.padEnd(40, '0');
const MARKER = 'BUNDLE-CONTENT-MARKER';
const BINARY = Buffer.from([0x00, 0xff, 0xfe, 0x80]);

type Files = Record<string, Buffer | string>;
const DEFAULT_FILES: Files = {
    'plugins/demo/.claude-plugin/plugin.json': '{}',
    'plugins/demo/server.mjs': `// ${MARKER}`,
    'plugins/demo/lib/util.js': 'module.exports = 1',
    'plugins/demo/assets/blob.bin': BINARY,
    'plugins/other/x.js': 'other plugin',
    'README.md': 'root',
};

function source(server: Record<string, unknown>, opts: { files?: Files; symlinks?: string[]; sizes?: Record<string, number>; extra?: TreeEntry[] } = {}): InstallSource {
    const files = opts.files ?? DEFAULT_FILES;
    const v = validateExtensionManifest(JSON.stringify({ name: 'demo-tools', version: '1.0.0', mcpServers: { demo: server } }));
    if (!v.ok) throw new Error(v.errors.join());
    const buf = (p: string): Buffer => { const c = files[p]; if (c === undefined) throw new Error(`FILE_NOT_FOUND: ${p}`); return Buffer.isBuffer(c) ? c : Buffer.from(c); };
    const entries: TreeEntry[] = [
        ...Object.keys(files).map((path) => ({
            path, type: 'blob' as const, sha: 'x', size: opts.sizes?.[path] ?? buf(path).length, ...(opts.symlinks?.includes(path) ? { symlink: true } : {}),
        })),
        ...(opts.extra ?? []),
    ];
    return {
        kind: 'git', address: URL_, url: URL_, commit: COMMIT, path: 'plugins/demo/.claude-plugin/plugin.json', trackingRef: null, owner: 'acme', repo: 'demo-tools',
        files: { entries, root: 'plugins/demo/', read: async (p) => buf(p).toString('utf8'), readBytes: async (p) => buf(p) },
        request: { url: URL_, ref: null, path: null, choice: null, catalogSubpath: null, pinEntrySha: false },
        manifest: v.manifest, isDeclared: () => true, servers: [], addonPermissions: undefined, addonScope: undefined, warnings: [],
    };
}

const BUNDLED = { command: 'node', args: [`${ROOT}/server.mjs`, '--agent', 'x'], env: { DEMO_CONFIG: `${ROOT}/lib` } };

let queries: Array<{ sql: string; params: unknown[] }> = [];
const pool = { query: async (sql: string, params: unknown[] = []) => { queries.push({ sql, params }); return { rows: [] }; } } as unknown as Pool;
const plan = (s: InstallSource): Promise<InstallPlan> => buildInstallPlan(pool, s, { userId: 'u1', packages: latest('9.9.9') });
const server = (p: InstallPlan): PlanMcpServer => p.components.find((c): c is PlanMcpServer => c.kind === 'mcp')!;

let rows: UserExtensionRow[] = [];
let supported = true;
beforeEach(() => {
    queries = [];
    rows = [];
    supported = true;
    mockInstalled.skills = [];
    mockInstalled.mcpServers = [];
    jest.spyOn(UserExtensionRepository.prototype, 'listActiveForUser').mockImplementation(async () => rows);
    registerToolRuntime({
        bundledServerSupport: () => (supported ? { supported: true } : { supported: false, reason: 'sandbox off' }),
    } as unknown as ToolRuntime);
});
afterEach(() => {
    jest.restoreAllMocks();
    resetToolRuntime();
});

describe('동봉 파일로 실행하는 서버', () => {
    it('플러그인 폴더를 통째로(바이너리 포함) 목록으로 싣고, 내용은 계획 본문이 아니라 내용 해시 저장소에 넣는다', async () => {
        const p = await plan(source(BUNDLED));
        const s = server(p);
        expect(s.blocked).toBeUndefined();
        expect(s.selected).toBe(true);
        expect(s.bundle).toMatchObject({ script: 'server.mjs', root: 'plugins/demo', fileCount: 4 });
        expect(s.bundle!.files.map((f) => f.path)).toEqual(['.claude-plugin/plugin.json', 'assets/blob.bin', 'lib/util.js', 'server.mjs']);
        expect(s.bundle!.files.find((f) => f.path === 'assets/blob.bin')).toEqual({ path: 'assets/blob.bin', sha256: sha256Hex(BINARY), size: BINARY.length });
        expect(s.manifestMeta).toMatchObject({ bundle: { digest: s.bundle!.digest, script: 'server.mjs' } });
        expect(JSON.stringify(p)).not.toContain(MARKER);
        const insert = queries.find((q) => /INSERT INTO extension_install_blobs/.test(q.sql))!;
        expect(insert.params[0]).toEqual(expect.arrayContaining([sha256Hex(BINARY)]));
        expect((insert.params[2] as Buffer[]).some((b) => b.equals(BINARY))).toBe(true);
        expect((insert.params[0] as string[])).toHaveLength(4);
    });

    it('설치 화면 안내 — 저장소 프로그램을 샌드박스에서 실행한다는 것과 커밋', async () => {
        const notes = server(await plan(source(BUNDLED))).notes;
        const note = notes.find((n) => n.code === 'MCP_BUNDLED_PROGRAM')!;
        expect(note.message).toContain('server.mjs');
        expect(note.message).toContain(COMMIT.slice(0, 12));
        expect(note.detail).toBe(`server.mjs · ${COMMIT.slice(0, 12)}`);
    });

    it('실행 명령·인자·env 는 변수 그대로 저장한다(실행할 때 컨테이너 경로로 바꾼다)', async () => {
        const s = server(await plan(source(BUNDLED)));
        expect(s.command).toBe('node');
        expect(s.args).toEqual([`${ROOT}/server.mjs`, '--agent', 'x']);
        expect(s.inputs.map((i) => i.key)).not.toContain('DEMO_CONFIG');
    });

    it.each<[string, Record<string, unknown>, Parameters<typeof source>[1], string]>([
        ['.. 로 폴더 밖 스크립트', { command: 'node', args: [`${ROOT}/../other/x.js`] }, {}, 'MCP_BUNDLE_PATH_INVALID'],
        ['스크립트가 심볼릭 링크', BUNDLED, { symlinks: ['plugins/demo/server.mjs'] }, 'MCP_BUNDLE_PATH_INVALID'],
        ['스크립트가 없다', { command: 'node', args: [`${ROOT}/missing.mjs`] }, {}, 'MCP_BUNDLE_SCRIPT_NOT_FOUND'],
        ['지원하지 않는 실행기', { command: 'bash', args: [`${ROOT}/server.mjs`] }, {}, 'MCP_PLUGIN_VAR_UNSUPPORTED'],
        ['스크립트 자리가 아닌 플러그인 경로', { command: 'npx', args: ['-y', 'some-mcp@1.0.0', `${ROOT}/cfg.json`] }, {}, 'MCP_PLUGIN_VAR_UNSUPPORTED'],
        ['프로젝트 폴더 변수는 여전히 거절', { command: 'node', args: [`${ROOT}/server.mjs`, '${CLAUDE_PROJECT_DIR}'] }, {}, 'MCP_PLUGIN_VAR_UNSUPPORTED'],
        ['env 의 프로젝트 폴더 변수도', { ...BUNDLED, env: { P: '${CLAUDE_PROJECT_DIR}/x' } }, {}, 'MCP_PLUGIN_VAR_UNSUPPORTED'],
        ['파일 수 상한', BUNDLED, { extra: Array.from({ length: INSTALL_MCP_BUNDLE.MAX_FILES }, (_, i) => ({ path: `plugins/demo/gen/f${i}.js`, type: 'blob' as const, sha: 'x', size: 1 })) }, 'MCP_BUNDLE_TOO_LARGE'],
        ['총 크기 상한', BUNDLED, { sizes: { 'plugins/demo/assets/blob.bin': INSTALL_MCP_BUNDLE.MAX_BYTES } }, 'MCP_BUNDLE_TOO_LARGE'],
    ])('막는다 — %s', async (_t, spec, opts, code) => {
        const s = server(await plan(source(spec, opts)));
        expect(s.blocked?.code).toBe(code);
        expect(s.selected).toBe(false);
        expect(s.bundle).toBeUndefined();
        expect(queries.some((q) => /extension_install_blobs/.test(q.sql))).toBe(false);
    });

    it('상한 초과는 크기와 상한, 조절할 환경변수를 밝힌다(일부만 담지 않는다)', async () => {
        const s = server(await plan(source(BUNDLED, { sizes: { 'plugins/demo/assets/blob.bin': INSTALL_MCP_BUNDLE.MAX_BYTES } })));
        expect(s.blocked!.message).toMatch(/파일 4개·16\.0MB\(상한 500개·16\.0MB, INSTALL_MCP_BUNDLE_MAX_FILES·INSTALL_MCP_BUNDLE_MAX_BYTES\)/);
        expect(s.blocked!.detail).toBe('4/500 · 16.0MB/16.0MB');
    });

    it('폴더 안의 다른 심볼릭 링크는 담지 않고 알린다', async () => {
        const s = server(await plan(source(BUNDLED, { symlinks: ['plugins/demo/lib/util.js'] })));
        expect(s.blocked).toBeUndefined();
        expect(s.bundle!.files.map((f) => f.path)).not.toContain('lib/util.js');
        expect(s.notes.find((n) => n.code === 'MCP_BUNDLE_LINKS_SKIPPED')?.detail).toBe('lib/util.js');
    });

    it('샌드박스로 실행할 수 없는 설치(MCP_SANDBOX_ENABLED=false 등)에서는 막는다', async () => {
        supported = false;
        expect(server(await plan(source(BUNDLED))).blocked).toMatchObject({ code: 'MCP_BUNDLE_SANDBOX_REQUIRED', detail: 'sandbox off' });
        resetToolRuntime();
        expect(server(await plan(source(BUNDLED))).blocked?.code).toBe('MCP_BUNDLE_SANDBOX_REQUIRED');
    });
});

describe('같은 커밋을 다시 설치 — 전에 막혔던 서버가 새로 골라지면 업데이트다', () => {
    const installedRow = (): UserExtensionRow => ({
        id: 'ext-1', user_id: 'u1', name: 'demo-tools', version: '1.0.0', description: '', source_url: URL_, source_ref: COMMIT,
        source_path: 'plugins/demo/.claude-plugin/plugin.json', manifest: {}, status: 'active', permission_state: 'legacy_unreviewed', permissions_granted: null,
        updated_at: new Date('2026-12-01T00:00:00Z'),
    } as unknown as UserExtensionRow);

    beforeEach(() => {
        rows = [installedRow()];
        // 스킬만 설치돼 있던 확장
        mockInstalled.skills = [{ id: 'sk-1', name: 'demo-skill', status: 'active', componentId: 'skill:plugins/demo/skills/s/SKILL.md', fingerprint: 'f', toolBindings: [], uploadedVersions: {}, modelInvocation: 'enabled' }];
    });

    it('서버가 새 구성요소로 골라져 mode=update', async () => {
        const p = await plan(source(BUNDLED));
        expect(server(p)).toMatchObject({ change: 'new', selected: true });
        expect(p.mode).toBe('update');
    });

    it('여전히 막히면 그대로 current', async () => {
        supported = false;
        expect((await plan(source(BUNDLED))).mode).toBe('current');
    });

    const count = (s: InstallSource) => countAddedComponents(pool, s, { userId: 'u1', packages: latest('9.9.9'), extensionId: 'ext-1' });

    it('업데이트 확인 — 새로 들어올 서버를 센다. 동봉 파일 내용은 받지 않고 아무것도 저장하지 않는다', async () => {
        const s = source(BUNDLED);
        const readBytes = jest.fn(s.files.readBytes!);
        expect(await count({ ...s, files: { ...s.files, readBytes } })).toBe(1);
        expect(readBytes).not.toHaveBeenCalled();
        expect(queries.filter((q) => /\b(INSERT|UPDATE|DELETE)\b/i.test(q.sql))).toEqual([]);
    });

    it('업데이트 확인 — 목록만으로도 막히는 것은 세지 않는다(상한·링크·샌드박스 부재)', async () => {
        expect(await count(source(BUNDLED, { sizes: { 'plugins/demo/assets/blob.bin': INSTALL_MCP_BUNDLE.MAX_BYTES } }))).toBe(0);
        expect(await count(source(BUNDLED, { symlinks: ['plugins/demo/server.mjs'] }))).toBe(0);
        supported = false;
        expect(await count(source(BUNDLED))).toBe(0);
    });
});
