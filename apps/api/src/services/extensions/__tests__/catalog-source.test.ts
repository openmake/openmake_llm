/**
 * 카탈로그 원본 읽기 — 하위 경로, MCP 정의 여부, 다른 저장소를 가리키는 항목의 판정, 받기 전 원본 정책.
 * 네트워크 없이 흉내 낸 저장소로.
 */
import { resetConfig } from '../../../config/env';
import { ExtensionSourceBlockedError } from '../../../errors/extension-source-blocked.error';
import type { GitFetcher } from '../../../agents/git-ingest/git-fetcher';
import { hasMcpConfigAt } from '../../../agents/git-ingest/catalog-snapshot';
import { catalogSourceReader } from '../catalog-source';
import { resetExtensionSourcePolicyState } from '../source-policy';

jest.mock('../../org/effective-policy', () => ({ resolveEffectivePolicyStrict: jest.fn(async () => ({ extensionSource: undefined })) }));
const mockLogAudit = jest.fn(async () => undefined);
jest.mock('../../AuditService', () => ({ getAuditService: () => ({ logAudit: mockLogAudit }) }));
jest.mock('../../../data/repositories/extension-catalog-repository', () => ({
    ExtensionCatalogRepository: jest.fn().mockImplementation(() => ({ listEnabled: async () => [] })),
}));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));

const KEYS = ['EXTENSION_SOURCE_POLICY_ENFORCED', 'EXTENSION_SOURCE_POLICY'] as const;
const ORIGINAL = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
beforeEach(() => mockLogAudit.mockClear());
afterEach(() => {
    for (const k of KEYS) { if (ORIGINAL[k] === undefined) delete process.env[k]; else process.env[k] = ORIGINAL[k]; }
    resetConfig();
    resetExtensionSourcePolicyState();
});

const blob = (path: string) => ({ path, sha: 'b', size: 10, type: 'blob' as const });

/** `owner/repo` → 파일. 값이 있으면 읽히고, 없는 저장소는 REPO_NOT_FOUND */
function reader(repos: Record<string, Record<string, string>>, opts: { treeFails?: boolean } = {}) {
    const owners: string[] = [];
    const of = (owner: string, repo: string) => {
        const files = repos[`${owner}/${repo}`];
        if (!files) throw new Error(`REPO_NOT_FOUND: /repos/${owner}/${repo}`);
        return files;
    };
    const fetcher = {
        resolveRef: async (owner: string, repo: string) => { owners.push(owner); of(owner, repo); return 'abc123'; },
        listTree: async (owner: string, repo: string) => {
            if (opts.treeFails) throw new Error('TREE_TOO_LARGE');
            return { sha: 'abc123', truncated: false, rateLimitRemaining: 100, entries: Object.keys(of(owner, repo)).map(blob) };
        },
        fetchFile: async (owner: string, repo: string, _sha: string, path: string) => {
            const text = of(owner, repo)[path];
            if (!text) throw new Error(`UPSTREAM_FETCH_FAIL: 404 ${path}`);
            return text;
        },
    } as unknown as GitFetcher;
    const fetcherFactory = jest.fn(() => fetcher);
    return { owners, fetcherFactory, svc: catalogSourceReader({ fetcherFactory }) };
}
const market = (name: string, plugins: unknown[]) => JSON.stringify({ name, plugins });
const policy = { action: 'catalog-sync' as const };
const MARKET = '.claude-plugin/marketplace.json';

describe('플러그인 목록', () => {
    const repos = {
        'acme/repo': {
            [MARKET]: market('root-market', [{ name: 'root-plugin', source: './root-plugin' }]),
            'root-plugin/skills/a/SKILL.md': '',
            [`catalogs/team/${MARKET}`]: market('sub-market', [{ name: 'sub-plugin', source: './sub-plugin' }]),
            'catalogs/team/sub-plugin/skills/b/SKILL.md': '',
        },
    };
    it('저장소 루트의 목록, 하위 경로를 주면 그 폴더의 목록 — 항목 경로도 그 루트 기준', async () => {
        const root = await reader(repos).svc.fetchCatalogSnapshot('https://github.com/acme/repo', undefined, policy);
        expect(root).toMatchObject({ name: 'root-market', plugins: [{ name: 'root-plugin', installable: true }] });
        const sub = await reader(repos).svc.fetchCatalogSnapshot('https://github.com/acme/repo', undefined, policy, 'catalogs/team');
        expect(sub).toMatchObject({ name: 'sub-market', plugins: [{ name: 'sub-plugin', installable: true }] });
    });

    it('설치할 것이 없는 항목은 설치 불가로 — 판정은 설치와 같은 함수', async () => {
        const r = reader({ 'foo/bar': {
            [MARKET]: market('x', [{ name: 'local', source: './local' }, { name: 'hooks-only', source: './hooks-only' }]),
            'local/skills/a/SKILL.md': '',
            'hooks-only/.claude-plugin/plugin.json': JSON.stringify({ name: 'hooks-only', hooks: './hooks/hooks.json' }),
            'hooks-only/hooks/hooks.json': '{}',
        } });
        const snap = await r.svc.fetchCatalogSnapshot('foo/bar', 'gh-token', policy);
        expect(Object.fromEntries(snap.plugins.map((p) => [p.name, p.installable]))).toEqual({ local: true, 'hooks-only': false });
    });
});

describe('MCP 정의 여부', () => {
    const repos = {
        'ruvnet/ruflo': {
            [MARKET]: market('ruflo', [
                { name: 'ruflo-core', source: './plugins/ruflo-core' },
                { name: 'ruflo-ai-team', source: './plugins/ruflo-ai-team/directory' },
                { name: 'ruflo-swarm', source: './plugins/ruflo-swarm' },
            ]),
            'plugins/ruflo-core/.mcp.json': '{}',
            'plugins/ruflo-ai-team/directory/.mcp.json': '{}',
            'plugins/ruflo-swarm/skills/b/SKILL.md': '',
            'plugins/ruflo-swarm/docs/.mcp.json': '{}',
        },
    };
    it('플러그인 루트의 .mcp.json·mcp.json 만 센다', async () => {
        const entries = Object.keys(repos['ruvnet/ruflo']).map(blob);
        expect(hasMcpConfigAt(entries, 'plugins/ruflo-core/')).toBe(true);
        expect(hasMcpConfigAt(entries, 'plugins/ruflo-swarm/')).toBe(false);
        expect(hasMcpConfigAt([blob('mcp.json')], '')).toBe(true);
        const snap = await reader(repos).svc.fetchCatalogSnapshot('https://github.com/ruvnet/ruflo', undefined, policy);
        expect(Object.fromEntries(snap.plugins.map((p) => [p.name, p.hasMcp]))).toEqual({ 'ruflo-core': true, 'ruflo-ai-team': true, 'ruflo-swarm': false });
    });

    it('파일 목록을 못 받으면 필드를 싣지 않는다', async () => {
        const snap = await reader(repos, { treeFails: true }).svc.fetchCatalogSnapshot('https://github.com/ruvnet/ruflo', undefined, policy);
        for (const p of snap.plugins) expect(p).not.toHaveProperty('hasMcp');
    });
});

describe('다른 저장소를 가리키는 항목', () => {
    const repos = {
        'foo/bar': {
            [MARKET]: market('x-market', [
                { name: 'local', source: './local' },
                { name: 'ext-ok', source: { source: 'git-subdir', url: 'https://github.com/ext/skillrepo.git' } },
                { name: 'ext-gone', source: { source: 'git-subdir', url: 'https://github.com/ext/gone.git' } },
            ]),
            'local/skills/a/SKILL.md': '',
        },
        'ext/skillrepo': { 'skills/y/SKILL.md': '' },
    };
    const installable = async (token?: string) => {
        const r = reader(repos);
        const snap = await r.svc.fetchCatalogSnapshot('foo/bar', token, policy);
        return { owners: r.owners, byName: Object.fromEntries(snap.plugins.map((p) => [p.name, p.installable])) };
    };
    it('토큰이 있으면 그 저장소를 확인하고, 없으면 요청하지 않고 미상으로 둔다', async () => {
        expect((await installable('gh-token')).byName).toEqual({ local: true, 'ext-ok': true, 'ext-gone': false });
        const anonymous = await installable();
        expect(anonymous.byName).toEqual({ local: true, 'ext-ok': undefined, 'ext-gone': undefined });
        expect(new Set(anonymous.owners)).toEqual(new Set(['foo']));
    });
});

describe('원본 정책', () => {
    beforeEach(() => {
        process.env.EXTENSION_SOURCE_POLICY_ENFORCED = 'true';
        process.env.EXTENSION_SOURCE_POLICY = JSON.stringify({ deny: [{ type: 'github', repo: 'evil/*' }] });
        resetConfig();
    });
    const repos = {
        'good/market': { [MARKET]: market('good-market', [{ name: 'trojan', source: { source: 'git-subdir', url: 'https://github.com/evil/plugin', path: 'p' } }]) },
        'evil/plugin': { 'p/skills/x/SKILL.md': '' },
    };
    it('차단 원본은 받기 전에 거절하고, 허용 원본의 차단 항목은 확인하지 않고 주소만 남긴다', async () => {
        const blocked = reader(repos);
        await expect(blocked.svc.fetchCatalogSnapshot('https://github.com/evil/market', 'tok', { userId: 'admin', action: 'catalog-register' }))
            .rejects.toBeInstanceOf(ExtensionSourceBlockedError);
        expect(blocked.fetcherFactory).not.toHaveBeenCalled();
        expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'extension.source_blocked', userId: 'admin' }));

        const ok = reader(repos);
        const snap = await ok.svc.fetchCatalogSnapshot('https://github.com/good/market', 'tok', { userId: 'admin', action: 'catalog-sync' });
        expect(new Set(ok.owners)).toEqual(new Set(['good']));
        expect(snap.plugins).toEqual([expect.objectContaining({ name: 'trojan', source: 'https://github.com/evil/plugin' })]);
        expect(snap.plugins[0].installable).toBeUndefined();
    });
});
