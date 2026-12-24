/**
 * Task Sandbox workspace 파일시스템 — sandbox.ts 에서 분리 (max-lines 가드).
 * workspace 경로 가드(어휘·실경로)·상한 있는 바이트 읽기·삭제·사용량 합산·파일 나열.
 *
 * @module services/task-sandbox/sandbox-workspace-fs
 */
import { readdir, lstat, realpath, open, rmdir, unlink, constants, type FileHandle } from 'fs/promises';
import { resolve, sep, join, dirname, basename, relative } from 'path';
import { stripWorkspacePrefix } from './workspace-path';
import { WorkspaceFileReadError, WorkspacePathEscapeError } from './executor';
import { withHeldDir, type HeldDir } from './held-dir';

/**
 * PURE: workspace 내부로만 해석되는 안전 경로 반환 (유닛테스트 대상).
 * `..`/절대경로 표기 탈출을 차단하는 **어휘적(1차)** 가드 — 심링크는 해석하지 않으므로
 * 실제 파일 I/O 전에는 반드시 safeRealWorkspacePath 로 실경로까지 검증할 것.
 *
 * 컨테이너 절대경로(`/workspace/...`)는 **탈출이 아니라 같은 파일의 다른 표기**다. 에이전트는
 * 컨테이너 안에서 bash 로 작업하므로 `/workspace/data.json` 이 눈에 보이는 정확한 경로이고,
 * 실제로 그렇게 쓴다 — 그런데 이 검사는 호스트 경로(hostWorkdir) 기준이라 탈출로 판정했다.
 * 2026-07-22 ~ 08-02 사이 예약 리포트가 `/workspace/data.json`·`/workspace/report.html` 로
 * 반복 차단당하며 턴을 낭비했고, 08-03 실행은 마지막 턴에 이 차단을 맞아 재시도할 턴이 없어
 * 리포트 없이 끝났다. 마운트 지점을 상대경로로 정규화해 같은 대상을 같게 해석한다.
 * 정규화 뒤에도 검사는 그대로 적용되므로 `/workspace/../etc/passwd` 는 여전히 차단된다.
 */
export function safeResolveWorkspacePath(hostWorkdir: string, userPath: string): string {
    const root = resolve(hostWorkdir);
    const normalized = stripWorkspacePrefix(userPath);
    const abs = resolve(root, normalized);
    if (abs !== root && !abs.startsWith(root + sep)) {
        throw new WorkspacePathEscapeError(
            `workspace 경로 탈출 차단: ${userPath}`
            + ' (파일 도구는 /workspace 내부만 접근 가능 — /opt/... 같은 컨테이너 경로는'
            + ' bash 로 `cp -r <경로> ./` 하여 workspace 에 복사한 뒤 사본을 여세요)',
        );
    }
    return abs;
}

/**
 * workspace 내부로만 해석되는 안전 **실경로** 반환 — 심링크 탈출 차단(2차 가드).
 *
 * 컨테이너의 bash 가 bind-mount 안에 호스트 경로를 가리키는 심링크를 만들 수 있고,
 * 파일 I/O(fs.readFile/writeFile/rm)와 res.download 는 호스트에서 심링크를 따라가므로
 * 어휘적 검사만으로는 호스트 임의 파일 읽기/쓰기로 탈출한다. 여기서는 대상 경로의
 * 가장 깊은 실존 조상을 realpath 로 해석해 그 실경로가 workspace 실경로 내부인지
 * 강제한다(미실존 꼬리 세그먼트는 실존 조상의 실경로에 다시 붙여 반환).
 */
export async function safeRealWorkspacePath(hostWorkdir: string, userPath: string): Promise<string> {
    const abs = safeResolveWorkspacePath(hostWorkdir, userPath);
    const realRoot = await realpath(resolve(hostWorkdir));
    let probe = abs;
    let rest = '';
    for (;;) {
        let real: string | null = null;
        try {
            real = await realpath(probe);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
            // realpath ENOENT 는 "경로 없음" 과 "대상이 없는 심링크" 를 구분하지 못한다. 후자를 미실존으로
            // 넘기면 부모 실경로 + 이름으로 통과해 writeFile 이 링크를 따라 밖에 파일을 만든다(2026-09-06).
            if (await lstat(probe).then(() => true, () => false)) {
                throw new WorkspacePathEscapeError(`workspace 경로 탈출 차단(symlink): ${userPath}`);
            }
            const parent = dirname(probe);
            if (parent === probe) throw e; // 파일시스템 루트까지 미실존 — 비정상
            rest = rest ? join(basename(probe), rest) : basename(probe);
            probe = parent;
            continue;
        }
        const mapped = rest ? join(real, rest) : real;
        if (mapped !== realRoot && !mapped.startsWith(realRoot + sep)) {
            throw new WorkspacePathEscapeError(`workspace 경로 탈출 차단(symlink): ${userPath}`);
        }
        return mapped;
    }
}

/**
 * workspace 의 일반 파일을 열어 연 채로 run 을 돌린다 — 호스트가 작업 폴더의 파일을 읽는 모든 자리가 이것을 쓴다.
 * 실경로 검사(safeRealWorkspacePath)로 폴더 밖·밖을 가리키는 심링크를 거부하고, 상위 폴더를 연 채(held-dir) O_NOFOLLOW·O_NONBLOCK 으로
 * 열어 검사 뒤 바꿔치기·FIFO 대기를 막는다. 일반 파일이 아니면 WorkspaceFileReadError, 없는 파일은 fs 의 ENOENT 그대로.
 * @param run relPath 는 작업 폴더 기준의 실경로(심링크를 푼 것)
 */
export async function withWorkspaceFile<T>(
    hostWorkdir: string, userPath: string, run: (file: { handle: FileHandle; relPath: string; size: number }) => Promise<T>,
): Promise<T> {
    const real = await safeRealWorkspacePath(hostWorkdir, userPath);
    const relPath = relative(await realpath(resolve(hostWorkdir)), real);
    if (!relPath) throw new WorkspaceFileReadError('not_file', `일반 파일이 아닙니다: ${userPath}`);
    const handle = await withHeldDir(hostWorkdir, dirname(real), (dir) => open(dir.at(basename(real)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
    try {
        const st = await handle.stat();
        if (!st.isFile()) throw new WorkspaceFileReadError('not_file', `일반 파일이 아닙니다: ${userPath}`);
        return await run({ handle, relPath, size: st.size });
    } finally {
        await handle.close();
    }
}

/**
 * workspace 파일을 바이트 그대로, maxBytes 이하일 때만 읽는다(TaskExecutor.readFileBytes — 이미지 보기).
 * 크기는 연 파일의 fstat 으로 읽기 전에 확인한다 — 상한 초과는 WorkspaceFileReadError.
 */
export async function readWorkspaceFileBounded(hostWorkdir: string, userPath: string, maxBytes: number): Promise<Buffer> {
    return withWorkspaceFile(hostWorkdir, userPath, async ({ handle, size }) => {
        if (size > maxBytes) throw new WorkspaceFileReadError('too_large', `파일이 너무 큽니다(${size}B > ${maxBytes}B): ${userPath}`, size);
        const buf = Buffer.alloc(size);
        const { bytesRead } = await handle.read(buf, 0, size, 0);
        return buf.subarray(0, bytesRead);
    });
}

/** 재귀 삭제·나열이 내려가는 깊이 상한 — 단계마다 폴더 하나를 연 채로 둔다 */
const MAX_DEPTH = 256;

/** 없는 것은 넘어간다 */
const ignoreMissing = (e: NodeJS.ErrnoException): void => { if (e.code !== 'ENOENT') throw e; };

/**
 * workspace 파일·폴더를 지운다. 대상이 심링크면 가리키는 곳이 아니라 링크 자체를 지운다. 폴더는 하나씩 연 채로 그 안을 지우며
 * 내려가, 지우는 도중에 폴더가 심링크로 바뀌어도 밖으로 나가지 않는다. 없는 것은 조용히 넘어가고 루트는 지우지 않는다.
 */
export async function removeWorkspaceEntry(hostWorkdir: string, userPath: string): Promise<void> {
    const root = resolve(hostWorkdir);
    const abs = safeResolveWorkspacePath(hostWorkdir, userPath);
    if (abs === root) throw new Error('workspace 루트는 삭제할 수 없습니다');
    const parent = await safeRealWorkspacePath(hostWorkdir, relative(root, dirname(abs)) || '.');
    await withHeldDir(hostWorkdir, parent, async (dir) => {
        const st = await lstat(dir.at(basename(abs)));
        await removeEntry(dir, basename(abs), st.isDirectory(), 0);
    }).catch(ignoreMissing);
}

async function removeEntry(parent: HeldDir, name: string, isDirectory: boolean, depth: number): Promise<void> {
    if (!isDirectory) return unlink(parent.at(name)).catch(ignoreMissing); // 심링크로 바뀌었어도 링크만 지운다
    if (depth >= MAX_DEPTH) throw new Error(`폴더가 너무 깊어 지우지 않습니다(상한 ${MAX_DEPTH}단계)`);
    const dir = await parent.child(name);
    try {
        for (const e of await readdir(dir.path, { withFileTypes: true })) await removeEntry(dir, e.name, e.isDirectory(), depth + 1);
    } finally {
        await dir.close();
    }
    await rmdir(parent.at(name)).catch(ignoreMissing); // 심링크로 바뀌었으면 ENOTDIR
}

/** workspace 폴더 하나의 항목 — 폴더는 이름 뒤에 '/' 를 붙인다. */
export async function listWorkspaceDir(hostWorkdir: string, userPath: string): Promise<string[]> {
    const real = await safeRealWorkspacePath(hostWorkdir, userPath);
    const entries = await withHeldDir(hostWorkdir, real, (dir) => readdir(dir.path, { withFileTypes: true }));
    return entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
}

/**
 * 디렉토리 사용량(byte) 재귀 합산 — workspace 디스크 쿼터 검사용.
 * cap 초과가 확정되면 조기 중단한다(반환값은 "cap 이상" 판정에만 유효).
 * 폴더를 하나씩 연 채로 내려가 심링크를 따라가지 않는다 — 도중에 폴더가 바꿔치기돼도 밖의 크기가 섞이지 않는다.
 * 사라졌거나 심링크로 바뀐 폴더는 세지 않고, 너무 깊어 끝까지 셀 수 없으면 cap 을 넘은 것으로 본다. 없는 root 는 0.
 */
export async function dirSizeBytes(root: string, cap = Number.MAX_SAFE_INTEGER): Promise<number> {
    let total = 0;
    async function walk(dir: HeldDir, depth: number): Promise<void> {
        if (depth >= MAX_DEPTH) { total = cap; return; }
        for (const e of await readdir(dir.path, { withFileTypes: true }).catch(() => [])) {
            if (total >= cap) return;
            if (e.isFile()) total += await lstat(dir.at(e.name)).then((st) => st.size, () => 0);
            if (!e.isDirectory()) continue;
            const child = await dir.child(e.name).catch(() => null);
            if (!child) continue;
            try { await walk(child, depth + 1); } finally { await child.close(); }
        }
    }
    const real = await realpath(resolve(root)).catch(ignoreMissing);
    if (real) await withHeldDir(real, real, (dir) => walk(dir, 0));
    return total;
}

/** listWorkspaceFilesAt 의 기본 나열 상한 — 목록이 여기에 닿으면 빠진 파일이 있을 수 있다(엑셀 검증의 사전 거르기가 본다). */
export const WORKSPACE_LIST_MAX_FILES = 1000;

/**
 * 주어진 workspace 디렉토리의 전체 파일을 상대경로로 재귀 나열 (산출물 다운로드 엔드포인트용).
 * 라이브 TaskSandbox 인스턴스 없이도 동작(task 완료 후 workspace_path 로 호출).
 * **숨김 파일/디렉토리(dotfile) 제외** — `.git`(diff 캡처 메타), `.verify_*.py`(코드검증 임시),
 * 기타 시스템 dotfile 이 산출물 목록에 새어 "이상한 파일" 로 다운로드되던 것을 막는다.
 */
export async function listWorkspaceFilesAt(root: string, maxFiles = WORKSPACE_LIST_MAX_FILES, strict = false): Promise<string[]> {
    const out: string[] = [];
    async function walk(dir: HeldDir, prefix: string, depth: number): Promise<void> {
        if (out.length >= maxFiles || depth >= MAX_DEPTH) return;
        for (const e of await readdir(dir.path, { withFileTypes: true })) {
            if (out.length >= maxFiles) return;
            if (e.name.startsWith('.')) continue; // 숨김 파일/디렉토리(.git·.verify_* 등) 제외
            const rel = join(prefix, e.name);
            if (!e.isDirectory()) { out.push(rel); continue; }
            try {
                const child = await dir.child(e.name);
                try { await walk(child, rel, depth + 1); } finally { await child.close(); }
            } catch (err) { if (strict) throw err; }
        }
    }
    try {
        await withHeldDir(root, await realpath(resolve(root)), (dir) => walk(dir, '', 0));
    } catch (err) { if (strict) throw err; }
    return out.sort();
}
