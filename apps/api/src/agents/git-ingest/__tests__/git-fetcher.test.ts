import { GitFetcher } from '../git-fetcher';
import { resetConfig } from '../../../config/env';

describe('GitFetcher', () => {
    const origFetch = global.fetch;
    let mockFetch: jest.Mock;

    beforeEach(() => {
        mockFetch = jest.fn();
        global.fetch = mockFetch as unknown as typeof fetch;
    });
    afterEach(() => {
        global.fetch = origFetch;
    });

    function mkHeaders(entries: Record<string, string> = {}): Headers {
        const h = new Headers();
        for (const [k, v] of Object.entries(entries)) h.set(k, v);
        return h;
    }

    it('resolveRef: branch → commit SHA', async () => {
        mockFetch.mockResolvedValueOnce({
            ok: true, status: 200,
            json: async () => ({ object: { sha: 'abc123def456' } }),
            headers: mkHeaders({ 'x-ratelimit-remaining': '4999' }),
        });
        const f = new GitFetcher();
        const sha = await f.resolveRef('foo', 'bar', 'main');
        expect(sha).toBe('abc123def456');
    });

    it('resolveRef: hex SHA 는 API 호출 없이 그대로 반환', async () => {
        const f = new GitFetcher();
        const sha = await f.resolveRef('foo', 'bar', 'abc123d');
        expect(sha).toBe('abc123d');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('listTree: tree API 응답 파싱 (blob 만, tree 제외)', async () => {
        mockFetch.mockResolvedValueOnce({
            ok: true, status: 200,
            json: async () => ({
                sha: 'tree-sha',
                tree: [
                    { path: 'README.md', sha: 'b1', type: 'blob', size: 100 },
                    { path: 'skills/legal.SKILL.md', sha: 'b2', type: 'blob', size: 500 },
                    { path: 'skills', sha: 't1', type: 'tree' },
                    // git 심링크 (postiz skills/postiz/SKILL.md 실사례) — symlink 플래그로 보존
                    { path: 'skills/link/SKILL.md', sha: 'b3', type: 'blob', size: 14, mode: '120000' },
                ],
                truncated: false,
            }),
            headers: mkHeaders({ 'x-ratelimit-remaining': '4998' }),
        });
        const f = new GitFetcher();
        const tree = await f.listTree('foo', 'bar', 'abc123');
        expect(tree.entries).toHaveLength(3);
        expect(tree.entries[0].path).toBe('README.md');
        expect(tree.entries[0].symlink).toBeUndefined();
        expect(tree.entries[2]).toMatchObject({ path: 'skills/link/SKILL.md', symlink: true });
        expect(tree.rateLimitRemaining).toBe(4998);
    });

    it('fetchFile: raw content 텍스트 반환', async () => {
        mockFetch.mockResolvedValueOnce({
            ok: true, status: 200,
            text: async () => '# Hello\n',
            headers: mkHeaders({ 'content-length': '8' }),
        });
        const f = new GitFetcher();
        const content = await f.fetchFile('foo', 'bar', 'abc123', 'README.md');
        expect(content).toBe('# Hello\n');
    });

    it('404 → throws REPO_NOT_FOUND (heads 404 후 tags 폴백도 404)', async () => {
        mockFetch.mockResolvedValueOnce({ ok: false, status: 404, headers: mkHeaders() });  // refs/heads
        mockFetch.mockResolvedValueOnce({ ok: false, status: 404, headers: mkHeaders() });  // refs/tags 폴백
        const f = new GitFetcher();
        await expect(f.resolveRef('foo', 'missing', 'main')).rejects.toThrow(/REPO_NOT_FOUND/);
    });

    it('resolveRef: 브랜치 404 → 태그 폴백 (lightweight tag)', async () => {
        mockFetch.mockResolvedValueOnce({ ok: false, status: 404, headers: mkHeaders() });  // refs/heads 404
        mockFetch.mockResolvedValueOnce({
            ok: true, status: 200,
            json: async () => ({ object: { sha: 'tagsha1234', type: 'commit' } }),
            headers: mkHeaders(),
        });  // refs/tags
        const f = new GitFetcher();
        await expect(f.resolveRef('foo', 'bar', 'v1.0.2')).resolves.toBe('tagsha1234');
    });

    it('resolveRef: annotated tag 는 commit sha 로 역참조', async () => {
        mockFetch.mockResolvedValueOnce({ ok: false, status: 404, headers: mkHeaders() });  // refs/heads 404
        mockFetch.mockResolvedValueOnce({
            ok: true, status: 200,
            json: async () => ({ object: { sha: 'tagobj111', type: 'tag' } }),
            headers: mkHeaders(),
        });  // refs/tags → tag object
        mockFetch.mockResolvedValueOnce({
            ok: true, status: 200,
            json: async () => ({ object: { sha: 'commitsha222' } }),
            headers: mkHeaders(),
        });  // git/tags/{sha} 역참조
        const f = new GitFetcher();
        await expect(f.resolveRef('foo', 'bar', 'v2.0.0')).resolves.toBe('commitsha222');
    });

    it('403 + rate-limit-remaining 0 → throws GITHUB_RATE_LIMITED', async () => {
        mockFetch.mockResolvedValueOnce({ ok: false, status: 403, headers: mkHeaders({ 'x-ratelimit-remaining': '0' }) });
        const f = new GitFetcher();
        await expect(f.resolveRef('foo', 'bar', 'main')).rejects.toThrow(/GITHUB_RATE_LIMITED/);
    });

    // 2026-11-29: 비인증 한도(서버 IP 당 시간 60회)가 사용자 전체에 공유돼 미리보기·설치가 GITHUB_RATE_LIMITED 로 막혔다
    describe('서버 공용 토큰 GIT_INGEST_GITHUB_TOKEN', () => {
        const ORIGINAL = process.env.GIT_INGEST_GITHUB_TOKEN;
        beforeEach(() => { process.env.GIT_INGEST_GITHUB_TOKEN = 'srv-token'; resetConfig(); });
        afterEach(() => {
            if (ORIGINAL === undefined) delete process.env.GIT_INGEST_GITHUB_TOKEN; else process.env.GIT_INGEST_GITHUB_TOKEN = ORIGINAL;
            resetConfig();
        });
        const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, headers: mkHeaders() });
        const auth = (call: unknown[]) => ((call[1] as { headers?: Record<string, string> } | undefined)?.headers ?? {})['Authorization'];

        it('사용자 토큰이 없으면 서버 토큰 — 공개 확인 1회 후 같은 저장소 호출은 재확인 없음', async () => {
            mockFetch
                .mockResolvedValueOnce(ok({ private: false, visibility: 'public' }))   // 공개 확인
                .mockResolvedValueOnce(ok({ object: { sha: 'sha1' } }))                 // refs/heads/main
                .mockResolvedValueOnce(ok({ sha: 'sha1', tree: [], truncated: false })); // tree
            const f = new GitFetcher();
            await f.resolveRef('Foo', 'Bar', 'main');
            await f.listTree('foo', 'bar', 'sha1');
            expect(mockFetch).toHaveBeenCalledTimes(3);
            expect(String(mockFetch.mock.calls[0][0])).toMatch(/\/repos\/Foo\/Bar$/);
            for (const c of mockFetch.mock.calls) expect(auth(c)).toBe('Bearer srv-token');
        });

        it('비공개 저장소는 서버 토큰으로 열지 않는다 — 토큰 없을 때와 같은 REPO_NOT_FOUND, 본 요청 0회', async () => {
            mockFetch.mockResolvedValueOnce(ok({ private: true, visibility: 'private' }));
            const f = new GitFetcher();
            await expect(f.resolveRef('foo', 'secret', 'main')).rejects.toThrow(/REPO_NOT_FOUND/);
            await expect(f.fetchFile('foo', 'secret', 'sha1', 'README.md')).rejects.toThrow(/REPO_NOT_FOUND/);
            expect(mockFetch).toHaveBeenCalledTimes(1);   // 거절 결과는 캐시 — raw 파일도 요청하지 않는다
        });

        it('사용자(원본) 토큰이 있으면 그것만 — 서버 토큰·공개 확인 없음(비공개 저장소 설치는 종전대로)', async () => {
            mockFetch.mockResolvedValueOnce(ok({ object: { sha: 'sha1' } }));
            const f = new GitFetcher({ accessToken: 'user-token' });
            await f.resolveRef('foo', 'bar', 'main');
            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(auth(mockFetch.mock.calls[0])).toBe('Bearer user-token');
        });

        it('서버 토큰이 401 이면 비인증으로 계속한다', async () => {
            mockFetch
                .mockResolvedValueOnce({ ok: false, status: 401, headers: mkHeaders() })   // 공개 확인 — 토큰 거절
                .mockResolvedValueOnce(ok({ object: { sha: 'sha1' } }));
            const f = new GitFetcher();
            await expect(f.resolveRef('foo', 'bar', 'main')).resolves.toBe('sha1');
            expect(auth(mockFetch.mock.calls[1])).toBeUndefined();
        });

        it('토큰이 전혀 없으면 한도 오류에 서버 토큰 안내를 붙인다', async () => {
            process.env.GIT_INGEST_GITHUB_TOKEN = ''; resetConfig();
            mockFetch.mockResolvedValueOnce({ ok: false, status: 403, headers: mkHeaders({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '123' }) });
            await expect(new GitFetcher().resolveRef('foo', 'bar', 'main')).rejects.toThrow(/GITHUB_RATE_LIMITED: GitHub 조회 한도를 넘었습니다\..*GIT_INGEST_GITHUB_TOKEN/);
        });

        // 종전에는 `limit reset at 1796057732` 가 설치 화면에 그대로 보였다
        it('한도 오류는 언제 다시 되는지 분으로 적는다 — GitHub 이 준 숫자 시각을 그대로 보이지 않는다', async () => {
            const inSeconds = (s: number) => String(Math.floor(Date.now() / 1000) + s);
            const message = async (status: number, headers: Record<string, string>) => {
                mockFetch.mockResolvedValueOnce({ ok: false, status, headers: mkHeaders(headers) });
                const f = new GitFetcher({ accessToken: 'user-token' });
                return f.resolveRef('foo', 'bar', 'main').then(() => '', (e: Error) => e.message);
            };
            const tail = '뒤에 다시 시도하거나 접근 토큰을 넣어 주세요.';
            const head = 'GITHUB_RATE_LIMITED: GitHub 조회 한도를 넘었습니다. ';
            expect(await message(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': inSeconds(36 * 60 + 30) })).toBe(`${head}약 37분 ${tail}`);
            // 짧은 시간에 몰린 요청(secondary limit)은 retry-after 가 실제 대기다
            expect(await message(429, { 'retry-after': '60', 'x-ratelimit-reset': inSeconds(3000) })).toBe(`${head}약 1분 ${tail}`);
            // 이미 지난 시각·알 수 없는 값
            expect(await message(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '123' })).toBe(`${head}약 1분 ${tail}`);
            expect(await message(429, {})).toBe(`${head}잠시 ${tail}`);
        });
    });
});
