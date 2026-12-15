/**
 * GitHub 저장소 압축본(zip)의 파일 목록과 내용 — 네트워크 없음.
 *
 * 커밋은 GitHub 이 zip 주석에 적은 값이다. 목록은 중앙 디렉터리에서 읽고(심링크 표시가 거기에만 있다), 내용은 달라고 한
 * 파일만 푼다 — 저장소 전체를 메모리에 펼치지 않는다.
 *
 * @module agents/git-ingest/github-archive
 */
import { inflateRawSync } from 'zlib';
import type { TreeEntry } from './git-fetcher';

const COMMIT_RE = /^[0-9a-f]{40}$/;

// zip 형식: 파일 끝의 끝 레코드 → 중앙 디렉터리(항목마다 이름·크기·자리) → 항목마다 로컬 헤더와 내용
const END = { SIGNATURE: 0x06054b50, BYTES: 22, ZIP64_COUNT: 0xffff } as const;
const CENTRAL = { SIGNATURE: 0x02014b50, BYTES: 46 } as const;
const LOCAL_BYTES = 30;
const METHOD = { STORED: 0, DEFLATED: 8 } as const;
const MODE = { TYPE: 0o170000, SYMLINK: 0o120000 } as const;

interface PackedFile { at: number; packed: number; size: number; method: number }

export class GithubArchive {
    readonly entries: TreeEntry[] = [];
    private readonly files = new Map<string, PackedFile>();

    private constructor(private readonly zip: Buffer, readonly commit: string) {}

    /** 커밋이 적힌 zip 이 아니면(형식이 깨졌거나 항목이 65,534개를 넘어도) null */
    static parse(bytes: Uint8Array): GithubArchive | null {
        const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        try {
            const commit = zip.toString('latin1', zip.length - 40);
            const end = zip.length - 40 - END.BYTES;
            if (!COMMIT_RE.test(commit) || zip.readUInt32LE(end) !== END.SIGNATURE || zip.readUInt16LE(end + 20) !== commit.length) return null;
            const archive = new GithubArchive(zip, commit);
            return archive.readDirectory(zip.readUInt32LE(end + 16), zip.readUInt16LE(end + 10)) ? archive : null;
        } catch {
            return null; // 레코드가 파일 밖을 가리킨다
        }
    }

    private readDirectory(start: number, count: number): boolean {
        if (count === END.ZIP64_COUNT) return false;
        let at = start;
        for (let i = 0; i < count; i++) {
            if (this.zip.readUInt32LE(at) !== CENTRAL.SIGNATURE) return false;
            const nameBytes = this.zip.readUInt16LE(at + 28);
            const name = this.zip.toString('utf8', at + CENTRAL.BYTES, at + CENTRAL.BYTES + nameBytes);
            // 맨 위 폴더(저장소-커밋)를 뗀다 — 폴더 항목은 `/` 로 끝난다
            const path = name.slice(name.indexOf('/') + 1);
            if (path && !path.endsWith('/') && !path.startsWith('/') && !path.split('/').includes('..')) {
                const size = this.zip.readUInt32LE(at + 24);
                const symlink = ((this.zip.readUInt32LE(at + 38) >>> 16) & MODE.TYPE) === MODE.SYMLINK;
                this.entries.push({ path, sha: '', size, type: 'blob', ...(symlink ? { symlink: true } : {}) });
                this.files.set(path, { at: this.zip.readUInt32LE(at + 42), packed: this.zip.readUInt32LE(at + 20), size, method: this.zip.readUInt16LE(at + 10) });
            }
            at += CENTRAL.BYTES + nameBytes + this.zip.readUInt16LE(at + 30) + this.zip.readUInt16LE(at + 32);
        }
        return true;
    }

    /** 파일 하나의 본문 — 오류 머리는 GitFetcher.fetchFile 과 같다 */
    text(path: string, maxBytes: number): string {
        return this.bytes(path, maxBytes).toString('utf8');
    }

    /** 파일 하나의 바이트 그대로(바이너리 안전) */
    bytes(path: string, maxBytes: number): Buffer {
        const file = this.files.get(path);
        if (!file) throw new Error(`UPSTREAM_FETCH_FAIL: 404 ${path}`);
        if (file.size > maxBytes) throw new Error(`FILE_TOO_LARGE: ${file.size} > ${maxBytes} (${path})`);
        try {
            return this.unpack(file);
        } catch (e) {
            throw new Error(`UPSTREAM_FETCH_FAIL: ${path} — ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    private unpack(file: PackedFile): Buffer {
        const start = file.at + LOCAL_BYTES + this.zip.readUInt16LE(file.at + 26) + this.zip.readUInt16LE(file.at + 28);
        const packed = this.zip.subarray(start, start + file.packed);
        if (file.method !== METHOD.STORED && file.method !== METHOD.DEFLATED) throw new Error(`zip method ${file.method}`);
        // 적힌 크기보다 많이 풀리면 멈춘다
        const content = file.method === METHOD.STORED ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, file.size) });
        if (content.length !== file.size) throw new Error(`zip size ${content.length} ≠ ${file.size}`);
        return content;
    }
}
