/**
 * MCP 서버 동봉 파일 묶음 — 설치(Base)와 MCP 런타임(add-on)이 같은 규칙으로 경로를 검사하고 지문을 만든다 (순수 함수).
 *
 * 플러그인 폴더의 스크립트를 실행하는 서버(`node ${CLAUDE_PLUGIN_ROOT}/server.mjs`)는 설치 계획을 만들 때 고정 커밋에서
 * 플러그인 폴더를 통째로 받아 둔다. 파일마다 sha256 을, 묶음 전체에는 지문(digest)을 둔다 — 적용·실행 때 이 값으로 다시 확인한다.
 *
 * @module runtime-ports/mcp-bundle
 */
import { createHash } from 'crypto';
import { posix } from 'path';

/** 묶음의 파일 하나 — 경로는 플러그인 폴더 기준 */
export interface McpBundleFileRef {
    path: string;
    sha256: string;
    size: number;
}

/** 저장·실행에 쓰는 묶음 요약(서버 행의 manifest_meta.bundle) */
export interface McpBundleMeta {
    digest: string;
    /** 실행할 스크립트(플러그인 폴더 기준) */
    script: string;
    fileCount: number;
    totalBytes: number;
}

export const sha256Hex = (content: Buffer): string => createHash('sha256').update(content).digest('hex');

const SHA256_RE = /^[0-9a-f]{64}$/;
export const isSha256 = (value: unknown): value is string => typeof value === 'string' && SHA256_RE.test(value);

/** 담을 수 있는 경로인가 — 플러그인 폴더 안의 상대 경로(`..`·절대 경로·제어 문자·역슬래시·빈 마디 없음) */
export function isSafeBundlePath(path: string): boolean {
    if (!path || path.length > 1024 || /[\x00-\x1f\\]/.test(path) || posix.isAbsolute(path)) return false;
    if (posix.normalize(path) !== path) return false;
    return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/** 묶음 지문 — 경로순으로 (경로·sha256·크기) 를 이어 해시한다. 순서·파일 내용·구성이 같으면 같다 */
export function bundleDigest(files: readonly McpBundleFileRef[]): string {
    const lines = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((f) => `${f.path}\0${f.sha256}\0${f.size}\n`);
    return createHash('sha256').update(lines.join('')).digest('hex');
}

/** 서버 행 manifest_meta 의 묶음 요약 — 모양이 맞지 않으면 null */
export function readBundleMeta(meta: unknown): McpBundleMeta | null {
    const b = (meta as { bundle?: Record<string, unknown> } | null | undefined)?.bundle;
    if (!b || typeof b !== 'object' || !isSha256(b.digest) || typeof b.script !== 'string' || !isSafeBundlePath(b.script)) return null;
    const fileCount = Number(b.fileCount);
    const totalBytes = Number(b.totalBytes);
    return { digest: b.digest, script: b.script, fileCount: Number.isFinite(fileCount) ? fileCount : 0, totalBytes: Number.isFinite(totalBytes) ? totalBytes : 0 };
}
