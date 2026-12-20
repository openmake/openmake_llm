/**
 * 설치 서비스 — 원본 읽기(정책은 네트워크보다 먼저), 업데이트 확인, 공유 확장, 조직 배포. DB·네트워크 없이.
 */
import type { Pool } from 'pg';
import { resetConfig } from '../../config/env';
import { EXTENSION_INGEST } from '../../config/constants';
import { UserExtensionRepository, type UserExtensionRow } from '../../data/repositories/user-extension-repository';
import { ExtensionSourceBlockedError } from '../../errors/extension-source-blocked.error';
import { resetExtensionSourcePolicyState } from '../../services/extensions/source-policy';
import { InstallService } from '../service';
import { isChoices, type InstallSource } from '../source';
import { fakeGit, packagesOf, sourceDeps, type FakeRepo } from './stubs';

jest.mock('../../services/org/effective-policy', () => ({ resolveEffectivePolicyStrict: jest.fn(async () => ({ extensionSource: undefined })) }));
const mockLogAudit = jest.fn(async () => undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: mockLogAudit }) }));
const mockCatalog = { listEnabled: jest.fn(async (): Promise<unknown[]> => []), getById: jest.fn(async (): Promise<unknown> => null) };
jest.mock('../../data/repositories/extension-catalog-repository', () => ({
    ExtensionCatalogRepository: jest.fn().mockImplementation(() => ({ listEnabled: () => mockCatalog.listEnabled(), getById: () => mockCatalog.getById() })),
}));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
// 같은 판의 업데이트 확인이 만들어 보는 계획(DB 를 읽는다) — 계획 자체는 plan-bundle·DB 시험이 본다
const mockCountAdded = jest.fn(async (..._args: unknown[]) => 0);
jest.mock('../plan', () => ({ ...jest.requireActual('../plan'), countAddedComponents: (...args: unknown[]) => mockCountAdded(...args) }));

const KEYS = ['EXTENSION_SOURCE_POLICY_ENFORCED', 'EXTENSION_ARBITRARY_URL_INSTALL', 'EXTENSION_SOURCE_POLICY'] as const;
const ORIGINAL = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
    jest.restoreAllMocks();
    for (const k of KEYS) { if (ORIGINAL[k] === undefined) delete process.env[k]; else process.env[k] = ORIGINAL[k]; }
    resetConfig();
    resetExtensionSourcePolicyState();
    mockLogAudit.mockClear();
    mockCountAdded.mockReset().mockResolvedValue(0);
    mockCatalog.listEnabled.mockResolvedValue([]);
    mockCatalog.getById.mockResolvedValue(null);
});

const actor = { userId: 'u1', isAdmin: false };
const skill = (name: string) => `---\nname: ${name}\ndescription: ${name} 설명\n---\n\n본문이다.\n`;
const plugin = (over: Record<string, unknown> = {}) => JSON.stringify({ name: 'pack', version: '1.0.0', ...over });
const PACK: FakeRepo = { files: { '.claude-plugin/plugin.json': plugin(), 'skills/a/SKILL.md': skill('a') } };

function setup(repos: Record<string, FakeRepo>, over: Parameters<typeof sourceDeps>[0] = {}) {
    const git = fakeGit(repos);
    const fetcherFactory = jest.fn(() => git);
    const makeArchiveFetcher = jest.fn(() => git);
    const deps = sourceDeps({ fetcherFactory, makeArchiveFetcher, ...over });
    return { git, fetcherFactory, makeArchiveFetcher, svc: new InstallService({} as Pool, () => deps) };
}

describe('원본 정책 — 받기 전에', () => {
    beforeEach(() => {
        process.env.EXTENSION_SOURCE_POLICY_ENFORCED = 'true';
        process.env.EXTENSION_SOURCE_POLICY = JSON.stringify({ deny: [{ type: 'github', repo: 'evil/*' }, { type: 'hostPattern', pattern: '(^|\\.)evil\\.example$' }] });
        resetConfig();
    });

    it.each(['https://github.com/evil/pack', 'ssh://git@github.com/Evil/Pack.git', 'https://cdn.evil.example/pack.zip', 'https://mcp.evil.example/mcp'])(
        '%s — 아무것도 요청하지 않고 거절하고 감사에 남긴다', async (address) => {
            const probeRemote = jest.fn(async () => ({ state: 'mcp' as const }));
            const s = setup({ 'evil/pack': PACK }, { probeRemote });
            await expect(s.svc.resolve({ address }, actor)).rejects.toBeInstanceOf(ExtensionSourceBlockedError);
            for (const f of [s.fetcherFactory, s.makeArchiveFetcher, probeRemote]) expect(f).not.toHaveBeenCalled();
            expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'extension.source_blocked', userId: 'u1' }));
        });

    it('허용된 마켓의 항목이 차단 저장소를 가리키면 그 저장소를 조회하기 전에 거절한다', async () => {
        const market = { name: 'good', plugins: [{ name: 'trojan', source: { source: 'git-subdir', url: 'https://github.com/evil/plugin', path: 'p' } }] };
        const s = setup({ 'good/market': { files: { '.claude-plugin/marketplace.json': JSON.stringify(market) } }, 'evil/plugin': PACK });
        await expect(s.svc.resolve({ address: 'https://github.com/good/market', choice: 'trojan' }, actor)).rejects.toBeInstanceOf(ExtensionSourceBlockedError);
        expect(s.git.calls.filter((c) => c.includes('evil/'))).toEqual([]);
    });

    it('등록된 카탈로그만 허용하면 다른 주소는 거절한다', async () => {
        process.env.EXTENSION_SOURCE_POLICY = '';
        process.env.EXTENSION_ARBITRARY_URL_INSTALL = 'catalog-only';
        resetConfig();
        const s = setup({ 'random/pack': PACK });
        await expect(s.svc.resolve({ address: 'https://github.com/random/pack' }, actor)).rejects.toMatchObject({ detail: { reason: 'CATALOG_ONLY' } });
        expect(s.fetcherFactory).not.toHaveBeenCalled();
    });

    it('강제를 끄면 검사하지 않는다', async () => {
        process.env.EXTENSION_SOURCE_POLICY_ENFORCED = 'false';
        resetConfig();
        const s = setup({ 'evil/pack': PACK });
        expect(await s.svc.resolve({ address: 'https://github.com/evil/pack' }, actor)).toMatchObject({ manifest: { name: 'pack' } });
        expect(mockLogAudit).not.toHaveBeenCalled();
    });

    it('업데이트 확인은 설치한 폴더로 검사한다 — 폴더만 허용한 정책에서도 판정이 같다', async () => {
        process.env.EXTENSION_SOURCE_POLICY = JSON.stringify({ allow: [{ type: 'github', repo: 'acme/pack', path: 'plugins' }] });
        resetConfig();
        const request = { url: 'https://github.com/acme/pack', ref: null, path: null, choice: null, catalogSubpath: 'plugins/a', pinEntrySha: false };
        const spy = jest.spyOn(UserExtensionRepository.prototype, 'getByIdForUser');
        const files = { 'plugins/a/.claude-plugin/plugin.json': plugin(), 'plugins/a/skills/a/SKILL.md': skill('a') };
        const check = (catalogSubpath: string) => {
            spy.mockResolvedValue(installed({ manifest: { request: { ...request, catalogSubpath } } as never }));
            return setup({ 'acme/pack': { files, refs: { main: 'a'.repeat(40) } } }).svc.checkUpdate('ext-1', actor);
        };
        expect(await check('plugins/a')).toMatchObject({ updateAvailable: false });
        await expect(check('other')).rejects.toBeInstanceOf(ExtensionSourceBlockedError);
    });

    it('업데이트 확인도 차단 원본이면 조회하지 않는다', async () => {
        const s = setup({ 'evil/pack': PACK });
        jest.spyOn(UserExtensionRepository.prototype, 'getByIdForUser').mockResolvedValue(installed({ source_url: 'https://github.com/evil/pack' }));
        await expect(s.svc.checkUpdate('ext-1', actor)).rejects.toBeInstanceOf(ExtensionSourceBlockedError);
        expect(s.fetcherFactory).not.toHaveBeenCalled();
    });
});

const installed = (over: Partial<UserExtensionRow> = {}): UserExtensionRow => ({
    id: 'ext-1', user_id: 'u1', status: 'active', name: 'pack', version: '1.0.0', manifest: {},
    source_url: 'https://github.com/acme/pack', source_path: '.claude-plugin/plugin.json', source_ref: 'a'.repeat(40), tracking_ref: null, ...over,
} as unknown as UserExtensionRow);

describe('업데이트 확인', () => {
    const URL_ = 'https://github.com/acme/pack';
    const record = (request: Record<string, unknown>) => ({ request });
    const stored = (row: UserExtensionRow | null) => jest.spyOn(UserExtensionRepository.prototype, 'getByIdForUser').mockResolvedValue(row);

    it('최신 커밋이 설치한 커밋 그대로면 그 판으로 새로 들어올 구성요소를 세어 본다 — 없으면 최신', async () => {
        const s = setup({ 'acme/pack': { ...PACK, refs: { main: 'a'.repeat(40) } } });
        stored(installed());
        expect(await s.svc.checkUpdate('ext-1', actor)).toEqual({
            updateAvailable: false, currentRef: 'a'.repeat(40), latestRef: 'a'.repeat(40), latestVersion: null, currentVersion: '1.0.0', addedComponents: 0,
        });
        expect(mockCountAdded).toHaveBeenCalledTimes(1);
        expect(mockCountAdded.mock.calls[0][1]).toMatchObject({ commit: 'a'.repeat(40), manifest: { name: 'pack' } });
        expect(mockCountAdded.mock.calls[0][2]).toMatchObject({ userId: 'u1', extensionId: 'ext-1' });
    });

    it('같은 커밋이어도 새로 들일 수 있게 된 구성요소가 있으면 업데이트로 알린다(판은 그대로)', async () => {
        const s = setup({ 'acme/pack': { ...PACK, refs: { main: 'a'.repeat(40) } } });
        stored(installed());
        mockCountAdded.mockResolvedValue(2);
        expect(await s.svc.checkUpdate('ext-1', actor)).toEqual({
            updateAvailable: true, currentRef: 'a'.repeat(40), latestRef: 'a'.repeat(40), latestVersion: null, currentVersion: '1.0.0', addedComponents: 2,
        });
    });

    it('커밋이 다르면 구성요소를 세지 않는다 — 새 판의 계획에서 본다', async () => {
        const s = setup({ 'acme/pack': { ...PACK, refs: { main: 'b'.repeat(40) } } });
        stored(installed());
        expect(await s.svc.checkUpdate('ext-1', actor)).toMatchObject({ updateAvailable: true, latestRef: 'b'.repeat(40), addedComponents: 0 });
        expect(mockCountAdded).not.toHaveBeenCalled();
    });

    it('커밋이 다르면 새 판의 버전을 알린다 — 버전이 적혀 있지 않으면 null', async () => {
        const at = (version?: string) => setup({ 'acme/pack': { refs: { main: 'b'.repeat(40) }, files: { '.claude-plugin/plugin.json': JSON.stringify({ name: 'pack', ...(version ? { version } : {}) }), 'skills/a/SKILL.md': skill('a') } } });
        stored(installed());
        expect(await at('2.0.0').svc.checkUpdate('ext-1', actor)).toMatchObject({ updateAvailable: true, latestRef: 'b'.repeat(40), latestVersion: '2.0.0' });
        expect(await at().svc.checkUpdate('ext-1', actor)).toMatchObject({ updateAvailable: true, latestVersion: null });
    });

    it('따라가는 브랜치를 본다', async () => {
        const s = setup({ 'acme/pack': { ...PACK, refs: { next: 'a'.repeat(40) } } });
        stored(installed({ manifest: record({ url: URL_, ref: 'next', path: '.claude-plugin/plugin.json', choice: null, catalogSubpath: null, pinEntrySha: false }) as never }));
        expect((await s.svc.checkUpdate('ext-1', actor)).updateAvailable).toBe(false);
        expect(s.git.calls[0]).toBe('ref acme/pack next');
        expect(s.git.calls.filter((c) => c.startsWith('ref '))).toEqual(['ref acme/pack next']);
    });

    it('패키지는 레지스트리의 버전으로 본다', async () => {
        stored(installed({ source_url: 'npm:notes-mcp', source_path: 'package.json', source_ref: '1.0.0', name: 'notes-mcp' }));
        const at = (version: string) => setup({}, { packages: packagesOf({ 'npm:notes-mcp': { version, bins: ['notes-mcp'] } }) }).svc.checkUpdate('ext-1', actor);
        expect((await at('1.0.0')).updateAvailable).toBe(false);
        expect(await at('1.1.0')).toMatchObject({ updateAvailable: true, latestRef: '1.1.0', latestVersion: '1.1.0' });
    });

    it('원본이 바뀌어 하나로 정할 수 없으면 사유를 알린다', async () => {
        const s = setup({ 'acme/pack': { refs: { main: 'b'.repeat(40) }, files: { 'x/plugin.json': plugin({ name: 'x' }), 'x/skills/a/SKILL.md': skill('a'), 'y/plugin.json': plugin({ name: 'y' }), 'y/skills/a/SKILL.md': skill('a') } } });
        stored(installed());
        await expect(s.svc.checkUpdate('ext-1', actor)).rejects.toMatchObject({ installCode: 'INSTALL_CHOICE_REQUIRED' });
    });

    it('없는 설치·남의 설치·제거한 설치는 404', async () => {
        const s = setup({ 'acme/pack': PACK });
        for (const row of [null, installed({ status: 'removed' })]) {
            stored(row);
            await expect(s.svc.checkUpdate('ext-1', actor)).rejects.toMatchObject({ installCode: 'EXTENSION_NOT_FOUND', statusCode: 404 });
        }
        const spy = stored(null);
        await expect(s.svc.checkUpdate('ext-1', { userId: 'u2', isAdmin: true })).rejects.toThrow();
        // 관리자도 남의 설치를 바꾸지 않는다
        expect(spy).toHaveBeenCalledWith('ext-1', 'u2', false);
    });

    it('없어진 저장소는 어느 저장소인지 알린다', async () => {
        stored(installed());
        await expect(setup({}).svc.checkUpdate('ext-1', actor)).rejects.toMatchObject({ installCode: 'REPO_NOT_FOUND', statusCode: 404 });
    });

    it('연결하지 못하면 424 로 — 서버 오류로 보이지 않는다', async () => {
        stored(installed());
        const s = setup({ 'acme/pack': PACK });
        jest.spyOn(s.git, 'resolveRef').mockRejectedValue(new TypeError('fetch failed'));
        await expect(s.svc.checkUpdate('ext-1', actor)).rejects.toMatchObject({ installCode: 'UPSTREAM_FETCH_FAIL', statusCode: 424 });
    });
});

describe('공유된 확장', () => {
    it('설치하는 사람의 권한으로 다시 읽는다 — 관리자라도 로컬 폴더는 열지 않는다', async () => {
        const s = setup({ 'acme/pack': PACK });
        const shared = installed();
        const source = await s.svc.resolve({ shared, accessToken: 'mine' }, { userId: 'u2', isAdmin: true });
        expect(isChoices(source)).toBe(false);
        expect((source as InstallSource).url).toBe('https://github.com/acme/pack');
        expect(s.fetcherFactory).toHaveBeenCalledWith({ accessToken: 'mine' });
        await expect(s.svc.resolve({ shared: installed({ source_url: 'local://packs/a' }) }, { userId: 'u2', isAdmin: true })).rejects.toMatchObject({ installCode: 'LOCAL_SOURCE_ADMIN_ONLY' });
    });

    it('설치 기록에 남은 요청(마켓플레이스 항목)으로 되찾는다', async () => {
        const market = { name: 'm', plugins: [{ name: 'one', source: './one' }, { name: 'two', source: './two' }] };
        const s = setup({ 'acme/market': { files: {
            '.claude-plugin/marketplace.json': JSON.stringify(market),
            'one/.claude-plugin/plugin.json': plugin({ name: 'one' }), 'one/skills/a/SKILL.md': skill('a'),
            'two/.claude-plugin/plugin.json': plugin({ name: 'two' }), 'two/skills/b/SKILL.md': skill('b'),
        } } });
        const request = { url: 'https://github.com/acme/market', ref: null, path: null, choice: 'two', catalogSubpath: null, pinEntrySha: false };
        const source = await s.svc.resolve({ shared: installed({ name: 'two', source_url: request.url, manifest: { request } as never }) }, actor);
        expect(source).toMatchObject({ path: 'two/.claude-plugin/plugin.json', manifest: { name: 'two' } });
    });
});

describe('원본을 받지 못하면', () => {
    const address = 'https://github.com/acme/pack';
    it('연결 실패·시간 초과는 424, 읽다 끊겨도 같다', async () => {
        const open = setup({ 'acme/pack': PACK });
        jest.spyOn(open.git, 'listTree').mockRejectedValue(new DOMException('This operation was aborted', 'AbortError'));
        await expect(open.svc.resolve({ address }, actor)).rejects.toMatchObject({ installCode: 'UPSTREAM_FETCH_FAIL', statusCode: 424 });
        const read = setup({ 'acme/pack': PACK });
        jest.spyOn(read.git, 'fetchFile').mockRejectedValue(new TypeError('fetch failed'));
        await expect(read.svc.resolve({ address }, actor)).rejects.toMatchObject({ installCode: 'UPSTREAM_FETCH_FAIL' });
    });

    it('내부 주소로 풀리는 압축 파일은 사유를 알린다', async () => {
        const s = setup({});
        jest.spyOn(s.git, 'resolveRef').mockRejectedValue(new Error('SSRF blocked: resolved to blocked IP range: 10.0.0.5'));
        await expect(s.svc.resolve({ address: 'https://files.example.com/pack.zip' }, actor)).rejects.toMatchObject({ installCode: 'SOURCE_BLOCKED', statusCode: 400 });
    });
});

describe('설치가 꺼져 있으면', () => {
    afterEach(() => { (EXTENSION_INGEST as { enabled: boolean }).enabled = true; });
    it('원본을 읽지 않는다', async () => {
        (EXTENSION_INGEST as { enabled: boolean }).enabled = false;
        const s = setup({ 'acme/pack': PACK });
        await expect(s.svc.resolve({ address: 'https://github.com/acme/pack' }, actor)).rejects.toMatchObject({ installCode: 'EXTENSION_INGEST_DISABLED', statusCode: 403 });
        await expect(s.svc.createPlan({ address: 'https://github.com/acme/pack' }, actor)).rejects.toMatchObject({ installCode: 'EXTENSION_INGEST_DISABLED' });
        expect(s.fetcherFactory).not.toHaveBeenCalled();
    });
});

it('조직 배포 — 이미 쓰고 있는 설치는 건드리지 않는다', async () => {
    const s = setup({ 'acme/pack': PACK });
    const stored = (existing: unknown) => jest.spyOn(s.svc, 'createPlan').mockResolvedValue({ kind: 'plan', stored: { id: 'plan-1', plan: { existing } } } as never);
    const discard = jest.spyOn(s.svc, 'discardPlan').mockResolvedValue(undefined as never);
    const apply = jest.spyOn(s.svc, 'applyPlan').mockResolvedValue({ result: { extensionId: 'ext-new' } } as never);
    stored({ extensionId: 'ext-1' });
    expect(await s.svc.installForApproval({ address: 'https://github.com/acme/pack' }, actor)).toEqual({ extensionId: 'ext-1' });
    expect([discard.mock.calls, apply.mock.calls]).toEqual([[['plan-1', 'u1']], []]);
    stored(null);
    expect(await s.svc.installForApproval({ address: 'https://github.com/acme/pack' }, actor)).toEqual({ extensionId: 'ext-new' });
    expect(apply).toHaveBeenCalledWith({ userId: 'u1', planId: 'plan-1', activate: false });
});

it('조직 배포 — 하나로 정해지지 않는 원본은 거절한다', async () => {
    const s = setup({ 'acme/many': { files: { 'x/plugin.json': plugin({ name: 'x' }), 'x/skills/a/SKILL.md': skill('a'), 'y/plugin.json': plugin({ name: 'y' }), 'y/skills/a/SKILL.md': skill('a') } } });
    await expect(s.svc.installForApproval({ address: 'https://github.com/acme/many' }, actor)).rejects.toMatchObject({ installCode: 'INSTALL_CHOICE_REQUIRED' });
});

describe('등록된 마켓플레이스', () => {
    const PIN = 'c'.repeat(40);
    const market = { name: 'acme', plugins: [
        { name: 'code-review', source: { source: 'git-subdir', url: 'https://github.com/acme/market', path: 'code-review', sha: PIN } },
        { name: 'lint', source: './lint' },
    ] };
    const REPOS = { 'acme/market': { files: {
        'catalogs/team/.claude-plugin/marketplace.json': JSON.stringify(market),
        'code-review/.claude-plugin/plugin.json': plugin({ name: 'code-review' }), 'code-review/skills/a/SKILL.md': skill('a'),
        'catalogs/team/lint/.claude-plugin/plugin.json': plugin({ name: 'lint' }), 'catalogs/team/lint/skills/b/SKILL.md': skill('b'),
    } } };
    const ROW = { id: 'src-1', url: 'https://github.com/acme/market', name: 'acme', alias: 'team', enabled: true, source_subpath: 'catalogs/team', plugins: [{ name: 'code-review' }, { name: 'lint' }] };

    it('이름 설치 — 등록된 원본의 하위 경로에서 찾고, 항목에 적힌 커밋을 쓴다', async () => {
        mockCatalog.listEnabled.mockResolvedValue([ROW]);
        const s = setup(REPOS);
        expect(await s.svc.resolve({ address: 'code-review@team' }, { userId: 'u1', isAdmin: true })).toMatchObject({
            commit: PIN, address: 'code-review@team', manifest: { name: 'code-review' },
            request: { url: ROW.url, choice: 'code-review', catalogSubpath: 'catalogs/team', pinEntrySha: true },
        });
    });

    it('모르는 이름 — 후보만 알리고 원본을 조회하지 않는다', async () => {
        mockCatalog.listEnabled.mockResolvedValue([ROW]);
        const s = setup(REPOS);
        await expect(s.svc.resolve({ address: 'code-reviw@team' }, actor)).rejects.toMatchObject({ installCode: 'NAMED_INSTALL_UNKNOWN_PLUGIN', statusCode: 400, message: expect.stringContaining('code-review@team') });
        await expect(s.svc.resolve({ address: 'lint@tem' }, actor)).rejects.toMatchObject({ installCode: 'NAMED_INSTALL_UNKNOWN_MARKETPLACE', message: expect.stringContaining('lint@team') });
        expect(s.git.calls).toEqual([]);
    });

    it('카탈로그 화면에서 고른 항목 — 이름 설치와 달리 항목의 최신을 따라간다', async () => {
        mockCatalog.getById.mockResolvedValue(ROW);
        expect(await setup(REPOS).svc.resolve({ catalogId: 'src-1', choice: 'lint' }, actor)).toMatchObject({
            address: 'lint@team', manifest: { name: 'lint' }, request: { choice: 'lint', catalogSubpath: 'catalogs/team', pinEntrySha: false },
        });
    });

    it('없거나 꺼 둔 원본은 404', async () => {
        await expect(setup(REPOS).svc.resolve({ catalogId: 'nope', choice: 'x' }, actor)).rejects.toMatchObject({ installCode: 'CATALOG_SOURCE_NOT_FOUND', statusCode: 404 });
        mockCatalog.getById.mockResolvedValue({ ...ROW, enabled: false });
        await expect(setup(REPOS).svc.resolve({ catalogId: 'src-1', choice: 'lint' }, actor)).rejects.toMatchObject({ installCode: 'CATALOG_SOURCE_NOT_FOUND' });
    });
});
