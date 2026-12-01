/** server.json → 매니페스트. 옮길 수 없는 선언은 사유와 함께 거절한다 */
import type { PackageLookup } from '../package-registry';
import { planServerJson } from '../server-json';

const missing: PackageLookup = async () => ({ status: 'missing' });
const found = (version: string, repository: string): PackageLookup => async () => ({
    status: 'found', info: { version, repositories: [repository], mcp: true, bins: null, description: null, deprecated: null },
});

describe('server.json 변환', () => {
    const plan = (over: Record<string, unknown>, choice?: string, packages: PackageLookup = missing) => planServerJson(
        JSON.stringify({ $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json', name: 'io.github.o/srv', version: '1.0.0', ...over }),
        { packages, repo: 'o/repo', choice },
    );
    const npm = (over: Record<string, unknown> = {}) => ({ registryType: 'npm', identifier: '@o/srv', version: '2.0.0', transport: { type: 'stdio' }, ...over });
    const servers = async (over: Record<string, unknown>) => {
        const p = await plan(over);
        return p.kind === 'manifest' ? p.manifest.mcpServers : p;
    };

    it('고정 값 인자와 변수 기본값은 옮기고 선택 인자는 비운다', async () => {
        expect(await servers({ packages: [npm({ packageArguments: [
            { type: 'positional', value: 'start' },
            { type: 'named', name: '--region', value: '{r}', variables: { r: { default: 'us-east-1' } } },
            { type: 'named', name: '--optional', default: 'x' },
        ] })] })).toEqual({ srv: { command: 'npx', args: ['-y', '@o/srv@2.0.0', 'start', '--region', 'us-east-1'] } });
    });
    it('env 는 입력 칸이 된다 — 선택 env 는 비워 두어도 되는 칸이고 기본값은 옮기지 않는다', async () => {
        const p = await plan({ packages: [npm({ environmentVariables: [{ name: 'KEY', isRequired: true, isSecret: true, description: '발급' }, { name: 'OPT', default: 'secret-default' }] })] });
        expect(p).toMatchObject({ kind: 'manifest', manifest: {
            mcpServers: { srv: { env: { KEY: '${user_config.KEY}', OPT: '${user_config.OPT}' } } },
            userConfig: { KEY: { title: 'KEY', description: '발급', sensitive: true, required: true }, OPT: { title: 'OPT', sensitive: false, required: false } },
        } });
        expect(JSON.stringify(p)).not.toContain('secret-default');
    });
    it('원격이 인증 헤더를 선언하면 패키지를 먼저 쓰고, 없으면 안내와 함께 원격', async () => {
        const remotes = [{ type: 'streamable-http', url: 'https://x.dev/mcp', headers: [{ name: 'Authorization' }] }];
        expect(await servers({ remotes, packages: [npm()] })).toHaveProperty('srv.command', 'npx');
        const p = await plan({ remotes });
        expect(p).toMatchObject({ kind: 'manifest', manifest: { mcpServers: { srv: { url: 'https://x.dev/mcp' } } } });
        expect(p.kind === 'manifest' && p.warnings.join()).toContain('MCP_REMOTE_AUTH');
    });
    it('버전이 없으면 조회한 값으로 고정하고 저장소가 다르면 경고한다', async () => {
        const p = await plan({ packages: [npm({ version: undefined })] }, undefined, found('9.9.9', 'git+https://github.com/other/pkg.git'));
        expect(p).toMatchObject({ kind: 'manifest', manifest: { mcpServers: { srv: { args: ['-y', '@o/srv@9.9.9'] } } } });
        expect(p.kind === 'manifest' && p.warnings.join()).toMatch(/MCP_VERSION_PINNED.*MCP_PACKAGE_REPO_MISMATCH/);
    });
    it('조회한 저장소가 같으면 경고하지 않는다', async () => {
        const p = await plan({ packages: [npm({ version: undefined })] }, undefined, found('9.9.9', 'git+https://github.com/O/Repo.git'));
        expect(p.kind === 'manifest' && p.warnings.join()).not.toContain('MISMATCH');
    });
    it('이름이 일반 명사뿐이면 저장소 이름을 쓴다', async () => {
        expect(await servers({ name: 'com.x/mcp', packages: [npm()] })).toHaveProperty('repo');
    });
    it('원격이 여럿이면 고르게 하고, 고른 것만 설치한다', async () => {
        const remotes = ['a', 'b'].map((h) => ({ type: 'streamable-http', url: `https://${h}.x.dev/mcp` }));
        expect(await plan({ remotes })).toMatchObject({ kind: 'choices', choices: [{ name: 'a' }, { name: 'b' }] });
        expect(await plan({ remotes }, 'b')).toMatchObject({ kind: 'manifest', choice: 'b', manifest: { mcpServers: { 'srv-b': { url: 'https://b.x.dev/mcp' } } } });
    });
    it.each([
        ['버전 자리표시자', { packages: [npm({ version: '${VERSION}' })] }],
        ['latest', { packages: [npm({ version: 'latest' })] }],
        ['셸 문자 이름', { packages: [npm({ identifier: 'a;rm -rf /' })] }],
        ['-- 로 시작하는 이름', { packages: [npm({ identifier: '--registry=http://evil' })] }],
        ['셸 문자 버전', { packages: [npm({ version: '1.0.0 && x' })] }],
        ['셸 문자 인자', { packages: [npm({ packageArguments: [{ type: 'positional', value: 'a;b' }] })] }],
        ['채울 수 없는 변수', { packages: [npm({ packageArguments: [{ type: 'positional', value: '{dir}' }] })] }],
        ['필수 인자', { packages: [npm({ packageArguments: [{ type: 'positional', valueHint: 'dir', isRequired: true }] })] }],
        ['OCI', { packages: [npm({ registryType: 'oci', identifier: 'ghcr.io/o/x:1' })] }],
        ['옛 형식', { packages: [{ registry_name: 'npm', name: 'x' }] }],
        ['http 원격', { remotes: [{ type: 'streamable-http', url: 'http://x.dev/mcp' }] }],
        ['템플릿 원격', { remotes: [{ type: 'streamable-http', url: 'https://{tenant}.x.dev/mcp' }] }],
        ['SSE 원격', { remotes: [{ type: 'sse', url: 'https://x.dev/sse' }] }],
        ['필수 헤더 원격', { remotes: [{ type: 'streamable-http', url: 'https://x.dev/mcp', headers: [{ name: 'K', isRequired: true }] }] }],
        ['선언 없음', {}],
    ])('%s 는 사유와 함께 설치하지 않는다', async (_n, over) => {
        const p = await plan(over);
        expect(p.kind).toBe('unsupported');
        expect(p.kind === 'unsupported' && p.reason.length).toBeGreaterThan(0);
    });
    it('실행기 인자(설치 원본을 바꿀 수 있음)는 옮기지 않는다', async () => {
        const p = await plan({ packages: [npm({ runtimeArguments: [{ type: 'named', name: '--registry', value: 'http://evil' }] })] });
        expect(JSON.stringify(p.kind === 'manifest' && p.manifest)).not.toContain('evil');
        expect(p.kind === 'manifest' && p.warnings.join()).toContain('--registry');
    });
});
