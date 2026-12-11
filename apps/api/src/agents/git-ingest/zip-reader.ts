import { inflateRawSync } from 'node:zlib';
import { strFromU8 } from 'fflate';

// ZIP/ZIP64 레코드의 고정 크기와 필드 오프셋. 압축 데이터는 중앙 디렉터리의 크기로 읽는다.
const END = { sig: 0x06054b50, bytes: 22, entries: 10, size: 12, offset: 16, comment: 20 };
const LOCATOR = { sig: 0x07064b50, bytes: 20, offset: 8 };
const END64 = { sig: 0x06064b50, bytes: 56, entries: 32, size: 40, offset: 48 };
const CENTRAL = {
    sig: 0x02014b50, bytes: 46, flags: 8, method: 10, compressed: 20, original: 24,
    name: 28, extra: 30, comment: 32, local: 42,
};
const LOCAL = { sig: 0x04034b50, bytes: 30, name: 26, extra: 28 };
const EXTRA = { headerBytes: 4, size: 2, zip64: 1, integerBytes: 8 };
const MAX_ZIP_COMMENT_BYTES = 0xffff;
const ZIP64_SENTINEL = 0xffffffff;
const UTF8_NAME_FLAG = 0x0800;
const STORED = 0;
const DEFLATE = 8;

function invalidZip(detail = 'invalid zip data'): Error {
    return new Error(`ARCHIVE_INVALID: zip 해제 실패 — ${detail}`);
}

function hasRecord(zip: Buffer, at: number, record: { sig: number; bytes: number }, end = zip.length): boolean {
    return at >= 0 && at <= end - record.bytes && zip.readUInt32LE(at) === record.sig;
}

function readCentralDirectory(zip: Buffer) {
    let end = zip.length - END.bytes;
    const earliest = Math.max(0, end - MAX_ZIP_COMMENT_BYTES);
    while (end >= earliest) {
        if (hasRecord(zip, end, END) && end + END.bytes + zip.readUInt16LE(end + END.comment) <= zip.length) break;
        end--;
    }
    if (end < earliest) throw invalidZip();

    let entries = zip.readUInt16LE(end + END.entries);
    let size = zip.readUInt32LE(end + END.size);
    let start = zip.readUInt32LE(end + END.offset);
    const locator = end - LOCATOR.bytes;
    if (hasRecord(zip, locator, LOCATOR)) {
        const end64 = Number(zip.readBigUInt64LE(locator + LOCATOR.offset));
        if (hasRecord(zip, end64, END64, locator)) {
            entries = Number(zip.readBigUInt64LE(end64 + END64.entries));
            size = Number(zip.readBigUInt64LE(end64 + END64.size));
            start = Number(zip.readBigUInt64LE(end64 + END64.offset));
            end = end64;
        }
    }
    if (start + size > end || entries > size / CENTRAL.bytes) throw invalidZip();
    return { start, end: start + size, entries };
}

function readZip64Fields(zip: Buffer, at: number, end: number, fields: number[]): number[] {
    if (!fields.includes(ZIP64_SENTINEL)) return fields;
    while (at + EXTRA.headerBytes <= end) {
        const next = at + EXTRA.headerBytes + zip.readUInt16LE(at + EXTRA.size);
        if (next > end) break;
        if (zip.readUInt16LE(at) === EXTRA.zip64) {
            let cursor = at + EXTRA.headerBytes;
            return fields.map(value => {
                if (value !== ZIP64_SENTINEL) return value;
                if (cursor + EXTRA.integerBytes > next) throw invalidZip();
                const resolved = Number(zip.readBigUInt64LE(cursor));
                cursor += EXTRA.integerBytes;
                return resolved;
            });
        }
        at = next;
    }
    throw invalidZip();
}

function* readEntries(zip: Buffer, directory: ReturnType<typeof readCentralDirectory>) {
    let at = directory.start;
    for (let i = 0; i < directory.entries; i++) {
        if (!hasRecord(zip, at, CENTRAL, directory.end)) throw invalidZip();
        const nameStart = at + CENTRAL.bytes;
        const extra = nameStart + zip.readUInt16LE(at + CENTRAL.name);
        const extraEnd = extra + zip.readUInt16LE(at + CENTRAL.extra);
        const next = extraEnd + zip.readUInt16LE(at + CENTRAL.comment);
        if (next > directory.end) throw invalidZip();

        const [originalSize, compressedSize, local] = readZip64Fields(zip, extra, extraEnd, [
            zip.readUInt32LE(at + CENTRAL.original), zip.readUInt32LE(at + CENTRAL.compressed), zip.readUInt32LE(at + CENTRAL.local),
        ]);
        yield {
            nameStart, nameEnd: extra, originalSize, compressedSize, local,
            method: zip.readUInt16LE(at + CENTRAL.method), utf8: (zip.readUInt16LE(at + CENTRAL.flags) & UTF8_NAME_FLAG) !== 0,
        };
        at = next;
    }
}

/** fflate의 ZIP 유효성 검사가 filter보다 앞서므로 중앙 디렉터리에서 해제 예산을 먼저 검사한다. */
export function unpackZip(bytes: Uint8Array, maxTotalBytes: number): Record<string, Uint8Array> {
    const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const directory = readCentralDirectory(zip);
    let remaining = maxTotalBytes;
    for (const { originalSize, compressedSize } of readEntries(zip, directory)) {
        // 경로 필터에서 나중에 버릴 엔트리와 비압축 엔트리도 해제 예산에 넣는다.
        remaining -= Math.max(originalSize, compressedSize);
        if (!(remaining >= 0)) throw new Error(`ARCHIVE_TOO_LARGE: 해제 총 크기 > ${maxTotalBytes} (압축 폭탄 의심)`);
    }

    const files: Record<string, Uint8Array> = Object.create(null);
    for (const entry of readEntries(zip, directory)) {
        const { local, compressedSize, originalSize, method } = entry;
        if (!hasRecord(zip, local, LOCAL, directory.start)) throw invalidZip();
        const start = local + LOCAL.bytes + zip.readUInt16LE(local + LOCAL.name) + zip.readUInt16LE(local + LOCAL.extra);
        const end = start + compressedSize;
        if (end > directory.start) throw invalidZip();
        const input = zip.subarray(start, end);

        try {
            let output: Uint8Array;
            if (method === STORED) output = input;
            // zlib은 선언보다 긴 출력을 잘라서 돌려주지 않고 상한에서 오류를 낸다.
            else if (method === DEFLATE) output = inflateRawSync(input, { maxOutputLength: Math.max(1, originalSize) });
            else throw new Error(`unknown compression type ${method}`);
            if (output.byteLength !== originalSize) throw new Error('uncompressed size mismatch');
            const name = strFromU8(zip.subarray(entry.nameStart, entry.nameEnd), !entry.utf8);
            // 작은 파일 하나 때문에 원본 ZIP이나 zlib의 전체 청크가 남지 않게 한다.
            files[name] = output.buffer.byteLength === output.byteLength ? output : Uint8Array.from(output);
        } catch (e) {
            throw invalidZip(e instanceof Error ? e.message : String(e));
        }
    }
    return files;
}
