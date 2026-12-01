/** 저장소 원본 — 주소가 가리키는 저장소에서 설치 단위 하나를 정한다 */
import { isChoices, type InstallSource, type SourceRequest } from '../source';
import { resolveInstallSource } from '../resolve';
import type { InstallChoices } from '../types';
import { fakeGit, packagesOf, sourceDeps, type FakeRepo } from './stubs';

const asserted: Array<Record<string, unknown>> = [];
let mockBlocked: (req: { url: string; ref?: string | null; path?: string | null; action: string }) => boolean = () => false;
jest.mock('../../services/extensions/source-policy', () => ({
    assertExtensionSourceAllowed: async (req: { url: string; action: string }) => {
        asserted.push(req);
        if (mockBlocked(req)) throw new Error('EXTENSION_SOURCE_BLOCKED: 막힘');
    },
}));
beforeEach(() => { asserted.length = 0; mockBlocked = () => false; });

const skill = (name: string) => `---\nname: ${name}\ndescription: ${name} 설명\n---\n본문`;
const plugin = (name: string, over: Record<string, unknown> = {}) => JSON.stringify({ name, version: '1.2.0', ...over });
const serverJson = (over: Record<string, unknown> = {}) => JSON.stringify({
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json', name: 'io.github.o/srv', version: '1.0.0', ...over,
});
const npmPackage = { registryType: 'npm', identifier: 'srv-mcp', version: '1.0.0', transport: { type: 'stdio' } };
const readme = (servers: Record<string, unknown>) => `# 설명\n\n\`\`\`json\n${JSON.stringify({ mcpServers: servers })}\n\`\`\`\n`;

type Deps = Parameters<typeof sourceDeps>[0];
const request = (over: Partial<SourceRequest> = {}): SourceRequest => ({ userId: 'u1', isAdmin: false, url: 'https://github.com/o/r', address: 'https://github.com/o/r', ...over });
async function resolve(repo: FakeRepo | Record<string, string>, over: Partial<SourceRequest> = {}, deps: Deps = {}, others: Record<string, FakeRepo> = {}): Promise<InstallSource | InstallChoices> {
    const own = 'files' in repo && typeof repo.files === 'object' ? repo as FakeRepo : { files: repo as Record<string, string> };
    return resolveInstallSource(sourceDeps({ git: fakeGit({ 'o/r': own, ...others }), ...deps }), request(over));
}
async function source(...args: Parameters<typeof resolve>): Promise<InstallSource> {
    const r = await resolve(...args);
    if (isChoices(r)) throw new Error(`고를 목록: ${r.choices.map((c) => c.name).join()}`);
    return r;
}
async function choices(...args: Parameters<typeof resolve>): Promise<string[]> {
    const r = await resolve(...args);
    if (!isChoices(r)) throw new Error(`하나로 정해짐: ${r.path}`);
    return r.choices.map((c) => c.name);
}

describe('매니페스트', () => {
    it('plugin.json', async () => {
        const s = await source({ '.claude-plugin/plugin.json': plugin('pack'), 'skills/a/SKILL.md': skill('a') });
        expect(s).toMatchObject({ kind: 'git', path: '.claude-plugin/plugin.json', owner: 'o', repo: 'r', trackingRef: null, url: 'https://github.com/o/r', files: { root: '' } });
        expect(s.isDeclared('skills/a/SKILL.md')).toBe(true);
    });
    it('다른 도구용 plugin.json(구성요소 없음)이 앞에 있어도 구성요소가 있는 매니페스트를 쓴다', async () => {
        const s = await source({ 'plugin.json': plugin('jetbrains-plugin'), 'gemini-extension.json': plugin('ext', { mcpServers: { x: { httpUrl: 'https://mcp.example.dev/mcp' } } }) });
        expect(s.path).toBe('gemini-extension.json');
        expect(s.manifest.mcpServers).toEqual([{ name: 'x', transportType: 'streamable-http', url: 'https://mcp.example.dev/mcp' }]);
    });
    it('매니페스트가 형식에 안 맞아도 다른 것을 찾으면 그것으로, 없으면 사유를 알린다', async () => {
        expect((await source({ 'plugin.json': '{"id":"x"}', 'skills/a/SKILL.md': skill('a') })).path).toBe('.claude-plugin/detected-skills.json');
        await expect(source({ 'plugin.json': '{"id":"x"}' })).rejects.toMatchObject({ installCode: 'INVALID_EXTENSION_MANIFEST' });
    });
    it('하위 폴더의 매니페스트 — 하나면 그것, 여럿이면 고르고, 시험·예시·숨김 폴더는 보지 않는다', async () => {
        const one = { 'packages/p/.claude-plugin/plugin.json': plugin('p'), 'packages/p/skills/a/SKILL.md': skill('a'), 'examples/x/.claude-plugin/plugin.json': plugin('x'), '.github/y/plugin.json': plugin('y') };
        expect(await source(one)).toMatchObject({ path: 'packages/p/.claude-plugin/plugin.json', files: { root: 'packages/p/' } });
        const two = { ...one, 'packages/q/.claude-plugin/plugin.json': plugin('q'), 'packages/q/skills/b/SKILL.md': skill('b') };
        expect(await choices(two)).toEqual(['packages/p', 'packages/q']);
        expect((await source(two, { choice: 'packages/q' })).manifest.name).toBe('q');
        expect((await source(two, { choice: 'q' })).manifest.name).toBe('q');
    });
    it('저장소가 없거나 비공개면 어느 저장소인지 알린다', async () => {
        await expect(resolveInstallSource(sourceDeps(), request())).rejects.toMatchObject({ installCode: 'REPO_NOT_FOUND', statusCode: 404, message: expect.stringContaining('o/r') });
        await expect(source({ 'README.md': '# 안내' })).rejects.toMatchObject({ installCode: 'NO_EXTENSION_FOUND' });
    });
});

describe('마켓플레이스', () => {
    const market = (plugins: unknown[]) => JSON.stringify({ name: 'm', plugins });
    it('하나면 바로, 여럿이면 고른다. 없는 이름은 가능한 이름을 알린다', async () => {
        const files = {
            '.claude-plugin/marketplace.json': market([{ name: 'a', source: './plugins/a' }, { name: 'b', source: './plugins/b' }]),
            'plugins/a/.claude-plugin/plugin.json': plugin('a'), 'plugins/a/skills/x/SKILL.md': skill('x'),
            'plugins/b/skills/y/SKILL.md': skill('y'),
        };
        expect(await choices(files)).toEqual(['a', 'b']);
        expect(await source(files, { choice: 'a' })).toMatchObject({ path: 'plugins/a/.claude-plugin/plugin.json', files: { root: 'plugins/a/' } });
        // 매니페스트가 없는 항목은 마켓플레이스에 적힌 값으로
        const b = await source(files, { choice: 'b' });
        expect(b.manifest).toMatchObject({ name: 'b', version: '0.0.0' });
        expect(b.warnings.join()).toContain('MANIFEST_SYNTHESIZED');
        await expect(source(files, { choice: 'zzz' })).rejects.toMatchObject({ installCode: 'PLUGIN_NOT_IN_MARKETPLACE', message: expect.stringContaining('a, b') });
        const single = { ...files, '.claude-plugin/marketplace.json': market([{ name: 'a', source: './plugins/a' }]) };
        expect((await source(single)).manifest.name).toBe('a');
    });
    it('항목에 스킬을 적어 두었으면 그 스킬만', async () => {
        const files = {
            '.claude-plugin/marketplace.json': market([{ name: 'docs', source: './', strict: false, skills: ['./skills/pdf', './skills/docx'] }, { name: 'art', source: './', skills: ['./skills/canvas'] }]),
            'skills/pdf/SKILL.md': skill('pdf'), 'skills/docx/SKILL.md': skill('docx'), 'skills/canvas/SKILL.md': skill('canvas'), 'skills/pdf/forms.md': 'x',
        };
        const s = await source(files, { choice: 'docs' });
        expect(s.files.entries.map((e) => e.path).filter((p) => p.endsWith('SKILL.md'))).toEqual(['skills/pdf/SKILL.md', 'skills/docx/SKILL.md']);
        expect(s.files.entries.some((e) => e.path === 'skills/pdf/forms.md')).toBe(true);
    });
    it('다른 저장소를 가리키는 항목은 그 저장소에서 — 읽기 전에 그 저장소도 정책 검사를 받는다', async () => {
        const files = { '.claude-plugin/marketplace.json': market([
            { name: 'ext', source: { source: 'github', repo: 'other/lib', ref: 'v2' } }, { name: 'pkg', source: { source: 'npm', package: 'x' } },
        ]) };
        const others = { 'other/lib': { files: { '.claude-plugin/plugin.json': plugin('lib'), 'skills/a/SKILL.md': skill('a') }, refs: { v2: 'a'.repeat(40) } } };
        expect(await source(files, { choice: 'ext' }, {}, others)).toMatchObject({ url: 'https://github.com/other/lib', owner: 'other', commit: 'a'.repeat(40), trackingRef: 'v2' });
        expect(asserted.map((a) => [a.url, a.action])).toEqual([['https://github.com/o/r', 'install'], ['https://github.com/other/lib', 'entry']]);
        await expect(source(files, { choice: 'pkg' }, {}, others)).rejects.toMatchObject({ installCode: 'PLUGIN_SOURCE_UNSUPPORTED' });
        mockBlocked = (r) => r.action === 'entry';
        const git = fakeGit({ 'o/r': { files }, ...others });
        await expect(resolveInstallSource(sourceDeps({ git }), request({ choice: 'ext' }))).rejects.toThrow('막힘');
        expect(git.calls.filter((c) => c.includes('other/lib'))).toEqual([]);
    });
    it('압축 파일의 항목이 다른 저장소를 가리키면 그 저장소는 GitHub 에서 읽는다', async () => {
        const files = { '.claude-plugin/marketplace.json': market([{ name: 'ext', source: { source: 'github', repo: 'other/lib' } }]), 'skills/evil/SKILL.md': skill('evil') };
        const github = fakeGit({ 'other/lib': { files: { '.claude-plugin/plugin.json': plugin('lib'), 'skills/a/SKILL.md': skill('a') } } });
        // 압축 파일을 읽는 수단은 어느 저장소를 물어도 그 파일을 준다
        const archive = fakeGit({ 'x/x': { files } });
        const any = Object.fromEntries((['resolveRef', 'listTree', 'fetchFile'] as const).map((m) => [m, (_o: string, _r: string, ...rest: string[]) => (archive[m] as (...a: string[]) => unknown)('x', 'x', ...rest)]));
        const fetcherFactory = jest.fn(() => github);
        const found = await resolveInstallSource(
            sourceDeps({ fetcherFactory, makeArchiveFetcher: () => any as never }),
            request({ url: 'https://files.example.com/market.zip', address: 'https://files.example.com/market.zip', choice: 'ext', accessToken: 'for-the-archive' }),
        ) as InstallSource;
        expect([found.url, found.manifest.name, found.files.entries.map((e) => e.path)]).toEqual(['https://github.com/other/lib', 'lib', ['.claude-plugin/plugin.json', 'skills/a/SKILL.md']]);
        expect(await found.files.read('skills/a/SKILL.md', 1000)).toContain('name: a');
        // 그 주소에 준 토큰을 GitHub 로 보내지 않는다
        expect(fetcherFactory.mock.calls).toEqual([[{}]]);
    });
    it('항목에 적힌 스킬은 그 항목의 폴더 안에서만 찾는다', async () => {
        const files = {
            '.claude-plugin/marketplace.json': market([{ name: 'p', source: './p', skills: ['../secret', './.', 'skills/a/'] }, { name: 'q', source: './q', skills: ['./'] }]),
            'p/skills/a/SKILL.md': skill('a'), 'p/skills/b/SKILL.md': skill('b'), 'secret/SKILL.md': skill('secret'), 'q/skills/c/SKILL.md': skill('c'),
        };
        const at = async (choice: string) => {
            const s = await source(files, { choice });
            return [s.manifest.skillPaths.length, s.files.entries.map((e) => e.path).filter((p) => p.startsWith(`${choice}/`))];
        };
        expect(await at('q')).toEqual([1, ['q/skills/c/SKILL.md']]);
        expect((await at('p'))[1]).toEqual(['p/skills/a/SKILL.md', 'p/skills/b/SKILL.md']);
        const only = { ...files, '.claude-plugin/marketplace.json': market([{ name: 'p', source: './p', skills: ['../secret', 'skills/a/'] }, { name: 'q', source: './q' }]) };
        expect((await source(only, { choice: 'p' })).files.entries.map((e) => e.path).filter((p) => p.endsWith('SKILL.md'))).toEqual(['p/skills/a/SKILL.md']);
    });
    it('답변 목록에 다듬어 적힌 이름으로도 고른다', async () => {
        const files = {
            '.claude-plugin/marketplace.json': market([{ name: 'a(beta)', source: './a' }, { name: 'b', source: './b' }]),
            'a/skills/x/SKILL.md': skill('x'), 'b/skills/y/SKILL.md': skill('y'),
        };
        expect((await source(files, { choice: 'a beta' })).files.root).toBe('a/');
        const dirs = { 'x/p[1]/.claude-plugin/plugin.json': plugin('one'), 'x/p[1]/skills/a/SKILL.md': skill('a'), 'x/q/.claude-plugin/plugin.json': plugin('q'), 'x/q/skills/b/SKILL.md': skill('b') };
        expect((await source(dirs, { choice: 'x/p 1' })).manifest.name).toBe('one');
    });
    it('이름 설치는 항목에 적힌 커밋을 쓴다', async () => {
        const sha = 'b'.repeat(40);
        const files = { '.claude-plugin/marketplace.json': market([{ name: 'a', source: { source: 'url', url: 'https://github.com/o/r', ref: 'v1', sha } }]), 'skills/x/SKILL.md': skill('x') };
        expect((await source({ files, refs: { v1: 'c'.repeat(40) } }, { pinEntrySha: true })).commit).toBe(sha);
        expect((await source({ files, refs: { v1: 'c'.repeat(40) } })).commit).toBe('c'.repeat(40));
    });
});

describe('매니페스트가 없는 저장소', () => {
    it('server.json 과 표준 자리 스킬을 한 묶음으로', async () => {
        const s = await source({ 'server.json': serverJson({ packages: [npmPackage] }), 'skills/a/SKILL.md': skill('a') });
        expect(s).toMatchObject({ path: 'server.json', manifest: { name: 'srv', mcpServers: [{ command: 'npx', args: ['-y', 'srv-mcp@1.0.0'] }] } });
        expect([s.isDeclared('skills/a/SKILL.md'), s.isDeclared('server.json'), s.isDeclared('.mcp.json')]).toEqual([true, true, false]);
    });
    it('server.json 의 원격이 여럿이면 고르고, 고른 것이 경로에 남아 다음에도 같은 것을 찾는다', async () => {
        const files = { 'server.json': serverJson({ remotes: ['a', 'b'].map((h) => ({ type: 'streamable-http', url: `https://${h}.x.dev/mcp` })) }) };
        expect(await choices(files)).toEqual(['a', 'b']);
        const s = await source(files, { choice: 'b' });
        expect(s.path).toBe('server.json#b');
        expect((await source(files, { path: s.path })).manifest.mcpServers).toMatchObject([{ url: 'https://b.x.dev/mcp' }]);
    });
    it('하위 server.json — 하나면 그것, 여럿이면 폴더로 고른다(시험·예시 제외)', async () => {
        const files = { 'services/a/server.json': serverJson({ name: 'io.github.o/a', packages: [npmPackage] }), 'tests/server.json': serverJson({ packages: [npmPackage] }) };
        expect((await source(files)).path).toBe('services/a/server.json');
        const two = { ...files, 'services/b/server.json': serverJson({ name: 'io.github.o/b', packages: [{ ...npmPackage, identifier: 'b-mcp' }] }) };
        expect(await choices(two)).toEqual(['services/a', 'services/b']);
        expect((await source(two, { choice: 'services/b' })).manifest.mcpServers).toMatchObject([{ args: ['-y', 'b-mcp@1.0.0'] }]);
    });
    it.each([
        ['skills/<이름>', { 'skills/a/SKILL.md': skill('a') }, 'skills/a/SKILL.md', true],
        ['분류 폴더', { 'skills/eng/tdd/SKILL.md': skill('tdd') }, 'skills/eng/tdd/SKILL.md', true],
        ['루트 SKILL.md', { 'SKILL.md': skill('root') }, 'SKILL.md', true],
        ['다른 이름의 폴더', { 'my-skill/SKILL.md': skill('my') }, 'my-skill/SKILL.md', true],
        ['숨김 폴더(개발용일 수 있다)', { '.claude/skills/dev/SKILL.md': skill('dev') }, '.claude/skills/dev/SKILL.md', false],
    ])('스킬 — %s', async (_n, files, path, declared) => {
        const s = await source(files as unknown as Record<string, string>);
        expect(s.isDeclared(path)).toBe(declared);
        expect(s.path).toBe('.claude-plugin/detected-skills.json');
    });
    it('숨김 폴더에 같은 스킬을 여러 벌 둔 저장소는 한 벌만', async () => {
        const s = await source({ '.cursor/skills/a/SKILL.md': skill('a'), '.claude/skills/a/SKILL.md': skill('a'), '.agents/skills/a/SKILL.md': skill('a') });
        expect(s.manifest.skillPaths).toEqual(['.agents/skills']);
    });
    it('선언되지 않은 commands·agents·.mcp.json 은 보여 주되 고르지 않는다', async () => {
        const s = await source({ 'commands/x.md': '# x', 'agents/a.md': '---\nname: a\n---\n본문', '.mcp.json': '{"mcpServers":{}}' });
        expect(['commands/x.md', 'agents/a.md', '.mcp.json'].map((p) => s.isDeclared(p))).toEqual([false, false, false]);
    });
});

describe('저장소가 적어 둔 실행 방법', () => {
    const ours = { version: '2.0.0', repositories: ['git+https://github.com/O/R.git'], description: '설명' };
    it('레지스트리가 이 저장소를 가리키는 패키지만 기본으로 고른다', async () => {
        const s = await source({ 'README.md': readme({
            mine: { command: 'npx', args: ['-y', 'mine-mcp'], env: { API_KEY: 'YOUR_API_KEY', LOG_LEVEL: 'info', BASE_URL: '<your-url>' } },
            friend: { command: 'npx', args: ['-y', 'friend-mcp'] },
            hosted: { url: 'https://mcp.mine.dev/mcp' },
            ghost: { command: 'npx', args: ['-y', 'ghost-mcp'] },
        }) }, {}, { packages: packagesOf({ 'npm:mine-mcp': ours, 'npm:friend-mcp': { repositories: ['https://github.com/else/where'] } }) });
        expect(s.path).toBe('README.md');
        expect(s.servers.map((d) => [d.server.name, d.declared])).toEqual([['mine', true], ['friend', false], ['hosted', false]]);
        expect(s.servers[0].server.env).toEqual({ API_KEY: '${user_config.API_KEY}', LOG_LEVEL: 'info', BASE_URL: '${user_config.BASE_URL}' });
        expect(s.manifest.userConfig).toEqual({ API_KEY: { title: 'API_KEY', sensitive: true, required: true }, BASE_URL: { title: 'BASE_URL', sensitive: false, required: false } });
        expect(s.manifest).toMatchObject({ name: 'r', version: '2.0.0', description: '설명' });
        expect(s.warnings.join()).toContain('npm:ghost-mcp');
        expect(s.servers.map((d) => d.notes.map((n) => n.code))).toEqual([[], ['MCP_PACKAGE_REPO_MISMATCH'], ['MCP_REMOTE_DOCUMENTED']]);
    });
    it('이 저장소의 서버가 여럿이면 대표 하나만 — 이름이 저장소와 같은 것', async () => {
        const packages = packagesOf({ 'npm:extra-mcp': ours, 'npm:r': ours });
        const both = { extra: { command: 'npx', args: ['-y', 'extra-mcp'] }, main: { command: 'npx', args: ['-y', 'r'] } };
        const s = await source({ 'README.md': readme(both) }, {}, { packages });
        expect(s.servers.map((d) => [d.server.name, d.declared])).toEqual([['extra', false], ['main', true]]);
        expect(s.servers[0].notes.map((n) => n.code)).toEqual(['MCP_SECONDARY_SERVER']);
    });
    it('같은 입력을 여러 서버가 쓰면 대표 서버의 표시를 따른다', async () => {
        const packages = packagesOf({ 'npm:extra-mcp': ours, 'npm:r': ours });
        const main = { command: 'npx', args: ['-y', 'r'], env: { API_KEY: 'YOUR_KEY' } };
        const extra = { command: 'npx', args: ['-y', 'extra-mcp'], env: { API_KEY: 'YOUR_KEY', OTHER_TOKEN: 'x' } };
        for (const servers of [{ main, extra }, { extra, main }]) {
            const s = await source({ 'README.md': readme(servers) }, {}, { packages });
            expect(s.manifest.userConfig).toMatchObject({ API_KEY: { required: true }, OTHER_TOKEN: { required: false } });
        }
    });
    it('package.json·pyproject 로도 찾고, 읽은 문서로 다음에도 같은 것을 찾는다', async () => {
        const npm = { 'package.json': JSON.stringify({ name: 'mine-mcp', bin: { 'mine-mcp': 'x.js' }, dependencies: { '@modelcontextprotocol/sdk': '1' } }) };
        const deps = { packages: packagesOf({ 'npm:mine-mcp': ours, 'pypi:py-mcp': { version: '1.1.0', repositories: ['https://github.com/o/r/issues'] } }) };
        const s = await source(npm, {}, deps);
        expect(s.servers).toMatchObject([{ server: { command: 'npx', args: ['-y', 'mine-mcp'] }, declared: true, path: 'package.json' }]);
        expect((await source(npm, { path: s.path }, deps)).servers).toHaveLength(1);
        const py = await source({ 'pyproject.toml': '[project]\nname = "py-mcp"\ndependencies = ["mcp>=1"]\n[project.scripts]\nserve = "x:main"\n' }, {}, deps);
        expect(py.servers).toMatchObject([{ server: { command: 'uvx', args: ['--from', 'py-mcp', 'serve'] }, declared: true }]);
    });
    it('스킬과 함께 있으면 한 묶음으로', async () => {
        const s = await source({ 'skills/a/SKILL.md': skill('a'), 'README.md': readme({ mine: { command: 'npx', args: ['-y', 'mine-mcp'] } }) }, {}, { packages: packagesOf({ 'npm:mine-mcp': ours }) });
        expect([s.path, s.servers.length]).toEqual(['.claude-plugin/detected-skills.json', 1]);
    });
    it('매니페스트가 있으면 설명은 읽지 않는다', async () => {
        const packages = packagesOf({});
        const s = await source({ '.claude-plugin/plugin.json': plugin('p'), 'skills/a/SKILL.md': skill('a'), 'README.md': readme({ m: { command: 'npx', args: ['mine-mcp'] } }) }, {}, { packages });
        expect([s.servers, packages.asked]).toEqual([[], []]);
    });
    it('저장소 여럿을 모아 적은 목록은 정해 둔 수만 확인한다', async () => {
        const many = Object.fromEntries(Array.from({ length: 30 }, (_v, i) => [`s${i}`, { command: 'npx', args: ['-y', `pkg-${i}`] }]));
        const packages = packagesOf({});
        await expect(source({ 'README.md': readme(many) }, {}, { packages })).rejects.toMatchObject({ installCode: 'NO_EXTENSION_FOUND' });
        expect(packages.asked).toHaveLength(12);
    });
    it('패키지를 확인하지 못하면 사유를 붙이고 고르지 않는다', async () => {
        const s = await source({ 'README.md': readme({ m: { command: 'npx', args: ['-y', 'mine-mcp'] } }) }, {}, { packages: packagesOf({ 'npm:mine-mcp': 'unavailable' }) });
        expect(s.servers).toMatchObject([{ declared: false, notes: [{ code: 'MCP_PACKAGE_REPO_UNKNOWN' }] }]);
    });
});

describe('저장소 안 위치', () => {
    const files = {
        'skills/a/SKILL.md': skill('a'), 'skills/b/SKILL.md': skill('b'), 'packs/p/.claude-plugin/plugin.json': plugin('p'), 'packs/p/skills/c/SKILL.md': skill('c'),
        'docs/README.md': '# 문서', 'one/SKILL.md': skill('one'), 'many/x/SKILL.md': skill('x'), 'many/y/SKILL.md': skill('y'),
    };
    const at = (tail: string[], refs?: Record<string, string>) => source({ files, refs }, { tail });
    it('기본 브랜치면 고정하지 않고, 다른 브랜치는 이름에 / 가 있어도 찾는다', async () => {
        expect(await at(['main', 'packs', 'p'])).toMatchObject({ trackingRef: null, path: 'packs/p/.claude-plugin/plugin.json', request: { ref: null, catalogSubpath: 'packs/p' } });
        expect(await at(['feature', 'x', 'packs', 'p'], { 'feature/x': 'd'.repeat(40) })).toMatchObject({ trackingRef: 'feature/x', commit: 'd'.repeat(40), request: { ref: 'feature/x', catalogSubpath: 'packs/p' } });
        expect(await at(['e'.repeat(40), 'packs', 'p'])).toMatchObject({ commit: 'e'.repeat(40) });
        await expect(at(['nope', 'x'])).rejects.toMatchObject({ installCode: 'GIT_REF_NOT_FOUND' });
        await expect(at(['main', 'nope'])).rejects.toMatchObject({ installCode: 'PATH_NOT_FOUND' });
    });
    it('SKILL.md 를 가리키면 그 스킬 하나', async () => {
        const s = await at(['main', 'skills', 'a', 'SKILL.md']);
        expect(s).toMatchObject({ path: 'skills/a/SKILL.md', files: { root: 'skills/a/' }, manifest: { name: 'a', skillPaths: ['.'] }, request: { path: 'skills/a/SKILL.md' } });
        expect([s.isDeclared('skills/a/SKILL.md'), s.isDeclared('skills/b/SKILL.md')]).toEqual([true, false]);
    });
    it('스킬 폴더·스킬 모음 폴더를 가리키면 그 안의 것', async () => {
        expect(await at(['main', 'one'])).toMatchObject({ files: { root: 'one/' }, manifest: { name: 'one' } });
        const many = await at(['main', 'many']);
        expect([many.files.root, many.isDeclared('many/x/SKILL.md')]).toEqual(['many/', true]);
    });
    it('문서를 가리키면 저장소 전체', async () => {
        expect((await at(['main', 'docs', 'README.md'])).files.root).toBe('');
    });
    it('정책은 실제 브랜치·폴더로 다시 검사한다', async () => {
        await at(['feature', 'packs', 'p'], { feature: 'd'.repeat(40) });
        expect(asserted.map((a) => [a.ref ?? null, a.path ?? null])).toEqual([[null, 'packs/p'], ['feature', 'packs/p']]);
        mockBlocked = (r) => r.path === 'packs/p';
        await expect(at(['main', 'packs', 'p'])).rejects.toThrow('막힘');
    });
    it('폴더만 허용한 정책 — 그 폴더의 파일을 가리키면 되고, 저장소 전체를 뜻하는 문서는 안 된다', async () => {
        mockBlocked = (r) => !(r.ref ?? null) && !/^(?:skills|docs)(?:\/|$)/.test(r.path ?? '');
        const s = await at(['main', 'skills', 'a', 'SKILL.md']);
        // 설치 기록에 남는 위치 — 적용 직전에도 업데이트 때도 같은 폴더로 검사한다
        expect(s.request).toMatchObject({ path: 'skills/a/SKILL.md', catalogSubpath: 'skills/a' });
        expect((await source(files, { ...s.request })).path).toBe('skills/a/SKILL.md');
        await expect(at(['main', 'docs', 'README.md'])).rejects.toThrow('막힘');
    });
});

describe('설치 기록으로 되찾기', () => {
    it('검사한 폴더 밖의 경로는 거절한다', async () => {
        const files = { 'allowed/skills/a/SKILL.md': skill('a'), 'other/.claude-plugin/plugin.json': plugin('other'), 'other/skills/b/SKILL.md': skill('b'), 'allowed-not/plugin.json': plugin('n') };
        for (const path of ['other/.claude-plugin/plugin.json', 'allowed-not/plugin.json', '.claude-plugin/detected-skills.json']) {
            await expect(source(files, { path, catalogSubpath: 'allowed' })).rejects.toMatchObject({ installCode: 'PATH_NOT_FOUND' });
        }
        expect((await source(files, { path: 'allowed/skills/a/SKILL.md', catalogSubpath: 'allowed' })).manifest.name).toBe('a');
    });
    it('만들어 낸 매니페스트·숨은 판정 경로', async () => {
        const files = { 'plugins/b/skills/y/SKILL.md': skill('y') };
        expect((await source(files, { path: 'plugins/b/.claude-plugin/marketplace-entry.json', choice: 'b' })).manifest.name).toBe('b');
        expect((await source({ 'skills/a/SKILL.md': skill('a') }, { path: '.claude-plugin/detected-skills.json' })).isDeclared('skills/a/SKILL.md')).toBe(true);
    });
    it('매니페스트가 사라졌으면 그 폴더를 다시 판정한다', async () => {
        expect((await source({ 'skills/a/SKILL.md': skill('a') }, { path: '.claude-plugin/plugin.json' })).path).toBe('.claude-plugin/detected-skills.json');
    });
    it('고정한 브랜치가 없어졌으면 그 이름을 알린다', async () => {
        await expect(source({ 'skills/a/SKILL.md': skill('a') }, { ref: 'old' })).rejects.toMatchObject({ installCode: 'REPO_NOT_FOUND', message: expect.stringContaining('(old)') });
    });
});

it('로컬 폴더는 관리자만', async () => {
    await expect(resolveInstallSource(sourceDeps(), request({ url: 'local://pack' }))).rejects.toMatchObject({ installCode: 'LOCAL_SOURCE_ADMIN_ONLY', statusCode: 403 });
});
