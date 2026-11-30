/**
 * 저장소가 적은 실행 방법 — 코드 블록의 설정과 패키지 선언만 옮기고, 예시·중복·띄울 수 없는 것은 뺀다.
 */
import { extractLaunchDeclarations, sameRepository } from '../repo-declarations';

const repo = 'acme/srv';
const fence = (body: string, lang = 'json') => `\`\`\`${lang}\n${body}\n\`\`\`\n`;

describe('README', () => {
    it('코드 블록의 설정을 읽고 같은 패키지는 먼저 적힌 하나만 남긴다', () => {
        const readme = [
            '# srv', fence('{"mcpServers":{"srv":{"command":"npx","args":["-y","@acme/srv@latest"],"env":{"ACME_KEY":"YOUR_KEY"}}}}'),
            fence('{"servers":{"srv2":{"command":"npx","args":["-y","@acme/srv@latest","--extra"],"env":{"OPTIONAL":"x"}}}}', 'jsonc'),
        ].join('\n');
        expect(extractLaunchDeclarations({ readme, repo })).toEqual([{
            from: 'readme', serverKey: 'srv', registry: { registryType: 'npm', identifier: '@acme/srv', version: null },
            server: { command: 'npx', args: ['-y', '@acme/srv@latest'], env: { ACME_KEY: 'YOUR_KEY' } },
        }]);
    });

    it('mcp add 줄과 원격 주소를 읽고, 질의 없는 주소를 고른다', () => {
        const readme = [
            fence('claude mcp add --transport http acme "https://mcp.acme.dev/mcp?mode=lite"', 'sh'),
            fence('{"mcpServers":{"acme":{"url":"https://mcp.acme.dev/mcp"}}}'),
            fence('codex mcp add local -- uvx acme-srv', 'bash'),
        ].join('\n');
        expect(extractLaunchDeclarations({ readme, repo }).map((d) => [d.serverKey, 'url' in d.server ? d.server.url : d.server.args])).toEqual([
            ['acme', 'https://mcp.acme.dev/mcp'], ['local', ['acme-srv']],
        ]);
    });

    it('원격 중계 설정은 그 주소로 옮긴다', () => {
        const readme = fence('{"mcpServers":{"a":{"command":"npx","args":["mcp-remote","https://mcp.acme.dev/mcp"]}}}');
        expect(extractLaunchDeclarations({ readme, repo })).toEqual([{ from: 'readme', serverKey: 'a', server: { url: 'https://mcp.acme.dev/mcp' }, registry: null }]);
    });

    it('예시 주소·빈 자리·http·SSE·docker·로컬 경로·설치 도구 줄은 뺀다', () => {
        const readme = [
            fence('{"mcpServers":{"a":{"url":"https://example.com/mcp"},"b":{"url":"http://localhost:1/mcp"},"c":{"url":"https://x.acme.dev/{id}/mcp"},"d":{"url":"https://x.acme.dev/mcp?k=<key>"},"e":{"type":"sse","url":"https://x.acme.dev/sse"}}}'),
            fence('{"mcpServers":{"f":{"command":"docker","args":["run","x"]},"g":{"command":"node","args":["/path/dist/index.js"]},"h":{"command":"uvx","args":["--from","git+https://github.com/acme/srv","srv"]}}}'),
            fence('npx @acme/srv@latest setup\nnpx skills add acme/skills\nnpx playwright install', 'sh'),
            fence('{"url":"https://api.acme.dev/v1/scrape","formats":["md"]}'),
            fence('{"tool":{"url":"https://api.acme.dev/page"}}'),
            '본문의 {"mcpServers":{"z":{"url":"https://prose.acme.dev/mcp"}}} 는 코드 블록이 아니다',
        ].join('\n');
        expect(extractLaunchDeclarations({ readme, repo })).toEqual([]);
    });

    it('목록 안·인용 안의 코드 블록과 닫히지 않은 블록', () => {
        const readme = '- 단계\n\n    ```json\n    {"mcpServers":{"a":{"command":"uvx","args":["acme-a"]}}}\n    ```\n> ```json\n> {"mcpServers":{"b":{"command":"uvx","args":["acme-b"]}}}\n> ```\n```json\n{"mcpServers":{"c":{"command":"uvx","args":["acme-c"]}}}';
        expect(extractLaunchDeclarations({ readme, repo }).map((d) => d.serverKey)).toEqual(['a', 'b']);
    });

    it('아주 긴 README 도 빨리 끝난다', () => {
        const readme = `${'`'.repeat(3)}json\n${'{"a":'.repeat(60_000)}\n`.repeat(3) + ','.repeat(200_000);
        const started = Date.now();
        expect(extractLaunchDeclarations({ readme, repo })).toEqual([]);
        expect(Date.now() - started).toBeLessThan(2000);
    });
});

describe('package.json · pyproject.toml', () => {
    const pkg = (extra: object) => JSON.stringify({ name: '@acme/srv', version: '9.9.9', bin: { srv: 'dist/i.js' }, dependencies: { '@modelcontextprotocol/sdk': '1' }, ...extra });

    it('MCP 의존성과 실행 파일이 있는 공개 패키지만', () => {
        expect(extractLaunchDeclarations({ packageJson: pkg({}), repo })).toEqual([{
            from: 'package.json', serverKey: 'srv', server: { command: 'npx', args: ['-y', '@acme/srv'] }, registry: { registryType: 'npm', identifier: '@acme/srv', version: null },
        }]);
        expect(extractLaunchDeclarations({ packageJson: pkg({ dependencies: {}, mcpName: 'io.github.acme/srv' }), repo })).toHaveLength(1);
        for (const bad of [pkg({ private: true }), pkg({ bin: undefined }), pkg({ dependencies: { express: '5' } }), pkg({ name: '../evil' }), '{broken', '[]']) {
            expect(extractLaunchDeclarations({ packageJson: bad, repo })).toEqual([]);
        }
    });

    it('실행 파일이 여럿이면 이름을 골라 적는다', () => {
        expect(extractLaunchDeclarations({ packageJson: pkg({ bin: { a: 'a.js', b: 'b.js' } }), repo })[0].server).toEqual({ command: 'npx', args: ['-y', '-p', '@acme/srv', 'a'] });
        expect(extractLaunchDeclarations({ packageJson: pkg({ bin: { other: 'a.js', srv: 'b.js' } }), repo })[0].server).toEqual({ command: 'npx', args: ['-y', '@acme/srv'] });
    });

    it('README 에 적힌 같은 패키지를 우선한다', () => {
        const readme = fence('{"mcpServers":{"acme":{"command":"npx","args":["-y","@acme/srv"],"env":{"K":"v"}}}}');
        const found = extractLaunchDeclarations({ readme, packageJson: pkg({}), repo });
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({ from: 'readme', serverKey: 'acme' });
    });

    it('pyproject — [project]·poetry', () => {
        const project = '[project]\nname = "acme-srv"\ndependencies = [\n  "httpx",\n  "mcp[cli]>=1.0",\n]\n\n[project.scripts]\nacme-srv = "acme:main"\n';
        expect(extractLaunchDeclarations({ pyproject: project, repo })).toEqual([{
            from: 'pyproject', serverKey: 'acme-srv', server: { command: 'uvx', args: ['acme-srv'] }, registry: { registryType: 'pypi', identifier: 'acme-srv', version: null },
        }]);
        const poetry = "[tool.poetry]\nname = 'acme_srv'\n[tool.poetry.dependencies]\npython = '^3.11'\nfastmcp = '*'\n[tool.poetry.scripts]\nserve = 'acme:main'\n";
        expect(extractLaunchDeclarations({ pyproject: poetry, repo })[0].server).toEqual({ command: 'uvx', args: ['--from', 'acme_srv', 'serve'] });
        for (const bad of ['', '[project]\nname = "x"\ndependencies = ["mcp"]', '[project]\nname = "x"\ndependencies = ["mcpx"]\n[project.scripts]\nx = "x:m"']) {
            expect(extractLaunchDeclarations({ pyproject: bad, repo })).toEqual([]);
        }
    });

    it('이름 표기가 다른 같은 PyPI 패키지는 하나다', () => {
        const readme = fence('{"mcpServers":{"a":{"command":"uvx","args":["acme_srv"]}}}');
        const pyproject = '[project]\nname = "acme-srv"\ndependencies = ["mcp"]\n[project.scripts]\nacme-srv = "a:m"\n';
        expect(extractLaunchDeclarations({ readme, pyproject, repo })).toHaveLength(1);
    });
});

describe('sameRepository', () => {
    it.each([
        'https://github.com/acme/srv', 'https://github.com/Acme/Srv.git', 'git+https://github.com/acme/srv.git', 'git://github.com/acme/srv.git',
        'git+ssh://git@github.com/acme/srv.git', 'git@github.com:acme/srv.git', 'github:acme/srv', 'acme/srv', 'https://github.com/acme/srv/tree/main/packages/a', 'https://www.github.com/acme/srv#readme',
    ])('같음: %s', (url) => expect(sameRepository(url, repo)).toBe(true));

    it.each([
        null, '', 'https://github.com/acme/srv-evil', 'https://github.com/evil/srv', 'https://gitlab.com/acme/srv', 'https://evil.test/github.com/acme/srv',
        'https://github.com.evil.test/acme/srv', 'https://evil.test/?u=https://github.com/acme/srv', 'acme',
    ])('다름: %s', (url) => expect(sameRepository(url, repo)).toBe(false));
});
