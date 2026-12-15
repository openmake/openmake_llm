/**
 * 동봉 파일 펼치기 — DB 의 파일을 해시를 확인하며 호스트 폴더에 펼치고, 다시 쓰고, 정리한다(임시 폴더에서 실제 파일로).
 */
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { bundleDigest, sha256Hex } from '../../../runtime-ports/mcp-bundle';
import { bundleDirFor, materializeServerBundle, removeServerBundle, sweepOrphanBundles } from '../bundle-files';

interface Row { rel_path: string; sha256: string; size: number; content: Buffer }

const fileRow = (rel: string, content: Buffer | string): Row => {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
    return { rel_path: rel, sha256: sha256Hex(buf), size: buf.length, content: buf };
};

/** mcp_servers(manifest_meta)·mcp_server_files 만 흉내 내는 DB */
function fakeDb(servers: Record<string, Row[]>, meta: Record<string, unknown> = {}) {
    const query = jest.fn(async (sql: string, params: unknown[]) => {
        if (/FROM mcp_servers WHERE id/.test(sql)) {
            const id = params[0] as string;
            const rows = servers[id];
            if (!rows) return { rows: [] };
            const refs = rows.map((r) => ({ path: r.rel_path, sha256: r.sha256, size: r.size }));
            return { rows: [{ manifest_meta: meta[id] ?? { bundle: { digest: bundleDigest(refs), script: 'server.mjs', fileCount: rows.length, totalBytes: 0 } } }] };
        }
        if (/SELECT DISTINCT server_id/.test(sql)) return { rows: Object.keys(servers).map((id) => ({ id })) };
        if (/FROM mcp_server_files/.test(sql)) {
            const rows = servers[params[0] as string] ?? [];
            return { rows: /content/.test(sql) ? rows : rows.map(({ content: _c, ...r }) => r) };
        }
        throw new Error(`unexpected SQL: ${sql}`);
    });
    return { query } as unknown as Parameters<typeof materializeServerBundle>[1]['db'] & { query: jest.Mock };
}

const BINARY = Buffer.from([0x00, 0xff, 0x10, 0x80, 0x7f]);
let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-bundles-test-')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

const ROWS = (): Row[] => [fileRow('server.mjs', 'console.log("hi")'), fileRow('lib/util.js', 'module.exports = 1'), fileRow('assets/blob.bin', BINARY)];

describe('materializeServerBundle', () => {
    it('펼친다 — 바이트 그대로, 읽기 전용 파일, 지문 이름의 폴더', async () => {
        const db = fakeDb({ 'mcp-a': ROWS() });
        const dir = await materializeServerBundle('mcp-a', { db, root });
        expect(dir).toBe(await fs.realpath(path.join(root, 'mcp-a', bundleDigest(ROWS().map((r) => ({ path: r.rel_path, sha256: r.sha256, size: r.size }))))));
        expect(await fs.readFile(path.join(dir!, 'assets/blob.bin'))).toEqual(BINARY);
        expect(await fs.readFile(path.join(dir!, 'lib/util.js'), 'utf8')).toBe('module.exports = 1');
        expect((await fs.stat(path.join(dir!, 'server.mjs'))).mode & 0o777).toBe(0o444);
    });

    const modeIn = (dir: string) => async (rel: string): Promise<number> => (await fs.lstat(path.join(dir, rel))).mode & 0o777;

    it('umask 와 상관없이 폴더 0755·파일 0444 — 앱 계정과 uid 가 다른 컨테이너 계정도 읽는다', async () => {
        const previous = process.umask(0o077);
        try {
            const mode = modeIn((await materializeServerBundle('mcp-a', { db: fakeDb({ 'mcp-a': ROWS() }), root }))!);
            for (const d of ['', 'lib', 'assets']) expect([d, await mode(d)]).toEqual([d, 0o755]);
            for (const f of ['server.mjs', 'lib/util.js', 'assets/blob.bin']) expect([f, await mode(f)]).toEqual([f, 0o444]);
        } finally {
            process.umask(previous);
        }
    });

    it('권한이 다른 펼친 폴더는 재사용하지 않고 다시 만든다', async () => {
        const db = fakeDb({ 'mcp-a': ROWS() });
        const dir = (await materializeServerBundle('mcp-a', { db, root }))!;
        const mode = modeIn(dir);
        const contentReads = () => db.query.mock.calls.filter(([sql]) => /SELECT rel_path, sha256, size, content/.test(String(sql))).length;
        await fs.chmod(path.join(dir, 'lib'), 0o700);
        await materializeServerBundle('mcp-a', { db, root });
        expect(contentReads()).toBe(2);
        expect(await mode('lib')).toBe(0o755);
        await fs.chmod(path.join(dir, 'server.mjs'), 0o400);
        await materializeServerBundle('mcp-a', { db, root });
        expect(contentReads()).toBe(3);
        expect(await mode('server.mjs')).toBe(0o444);
    });

    it('동봉 파일이 없는 서버는 null', async () => {
        expect(await materializeServerBundle('mcp-none', { db: fakeDb({}), root })).toBeNull();
    });

    it('있던 폴더는 확인해 재사용하고, 바뀌었으면 다시 만든다', async () => {
        const db = fakeDb({ 'mcp-a': ROWS() });
        const dir = (await materializeServerBundle('mcp-a', { db, root }))!;
        const contentReads = () => db.query.mock.calls.filter(([sql]) => /SELECT rel_path, sha256, size, content/.test(String(sql))).length;
        expect(contentReads()).toBe(1);
        await materializeServerBundle('mcp-a', { db, root });
        expect(contentReads()).toBe(1);
        // 디스크의 파일을 누가 바꿨다 — 버리고 DB 에서 다시
        const target = path.join(dir, 'lib/util.js');
        await fs.chmod(target, 0o644);
        await fs.writeFile(target, 'tampered');
        await materializeServerBundle('mcp-a', { db, root });
        expect(contentReads()).toBe(2);
        expect(await fs.readFile(target, 'utf8')).toBe('module.exports = 1');
        // 모르는 파일이 생겨도
        await fs.writeFile(path.join(dir, 'extra.js'), 'x');
        await materializeServerBundle('mcp-a', { db, root });
        expect(contentReads()).toBe(3);
        await expect(fs.stat(path.join(dir, 'extra.js'))).rejects.toThrow();
    });

    it('내용이 바뀌면(업데이트) 새 지문 폴더를 만들고 예전 폴더를 지운다', async () => {
        const servers = { 'mcp-a': ROWS() };
        const old = (await materializeServerBundle('mcp-a', { db: fakeDb(servers), root }))!;
        servers['mcp-a'] = [fileRow('server.mjs', 'console.log("v2")')];
        const next = (await materializeServerBundle('mcp-a', { db: fakeDb(servers), root }))!;
        expect(next).not.toBe(old);
        await expect(fs.stat(old)).rejects.toThrow();
        expect(await fs.readFile(path.join(next, 'server.mjs'), 'utf8')).toBe('console.log("v2")');
    });

    it('DB 내용이 해시와 다르면 펼치지 않는다', async () => {
        const rows = ROWS();
        rows[1] = { ...rows[1], content: Buffer.from('other') };
        const db = fakeDb({ 'mcp-a': rows }, { 'mcp-a': { bundle: { digest: bundleDigest(ROWS().map((r) => ({ path: r.rel_path, sha256: r.sha256, size: r.size }))), script: 'server.mjs' } } });
        await expect(materializeServerBundle('mcp-a', { db, root })).rejects.toThrow(/MCP_BUNDLE_INVALID/);
        expect(await fs.readdir(path.join(root, 'mcp-a'))).toEqual([]);
    });

    it('설치 기록의 지문과 파일 목록이 다르면 거절', async () => {
        const db = fakeDb({ 'mcp-a': ROWS() }, { 'mcp-a': { bundle: { digest: 'e'.repeat(64), script: 'server.mjs' } } });
        await expect(materializeServerBundle('mcp-a', { db, root })).rejects.toThrow(/MCP_BUNDLE_INVALID/);
    });

    it('서버 폴더가 뿌리 밖을 가리키는 링크면 거절한다(realpath)', async () => {
        const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-outside-'));
        try {
            await fs.symlink(outside, path.join(root, 'mcp-a'));
            await expect(materializeServerBundle('mcp-a', { db: fakeDb({ 'mcp-a': ROWS() }), root })).rejects.toThrow(/MCP_BUNDLE_PATH_ESCAPE/);
            expect(await fs.readdir(outside)).toEqual([]);
        } finally {
            await fs.rm(outside, { recursive: true, force: true });
        }
    });
});

describe('bundleDirFor — 연결할 서버의 펼친 폴더', () => {
    const digest = () => bundleDigest(ROWS().map((r) => ({ path: r.rel_path, sha256: r.sha256, size: r.size })));

    it('`${CLAUDE_PLUGIN_ROOT}` 를 쓰지 않으면 DB 를 보지 않고 null', async () => {
        const db = fakeDb({ 'mcp-a': ROWS() });
        expect(await bundleDirFor({ id: 'mcp-a', command: 'npx', args: ['-y', 'some-mcp@1.0.0'], env: { A: 'b' } }, { db, root })).toBeNull();
        expect(db.query).not.toHaveBeenCalled();
        expect(await fs.readdir(root)).toEqual([]);
    });

    it.each<[string, { args: string[]; env?: Record<string, string> }]>([
        ['인자', { args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs', '--agent', 'x'] }],
        ['env', { args: ['x.mjs'], env: { CONF: '${CLAUDE_PLUGIN_ROOT}/conf.json' } }],
    ])('%s 에서 쓰면 동봉 파일을 펼친 폴더', async (_t, spec) => {
        const dir = await bundleDirFor({ id: 'mcp-a', command: 'node', ...spec }, { db: fakeDb({ 'mcp-a': ROWS() }), root });
        expect(dir).toBe(await fs.realpath(path.join(root, 'mcp-a', digest())));
    });
});

describe('정리', () => {
    it('서버 폴더를 지운다 — 링크면 링크만', async () => {
        await materializeServerBundle('mcp-a', { db: fakeDb({ 'mcp-a': ROWS() }), root });
        await removeServerBundle('mcp-a', root);
        expect(await fs.readdir(root)).toEqual([]);
        const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-outside-'));
        try {
            await fs.writeFile(path.join(outside, 'keep.txt'), 'x');
            await fs.symlink(outside, path.join(root, 'mcp-b'));
            await removeServerBundle('mcp-b', root);
            expect(await fs.readdir(outside)).toEqual(['keep.txt']);
            expect(await fs.readdir(root)).toEqual([]);
        } finally {
            await fs.rm(outside, { recursive: true, force: true });
        }
    });

    it('부팅 스윕 — DB 에 없는 서버의 폴더만 지운다', async () => {
        const servers = { 'mcp-a': ROWS(), 'mcp-b': ROWS() };
        await materializeServerBundle('mcp-a', { db: fakeDb(servers), root });
        await materializeServerBundle('mcp-b', { db: fakeDb(servers), root });
        expect(await sweepOrphanBundles({ db: fakeDb({ 'mcp-a': ROWS() }), root })).toBe(1);
        expect(await fs.readdir(root)).toEqual(['mcp-a']);
    });
});
