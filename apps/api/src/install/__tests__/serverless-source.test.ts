/** 파일이 없는 설치 원본 — 패키지·원격 주소·공식 레지스트리·붙여 넣은 설정 */
import { parseInstallAddress } from '../address';
import { resolveInstallSource } from '../resolve';
import { isChoices, type InstallSource, type SourceRequest } from '../source';
import { packagesOf, sourceDeps } from './stubs';

jest.mock('../../services/extensions/source-policy', () => ({ assertExtensionSourceAllowed: async () => undefined }));

const request = (url: string, over: Partial<SourceRequest> = {}): SourceRequest => ({ userId: 'u1', isAdmin: false, url, address: url, ...over });
async function source(url: string, deps: Parameters<typeof sourceDeps>[0] = {}, over: Partial<SourceRequest> = {}): Promise<InstallSource> {
    const r = await resolveInstallSource(sourceDeps(deps), request(url, over));
    if (isChoices(r)) throw new Error('고를 목록');
    return r;
}

describe('패키지', () => {
    const readme = '```json\n{"mcpServers":{"n":{"command":"npx","args":["-y","@acme/notes-mcp"],"env":{"NOTES_TOKEN":"ntn_****","MODE":"read"}}}}\n```';
    it('버전을 고정하고, 설명에 적힌 접속 키를 입력 칸으로 만든다', async () => {
        const s = await source('npm:@acme/notes-mcp', {
            packages: packagesOf({ 'npm:@acme/notes-mcp': { version: '1.4.0', bins: ['notes-mcp'], description: '노트' } }), packageReadme: async () => readme,
        });
        expect(s).toMatchObject({ kind: 'package', commit: '1.4.0', owner: 'npm', repo: '@acme/notes-mcp', trackingRef: null, files: { entries: [] } });
        expect(s.manifest).toMatchObject({
            name: 'notes-mcp', version: '1.4.0', description: '노트',
            mcpServers: [{ name: 'notes-mcp', command: 'npx', args: ['-y', '@acme/notes-mcp@1.4.0'], env: { NOTES_TOKEN: '${user_config.NOTES_TOKEN}', MODE: 'read' } }],
            userConfig: { NOTES_TOKEN: { sensitive: true, required: true } },
        });
    });
    it('실행 파일이 여럿이면 패키지 이름과 같은 것, 없으면 첫 번째', async () => {
        const args = async (bins: string[]) => (await source('npm:a-mcp', { packages: packagesOf({ 'npm:a-mcp': { version: '1.0.0', bins } }) })).manifest.mcpServers[0].args;
        expect(await args(['cli', 'a-mcp'])).toEqual(['-y', 'a-mcp@1.0.0']);
        expect(await args(['serve', 'cli'])).toEqual(['-y', '-p', 'a-mcp@1.0.0', 'serve']);
        expect(await args(['only'])).toEqual(['-y', 'a-mcp@1.0.0']);
    });
    it('PyPI — 설명에 적힌 실행 이름을 쓴다', async () => {
        const doc = '```json\n{"mcpServers":{"p":{"command":"uvx","args":["--from","py_mcp","serve"]}}}\n```';
        const packages = packagesOf({ 'pypi:py-mcp': { version: '0.2.0' } });
        expect((await source('pypi:py-mcp', { packages, packageReadme: async () => doc })).manifest.mcpServers[0]).toMatchObject({ command: 'uvx', args: ['--from', 'py-mcp==0.2.0', 'serve'] });
        expect((await source('pypi:py-mcp', { packages })).manifest.mcpServers[0].args).toEqual(['py-mcp==0.2.0']);
    });
    it.each([
        ['없는 패키지', undefined, 'PACKAGE_NOT_FOUND', 404],
        ['확인하지 못함', 'unavailable' as const, 'PACKAGE_LOOKUP_FAILED', 424],
        ['MCP 서버가 아님', { mcp: false, bins: ['x'] }, 'PACKAGE_NOT_MCP', 400],
        ['실행 파일 없음', { bins: [] }, 'PACKAGE_NOT_RUNNABLE', 400],
    ])('%s', async (_n, known, code, status) => {
        await expect(source('npm:x', { packages: packagesOf(known === undefined ? {} : { 'npm:x': known }) })).rejects.toMatchObject({ installCode: code, statusCode: status });
    });
});

describe('원격 주소', () => {
    it('MCP 서버로 확인된 주소만', async () => {
        for (const state of ['mcp', 'sign_in'] as const) {
            const s = await source('https://mcp.acme.dev/mcp', { probeRemote: async () => ({ state }) });
            expect(s).toMatchObject({ kind: 'remote', owner: 'mcp.acme.dev', manifest: { name: 'acme', mcpServers: [{ name: 'acme', transportType: 'streamable-http', url: 'https://mcp.acme.dev/mcp' }] } });
        }
        await expect(source('https://acme.dev/pricing', { probeRemote: async () => ({ state: 'other' }) })).rejects.toMatchObject({ installCode: 'REMOTE_NOT_MCP' });
        await expect(source('https://acme.dev/mcp', { probeRemote: async () => ({ state: 'unreachable' }) })).rejects.toMatchObject({ installCode: 'REMOTE_UNREACHABLE', statusCode: 424 });
    });
    it('경로에 github.com 이 든 다른 주소는 저장소가 아니다', async () => {
        expect((await source('https://evil.invalid/github.com/o/r', { probeRemote: async () => ({ state: 'mcp' }) })).kind).toBe('remote');
    });

    describe('이름과 판 — 서버가 밝힌 것을 먼저, 쓸 수 없으면 주소에서', () => {
        const url = 'https://www.example.go.kr/lawmcp';
        const named = async (serverInfo: { name?: string; version?: string } | undefined, at = url) => {
            const s = await source(at, { probeRemote: async () => ({ state: 'mcp', ...(serverInfo ? { serverInfo } : {}) }) });
            return { name: s.manifest.name, server: s.manifest.mcpServers[0].name, version: s.manifest.version, commit: s.commit };
        };
        it('서버가 밝힌 이름(serverInfo.name)과 판', async () => {
            expect(await named({ name: 'law-mcp', version: '1.1.0+build.7' })).toMatchObject({ name: 'law-mcp', server: 'law-mcp', version: '1.1.0+build.7' });
            expect(await named({ name: 'Law MCP' })).toMatchObject({ name: 'law-mcp', server: 'law-mcp', version: '0.0.0' });
        });
        it('이름이 없거나 비거나 너무 일반적이면 호스트 — 국가 도메인 2단계 접미사(.go.kr)는 함께 뗀다', async () => {
            for (const info of [undefined, { name: 'mcp-server' }, { name: 'FastMCP' }, { name: '법령 서버' }, { name: '   ' }, { version: '2.0.0' }]) {
                expect(await named(info)).toMatchObject({ name: 'example', server: 'example' });
            }
            expect((await named(undefined, 'https://api.example.co.kr/mcp')).name).toBe('example');
            expect((await named(undefined, 'https://law.example.go.kr/mcp')).name).toBe('example');
        });
        it('판은 매니페스트가 받는 것만 — 길면 빌드 꼬리를 떼 보고, 아니면 판 없음', async () => {
            expect((await named({ name: 'law-mcp', version: `1.2.3+${'a'.repeat(60)}` })).version).toBe('1.2.3');
            for (const version of ['1 2', `${'9'.repeat(41)}`, '-1']) expect((await named({ name: 'law-mcp', version })).version).toBe('0.0.0');
        });
        it('고정 커밋은 주소의 해시 — 서버가 밝힌 이름·판이 바뀌어도 그대로다', async () => {
            const a = await named({ name: 'law-mcp', version: '1.0.0' });
            const b = await named({ name: 'law-mcp-v2', version: '2.0.0' });
            expect(a.commit).toBe(b.commit);
        });
    });
});

describe('공식 레지스트리', () => {
    const server = (over: Record<string, unknown> = {}) => ({
        $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json', name: 'com.acme/notes', version: '2.0.0',
        repository: { url: 'https://github.com/acme/notes', source: 'github' },
        packages: [{ registryType: 'npm', identifier: 'notes-mcp', version: '2.0.0', transport: { type: 'stdio' } }], ...over,
    });
    it('선언을 매니페스트로', async () => {
        const s = await source('registry:com.acme/notes', { registryServer: async () => server() });
        expect(s).toMatchObject({ kind: 'registry', commit: '2.0.0', owner: 'acme', repo: 'notes', path: 'server.json', manifest: { mcpServers: [{ args: ['-y', 'notes-mcp@2.0.0'] }] } });
    });
    it('이름만으로 구분되지 않으면 이름공간을 쓴다', async () => {
        const remotes = [{ type: 'streamable-http', url: 'https://mcp.acme.dev/mcp' }];
        const s = await source('registry:com.acme/mcp', { registryServer: async () => server({ name: 'com.acme/mcp', repository: undefined, packages: undefined, remotes }) });
        expect(s.manifest).toMatchObject({ name: 'acme', mcpServers: [{ name: 'acme' }] });
    });
    it('없는 이름·설치할 수 없는 선언·여러 원격', async () => {
        await expect(source('registry:com.acme/none')).rejects.toMatchObject({ installCode: 'REGISTRY_SERVER_NOT_FOUND', statusCode: 404 });
        await expect(source('registry:com.acme/notes', { registryServer: async () => server({ packages: [] }) })).rejects.toMatchObject({ installCode: 'NO_EXTENSION_FOUND' });
        const remotes = ['a', 'b'].map((h) => ({ type: 'streamable-http', url: `https://${h}.acme.dev/mcp` }));
        const r = await resolveInstallSource(sourceDeps({ registryServer: async () => server({ packages: undefined, remotes }) }), request('registry:com.acme/notes'));
        expect(isChoices(r) && r.choices.map((c) => c.name)).toEqual(['a', 'b']);
    });
});

describe('붙여 넣은 설정', () => {
    const pasted = JSON.stringify({ mcpServers: { notes: { command: 'npx', args: ['-y', 'notes-mcp@1.0.0'], env: { TOKEN: 'sk-real-secret', EMPTY: '' } }, web: { url: 'https://mcp.acme.dev/mcp' } } });
    const config = () => { const a = parseInstallAddress(pasted); if (a.kind !== 'config') throw new Error(a.kind); return a.config; };
    it('값은 서버 정의에만 있고 저장되는 원문·커밋·주소에는 없다', async () => {
        const s = await source('config:notes-web', {}, { config: config() });
        expect(s.manifest.mcpServers[0].env).toEqual({ TOKEN: 'sk-real-secret', EMPTY: '${user_config.EMPTY}' });
        expect(s.manifest.userConfig).toEqual({ EMPTY: { title: 'EMPTY', sensitive: true, required: true } });
        const { manifest, ...rest } = s;
        expect(JSON.stringify([manifest.raw, rest])).not.toContain('sk-real-secret');
        expect(manifest.raw).toMatchObject({ mcpServers: { notes: { env: { TOKEN: '${TOKEN}', EMPTY: '${EMPTY}' } } } });
    });
    it('예시로 적힌 값은 입력 칸이 된다 — 여러 서버가 같은 이름을 쓰면 하나라도 꼭 필요한 쪽을 따른다', async () => {
        const c = config();
        c.servers = { a: { command: 'npx', args: ['-y', 'a'], env: { API_KEY: '<API_KEY>' } }, b: { command: 'npx', args: ['-y', 'b'], env: { API_KEY: 'YOUR_API_KEY', B_TOKEN: 'xxxx', LOG: 'info' } } };
        const s = await source('config:a-b', {}, { config: c });
        expect(s.manifest.mcpServers.map((m) => m.env)).toEqual([
            { API_KEY: '${user_config.API_KEY}' }, { API_KEY: '${user_config.API_KEY}', B_TOKEN: '${user_config.B_TOKEN}', LOG: 'info' },
        ]);
        expect(s.manifest.userConfig).toMatchObject({ API_KEY: { required: true }, B_TOKEN: { required: false } });
    });
    it('값만 다르면 같은 원본이다', async () => {
        const other = config();
        other.servers.notes.env = { TOKEN: 'another', EMPTY: '' };
        expect((await source('config:n', {}, { config: other })).commit).toBe((await source('config:n', {}, { config: config() })).commit);
    });
    it('다시 읽을 수 없다', async () => {
        await expect(source('config:notes-web')).rejects.toMatchObject({ installCode: 'SOURCE_NOT_STORED' });
    });
});
