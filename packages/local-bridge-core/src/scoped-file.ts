/**
 * 파일 kind 의 읽기·쓰기·지우기 — **연 뒤에 검증한다** (2026-12-23 보안 점검 B-3).
 *
 * 스코프 검사(scope.ts)와 실제 fs 호출 사이에 폴더 안의 다른 프로세스(승인된 명령이 띄워 둔 자식 등)가 경로를 심링크로 바꿔치기하면,
 * 검사한 것과 다른 파일을 읽고 덮어썼다. 읽기 내용은 서버로 가므로 샌드박스 밖 읽기가 됐다. 그래서:
 *  - 스코프 안으로 푼 **실경로**를 심링크를 따라가지 않게 연다(open-real.ts).
 *  - 연 파일이 그 실경로의 파일이고, 경로를 다시 풀어 스코프 안에서 찾은 파일과 같을 때만 내용을 돌려주거나 자르고 쓴다.
 *
 * 남는 틈 — Node 에는 `openat` 이 없어 중간 폴더를 fd 로 붙잡지 못한다:
 *  - 읽기: macOS·Linux 는 없다(폴더 밖 파일이 열려도 검증에서 떨어지고 내용은 나가지 않는다). Windows 는 open-real.ts 머리말.
 *  - 쓰기: 기존 파일은 검증 전에 건드리지 않는다. 새 파일은 여는 순간 만들어지므로 macOS 밖에서는 중간 폴더가 바뀌면 폴더 밖에
 *    **빈 파일**이 생길 수 있다(바로 지운다). `mkdir -p` 도 폴더 밖에 빈 폴더를 만들 수 있다.
 *  - 지우기: 폴더는 재확인과 `rm` 사이에 상위 폴더가 바뀌면 다른 폴더가 지워질 수 있다.
 */
import * as fs from 'fs';
import * as path from 'path';
import { types as utilTypes } from 'util';
import { isReadRestricted } from './code-nav';
import { assertGitPathAllowed, type GitGuard } from './git-trust';
import { SECRET_READ_DENIED_PREFIX } from './constants';
import { isOpenedAt, openReal, sameFile } from './open-real';
import { safeFromAsync } from './scope';

const fsp = fs.promises;

const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;
const lexists = (p: string): Promise<boolean> => fsp.lstat(p).then(() => true, () => false);

const changedError = (rel: string | undefined): Error => new Error(`확인하는 사이 경로가 바뀌어 거부했습니다: ${rel}`);

/** 실경로로 연다 — 푼 뒤 심링크가 끼어들었으면(ELOOP) 경로가 바뀐 것이다. */
const openAt = (real: string, flags: number, rel: string | undefined, mode?: number): Promise<fs.promises.FileHandle> =>
    openReal(real, flags, mode).catch((e: unknown) => { throw codeOf(e) === 'ELOOP' ? changedError(rel) : e; });

/** 스코프 안으로 푼 실경로 — 있는 것은 realpath, 없는 것은 부모의 realpath + 이름(부모도 없으면 `abs` 그대로 — 여는 쪽이 ENOENT 를 낸다). */
async function realInScope(baseAbs: string, abs: string, rel: string | undefined): Promise<string> {
    const real = await lexists(abs) ? await fsp.realpath(abs)
        : await fsp.realpath(path.dirname(abs)).then((d) => path.join(d, path.basename(abs)), () => abs);
    const base = await fsp.realpath(baseAbs);
    if (real !== base && !real.startsWith(base + path.sep)) throw new Error(`심링크 스코프 탈출 거부: ${rel}`);
    return real;
}

/** 연 파일이 지금도 스코프 안의 그 파일인가 — 아니면 던진다. 돌려주는 값은 연 파일의 stat. */
async function verifyOpened(fh: fs.promises.FileHandle, baseAbs: string, abs: string, real: string, rel: string | undefined): Promise<fs.BigIntStats> {
    const opened = await fh.stat({ bigint: true });
    const again = await realInScope(baseAbs, abs, rel);
    if (again !== real || !sameFile(opened, await fsp.stat(again, { bigint: true })) || !(await isOpenedAt(fh, real))) throw changedError(rel);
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
export async function readScoped(baseAbs: string, rel: string | undefined): Promise<string> {
    const abs = await safeFromAsync(baseAbs, rel);
    const real = await realInScope(baseAbs, abs, rel);
    if ([abs, real].some((p) => isReadRestricted(path.basename(p))) && !(await fsp.stat(real).then((s) => s.isDirectory(), () => false))) {
        throw new Error(`${SECRET_READ_DENIED_PREFIX}${rel}`);
    }
    const fh = await openAt(real, fs.constants.O_RDONLY, rel);
    try {
        await verifyOpened(fh, baseAbs, abs, real, rel);
        return await fh.readFile('utf8').catch((e: unknown) => { throw withReadPath(e, abs); });
    } finally { await fh.close(); }
}

/** 기존 파일은 자르지 않고 열고, 없으면 배타적으로 만든다. */
async function openForWrite(real: string, rel: string | undefined): Promise<{ fh: fs.promises.FileHandle; created: boolean }> {
    try {
        return { fh: await openAt(real, fs.constants.O_WRONLY, rel), created: false };
    } catch (e) { if (codeOf(e) !== 'ENOENT') throw e; }
    return { fh: await openAt(real, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, rel, 0o666), created: true };
}

/** 내용으로 바꿔 쓴다. git 가드는 요청 경로와 푼 실경로 둘 다 지난다. mkdir 이면 상위 폴더를 만든다. */
export async function writeScoped(baseAbs: string, rel: string | undefined, data: Uint8Array | string, guard: GitGuard, mkdir: boolean): Promise<void> {
    const abs = await safeFromAsync(baseAbs, rel);
    await assertGitPathAllowed(guard, abs, rel, false); // exec 프로파일과 같은 git 금지 경로(D-4)
    if (mkdir) await fsp.mkdir(path.dirname(abs), { recursive: true });
    const real = await realInScope(baseAbs, abs, rel);
    if (real !== abs) await assertGitPathAllowed(guard, real, rel, false);
    const { fh, created } = await openForWrite(real, rel);
    try {
        let st: fs.BigIntStats;
        try { st = await verifyOpened(fh, baseAbs, abs, real, rel); } catch (e) {
            if (created) await removeIfSame(real, await fh.stat({ bigint: true }));
            throw e;
        }
        if (st.isFile()) await fh.truncate(0);
        await fh.writeFile(data);
    } finally { await fh.close(); }
}

/** 방금 만든 빈 파일을 치운다 — 그 자리에 있는 것이 그 파일일 때만. */
async function removeIfSame(p: string, st: fs.BigIntStats): Promise<void> {
    const now = await fsp.lstat(p, { bigint: true }).catch(() => null);
    if (now && sameFile(now, st)) await fsp.unlink(p).catch(() => undefined);
}

/** 지운다 — 심링크면 링크만, 폴더면 실경로가 스코프 안의 그 자리인지 다시 본 뒤. 없으면 아무 일도 하지 않는다. */
export async function deleteScoped(baseAbs: string, rel: string | undefined, guard: GitGuard): Promise<void> {
    const abs = await safeFromAsync(baseAbs, rel);
    if (abs === baseAbs) throw new Error('연결 폴더 루트는 삭제할 수 없습니다');
    await assertGitPathAllowed(guard, abs, rel, true);
    const parent = path.dirname(abs);
    if (!(await lexists(parent))) return;
    const target = path.join(await realInScope(baseAbs, parent, rel), path.basename(abs));
    const st = await fsp.lstat(target).catch((e: unknown) => { if (codeOf(e) === 'ENOENT') return null; throw e; });
    if (!st) return;
    if (target !== abs) await assertGitPathAllowed(guard, target, rel, true);
    if (st.isDirectory() && await realInScope(baseAbs, target, rel) !== target) throw changedError(rel);
    await fsp.rm(target, { recursive: true, force: true });
}
