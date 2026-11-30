import {
    validateExtensionManifest,
    parseMcpJsonFile,
    normalizeMcpServers,
    parseMarketplaceFile,
} from '../extension-manifest-validator';

describe('extension-manifest-validator', () => {
    describe('validateExtensionManifest', () => {
        it('유효한 최소 plugin.json', () => {
            const r = validateExtensionManifest(JSON.stringify({
                name: 'my-plugin',
                version: '1.0.0',
            }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.manifest.name).toBe('my-plugin');
            expect(r.manifest.mcpServers).toHaveLength(0);
        });

        it('mcpServers 포함 plugin.json — stdio/http 정규화', () => {
            const r = validateExtensionManifest(JSON.stringify({
                name: 'tool-pack',
                version: '2.1.0',
                description: 'desc',
                mcpServers: {
                    local: { command: 'npx', args: ['-y', '@scope/server'] },
                    remote: { url: 'https://mcp.example.com/mcp' },
                },
            }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.manifest.mcpServers).toEqual([
                expect.objectContaining({ name: 'local', transportType: 'stdio', command: 'npx' }),
                expect.objectContaining({ name: 'remote', transportType: 'streamable-http', url: 'https://mcp.example.com/mcp' }),
            ]);
        });

        it('raw 는 원문 유지 ($schema 등 미정의 필드 보존)', () => {
            const r = validateExtensionManifest(JSON.stringify({
                $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
                name: 'my-plugin',
                version: '1.0.0',
            }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.manifest.raw.$schema).toBe('https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
        });

        it('JSON 파싱 실패', () => {
            const r = validateExtensionManifest('{ not json');
            expect(r.ok).toBe(false);
            if (r.ok) return;
            expect(r.errors[0]).toContain('유효한 JSON');
        });

        // 2026-08-29: 대소문자·공백은 정규화해 받는다 (`"Notion"` 공식 마켓 실사례) — 정규화 후 비면 거절
        it('name 은 kebab-case 로 정규화, 정규화 불가면 거부', () => {
            const r = validateExtensionManifest(JSON.stringify({ name: 'My Plugin', version: '1.0.0' }));
            expect(r.ok).toBe(true);
            if (r.ok) expect(r.manifest.name).toBe('my-plugin');
            expect(validateExtensionManifest(JSON.stringify({ name: 'Notion' })).ok && (validateExtensionManifest(JSON.stringify({ name: 'Notion' })) as { ok: true; manifest: { name: string } }).manifest.name).toBe('notion');
            expect(validateExtensionManifest(JSON.stringify({ name: '___' })).ok).toBe(false);
        });

        it('mcpServers 가 파일 경로 문자열이면 mcpServersPath 로 보존 (인라인 서버 0개)', () => {
            const r = validateExtensionManifest(JSON.stringify({ name: 'planetscale', mcpServers: './.mcp.json' }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.manifest.mcpServersPath).toBe('./.mcp.json');
            expect(r.manifest.mcpServers).toHaveLength(0);
            expect(r.manifest.mcpWarnings).toHaveLength(0);
        });

        it('skills/commands 경로 필드 — 문자열 1개와 배열 모두 목록으로 정규화', () => {
            const r = validateExtensionManifest(JSON.stringify({
                name: 'x', skills: './carbone', commands: ['./claude/commands/a.md', './claude/commands/b.md'],
            }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.manifest.skillPaths).toEqual(['./carbone']);
            expect(r.manifest.commandPaths).toHaveLength(2);
            const none = validateExtensionManifest(JSON.stringify({ name: 'y' }));
            if (none.ok) { expect(none.manifest.skillPaths).toEqual([]); expect(none.manifest.commandPaths).toEqual([]); }
        });

        it('description 은 구 500자 상한을 넘어도 수용 (공식 마켓 20건 실사례)', () => {
            const r = validateExtensionManifest(JSON.stringify({ name: 'long', description: 'x'.repeat(1500) }));
            expect(r.ok).toBe(true);
        });

        // upstream 다수가 version 을 생략한다 (공식 25개 중 16개) — 필수로 강제하면
        // 그 플러그인들이 설치 불가라 기본값으로 관용 처리한다 (2026-08-24).
        it('version 누락 시 기본값 0.0.0 으로 수용', () => {
            const r = validateExtensionManifest(JSON.stringify({ name: 'my-plugin' }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.manifest.version).toBe('0.0.0');
        });

        // 항목 단위 관용 파싱 (2026-08-24): 무효 항목은 그 항목만 건너뛰고 사유를
        // mcpErrors 로 전달한다 — 과거엔 record 전체가 실패해 유효 서버까지 버려졌다.
        it('레거시 SSE transport 는 그 항목만 건너뛰고 매니페스트는 유효', () => {
            const r = validateExtensionManifest(JSON.stringify({
                name: 'my-plugin',
                version: '1.0.0',
                mcpServers: { old: { url: 'https://x.example.com/sse', type: 'sse' } },
            }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.manifest.mcpServers).toHaveLength(0);
            expect(r.manifest.mcpErrors.join(' ')).toContain('SSE');
        });

        it('무효 항목 1개가 나머지 서버를 죽이지 않는다 (빈 url placeholder 실사례)', () => {
            const r = validateExtensionManifest(JSON.stringify({
                name: 'my-plugin',
                version: '1.0.0',
                mcpServers: {
                    figma: { type: 'http', url: 'https://mcp.figma.com/mcp' },
                    'google calendar': { type: 'http', url: '' },   // upstream placeholder
                    legacy: { url: 'https://x.example.com/sse', type: 'sse' },
                },
            }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.manifest.mcpServers.map(s => s.name)).toEqual(['figma']);
            expect(r.manifest.mcpErrors).toHaveLength(2);
        });

        it('지원하지 않는 필드(oauth/headers)는 설치하되 경고', () => {
            const r = validateExtensionManifest(JSON.stringify({
                name: 'my-plugin',
                version: '1.0.0',
                mcpServers: {
                    slack: { type: 'http', url: 'https://mcp.slack.com/mcp', oauth: { clientId: 'x' }, headers: { A: 'b' } },
                },
            }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.manifest.mcpServers).toHaveLength(1);
            expect(r.manifest.mcpWarnings.join(' ')).toMatch(/OAuth/);
            expect(r.manifest.mcpWarnings.join(' ')).toMatch(/헤더/);
        });
    });

    describe('normalizeMcpServers', () => {
        it('command 도 url 도 없으면 에러', () => {
            const r = normalizeMcpServers({ broken: {} });
            expect(r.servers).toHaveLength(0);
            expect(r.errors[0]).toContain('command 또는 url 필수');
        });

        it('항목이 객체가 아니면 그 항목만 에러', () => {
            const r = normalizeMcpServers({ ok: { command: 'npx' }, bad: 'nope' });
            expect(r.servers.map(s => s.name)).toEqual(['ok']);
            expect(r.errors).toHaveLength(1);
            expect(r.errors[0]).toContain('bad');
        });
    });

    describe('도구마다 다른 서버 표기', () => {
        it('주소·환경변수·명령의 다른 이름을 하나로 읽는다', () => {
            const r = normalizeMcpServers({
                gemini: { httpUrl: 'https://a.dev/mcp' }, windsurf: { serverUrl: 'https://b.dev/mcp' },
                opencode: { type: 'local', command: ['npx', '-y', 'pkg'], environment: { KEY: 'v' } },
                zed: { command: { path: 'uvx', args: ['pkg'] } },
            });
            expect(r.servers).toEqual([
                { name: 'gemini', transportType: 'streamable-http', url: 'https://a.dev/mcp' }, { name: 'windsurf', transportType: 'streamable-http', url: 'https://b.dev/mcp' },
                expect.objectContaining({ name: 'opencode', command: 'npx', args: ['-y', 'pkg'], env: { KEY: 'v' } }), expect.objectContaining({ name: 'zed', command: 'uvx', args: ['pkg'] }),
            ]);
        });
        it('서버 목록 열쇠', () => {
            for (const key of ['mcpServers', 'servers', 'context_servers']) {
                expect(parseMcpJsonFile(JSON.stringify({ [key]: { a: { command: 'npx', args: ['x'] } } })).servers).toHaveLength(1);
            }
        });
        it('선택 입력 칸', () => {
            const r = validateExtensionManifest(JSON.stringify({ name: 'a', version: '1.0.0', userConfig: { A: { required: false }, B: { required: 'yes' } } }));
            expect(r.ok && r.manifest.userConfig).toMatchObject({ A: { required: false }, B: {} });
        });
    });

    describe('parseMarketplaceFile', () => {
        it('고정 커밋은 40자 소문자 hex 만 받는다 — 짧은 값·브랜치 이름은 버린다', () => {
            const pin = 'a1b2c3d4e5'.repeat(4);
            const r = parseMarketplaceFile(JSON.stringify({ name: 'm', plugins: [pin, pin.toUpperCase(), pin.slice(0, 12), 'main'].map((sha, i) => ({
                name: `p${i}`, source: { source: 'git-subdir', url: 'https://github.com/o/r', path: 'p', sha },
            })) }));
            expect(r.ok && r.marketplace.plugins.map((p) => p.sha)).toEqual([pin, undefined, undefined, undefined]);
        });

        it('GitHub 저장소를 이름으로 적은 원본은 같은 저장소가 아니라 그 저장소다', () => {
            const r = parseMarketplaceFile(JSON.stringify({ name: 'm', plugins: [{ name: 'a', source: { source: 'github', repo: 'o/r', ref: 'v1' } }, { name: 'b', source: { source: 'npm', package: '@x/y' } }] }));
            expect(r.ok && r.marketplace.plugins).toEqual([
                expect.objectContaining({ name: 'a', url: 'https://github.com/o/r', ref: 'v1' }), expect.objectContaining({ name: 'b', url: undefined, unsupportedSource: 'npm' }),
            ]);
        });
        it('항목에 적힌 구성요소', () => {
            const r = parseMarketplaceFile(JSON.stringify({ name: 'm', plugins: [
                { name: 'a', source: './', strict: false, skills: ['./skills/x'], commands: './commands', mcpServers: { s: { command: 'npx' } } }, { name: 'b', source: './', skills: 3, mcpServers: [] },
            ] }));
            expect(r.ok && r.marketplace.plugins[0]).toMatchObject({ skills: ['./skills/x'], commands: ['./commands'], mcpServers: { s: { command: 'npx' } } });
            expect(r.ok && Object.keys(r.marketplace.plugins[1])).not.toEqual(expect.arrayContaining(['skills', 'mcpServers']));
        });
        it('git-subdir 객체 소스 + 상대 경로 문자열 소스 정규화', () => {
            const r = parseMarketplaceFile(JSON.stringify({
                name: 'my-market',
                plugins: [
                    {
                        name: 'core',
                        description: 'core plugin',
                        source: { source: 'git-subdir', url: 'https://github.com/o/r.git', path: 'src/capabilities/core', ref: 'core-v1.0.2' },
                    },
                    { name: 'local', source: './plugins/local/' },
                ],
            }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.marketplace.name).toBe('my-market');
            expect(r.marketplace.plugins[0]).toEqual({
                name: 'core', description: 'core plugin',
                url: 'https://github.com/o/r.git', path: 'src/capabilities/core', ref: 'core-v1.0.2',
            });
            expect(r.marketplace.plugins[1]).toEqual({
                name: 'local', description: undefined, url: undefined, path: 'plugins/local', ref: undefined,
            });
        });

        it('path traversal 엔트리는 제외', () => {
            const r = parseMarketplaceFile(JSON.stringify({
                name: 'm',
                plugins: [
                    { name: 'evil', source: '../../etc' },
                    { name: 'ok', source: './fine' },
                ],
            }));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.marketplace.plugins.map(p => p.name)).toEqual(['ok']);
        });

        it('plugins 전량 무효 또는 빈 목록이면 실패', () => {
            expect(parseMarketplaceFile(JSON.stringify({ name: 'm', plugins: [] })).ok).toBe(false);
            expect(parseMarketplaceFile('nope').ok).toBe(false);
        });
    });

    describe('parseMcpJsonFile', () => {
        it('mcpServers wrapper 형식', () => {
            const r = parseMcpJsonFile(JSON.stringify({
                mcpServers: { fs: { command: 'npx', args: ['@modelcontextprotocol/server-filesystem'] } },
            }));
            expect(r.errors).toHaveLength(0);
            expect(r.servers).toHaveLength(1);
            expect(r.servers[0].name).toBe('fs');
        });

        it('최상위 record 축약형', () => {
            const r = parseMcpJsonFile(JSON.stringify({
                fs: { command: 'npx' },
            }));
            expect(r.servers).toHaveLength(1);
        });

        it('JSON 파싱 실패', () => {
            const r = parseMcpJsonFile('nope');
            expect(r.servers).toHaveLength(0);
            expect(r.errors[0]).toContain('유효한 JSON');
        });

        it('.mcp.json 도 항목 단위 — 빈 url 하나가 나머지를 버리지 않는다', () => {
            const r = parseMcpJsonFile(JSON.stringify({
                mcpServers: {
                    figma: { type: 'http', url: 'https://mcp.figma.com/mcp' },
                    linear: { type: 'http', url: 'https://mcp.linear.app/mcp' },
                    'google calendar': { type: 'http', url: '' },
                },
            }));
            expect(r.servers.map(s => s.name)).toEqual(['figma', 'linear']);
            expect(r.errors).toHaveLength(1);
        });
    });
});
