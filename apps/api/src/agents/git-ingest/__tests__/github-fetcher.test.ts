/**
 * 공개 저장소 읽기 — API 를 부르지 않고, 읽지 못할 때만 API 로 넘어간다
 */
import { deflateRawSync } from 'zlib';
import { resetConfig } from '../../../config/env';
import { EXTENSION_INGEST } from '../../../config/constants';
import { GithubFetcher } from '../github-fetcher';

const COMMIT = 'c'.repeat(40);
const OTHER = 'd'.repeat(40);

// ── zip 만들기 (git archive 가 만드는 모양: 맨 위 폴더 하나 · 주석에 커밋) ─────────────────

interface ZipFile { body: string | Buffer; stored?: boolean; symlink?: boolean; claimedSize?: number }

function zipOf(files: Record<string, ZipFile | string>, comment: string = COMMIT): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    const all: Array<[string, ZipFile]> = [['demo-main/', { body: '', stored: true }], ...Object.entries(files).map(([n, f]): [string, ZipFile] => [`demo-main/${n}`, typeof f === 'string' ? { body: f } : f])];
    for (const [name, file] of all) {
        const raw = Buffer.from(file.body as string);
        const packed = file.stored ? raw : deflateRawSync(raw);
        const nameBytes = Buffer.from(name);
        const size = file.claimedSize ?? raw.length;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(nameBytes.length, 26);
        local.writeUInt16LE(5, 28); // 로컬 헤더의 덧붙은 칸은 중앙 디렉터리와 길이가 다를 수 있다
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(file.stored ? 0 : 8, 10);
        central.writeUInt32LE(packed.length, 20);
        central.writeUInt32LE(size, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt16LE(9, 30);
        central.writeUInt32LE(((file.symlink ? 0o120777 : 0o100644) << 16) >>> 0, 38);
        central.writeUInt32LE(offset, 42);
        locals.push(local, nameBytes, Buffer.alloc(5), packed);
        centrals.push(central, nameBytes, Buffer.alloc(9));
        offset += 30 + nameBytes.length + 5 + packed.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(all.length, 8);
    end.writeUInt16LE(all.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(comment.length, 20);
    return Buffer.concat([...locals, directory, end, Buffer.from(comment)]);
}

// ── GitHub 흉내 ───────────────────────────────────────────────────────────────

const pkt = (text: string) => (Buffer.byteLength(text) + 4).toString(16).padStart(4, '0') + text;
const refsBody = (...lines: string[]) => `${lines.map((l) => pkt(`${l}\n`)).join('')}0000`;

interface Github { refs?: string | number; zip?: Buffer | number; gitattributes?: string; api?: Record<string, unknown>; raw?: Record<string, string> }

let calls: string[] = [];
const hosts = () => calls.map((url) => new URL(url).host);

function github(g: Github): void {
    global.fetch = jest.fn(async (input: string, init?: RequestInit) => {
        calls.push(input);
        const { host, pathname } = new URL(input);
        if (host === 'github.com') {
            if (typeof g.refs === 'number') return new Response('Repository not found.', { status: g.refs });
            const asked = [...String(init?.body).matchAll(/ref-prefix (.+)/g)].map((m) => m[1]);
            const all = (g.refs ?? '').split('\n').filter((l) => asked.some((p) => l.split(' ')[1]?.startsWith(p)));
            return new Response(refsBody(...all), { headers: { 'content-type': 'application/x-git-upload-pack-result' } });
        }
        if (host === 'codeload.github.com') {
            if (typeof g.zip === 'number') return new Response('x', { status: g.zip });
            return new Response(new Uint8Array(g.zip ?? zipOf({ 'README.md': '# 압축본' })));
        }
        if (host === 'raw.githubusercontent.com') {
            const path = decodeURIComponent(pathname.split('/').slice(4).join('/'));
            const text = path === '.gitattributes' ? g.gitattributes : g.raw?.[path];
            return text === undefined ? new Response('404', { status: 404 }) : new Response(text);
        }
        const hit = Object.entries(g.api ?? {}).find(([p]) => pathname === p);
        return hit ? new Response(JSON.stringify(hit[1])) : new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
}

const API_TREE = {
    '/repos/o/r': { default_branch: 'main', private: false },
    '/repos/o/r/git/refs/heads/main': { object: { sha: COMMIT } },
    [`/repos/o/r/git/trees/${COMMIT}`]: { sha: 't', truncated: false, tree: [{ path: 'api.md', sha: 'b', type: 'blob', size: 3 }] },
};
const REFS = [
    `${COMMIT} HEAD symref-target:refs/heads/main`,
    `${COMMIT} refs/heads/main`,
    `${OTHER} refs/heads/main-2`,
    `${OTHER} refs/heads/feat/x`,
    `${'1'.repeat(40)} refs/tags/v1 peeled:${OTHER}`,
    `${OTHER} refs/heads/both`,
    `${COMMIT} refs/tags/both`,
].join('\n');

describe('GithubFetcher', () => {
    const originalFetch = global.fetch;
    const limits = EXTENSION_INGEST as { githubArchiveMaxBytes: number };
    const originalMax = limits.githubArchiveMaxBytes;

    beforeEach(() => { calls = []; delete process.env.GIT_INGEST_GITHUB_TOKEN; resetConfig(); });
    afterEach(() => { global.fetch = originalFetch; limits.githubArchiveMaxBytes = originalMax; });
    afterAll(() => resetConfig());

    it('API 를 부르지 않고 커밋·목록·내용을 읽는다(압축본은 한 번만 받는다)', async () => {
        github({ refs: REFS, zip: zipOf({ 'README.md': '# 안녕', 'skills/': { body: '', stored: true }, 'skills/a/SKILL.md': 'x'.repeat(5000), 'bin/run': { body: 'raw', stored: true }, 'link.md': { body: '../a', stored: true, symlink: true } }) });
        const f = new GithubFetcher();
        const sha = await f.resolveRef('o', 'r', 'HEAD');
        expect(sha).toBe(COMMIT);
        const tree = await f.listTree('o', 'r', sha);
        expect(tree.entries).toEqual([
            { path: 'README.md', sha: '', size: 8, type: 'blob' },
            { path: 'skills/a/SKILL.md', sha: '', size: 5000, type: 'blob' },
            { path: 'bin/run', sha: '', size: 3, type: 'blob' },
            { path: 'link.md', sha: '', size: 4, type: 'blob', symlink: true },
        ]);
        expect(await f.fetchFile('o', 'r', sha, 'README.md')).toBe('# 안녕');
        expect(await f.fetchFile('o', 'r', sha, 'skills/a/SKILL.md')).toBe('x'.repeat(5000));
        expect(await f.fetchFile('o', 'r', sha, 'bin/run')).toBe('raw');
        await f.listTree('o', 'r', sha);
        expect(hosts()).toEqual(['github.com', 'codeload.github.com', 'raw.githubusercontent.com']);
        expect(calls[1]).toBe(`https://codeload.github.com/o/r/zip/${COMMIT}`);
    });

    it.each([
        ['main', COMMIT], ['feat/x', OTHER],
        ['v1', OTHER],      // 주석 태그는 태그 객체가 아니라 그 커밋
        ['both', OTHER],    // 브랜치가 태그보다 먼저
    ])('ref %s → 커밋', async (ref, commit) => {
        github({ refs: REFS });
        expect(await new GithubFetcher().resolveRef('o', 'r', ref)).toBe(commit);
        expect(hosts()).toEqual(['github.com']);
    });

    it('기본 브랜치 이름을 HEAD 와 함께 한 번에 읽는다', async () => {
        github({ refs: REFS });
        const f = new GithubFetcher();
        expect(await f.getDefaultBranch('o', 'r')).toBe('main');
        expect(await f.resolveRef('o', 'r', '')).toBe(COMMIT);
        expect(hosts()).toEqual(['github.com']);
    });

    it('이름이 비슷한 ref 는 같은 것이 아니다', async () => {
        github({ refs: REFS });
        await expect(new GithubFetcher().resolveRef('o', 'r', 'mai')).rejects.toThrow(/^REPO_NOT_FOUND/);
    });

    it.each([401, 404])('저장소가 없거나 비공개면(%i) API 에 묻지 않고 REPO_NOT_FOUND', async (status) => {
        github({ refs: status, api: API_TREE });
        await expect(new GithubFetcher().resolveRef('o', 'r', 'HEAD')).rejects.toThrow(/^REPO_NOT_FOUND/);
        expect(hosts()).toEqual(['github.com']);
    });

    it('빈 저장소는 기본 브랜치가 없다고 알린다', async () => {
        github({ refs: '' });
        await expect(new GithubFetcher().resolveRef('o', 'r', 'HEAD')).rejects.toThrow(/^NO_DEFAULT_BRANCH/);
    });

    it('없는 커밋의 압축본은 REPO_NOT_FOUND', async () => {
        github({ zip: 404, api: API_TREE });
        await expect(new GithubFetcher().listTree('o', 'r', OTHER)).rejects.toThrow(/^REPO_NOT_FOUND/);
        expect(hosts()).not.toContain('api.github.com');
    });

    it('앞자리만 적은 커밋도 그 커밋의 압축본이면 쓴다', async () => {
        github({});
        expect((await new GithubFetcher().listTree('o', 'r', 'ccccccc')).sha).toBe(COMMIT);
        github({ zip: zipOf({ a: 'b' }, `${COMMIT.slice(1)}z`) });
        await expect(new GithubFetcher().listTree('o', 'r', 'ccccccc')).rejects.toThrow(/^REPO_NOT_FOUND: \/repos/); // API 에 물었다
    });

    it.each<[string, Github]>([
        ['받지 못함', { zip: 503 }],
        ['다른 커밋', { zip: zipOf({ a: 'b' }, OTHER) }],
        ['커밋이 적히지 않은 zip', { zip: zipOf({ a: 'b' }, '') }],
        ['zip 이 아님', { zip: Buffer.from('<html>') }],
        ['잘린 zip', { zip: zipOf({ a: 'b' }).subarray(40) }],
        ['빠진 파일이 있는 압축본', { gitattributes: '/docs export-ignore\n' }],
    ])('압축본을 쓸 수 없으면 같은 커밋을 API 로 읽는다: %s', async (_name, g) => {
        github({ refs: REFS, api: API_TREE, raw: { 'api.md': 'api' }, ...g });
        const f = new GithubFetcher();
        const sha = await f.resolveRef('o', 'r', 'HEAD');
        expect((await f.listTree('o', 'r', sha)).entries.map((e) => e.path)).toEqual(['api.md']);
        expect(await f.fetchFile('o', 'r', sha, 'api.md')).toBe('api');
        expect(calls.filter((u) => u.startsWith('https://api.github.com'))).toEqual([`https://api.github.com/repos/o/r/git/trees/${COMMIT}?recursive=1`]);
    });

    it('상한보다 큰 저장소는 API 로 읽는다', async () => {
        limits.githubArchiveMaxBytes = 64;
        github({ refs: REFS, api: API_TREE });
        expect((await new GithubFetcher().listTree('o', 'r', COMMIT)).entries.map((e) => e.path)).toEqual(['api.md']);
    });

    it.each<[string, string | number]>([['서버 오류', 503], ['ref 목록이 아님', 'ERR access denied']])('ref 를 읽지 못하면 API 로 읽는다: %s', async (_name, refs) => {
        github({ refs, api: API_TREE });
        // 흉내 서버는 물은 ref 만 돌려주므로 오류 줄은 그대로 넣는다
        if (typeof refs === 'string') {
            const inner = global.fetch;
            global.fetch = jest.fn((url: string, init?: RequestInit) => (url.startsWith('https://github.com')
                ? Promise.resolve(new Response(refsBody(refs), { headers: { 'content-type': 'application/x-git-upload-pack-result' } }))
                : inner(url, init))) as unknown as typeof fetch;
        }
        expect(await new GithubFetcher().resolveRef('o', 'r', 'HEAD')).toBe(COMMIT);
    });

    it('크기 상한과 적힌 크기를 지킨다', async () => {
        github({ zip: zipOf({ 'big.md': 'x'.repeat(2000), 'bomb.md': { body: 'x'.repeat(100_000), claimedSize: 10 }, 'short.md': { body: 'x', stored: true, claimedSize: 50 } }) });
        const f = new GithubFetcher();
        await f.listTree('o', 'r', COMMIT);
        await expect(f.fetchFile('o', 'r', COMMIT, 'big.md', 1999)).rejects.toThrow(/^FILE_TOO_LARGE/);
        await expect(f.fetchFile('o', 'r', COMMIT, 'bomb.md', 1999)).rejects.toThrow(/^UPSTREAM_FETCH_FAIL: bomb.md — .*Cannot create a Buffer/);
        await expect(f.fetchFile('o', 'r', COMMIT, 'short.md', 1999)).rejects.toThrow(/^UPSTREAM_FETCH_FAIL: short.md — zip size/);
        await expect(f.fetchFile('o', 'r', COMMIT, 'none.md')).rejects.toThrow(/^UPSTREAM_FETCH_FAIL: 404/);
    });

    it('저장소 밖을 가리키는 이름은 목록에 넣지 않고, 파일이 너무 많으면 거절한다', async () => {
        github({ zip: zipOf({ '../x.md': 'a', '/etc/x': 'b', 'a/../../x': 'c', 'ok.md': 'd', 'a..b.md': 'e' }) });
        const f = new GithubFetcher();
        expect((await f.listTree('o', 'r', COMMIT)).entries.map((e) => e.path)).toEqual(['ok.md', 'a..b.md']);
        await expect(f.listTree('o', 'r', COMMIT, 1)).rejects.toThrow(/^REPO_TOO_LARGE/);
    });

    it('목록을 읽기 전의 파일 하나는 저장소를 받지 않고 읽는다', async () => {
        github({ raw: { 'marketplace.json': '{}' } });
        expect(await new GithubFetcher().fetchFile('o', 'r', COMMIT, 'marketplace.json')).toBe('{}');
        expect(hosts()).toEqual(['raw.githubusercontent.com']);
    });

    it('서버 공용 토큰은 공개 읽기에 실리지 않는다', async () => {
        process.env.GIT_INGEST_GITHUB_TOKEN = 'server-token';
        resetConfig();
        github({ refs: 401, api: API_TREE });
        await expect(new GithubFetcher().resolveRef('o', 'r', 'HEAD')).rejects.toThrow(/^REPO_NOT_FOUND/);
        expect((global.fetch as jest.Mock).mock.calls.every(([, init]) => !JSON.stringify(init?.headers ?? {}).includes('server-token'))).toBe(true);
    });

    it.each<[string, () => GithubFetcher]>([
        ['접근 토큰을 준 요청', () => new GithubFetcher({ accessToken: 'mine' })],
        ['공개 읽기를 끈 서버', () => { limits.githubArchiveMaxBytes = 0; return new GithubFetcher(); }],
    ])('%s 은 API 로만 읽는다', async (_name, make) => {
        github({ api: API_TREE });
        const f = make();
        const sha = await f.resolveRef('o', 'r', 'HEAD');
        expect((await f.listTree('o', 'r', sha)).entries.map((e) => e.path)).toEqual(['api.md']);
        expect(new Set(hosts())).toEqual(new Set(['api.github.com']));
    });
});
