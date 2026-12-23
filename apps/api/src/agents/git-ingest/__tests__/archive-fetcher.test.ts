import { zipSync, strToU8 } from 'fflate';
import { ArchiveFetcher, isArchiveUrl, archivePseudoRepo } from '../archive-fetcher';
import { safeFetch } from '../../../security/ssrf-guard';

jest.mock('../../../security/ssrf-guard', () => ({ safeFetch: jest.fn() }));

const LIMITS = { maxArchiveBytes: 1024 * 1024, maxEntries: 100, maxTotalBytes: 5 * 1024 * 1024, timeoutMs: 5_000 };
const ZIP_CENTRAL_SIGNATURE = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
const ZIP_CENTRAL_ORIGINAL_SIZE = 24;

function setFirstZipEntryOriginalSize(zip: Uint8Array, size: number) {
    const central = Buffer.from(zip).indexOf(ZIP_CENTRAL_SIGNATURE);
    new DataView(zip.buffer, zip.byteOffset, zip.byteLength).setUint32(central + ZIP_CENTRAL_ORIGINAL_SIZE, size, true);
}

function mockZipResponse(files: Record<string, string>, contentLength?: number) {
    const zipped = zipSync(Object.fromEntries(Object.entries(files).map(([p, c]) => [p, strToU8(c)])));
    mockBody(zipped, { 'content-length': String(contentLength ?? zipped.byteLength) });
    return zipped;
}

function mockBody(body: Uint8Array | ReadableStream, headers: Record<string, string> = {}, status = 200) {
    (safeFetch as jest.Mock).mockResolvedValueOnce(new Response(body as BodyInit, { status, headers }));
}

describe('ArchiveFetcher — https 만', () => {
    it.each(['http://example.com/ext.zip', ' HTTP://example.com/ext.zip?token=abc'])('%s 는 요청하지 않고 거절한다(주소의 접근 값은 오류에 싣지 않는다)', async (url) => {
        (safeFetch as jest.Mock).mockClear();
        const err = await new ArchiveFetcher(url, LIMITS).listTree('x', 'y', 'z').then(() => null, (e: Error) => e);
        expect(err?.message).toMatch(/^ARCHIVE_HTTPS_REQUIRED: .*https/);
        expect(err?.message).not.toContain('token=abc');
        expect(safeFetch).not.toHaveBeenCalled();
    });
});

describe('isArchiveUrl / archivePseudoRepo', () => {
    it('.zip URL 판별 (query 허용, git URL 은 미판별)', () => {
        expect(isArchiveUrl('https://example.com/ext.zip')).toBe(true);
        expect(isArchiveUrl('https://example.com/ext.zip?token=abc')).toBe(true);
        expect(isArchiveUrl('https://github.com/owner/repo')).toBe(false);
        expect(isArchiveUrl('owner/repo')).toBe(false);
        expect(isArchiveUrl('ftp://example.com/ext.zip')).toBe(false);
    });

    it('pseudo repo 는 URL 별 안정 값', () => {
        const a = archivePseudoRepo('https://example.com/ext.zip');
        expect(a.owner).toBe('archive');
        expect(archivePseudoRepo('https://example.com/ext.zip')).toEqual(a);
        expect(archivePseudoRepo('https://example.com/other.zip')).not.toEqual(a);
    });
});

describe('ArchiveFetcher', () => {
    beforeEach(() => jest.clearAllMocks());

    it('listTree/fetchFile — 공통 최상위 디렉토리 1겹 제거', async () => {
        mockZipResponse({
            'my-ext-main/plugin.json': '{"name":"p","version":"1.0.0"}',
            'my-ext-main/skills/a/SKILL.md': '---\nname: a\ndescription: d\n---\nbody text here',
        });
        const f = new ArchiveFetcher('https://example.com/ext.zip', LIMITS);
        const tree = await f.listTree('x', 'y', 'z');
        expect(tree.entries.map(e => e.path).sort()).toEqual(['plugin.json', 'skills/a/SKILL.md']);
        const content = await f.fetchFile('x', 'y', 'z', 'plugin.json');
        expect(JSON.parse(content).name).toBe('p');
    });

    it('resolveRef — 아카이브 sha256 (64 hex), 반복 호출 시 재다운로드 없음', async () => {
        mockZipResponse({ 'plugin.json': '{}' });
        const f = new ArchiveFetcher('https://example.com/ext.zip', LIMITS);
        const sha1 = await f.resolveRef('x', 'y', 'HEAD');
        const sha2 = await f.resolveRef('x', 'y', 'HEAD');
        expect(sha1).toMatch(/^[a-f0-9]{64}$/);
        expect(sha1).toBe(sha2);
        expect((safeFetch as jest.Mock).mock.calls.length).toBe(1);
    });

    it('zip-slip 엔트리 제외', async () => {
        mockZipResponse({
            'plugin.json': '{}',
            '../evil.txt': 'x',
        });
        const f = new ArchiveFetcher('https://example.com/ext.zip', LIMITS);
        const tree = await f.listTree('x', 'y', 'z');
        expect(tree.entries.map(e => e.path)).toEqual(['plugin.json']);
    });

    it('content-length 상한 초과 → ARCHIVE_TOO_LARGE', async () => {
        mockZipResponse({ 'plugin.json': '{}' }, LIMITS.maxArchiveBytes + 1);
        const f = new ArchiveFetcher('https://example.com/ext.zip', LIMITS);
        await expect(f.resolveRef('x', 'y', 'HEAD')).rejects.toThrow('ARCHIVE_TOO_LARGE');
    });

    it('없는 파일 → ARCHIVE_FILE_NOT_FOUND, 파일 크기 상한 → ARCHIVE_FILE_TOO_LARGE', async () => {
        mockZipResponse({ 'plugin.json': '{"name":"p"}' });
        const f = new ArchiveFetcher('https://example.com/ext.zip', LIMITS);
        await expect(f.fetchFile('x', 'y', 'z', 'nope.json')).rejects.toThrow('ARCHIVE_FILE_NOT_FOUND');
        await expect(f.fetchFile('x', 'y', 'z', 'plugin.json', 3)).rejects.toThrow('ARCHIVE_FILE_TOO_LARGE');
    });

    it('HTTP 실패 → ARCHIVE_FETCH_FAIL — 주소의 ?… 은 싣지 않는다', async () => {
        mockBody(new Uint8Array(0), {}, 404);
        const f = new ArchiveFetcher('https://example.com/ext.zip?token=abc', LIMITS);
        await expect(f.resolveRef('x', 'y', 'HEAD')).rejects.toThrow(/^ARCHIVE_FETCH_FAIL: 404 https:\/\/example\.com\/ext\.zip$/);
    });

    it('내려받는 시간에 상한이 있다', async () => {
        const signal = new AbortController().signal;
        const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(signal);
        mockZipResponse({ 'plugin.json': '{}' });
        await new ArchiveFetcher('https://example.com/ext.zip', { ...LIMITS, timeoutMs: 1_234 }).resolveRef('x', 'y', 'HEAD');
        expect(timeout).toHaveBeenCalledWith(1_234);
        expect((safeFetch as jest.Mock).mock.calls[0][1].signal).toBe(signal);
        timeout.mockRestore();
    });

    it('크기를 밝히지 않고 보내도 상한에서 끊는다', async () => {
        const chunk = 64 * 1024;
        let sent = 0;
        let cancelled = false;
        mockBody(new ReadableStream({ pull(c) { sent += chunk; c.enqueue(new Uint8Array(chunk)); }, cancel() { cancelled = true; } }));
        await expect(new ArchiveFetcher('https://example.com/ext.zip', LIMITS).resolveRef('x', 'y', 'HEAD')).rejects.toThrow('ARCHIVE_TOO_LARGE');
        expect([sent <= LIMITS.maxArchiveBytes + 2 * chunk, cancelled]).toEqual([true, true]);
    });

    it('풀기 전에 적힌 크기로 거른다 — 압축 폭탄을 메모리에 풀지 않는다', async () => {
        const zipped = zipSync({ 'plugin.json': strToU8('{}') });
        setFirstZipEntryOriginalSize(zipped, LIMITS.maxTotalBytes + 1);
        mockBody(zipped);
        await expect(new ArchiveFetcher('https://example.com/ext.zip', LIMITS).resolveRef('x', 'y', 'HEAD')).rejects.toThrow(/^ARCHIVE_TOO_LARGE: 해제 총 크기/);
    });

    it('압축하지 않은 엔트리는 원래 크기를 작게 적어도 담긴 크기로 센다', async () => {
        // 버릴 엔트리라도 풀면 메모리를 쓴다
        const zipped = zipSync({ '../big.txt': [strToU8('x'.repeat(5000)), { level: 0 }], 'plugin.json': strToU8('{}') });
        setFirstZipEntryOriginalSize(zipped, 0);
        mockBody(zipped);
        await expect(new ArchiveFetcher('https://example.com/ext.zip', { ...LIMITS, maxTotalBytes: 4000 }).resolveRef('x', 'y', 'HEAD')).rejects.toThrow(/^ARCHIVE_TOO_LARGE: 해제 총 크기/);
    });

    it('DEFLATE 엔트리의 실제 해제 크기가 적힌 크기보다 크면 잘라서 설치하지 않는다', async () => {
        const zipped = zipSync({ 'plugin.json': strToU8('{"name":"p"}') });
        setFirstZipEntryOriginalSize(zipped, strToU8('{}').byteLength);
        mockBody(zipped);
        await expect(new ArchiveFetcher('https://example.com/ext.zip', LIMITS).resolveRef('x', 'y', 'HEAD')).rejects.toThrow(/^ARCHIVE_INVALID:/);
    });
});
