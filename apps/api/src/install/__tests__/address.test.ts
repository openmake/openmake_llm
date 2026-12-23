/**
 * 설치 주소 해석 — 사용자가 넣을 수 있는 모양마다 원본 하나로 정해지고, 정할 수 없으면 무엇을 넣어야 하는지 알려 준다.
 */
import { addressPlace, describeAddress, parseInstallAddress, type InstallAddress } from '../address';

const git = (owner: string, repo: string, extra: Partial<{ ref: string | null; path: string | null; tail: string[] | null }> = {}): InstallAddress => ({
    kind: 'git', owner, repo, url: `https://github.com/${owner}/${repo}`, ref: null, path: null, tail: null, ...extra,
});

const codeOf = (input: string): string => {
    const a = parseInstallAddress(input);
    return a.kind === 'unsupported' ? a.code : `(${a.kind})`;
};

describe('GitHub 주소', () => {
    it.each([
        ['https://github.com/upstash/context7', git('upstash', 'context7')],
        ['https://github.com/upstash/context7/', git('upstash', 'context7')],
        ['https://github.com/vercel/next.js', git('vercel', 'next.js')],
        ['http://www.github.com/upstash/context7.git', git('upstash', 'context7')],
        ['github.com/upstash/context7', git('upstash', 'context7')],
        ['https://github.com/upstash/context7?tab=readme-ov-file#installation', git('upstash', 'context7')],
        ['https://github.com/upstash/context7/issues/12', git('upstash', 'context7')],
        ['upstash/context7', git('upstash', 'context7')],
        ['upstash/context7#v1.2.3', git('upstash', 'context7', { ref: 'v1.2.3' })],
        ['upstash/context7@v1.2.3', git('upstash', 'context7', { ref: 'v1.2.3' })],
        ['github:upstash/context7#main', git('upstash', 'context7', { ref: 'main' })],
        ['gh:anthropics/skills/skills/pdf#main', git('anthropics', 'skills', { ref: 'main', path: 'skills/pdf' })],
        ['git@github.com:upstash/context7.git', git('upstash', 'context7')],
        ['ssh://git@github.com/upstash/context7.git', git('upstash', 'context7')],
        ['git+https://github.com/upstash/context7.git#v2', git('upstash', 'context7', { ref: 'v2' })],
        ['git+ssh://git@github.com/upstash/context7.git#v2', git('upstash', 'context7', { ref: 'v2' })],
        ['git+https://github.com/redis/mcp-redis@0.2.0', git('redis', 'mcp-redis', { ref: '0.2.0' })],
        ['git+https://github.com/redis/mcp-redis@feature/x', git('redis', 'mcp-redis', { ref: 'feature/x' })],
        ['git+https://github.com/o/r.git@v1#subdirectory=src/x', git('o', 'r', { ref: 'v1', path: 'src/x' })],
        ['git+https://github.com/o/r.git#v1&path:/packages/x', git('o', 'r', { ref: 'v1', path: 'packages/x' })],
        ['https://github.com/o/r.git#path:/packages/x', git('o', 'r', { path: 'packages/x' })],
        ['https://github.com/anthropics/skills/tree/main/skills/pdf', git('anthropics', 'skills', { tail: ['main', 'skills', 'pdf'] })],
        ['https://github.com/o/r/blob/feature/x/skills/a/SKILL.md', git('o', 'r', { tail: ['feature', 'x', 'skills', 'a', 'SKILL.md'] })],
        ['https://github.com/o/r/tree/main/%EC%8A%A4%ED%82%AC', git('o', 'r', { tail: ['main', '스킬'] })],
        ['https://raw.githubusercontent.com/o/r/refs/heads/main/skills/a/SKILL.md', git('o', 'r', { tail: ['main', 'skills', 'a', 'SKILL.md'] })],
        ['https://github.com/o/r/commit/0123456789abcdef', git('o', 'r', { ref: '0123456789abcdef' })],
        ['https://github.com/o/r/releases/tag/v1.0.0', git('o', 'r', { ref: 'v1.0.0' })],
        ['https://github.com/o/r/archive/refs/heads/feature/x.zip', git('o', 'r', { ref: 'feature/x' })],
        ['https://github.com/o/r/archive/refs/tags/v1.0.0.tar.gz', git('o', 'r', { ref: 'v1.0.0' })],
        ['https://codeload.github.com/o/r/zip/refs/heads/feature/x', git('o', 'r', { ref: 'feature/x' })],
        ['https://codeload.github.com/o/r/legacy.tar.gz/v1.0.0', git('o', 'r', { ref: 'v1.0.0' })],
        ['https://codeload.github.com/o/r', git('o', 'r')],
    ])('%s', (input, expected) => expect(parseInstallAddress(input)).toEqual(expected));

    it.each([
        ['https://github.com/upstash/context7 설치해줘', git('upstash', 'context7')],
        ['https://github.com/upstash/context7를 설치해줘', git('upstash', 'context7')],
        ['이거 설치해줘: <https://github.com/upstash/context7>.', git('upstash', 'context7')],
        ['`upstash/context7` 설치', git('upstash', 'context7')],
        ['[context7](https://github.com/upstash/context7)', git('upstash', 'context7')],
        ['설치해줘(https://github.com/upstash/context7)', git('upstash', 'context7')],
        ['anthropics/skills 설치해줘', git('anthropics', 'skills')],
        ['https://github.com/anthropics/skills/tree/main/skills/pdf를', git('anthropics', 'skills', { tail: ['main', 'skills', 'pdf'] })],
    ])('문장 속 주소: %s', (input, expected) => expect(parseInstallAddress(input)).toEqual(expected));

    it.each([
        ['npx skills add vercel-labs/agent-skills', git('vercel-labs', 'agent-skills')],
        ['npx skills@latest add mattpocock/skills -a cursor', git('mattpocock', 'skills')],
        ['npx skills add vercel-labs/agent-skills@web-design-guidelines', git('vercel-labs', 'agent-skills')],
        ['$ npx -y skills add https://github.com/mongodb/agent-skills --skill x', git('mongodb', 'agent-skills')],
        ['/plugin marketplace add anthropics/skills', git('anthropics', 'skills')],
        ['claude plugin marketplace add getsentry/sentry-mcp', git('getsentry', 'sentry-mcp')],
        ['gemini extensions install --auto-update https://github.com/ChromeDevTools/chrome-devtools-mcp', git('ChromeDevTools', 'chrome-devtools-mcp')],
    ])('다른 도구의 설치 명령: %s', (input, expected) => expect(parseInstallAddress(input)).toEqual(expected));

    it('설치 명령이 저장소를 가리키지 않으면 추측하지 않는다', () => {
        expect(codeOf('npx skills add https://docs.example.org')).toBe('ADDRESS_UNKNOWN');
        expect(parseInstallAddress('/plugin install sentry-mcp@sentry')).toEqual({ kind: 'named', ref: 'sentry-mcp@sentry' });
    });

    it.each([
        ['https://github.com/upstash', 'GITHUB_REPO_REQUIRED'],
        ['https://github.com/marketplace/models', 'GITHUB_REPO_REQUIRED'],
        ['https://github.com/mcp/upstash/context7', 'GITHUB_REPO_REQUIRED'],
        ['https://github.com/-bad/repo', 'GITHUB_REPO_REQUIRED'],
        ['https://gist.github.com/user/abc', 'GIST_UNSUPPORTED'],
        ['https://gitlab.com/o/r', 'GIT_HOST_UNSUPPORTED'],
        ['git+https://gitlab.com/o/r.git', 'GIT_HOST_UNSUPPORTED'],
        ['git@bitbucket.org:o/r.git', 'GIT_HOST_UNSUPPORTED'],
        ['o/r#semver:^1.0.0', 'GIT_REF_INVALID'],
        ['o/r#--upload-pack=x', 'GIT_REF_INVALID'],
        ['o/r#a..b', 'GIT_REF_INVALID'],
        ['gh:o/r/../../etc', 'GIT_REF_INVALID'],
        ['https://github.com/o/r.git#path:/../../etc', 'GIT_REF_INVALID'],
        ['https://github.com/o/r/tree/main/..%2F..%2Fetc', 'GIT_REF_INVALID'],
    ])('거절: %s → %s', (input, code) => expect(codeOf(input)).toBe(code));

    it('저장소 밖을 가리키는 주소 조각은 정규화된 뒤에도 남지 않는다', () => {
        const a = parseInstallAddress('https://github.com/o/r/tree/main/../../x/y');
        expect(JSON.stringify(a)).not.toContain('..');
    });
});

describe('패키지·원격·그 밖의 원본', () => {
    it.each<[string, InstallAddress]>([
        ['https://www.npmjs.com/package/@playwright/mcp', { kind: 'package', registryType: 'npm', identifier: '@playwright/mcp', version: null }],
        ['https://www.npmjs.com/package/tsx/v/4.20.1', { kind: 'package', registryType: 'npm', identifier: 'tsx', version: '4.20.1' }],
        ['npm:@playwright/mcp@0.0.86', { kind: 'package', registryType: 'npm', identifier: '@playwright/mcp', version: '0.0.86' }],
        ['@playwright/mcp@latest', { kind: 'package', registryType: 'npm', identifier: '@playwright/mcp', version: null }],
        ['https://pypi.org/project/mcp-server-fetch/', { kind: 'package', registryType: 'pypi', identifier: 'mcp-server-fetch', version: null }],
        ['https://pypi.org/project/mcp-server-fetch/2026.11.27/', { kind: 'package', registryType: 'pypi', identifier: 'mcp-server-fetch', version: '2026.11.27' }],
        ['pypi:mcp-server-fetch==1.0.0', { kind: 'package', registryType: 'pypi', identifier: 'mcp-server-fetch', version: '1.0.0' }],
        ['npx add-mcp @playwright/mcp', { kind: 'package', registryType: 'npm', identifier: '@playwright/mcp', version: null }],
        ['https://mcp.context7.com/mcp', { kind: 'remote', url: 'https://mcp.context7.com/mcp' }],
        ['https://mcp.neon.tech/mcp?readonly=true#x', { kind: 'remote', url: 'https://mcp.neon.tech/mcp?readonly=true' }],
        ['mcp.context7.com/mcp', { kind: 'remote', url: 'https://mcp.context7.com/mcp' }],
        ['ai.google.dev/mcp', { kind: 'remote', url: 'https://ai.google.dev/mcp' }],
        ['https://api.githubcopilot.com/mcp/', { kind: 'remote', url: 'https://api.githubcopilot.com/mcp/' }],
        ['npx add-mcp https://mcp.neon.tech/mcp', { kind: 'remote', url: 'https://mcp.neon.tech/mcp' }],
        ['io.github.upstash/context7', { kind: 'registry', name: 'io.github.upstash/context7' }],
        ['com.notion/mcp', { kind: 'registry', name: 'com.notion/mcp' }],
        ['ai.exa/exa', { kind: 'registry', name: 'ai.exa/exa' }],
        ['superpowers@claude-plugins-official', { kind: 'named', ref: 'superpowers@claude-plugins-official' }],
        ['https://files.example.com/pack.zip', { kind: 'archive', url: 'https://files.example.com/pack.zip' }],
        ['https://github.com/o/r/releases/download/v1/pack.zip', { kind: 'archive', url: 'https://github.com/o/r/releases/download/v1/pack.zip' }],
        ['internal://bundle/abc-1', { kind: 'internal', url: 'internal://bundle/abc-1' }],
        ['local://packs/a', { kind: 'local', url: 'local://packs/a' }],
        ['oci://ghcr.io/org/pack:1.0', { kind: 'oci', url: 'oci://ghcr.io/org/pack:1.0' }],
    ])('%s', (input, expected) => expect(parseInstallAddress(input)).toEqual(expected));

    it.each([
        ['', 'ADDRESS_EMPTY'],
        ['   ', 'ADDRESS_EMPTY'],
        ['x'.repeat(20_001), 'ADDRESS_TOO_LONG'],
        ['context7', 'ADDRESS_UNKNOWN'],
        ['docs/foo/bar.md', 'ADDRESS_UNKNOWN'],
        ['https://github.com/a/b 랑 https://github.com/c/d 설치해줘', 'ADDRESS_AMBIGUOUS'],
        ['http://mcp.example.org/mcp', 'REMOTE_HTTPS_REQUIRED'],
        ['http://files.example.org/skill.zip', 'ARCHIVE_HTTPS_REQUIRED'],
        ['http://github.com/a/b/releases/download/v1/skill.zip', 'ARCHIVE_HTTPS_REQUIRED'],
        ['https://mcp.example.org/{tenant}/mcp', 'REMOTE_URL_TEMPLATE'],
        ['https://mcp.example.org/mcp?key=<your-key>', 'REMOTE_URL_TEMPLATE'],
        ['https://smithery.ai/server/foo', 'DIRECTORY_PAGE'],
        ['cursor://anysphere.cursor-deeplink/mcp/install?name=x', 'CLIENT_LINK'],
        ['vscode:mcp/install?%7B%7D', 'CLIENT_LINK'],
        ['https://insiders.vscode.dev/redirect/mcp/install?name=x', 'CLIENT_LINK'],
        ['npm:Bad Name', 'PACKAGE_INVALID'],
        ['npm:@playwright/mcp@^1.0.0', 'PACKAGE_INVALID'],
        ['npm:../evil', 'PACKAGE_INVALID'],
        ['pypi:x==$(id)', 'PACKAGE_INVALID'],
        ['oci://ghcr.io/Org/Pack', 'OCI_INVALID'],
        ['oci://user@ghcr.io/org/pack', 'OCI_INVALID'],
    ])('거절: %s → %s', (input, code) => expect(codeOf(input)).toBe(code));

    it('주소 안의 계정·비밀번호는 어느 결과에도 남지 않는다', () => {
        for (const input of [
            'https://user:s3cr3t@github.com/o/r',
            'git+https://user:s3cr3t@github.com/o/r.git#v1',
            'https://user:s3cr3t@mcp.example.net/mcp',
            'https://user:s3cr3t@files.example.net/pack.zip',
            'https://user:s3cr3t@gitlab.com/o/r',
            'oci://user:s3cr3t@ghcr.io/o/r',
        ]) expect(JSON.stringify(parseInstallAddress(input))).not.toContain('s3cr3t');
    });

    it('안내 문구는 모두 무엇을 넣어야 하는지 알려 준다', () => {
        const a = parseInstallAddress('context7');
        expect(a).toMatchObject({ kind: 'unsupported', message: expect.stringContaining('https://github.com/소유자/저장소') });
    });
});

describe('설정·명령', () => {
    it('설정 JSON 과 실행 명령은 config 로 읽는다', () => {
        expect(parseInstallAddress('{"mcpServers":{"context7":{"url":"https://mcp.context7.com/mcp"}}}')).toEqual({
            kind: 'config', config: { name: 'context7', servers: { context7: { url: 'https://mcp.context7.com/mcp', type: 'http' } }, warnings: [] },
        });
        expect(parseInstallAddress('npx -y @playwright/mcp@latest --headless')).toMatchObject({ kind: 'config', config: { name: 'playwright' } });
    });

    it('따로 적은 것이 없는 실행 명령은 패키지 주소다', () => {
        expect(parseInstallAddress('npx -y @playwright/mcp@latest')).toEqual({ kind: 'package', registryType: 'npm', identifier: '@playwright/mcp', version: null });
        expect(parseInstallAddress('bunx tavily-mcp@0.2.1')).toEqual({ kind: 'package', registryType: 'npm', identifier: 'tavily-mcp', version: '0.2.1' });
        expect(parseInstallAddress('uv tool run mcp-server-fetch')).toEqual({ kind: 'package', registryType: 'pypi', identifier: 'mcp-server-fetch', version: null });
        // 이름·인자·환경변수를 따로 적었으면 그대로 쓴다
        for (const line of ['claude mcp add notion -- npx -y @notionhq/notion-mcp-server', 'uvx --from py-mcp serve', 'npx -y -p a-mcp cli']) {
            expect(parseInstallAddress(line)).toMatchObject({ kind: 'config' });
        }
        expect(parseInstallAddress('{"mcpServers":{"mine":{"command":"npx","args":["-y","a-mcp"]}}}')).toMatchObject({ kind: 'config', config: { name: 'mine' } });
    });

    it('정식 표기', () => {
        const shown = (input: string) => describeAddress(parseInstallAddress(input));
        expect([
            'https://github.com/O/r.git', 'https://github.com/o/r/tree/main/packs/x', 'github:o/r/dir#v1', 'o/r@v2', 'npm:@a/b@1.0.0', 'pypi:a', 'com.notion/mcp', 'plug@market',
            'https://user:pw@mcp.a.dev/mcp#x', '{"mcpServers":{"a":{"command":"npx","args":["-y","b"],"env":{"K":"secret"}}}}', '모르겠어요',
        ].map(shown)).toEqual([
            'https://github.com/O/r', 'https://github.com/o/r/tree/main/packs/x', 'https://github.com/o/r/tree/v1/dir', 'https://github.com/o/r/tree/v2', 'npm:@a/b@1.0.0', 'pypi:a', 'com.notion/mcp', 'plug@market',
            'https://mcp.a.dev/mcp', 'config:a', '',
        ]);
        // 정식 표기를 다시 읽어도 같은 원본이다
        for (const input of ['https://github.com/o/r/tree/main/packs/x', 'npm:@a/b@1.0.0', 'com.notion/mcp', 'plug@market']) expect(shown(shown(input))).toBe(shown(input));
    });

    it('닿는 곳 — 같은 저장소·패키지는 표기·폴더·버전이 달라도 같은 곳이다', () => {
        for (const input of ['https://github.com/O/r', 'o/R', 'https://github.com/o/r.git', 'http://www.github.com/o/r/', ' github.com/o/r ', 'https://github.com/o/r/tree/main/packs/x', 'o/r@v2', 'github:o/r/dir#v1', 'git@github.com:o/r.git']) {
            expect([input, addressPlace(input)]).toEqual([input, 'https://github.com/o/r']);
        }
        for (const input of ['npm:@a/b@1.0.0', '@a/b', 'npx -y @a/b@2.0.0', 'https://www.npmjs.com/package/@a/b']) expect([input, addressPlace(input)]).toEqual([input, 'npm:@a/b']);
    });

    it('닿는 곳 — 그 밖의 주소는 글자까지 같아야 같은 곳이고, 이름이 비슷한 다른 원본은 다른 곳이다', () => {
        const places = [
            'https://github.com/o/r', 'https://github.com/o/r2', 'https://github.com/o2/r', 'npm:r', 'pypi:r', 'com.o/r', 'r@o',
            'https://mcp.a.dev/mcp', 'https://mcp.a.dev/mcp?to=1', 'https://mcp.a.dev/mcp?to=2', 'https://mcp.a.dev/Mcp', 'https://a.dev/o/r.zip', 'https://a.dev/O/r.zip',
            '{"mcpServers":{"a":{"command":"npx","args":["-y","b"],"env":{"K":"1"}}}}', '{"mcpServers":{"a":{"command":"npx","args":["-y","b"],"env":{"K":"2"}}}}', '모르겠어요', '',
        ].map(addressPlace);
        expect(new Set(places).size).toBe(places.length);
        expect(addressPlace('  https://mcp.a.dev/mcp?to=1 ')).toBe(addressPlace('https://mcp.a.dev/mcp?to=1'));
    });

    it('읽을 수 없는 설정은 이유를 알려 준다', () => {
        expect(parseInstallAddress('{"mcpServers": ')).toMatchObject({ kind: 'unsupported', code: 'CONFIG_INVALID' });
        expect(parseInstallAddress('docker run -i ghcr.io/x/y')).toMatchObject({ kind: 'unsupported', code: 'CONFIG_INVALID', message: expect.stringContaining('docker') });
    });
});
