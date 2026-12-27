/**
 * 파일 kind 의 읽기·쓰기·지우기 — **연 뒤에 검증한다** (2026-12-23 보안 점검 B-3).
 *
 * 스코프 검사(scope.ts)와 실제 fs 호출 사이에 폴더 안의 다른 프로세스(승인된 명령이 띄워 둔 자식 등)가 경로를 심링크로 바꿔치기하면,
 * 검사한 것과 다른 파일을 읽고 덮어썼다. 읽기 내용은 서버로 가므로 샌드박스 밖 읽기가 됐다. 그래서:
 *  - 스코프 안으로 푼 **실경로**를 심링크를 따라가지 않게 연다(open-real.ts).
 *  - 연 파일이 그 실경로의 파일이고, 경로를 다시 풀어 스코프 안에서 찾은 파일과 같을 때만 내용을 돌려주거나 자르고 쓴다.
 *
 * 만들기·지우기는 **연 폴더 기준**으로만 한다(held-dir.ts) — 확인과 만들기·지우기 사이에 상위 폴더가 바뀌어도 폴더 밖에 닿지 않는다.
 *
 * 남는 틈 — Windows 와, macOS 에서 폴더를 붙잡지 못하는 볼륨(옛 macOS 의 exFAT 등)은 경로로 다시 확인한다. 만들기는 확인과 호출 사이에 상위 폴더가
 * 바뀌면 폴더 밖에 빈 파일(곧 지운다)·빈 폴더가 생길 수 있다. 지우기는 하나씩 열어 확인하고 연 채로 지운다(`removeUnheld` — 남는 것도 거기).
 * 읽기는 open-real.ts 머리말.
 */
import * as fs from 'fs';
import * as path from 'path';
import { types as utilTypes } from 'util';
import type { Closed } from './closed';
import { isReadRestricted } from './code-nav';
import { assertGitPathAllowed, type GitGuard } from './git-trust';
import { FOLDER_MOVED_ERROR, SECRET_READ_DENIED_PREFIX } from './constants';
import { HeldDir, HeldPathChangedError, removeUnheld } from './held-dir';
import { isOpenedAt, openReal, sameFile } from './open-real';
import { safeFromAsync } from './scope';

const fsp = fs.promises;
/** 새 파일의 권한(umask 가 깎는다) — `fs.writeFile` 과 같다. */
const NEW_FILE_MODE = 0o666;

const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;
const withSep = (d: string): string => (d.endsWith(path.sep) ? d : d + path.sep);
const lexists = (p: string): Promise<boolean> => fsp.lstat(p).then(() => true, () => false);

const changedError = (rel: string | undefined): Error => new Error(`확인하는 사이 경로가 바뀌어 거부했습니다: ${rel}`);

/** 실경로로 연다 — 푼 뒤 심링크가 끼어들었으면(ELOOP) 경로가 바뀐 것이다. */
const openAt = (real: string, flags: number, rel: string | undefined, mode?: number): Promise<fs.promises.FileHandle> =>
    openReal(real, flags, mode).catch((e: unknown) => { throw codeOf(e) === 'ELOOP' ? changedError(rel) : e; });

/** 연결 폴더(root, 연결할 때 푼 실경로)와 그 안의 실행 폴더(base), 그 안에서도 다루지 않는 자리(closed). */
export interface FileScope { root: string; base: string; closed: Closed }

/**
 * 스코프 안으로 푼 실경로 — 있는 것은 realpath, 없는 것은 부모의 realpath + 이름(부모도 없으면 `abs` 그대로 — 여는 쪽이 ENOENT 를 낸다).
 * 실행 폴더를 푼 값이 연결할 때의 폴더 안이어야 한다 — 연결 폴더 **자신**을 심링크로 바꿔 놓으면 폴더 밖이 통째로 스코프가 됐다.
 * 푼 자리가 닫힌 곳이면 거절한다.
 */
async function realInScope(scope: FileScope, abs: string, rel: string | undefined): Promise<string> {
    const real = await lexists(abs) ? await fsp.realpath(abs)
        : await fsp.realpath(path.dirname(abs)).then((d) => path.join(d, path.basename(abs)), () => abs);
    const base = await fsp.realpath(scope.base);
    if (base !== scope.root && !base.startsWith(withSep(scope.root))) throw new Error(FOLDER_MOVED_ERROR);
    if (real !== base && !real.startsWith(withSep(base))) throw new Error(`심링크 스코프 탈출 거부: ${rel}`);
    scope.closed.check(real, rel);
    return real;
}

/** 연 파일이 지금도 스코프 안의 그 파일인가 — 아니면 던진다. 돌려주는 값은 연 파일의 stat. */
async function verifyOpened(fh: fs.promises.FileHandle, scope: FileScope, abs: string, real: string, rel: string | undefined): Promise<fs.BigIntStats> {
    const opened = await fh.stat({ bigint: true });
    const again = await realInScope(scope, abs, rel);
    const now = await fsp.stat(again, { bigint: true }).catch(() => null);
    if (again !== real || !now || !sameFile(opened, now) || !(await isOpenedAt(fh, real))) throw changedError(rel);
    return opened;
}

/**
 * 읽기 단계 오류에 요청 경로를 붙인다 — 파일 kind 실패 문구는 모델이 읽으므로 Node 판에 따라 바뀌면 안 된다. fd 로 읽은 오류
 * (`EISDIR: …, read`)에는 경로가 없다. Rust(`fs_kinds::read`)·fixture 와 같은 경로 붙은 꼴(Node `uvException` 의 ` '<경로>'`)로 고정한다.
 */
function withReadPath(e: unknown, abs: string): unknown {
    const err = e as NodeJS.ErrnoException;
    // instanceof 가 아니라 isNativeError — Node 내부가 만든 오류는 다른 realm(jest vm 등)의 Error 일 수 있다.
    if (utilTypes.isNativeError(err) && err.syscall === 'read' && err.path === undefined && typeof err.code === 'string') {
        err.path = abs;
        err.message = `${err.message} '${abs}'`;
    }
    return e;
}

/** 파일 내용(UTF-8). 자격증명 이름이면 거절한다 — 요청한 이름과 심링크를 푼 이름 둘 다 본다(code_nav 와 같은 규칙, 보안 점검 B-5). */
export async function readScoped(scope: FileScope, rel: string | undefined): Promise<string> {
    const abs = await safeFromAsync(scope.base, rel);
    const real = await realInScope(scope, abs, rel);
    if ([abs, real].some((p) => isReadRestricted(path.basename(p))) && !(await fsp.stat(real).then((s) => s.isDirectory(), () => false))) {
        throw new Error(`${SECRET_READ_DENIED_PREFIX}${rel}`);
    }
    const fh = await openAt(real, fs.constants.O_RDONLY, rel);
    try {
        await verifyOpened(fh, scope, abs, real, rel);
        return await fh.readFile('utf8').catch((e: unknown) => { throw withReadPath(e, abs); });
    } finally { await fh.close(); }
}

/** 폴더를 심링크 없이 열어 붙잡는다 — 이 OS·볼륨이 붙잡지 못하면 null(경로로 다시 확인하는 길로 간다). */
const hold = (real: string, rel: string | undefined): Promise<HeldDir | null> =>
    HeldDir.open(real).catch((e: unknown) => { throw e instanceof HeldPathChangedError ? changedError(rel) : e; });

/** 붙잡은 폴더에서 이름을 차례로 (없으면 만들며) 내려가 마지막 폴더를 붙잡는다 — 지나온 폴더는 닫는다. */
async function descend(from: HeldDir, names: string[], rel: string | undefined): Promise<HeldDir> {
    let dir = from;
    for (const name of names) {
        try {
            const next = await dir.makeChild(name);
            await dir.close();
            dir = next;
        } catch (e) { await dir.close(); throw e instanceof HeldPathChangedError ? changedError(rel) : e; }
    }
    return dir;
}

/** 새 파일 — undo 는 방금 만든 것을 치운다(그 자리에 있는 것이 그 파일일 때만). */
interface NewFile { fh: fs.promises.FileHandle; undo: () => Promise<void>; release: () => Promise<void> }

/** 있는 폴더 `have`(실경로) 아래에 없는 이름들을 만들며 내려가 마지막 이름의 파일을 배타적으로 만든다. */
async function createUnder(scope: FileScope, have: string, missing: string[], abs: string, rel: string | undefined): Promise<NewFile> {
    const top = await hold(have, rel);
    if (!top) return createByPath(scope, abs, rel);
    const dir = await descend(top, missing.slice(0, -1), rel);
    const name = missing[missing.length - 1];
    try {
        return { fh: await dir.createFile(name, NEW_FILE_MODE), undo: () => dir.unlink(name).catch(() => undefined), release: () => dir.close() };
    } catch (e) { await dir.close(); throw e instanceof HeldPathChangedError ? changedError(rel) : e; }
}

/** 폴더를 붙잡지 못하는 곳(Windows 등) — 만든 뒤 경로로 다시 확인한다. 남는 틈은 머리말. */
async function createByPath(scope: FileScope, abs: string, rel: string | undefined): Promise<NewFile> {
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    const real = await realInScope(scope, abs, rel);
    const fh = await openAt(real, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, rel, NEW_FILE_MODE);
    const undo = async (): Promise<void> => {
        const [mine, now] = [await fh.stat({ bigint: true }), await fsp.lstat(real, { bigint: true }).catch(() => null)];
        if (now && sameFile(now, mine)) await fsp.unlink(real).catch(() => undefined);
    };
    return { fh, undo, release: async () => undefined };
}

/** 상위 폴더 자리에 파일이 있다 — `mkdir -p` 가 내던 문구 그대로(파일 kind 실패 문구는 모델이 읽고 fixture 가 고정한다). */
function parentIsFileError(abs: string, direct: boolean): Error {
    const [code, text] = direct ? ['EEXIST', 'file already exists'] : ['ENOTDIR', 'not a directory'];
    return Object.assign(new Error(`${code}: ${text}, mkdir '${path.dirname(abs)}'`), { code, syscall: 'mkdir', path: path.dirname(abs) });
}

/** abs 를 있는 부분의 실경로와 아직 없는 이름들로 나눈다. */
async function splitMissing(scope: FileScope, abs: string, rel: string | undefined): Promise<{ haveReal: string; missing: string[] }> {
    let have = abs;
    while (!(await lexists(have))) have = path.dirname(have);
    return { haveReal: await realInScope(scope, have, rel), missing: path.relative(have, abs).split(path.sep).filter(Boolean) };
}

/** 폴더를 (상위까지) 만든다 — 붙잡은 폴더 기준으로만. 이미 있으면 그만. */
export async function mkdirScoped(scope: FileScope, rel: string): Promise<void> {
    const abs = await safeFromAsync(scope.base, rel);
    const { haveReal, missing } = await splitMissing(scope, abs, rel);
    if (missing.length === 0) return;
    scope.closed.check(path.join(haveReal, ...missing), rel);
    const top = await hold(haveReal, rel);
    if (top) await (await descend(top, missing, rel)).close(); else await fsp.mkdir(abs, { recursive: true });
}

/** 내용으로 바꿔 쓴다. 기존 파일은 자르지 않고 연 뒤 확인하고 쓴다. git 가드는 요청 경로와 푼 실경로 둘 다 지난다. mkdir 이면 상위 폴더를 만든다. */
export async function writeScoped(scope: FileScope, rel: string | undefined, data: Uint8Array | string, guard: GitGuard, mkdir: boolean): Promise<void> {
    const abs = await safeFromAsync(scope.base, rel);
    await assertGitPathAllowed(guard, abs, rel, false); // exec 프로파일과 같은 git 금지 경로(D-4)
    const { haveReal, missing } = await splitMissing(scope, abs, rel);
    const real = path.join(haveReal, ...missing);
    scope.closed.check(real, rel);
    if (real !== abs) await assertGitPathAllowed(guard, real, rel, false);
    let file: NewFile | { fh: fs.promises.FileHandle; undo?: undefined; release?: undefined };
    if (missing.length === 0 || (missing.length > 1 && !mkdir)) file = { fh: await openAt(real, fs.constants.O_WRONLY, rel) };
    else if ((await fsp.stat(haveReal)).isDirectory()) file = await createUnder(scope, haveReal, missing, abs, rel);
    else throw parentIsFileError(abs, missing.length === 1);
    try {
        const st = await verifyOpened(file.fh, scope, abs, real, rel).catch(async (e: unknown) => { await file.undo?.(); throw e; });
        if (st.isFile()) await file.fh.truncate(0);
        await file.fh.writeFile(data);
    } finally {
        await file.fh.close();
        await file.release?.();
    }
}

/** 지운다 — 심링크면 링크만, 폴더면 통째로. 상위 폴더를 붙잡은 채 지운다(머리말). 없으면 아무 일도 하지 않는다. guard 가 null 인 것은 코어가 만든 worktree 를 치울 때뿐이다. */
export async function deleteScoped(scope: FileScope, rel: string | undefined, guard: GitGuard | null): Promise<void> {
    const abs = await safeFromAsync(scope.base, rel);
    if (abs === scope.base) throw new Error('연결 폴더 루트는 삭제할 수 없습니다');
    if (guard) await assertGitPathAllowed(guard, abs, rel, true);
    const parent = path.dirname(abs);
    if (!(await lexists(parent))) return;
    const [parentReal, name] = [await realInScope(scope, parent, rel), path.basename(abs)];
    const target = path.join(parentReal, name);
    const st = await fsp.lstat(target).catch((e: unknown) => { if (codeOf(e) === 'ENOENT') return null; throw e; });
    if (!st) return;
    // 링크는 링크만 지우므로 그 이름을, 그 밖의 것은 디스크의 실제 표기를 본다.
    const real = st.isSymbolicLink() ? target : await fsp.realpath(target);
    scope.closed.checkDelete(real, rel);
    for (const p of new Set([target, real])) if (guard && p !== abs) await assertGitPathAllowed(guard, p, rel, true);
    const dir = await hold(parentReal, rel);
    try { await (dir ? dir.remove(name) : removeUnheld(target)); } catch (e) { throw e instanceof HeldPathChangedError ? changedError(rel) : e; } finally { await dir?.close(); }
}
