/** 네트워크를 쓰는 조회 — 패키지 레지스트리·원격 주소 확인·공식 MCP 레지스트리 */
import { fetchRegistryServer } from '../mcp-registry';
import { fetchPackageReadme, lookupPackage } from '../package-registry';
import { probeRemoteMcp } from '../remote-probe';

const calls: Array<{ url: string; init?: RequestInit }> = [];
let mockReply: (url: string) => Response | Promise<Response> = () => new Response('', { status: 404 });
jest.mock('../../security/ssrf-guard', () => ({
    safeFetch: async (url: string, init?: RequestInit) => { calls.push({ url, init }); return mockReply(url); },
}));
beforeEach(() => { calls.length = 0; });

const json = (body: unknown, status = 200, type = 'application/json') => new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
const npm = (identifier: string, version: string | null = null) => lookupPackage({ registryType: 'npm', identifier, version });
const pypi = (identifier: string, version: string | null = null) => lookupPackage({ registryType: 'pypi', identifier, version });

describe('npm', () => {
    it('버전·저장소·실행 파일·MCP 근거', async () => {
        mockReply = () => json({
            version: '1.2.3', bin: './cli.js', repository: { type: 'git', url: 'git+https://github.com/a/b.git' }, homepage: 'https://a.dev', bugs: 'https://github.com/a/b/issues',
            dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' }, description: '설명', deprecated: '쓰지 마세요',
        });
        expect(await npm('@a/one')).toEqual({ status: 'found', info: {
            version: '1.2.3', repositories: ['git+https://github.com/a/b.git', 'https://a.dev', 'https://github.com/a/b/issues'], mcp: true, bins: ['one'], description: '설명', deprecated: '쓰지 마세요',
        } });
        expect(calls[0].url).toBe('https://registry.npmjs.org/@a%2fone/latest');
        await npm('@a/one', '1.0.0');
        expect(calls[1].url).toBe('https://registry.npmjs.org/@a%2fone/1.0.0');
    });
    it.each([
        ['이름', 'notes-mcp', {}, true], ['스코프 이름', '@mcp/notes', {}, true], ['키워드', 'notes', { keywords: ['ai', 'model-context-protocol'] }, true],
        ['선언', 'declared', { mcpName: 'io.github.a/b' }, true], ['근거 없음', 'left-pad', {}, false], ['글자만 겹침', 'mcpherson', {}, false],
    ])('MCP 서버 판정 — %s', async (_n, id, extra, mcp) => {
        mockReply = () => json({ version: '1.0.0', bin: { x: 'x.js', y: 'y.js' }, ...extra });
        expect(await npm(id)).toMatchObject({ status: 'found', info: { mcp, bins: ['x', 'y'] } });
    });
    it('없음·버전이 이상함·연결 실패를 구분하고, 실패만 다시 묻는다', async () => {
        mockReply = () => new Response('', { status: 404 });
        expect(await npm('none-a')).toEqual({ status: 'missing' });
        mockReply = () => json({ version: 'latest' });
        expect(await npm('none-b')).toEqual({ status: 'missing' });
        mockReply = () => { throw new Error('ECONNRESET'); };
        expect(await npm('none-c')).toEqual({ status: 'unavailable' });
        mockReply = () => new Response('', { status: 503 });
        expect(await npm('none-c')).toEqual({ status: 'unavailable' });
        mockReply = () => json({ version: '1.0.0' });
        expect(await npm('none-c')).toMatchObject({ status: 'found' });
        const before = calls.length;
        await npm('none-c');
        await npm('none-a');
        expect(calls.length).toBe(before);
    });
    it('이름 규칙을 어긴 패키지는 묻지 않는다', async () => {
        for (const id of ['../../etc/passwd', '@a/b/c', 'a b', 'a?x=1']) expect(await npm(id)).toEqual({ status: 'missing' });
        expect(await fetchPackageReadme({ registryType: 'npm', identifier: '../x', version: null })).toBeNull();
        expect(calls).toEqual([]);
    });
});

describe('PyPI', () => {
    it('버전·저장소·SDK 의존성·철회', async () => {
        mockReply = () => json({ info: {
            version: '0.3.1', summary: '요약', project_urls: { Source: 'https://github.com/a/b' }, home_page: 'https://a.dev', yanked: true, yanked_reason: '',
            requires_dist: ['mcp>=1.2', 'httpx (>=0.27) ; extra == "x"'],
        } });
        expect(await pypi('plain-server')).toEqual({ status: 'found', info: {
            version: '0.3.1', repositories: ['https://github.com/a/b', 'https://a.dev'], mcp: true, bins: null, description: '요약', deprecated: '배포가 철회된 버전입니다',
        } });
        expect(calls[0].url).toBe('https://pypi.org/pypi/plain-server/json');
        await pypi('plain-server', '0.3.0');
        expect(calls[1].url).toBe('https://pypi.org/pypi/plain-server/0.3.0/json');
    });
});

describe('패키지 설명', () => {
    it('읽지 못해도 설치를 막지 않는다', async () => {
        mockReply = (url) => (url.includes('pypi') ? json({ info: { description: '# 파이썬' } }) : json({ readme: '# 노드' }));
        expect(await fetchPackageReadme({ registryType: 'npm', identifier: 'a', version: null })).toBe('# 노드');
        expect(await fetchPackageReadme({ registryType: 'pypi', identifier: 'a', version: null })).toBe('# 파이썬');
        mockReply = () => { throw new Error('timeout'); };
        expect(await fetchPackageReadme({ registryType: 'npm', identifier: 'a', version: null })).toBeNull();
    });
});

describe('원격 주소 확인', () => {
    const sse = 'text/event-stream';
    it.each([
        ['JSON 응답', () => json({ jsonrpc: '2.0', id: 1, result: {} }), 'mcp'],
        ['스트림 응답', () => new Response('event: message', { headers: { 'content-type': sse } }), 'mcp'],
        ['JSON-RPC 오류', () => json({ jsonrpc: '2.0', id: null, error: { code: -32000 } }, 400), 'mcp'],
        ['로그인 필요', () => new Response('', { status: 401 }), 'sign_in'],
        ['소개 페이지', () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }), 'other'],
        ['없는 주소', () => new Response('Not Found', { status: 404 }), 'other'],
        ['너무 큰 응답', () => new Response('x'.repeat(200_000)), 'other'],
        ['연결 실패', () => { throw new Error('ENOTFOUND'); }, 'unreachable'],
    ])('%s', async (_n, reply, expected) => {
        mockReply = reply;
        expect(await probeRemoteMcp('https://mcp.a.dev/mcp')).toEqual({ state: expected });
    });

    describe('서버가 밝힌 이름·판(serverInfo)', () => {
        const initialize = { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'law-mcp', version: '1.1.0+build.7' } } };
        const expected = { state: 'mcp', serverInfo: { name: 'law-mcp', version: '1.1.0+build.7' } };
        const event = `event: message\ndata: ${JSON.stringify(initialize)}\n\n`;
        /** 보낸 뒤 닫지 않는 스트림 — 응답 뒤에도 스트림을 열어 두는 서버 */
        const openStream = (...parts: string[]) => new Response(new ReadableStream<Uint8Array>({
            start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); },
        }), { headers: { 'content-type': sse } });

        it('JSON 응답', async () => {
            mockReply = () => json(initialize);
            expect(await probeRemoteMcp('https://mcp.a.dev/mcp')).toEqual(expected);
        });
        it('스트림 응답 — 닫히면 마지막 이벤트까지, 열려 있으면 끝난 첫 이벤트에서 끊는다', async () => {
            mockReply = () => new Response(event, { headers: { 'content-type': sse } });
            expect(await probeRemoteMcp('https://mcp.a.dev/mcp')).toEqual(expected);
            mockReply = () => new Response(`data: ${JSON.stringify(initialize)}`, { headers: { 'content-type': sse } });
            expect(await probeRemoteMcp('https://mcp.a.dev/mcp')).toEqual(expected);
            mockReply = () => openStream(': ping\n\n', event.slice(0, 40), event.slice(40));
            expect(await probeRemoteMcp('https://mcp.a.dev/mcp')).toEqual(expected);
        });
        it('스트림이 아무것도 보내지 않으면 기다리다 그만 읽는다 — MCP 서버라는 판정은 그대로', async () => {
            jest.useFakeTimers();
            try {
                mockReply = () => openStream();
                const probing = probeRemoteMcp('https://mcp.a.dev/mcp');
                await jest.advanceTimersByTimeAsync(10_000);
                expect(await probing).toEqual({ state: 'mcp' });
            } finally {
                jest.useRealTimers();
            }
        });
        it('모양이 다르면 버린다 — 길이는 자른다', async () => {
            mockReply = () => json({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 7, version: ['1'] } } });
            expect(await probeRemoteMcp('https://mcp.a.dev/mcp')).toEqual({ state: 'mcp' });
            mockReply = () => json({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'n'.repeat(500) } } });
            expect((await probeRemoteMcp('https://mcp.a.dev/mcp')).serverInfo?.name).toHaveLength(200);
        });
    });
    it('자격증명을 보내지 않는다', async () => {
        mockReply = () => json({ jsonrpc: '2.0' });
        await probeRemoteMcp('https://mcp.a.dev/mcp');
        expect(Object.keys(calls[0].init?.headers as Record<string, string>).sort()).toEqual(['accept', 'content-type', 'mcp-protocol-version']);
    });
});

describe('공식 MCP 레지스트리', () => {
    it('한 건을 읽고, 없으면 null, 읽지 못하면 사유', async () => {
        mockReply = () => json({ server: { name: 'com.a/b' } });
        expect(await fetchRegistryServer('com.a/b')).toEqual({ name: 'com.a/b' });
        expect(calls[0].url).toBe('https://registry.modelcontextprotocol.io/v0.1/servers/com.a%2Fb/versions/latest');
        mockReply = () => new Response('', { status: 404 });
        expect(await fetchRegistryServer('com.a/none')).toBeNull();
        for (const status of [500, 429]) {
            mockReply = () => new Response('', { status });
            await expect(fetchRegistryServer('com.a/b')).rejects.toMatchObject({ installCode: 'REGISTRY_UNAVAILABLE', statusCode: 424 });
        }
    });
});
