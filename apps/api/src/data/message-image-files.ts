/**
 * 사용자 메시지 첨부 이미지의 파일 계층(225, 2026-12-05) — 경로 해석·디코드·쓰기·복제 링크·삭제·스윕 목록. DB 는 모른다
 * (메시지 행과 묶는 일은 data/message-images).
 *
 * 배치: `<root>/<세션 소유자 id>/<세션 id>/<file>`. 소유자별로 묶어 계정 삭제는 디렉토리 하나를, 세션별로 묶어 대화 삭제·보존
 * 정리는 세션 디렉토리 하나를 지운다. 루트는 공개 정적 root(`/generated`) 밖이다 — 내려주기는 인증된 라우트만 한다.
 * 경로 성분(소유자 id·세션 id·파일명)은 좁은 패턴만 받고, 읽을 때는 realpath 로 디렉토리 밖·심링크 탈출을 막는다.
 *
 * @module data/message-image-files
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { CHAT_MESSAGE_IMAGES, FILE_ATTACH_LIMITS } from '../config/runtime-limits';
import { sniffRasterImageMime } from '../utils/image-mime';
import { MESSAGE_IMAGE_FILE_PATTERN, type MessageImageRef } from './message-image-refs';

export interface DecodedImage {
    bytes: Buffer;
    mime: string;
    ext: string;
}

/** 디렉토리 이름으로 쓰는 id(사용자 id·세션 uuid) — 이 밖의 값은 저장하지 않는다 */
const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

export function resolveMessageImagesRoot(): string {
    const dir = CHAT_MESSAGE_IMAGES.DIR;
    return dir ? path.resolve(dir) : path.resolve(process.cwd(), 'data/chat-message-images');
}

/** 세션 디렉토리 — 소유자 id·세션 id 가 안전한 이름이 아니면 null(저장도 읽기도 하지 않는다) */
export function sessionImageDir(ownerUserId: string | null | undefined, sessionId: string): string | null {
    if (!ownerUserId || !SAFE_SEGMENT.test(ownerUserId) || !SAFE_SEGMENT.test(sessionId)) return null;
    return path.join(resolveMessageImagesRoot(), ownerUserId, sessionId);
}

function userImageDir(ownerUserId: string): string | null {
    return SAFE_SEGMENT.test(ownerUserId) ? path.join(resolveMessageImagesRoot(), ownerUserId) : null;
}

/** 한 장의 원본 바이트 상한 — 첨부 dataURL 상한(base64 = 원본의 4/3)과 같은 값 */
export function maxStoredImageBytes(): number {
    return Math.floor(FILE_ATTACH_LIMITS.MAX_IMAGE_DATAURL_CHARS * 3 / 4);
}

/**
 * data URL·raw base64 → 저장할 바이트. 저장하지 않을 입력은 null — 주소·base64 가 아닌 data URL·빈 값·상한 초과·
 * 바이트로 확인한 형식이 저장 허용(래스터) 밖(svg 등). 선언된 MIME 은 믿지 않는다.
 */
export function decodeStorableImage(img: string): DecodedImage | null {
    let b64: string;
    if (img.startsWith('data:')) {
        const comma = img.indexOf(',');
        if (comma < 0 || !/;base64$/i.test(img.slice(0, comma))) return null;
        b64 = img.slice(comma + 1);
    } else if (SCHEME_RE.test(img)) {
        return null;
    } else {
        b64 = img;
    }
    const max = maxStoredImageBytes();
    // 디코드 전에 길이로 거른다(base64 4글자 = 3바이트)
    if (b64.length === 0 || Math.floor(b64.length / 4) * 3 > max + 3) return null;
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length === 0 || bytes.length > max) return null;
    const mime = sniffRasterImageMime(bytes);
    const ext = mime ? CHAT_MESSAGE_IMAGES.STORABLE_TYPES[mime] : undefined;
    return mime && ext ? { bytes, mime, ext } : null;
}

/** 파일을 지운다 — 없으면 넘어가고, 실패는 던지지 않는다 */
async function unlinkQuiet(abs: string): Promise<void> {
    await fs.promises.unlink(abs).catch(() => undefined);
}

/** 세션 디렉토리에 새 파일로 쓴다. 중간에 실패하면 이번에 쓴 파일을 지우고 던진다 */
export async function writeSessionImageFiles(dir: string, images: readonly DecodedImage[]): Promise<MessageImageRef[]> {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    const written: MessageImageRef[] = [];
    try {
        for (const img of images) {
            const file = `${crypto.randomBytes(16).toString('hex')}.${img.ext}`;
            await fs.promises.writeFile(path.join(dir, file), img.bytes, { flag: 'wx', mode: 0o600 });
            written.push({ file, mime: img.mime, sizeBytes: img.bytes.length, sha256: crypto.createHash('sha256').update(img.bytes).digest('hex') });
        }
    } catch (err) {
        await removeSessionImageFiles(dir, written.map((w) => w.file));
        throw err;
    }
    return written;
}

/** 이름이 맞는 파일만 지운다 — 던지지 않는다 */
export async function removeSessionImageFiles(dir: string, files: readonly string[]): Promise<void> {
    for (const f of files) if (MESSAGE_IMAGE_FILE_PATTERN.test(f)) await unlinkQuiet(path.join(dir, f));
}

/** 읽을 실파일 — 디렉토리 밖·심링크 탈출·일반 파일 아님은 null */
export function resolveSessionImageFile(ownerUserId: string | null | undefined, sessionId: string, file: string): string | null {
    const dir = sessionImageDir(ownerUserId, sessionId);
    if (!dir || !MESSAGE_IMAGE_FILE_PATTERN.test(file)) return null;
    try {
        const real = fs.realpathSync(path.join(dir, file));
        if (!real.startsWith(fs.realpathSync(dir) + path.sep)) return null;
        return fs.statSync(real).isFile() ? real : null;
    } catch {
        return null;
    }
}

/**
 * 복제(clone)한 세션으로 파일을 잇는다 — 하드 링크(같은 inode, 한쪽을 지워도 다른 쪽은 남는다), 안 되면 복사.
 * 원본이 없는 파일은 missing 으로 돌려준다(그 장은 다시 연 대화에서 404). 던지지 않는다.
 */
export async function linkSessionImageFiles(srcDir: string, dstDir: string, files: readonly string[]): Promise<{ linked: number; missing: string[]; failed: string[] }> {
    const missing: string[] = [];
    const failed: string[] = [];
    let linked = 0;
    if (files.length === 0) return { linked, missing, failed };
    try {
        await fs.promises.mkdir(dstDir, { recursive: true, mode: 0o700 });
    } catch {
        return { linked, missing, failed: [...files] };
    }
    for (const f of files) {
        if (!MESSAGE_IMAGE_FILE_PATTERN.test(f)) { failed.push(f); continue; }
        const src = path.join(srcDir, f);
        const dst = path.join(dstDir, f);
        try {
            await fs.promises.link(src, dst);
            linked += 1;
        } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === 'EEXIST') { linked += 1; continue; }
            if (code === 'ENOENT') { missing.push(f); continue; }
            try {
                await fs.promises.copyFile(src, dst, fs.constants.COPYFILE_EXCL);
                linked += 1;
            } catch {
                failed.push(f);
            }
        }
    }
    return { linked, missing, failed };
}

/** 세션 디렉토리를 통째로 지운다 — 이름이 안전하지 않거나 없으면 아무것도 하지 않는다. 실패는 던진다(호출자가 로그) */
export async function removeSessionImageDir(ownerUserId: string | null | undefined, sessionId: string): Promise<boolean> {
    const dir = sessionImageDir(ownerUserId, sessionId);
    if (!dir) return false;
    await fs.promises.rm(dir, { recursive: true, force: true });
    return true;
}

/** 소유자 디렉토리를 통째로 지운다(계정 삭제). 실패는 던진다 */
export async function removeUserImageDir(ownerUserId: string): Promise<boolean> {
    const dir = userImageDir(ownerUserId);
    if (!dir) return false;
    await fs.promises.rm(dir, { recursive: true, force: true });
    return true;
}

export interface SessionImageDirEntry {
    ownerUserId: string;
    sessionId: string;
    dir: string;
    mtimeMs: number;
}

/** 스윕용 — 루트 아래 `<소유자>/<세션>` 디렉토리 목록. 이름이 안전하지 않은 항목은 건너뛴다(건드리지 않는다) */
export function listSessionImageDirs(): SessionImageDirEntry[] {
    const root = resolveMessageImagesRoot();
    const out: SessionImageDirEntry[] = [];
    let owners: fs.Dirent[];
    try { owners = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
    for (const o of owners) {
        if (!o.isDirectory() || !SAFE_SEGMENT.test(o.name)) continue;
        let sessions: fs.Dirent[];
        try { sessions = fs.readdirSync(path.join(root, o.name), { withFileTypes: true }); } catch { continue; }
        for (const s of sessions) {
            if (!s.isDirectory() || !SAFE_SEGMENT.test(s.name)) continue;
            const dir = path.join(root, o.name, s.name);
            try { out.push({ ownerUserId: o.name, sessionId: s.name, dir, mtimeMs: fs.statSync(dir).mtimeMs }); } catch { /* 사이에 지워짐 */ }
        }
    }
    return out;
}

/** 스윕용 — 디렉토리 안 저장 파일 중 cutoff 보다 오래된 것의 이름 */
export function listImageFilesOlderThan(dir: string, cutoffMs: number): string[] {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    const out: string[] = [];
    for (const e of entries) {
        if (!e.isFile() || !MESSAGE_IMAGE_FILE_PATTERN.test(e.name)) continue;
        try { if (fs.statSync(path.join(dir, e.name)).mtimeMs < cutoffMs) out.push(e.name); } catch { /* 사이에 지워짐 */ }
    }
    return out;
}

/** 스윕용 — cutoff 보다 오래 손대지 않은 빈 소유자 디렉토리 정리(비어 있지 않으면 그대로 — 막 새 세션을 만드는 쓰기와 겹치지 않게) */
export function removeEmptyOwnerDirs(cutoffMs: number): void {
    const root = resolveMessageImagesRoot();
    let owners: fs.Dirent[];
    try { owners = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
    for (const o of owners) {
        if (!o.isDirectory() || !SAFE_SEGMENT.test(o.name)) continue;
        const dir = path.join(root, o.name);
        try { if (fs.statSync(dir).mtimeMs < cutoffMs) fs.rmdirSync(dir); } catch { /* 비어 있지 않음·사이에 지워짐 */ }
    }
}
