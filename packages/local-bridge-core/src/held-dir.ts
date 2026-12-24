/**
 * 연 폴더 — 폴더를 심링크 없이 연 뒤, 그 안의 만들기·지우기를 **연 폴더 자체를 기준으로 한 경로**로만 한다.
 *
 * 경로를 다시 확인하는 것으로는 지우기를 막지 못한다: 확인과 삭제가 따로라, 그 사이 상위 폴더가 다른 폴더를 가리키는 심링크로 바뀌면 다른
 * 폴더가 지워진다(보안 점검 B-3 의 남은 틈). Node 에는 `openat`·`unlinkat` 이 없어 커널이 주는 경로를 쓴다:
 *  - Linux: `/proc/self/fd/<n>/이름` — 폴더가 옮겨지거나 그 자리가 바뀌어도 연 폴더를 가리킨다.
 *  - macOS: `/.vol/<장치>/<inode>/이름` — 같은 뜻(volfs). exFAT 처럼 이 경로가 없는 볼륨은 `/.nofollow/<경로>` — 경로 어디에든 심링크가
 *    있으면 커널이 그 호출을 거절한다.
 *  - Windows, 그리고 둘 다 없는 볼륨(옛 macOS 의 exFAT 등): 붙잡지 못한다 — `HeldDir.open` 이 null 을 준다. 지우기는 `removeUnheld` 로 한다.
 */
import * as fs from 'fs';
import * as path from 'path';
import { HELD_DEPTH_MAX, HELD_REMOVE_PARALLEL } from './constants';
import { isOpenedAt, openReal } from './open-real';

const fsp = fs.promises;
const DIR_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0);
const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;
const ignoreMissing = (e: unknown): void => { if (codeOf(e) !== 'ENOENT') throw e; };

/** 여는 사이 그 자리가 다른 것으로 바뀌었다 — 부르는 쪽이 요청 경로를 붙인 문구로 바꾼다. */
export class HeldPathChangedError extends Error {}

/** 연 폴더를 가리키는 커널 경로 — 이 볼륨에서 쓸 수 없으면 null. */
async function anchorOf(fh: fs.promises.FileHandle, real: string): Promise<string | null> {
    const { dev, ino } = await fh.stat({ bigint: true });
    const usable = async (p: string): Promise<boolean> => fsp.stat(p, { bigint: true }).then((s) => s.dev === dev && s.ino === ino, () => false);
    const candidates = process.platform === 'linux' ? [`/proc/self/fd/${fh.fd}`] : [`/.vol/${dev}/${ino}`, `/.nofollow${real}`];
    for (const p of candidates) if (await usable(p)) return p;
    return null;
}

export class HeldDir {
    private constructor(private readonly fh: fs.promises.FileHandle, private readonly anchor: string, /** 오류 문구에 쓰는 실제 경로 */ private readonly real: string) {}

    /** `real`(realpath 로 푼 경로)을 연다. 그 사이 심링크가 끼어들었으면 HeldPathChangedError, 이 OS·볼륨이 붙잡지 못하면 null. */
    static async open(real: string): Promise<HeldDir | null> {
        if (process.platform !== 'darwin' && process.platform !== 'linux') return null;
        // 심링크가 끼어들면 macOS 는 ELOOP, Linux 는 ENOTDIR(O_DIRECTORY 와 함께일 때)
        const fh = await openReal(real, DIR_FLAGS).catch((e: unknown) => { throw ['ELOOP', 'ENOTDIR'].includes(codeOf(e) ?? '') ? new HeldPathChangedError() : e; });
        try {
            if (!(await isOpenedAt(fh, real))) throw new HeldPathChangedError();
            const anchor = await anchorOf(fh, real);
            if (anchor !== null) return new HeldDir(fh, anchor, real);
        } catch (e) { await fh.close(); throw e; }
        await fh.close();
        return null;
    }

    close(): Promise<void> { return this.fh.close(); }

    /** 이 폴더 안의 이름으로 fs 호출 하나 — 실패 문구의 커널 경로는 실제 경로로 바꾼다(모델이 읽는다). */
    private async op<T>(name: string, run: (p: string) => Promise<T>): Promise<T> {
        try { return await run(name === '' ? this.anchor : `${this.anchor}/${name}`); } catch (e) {
            if (codeOf(e) === 'ELOOP') throw new HeldPathChangedError(); // 마지막 이름의 심링크는 따라가지 않으므로 상위 폴더가 바뀐 것이다
            const err = e as NodeJS.ErrnoException;
            const named = (s: string): string => s.split(this.anchor).join(this.real);
            if (typeof err?.message === 'string') err.message = named(err.message);
            if (typeof err?.path === 'string') err.path = named(err.path);
            throw e;
        }
    }

    /** 하위 폴더를 연다 — 그 자리가 심링크면 열리지 않는다. */
    private async child(name: string): Promise<HeldDir> {
        const fh = await this.op(name, (p) => fsp.open(p, DIR_FLAGS | NOFOLLOW)).catch((e: unknown) => {
            throw codeOf(e) === 'ENOTDIR' ? new HeldPathChangedError() : e; // 폴더 자리의 심링크도 O_DIRECTORY 와 함께면 ENOTDIR 다
        });
        const real = `${this.real}/${name}`;
        try { // 폴더 안에 다른 볼륨이 얹혀 있으면 커널 경로가 없을 수 있다 — 얹힌 자리는 이름을 바꿀 수 없어 부모 기준 경로로 충분하다
            return new HeldDir(fh, await anchorOf(fh, real) ?? `${this.anchor}/${name}`, real);
        } catch (e) { await fh.close(); throw e; }
    }

    /** 하위 폴더를 (없으면 만들어) 연다. */
    async makeChild(name: string): Promise<HeldDir> {
        await this.op(name, (p) => fsp.mkdir(p)).catch((e: unknown) => { if (codeOf(e) !== 'EEXIST') throw e; });
        return this.child(name);
    }

    /** 새 파일을 배타적으로 만들어 쓰기로 연다. */
    createFile(name: string, mode: number): Promise<fs.promises.FileHandle> {
        return this.op(name, (p) => fsp.open(p, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, mode));
    }

    /** 이름 하나를 심링크로 둔다 — 그 이름이 이미 있으면 그대로 둔다. */
    symlink(target: string, name: string): Promise<void> {
        return this.op(name, (p) => fsp.symlink(target, p)).catch((e: unknown) => { if (codeOf(e) !== 'EEXIST') throw e; });
    }

    names(): Promise<string[]> { return this.op('', (p) => fsp.readdir(p)); }

    /** 이름 하나가 그 시각 전에 마지막으로 바뀌었는가 — 없으면 거짓. */
    async olderThan(name: string, time: number): Promise<boolean> {
        const st = await this.op(name, (p) => fsp.lstat(p)).catch(ignoreMissing);
        return !!st && st.mtimeMs < time;
    }

    /** 파일·심링크 하나를 지운다(없으면 그만). */
    unlink(name: string): Promise<void> { return this.op(name, (p) => fsp.unlink(p)).catch(ignoreMissing); }

    /**
     * 통째로 지운다 — 심링크는 링크만. 내려가는 폴더마다 연 채로 지우므로, 도중에 어느 자리가 심링크로 바뀌어도 그 너머는 건드리지 않는다.
     * unlock 이면 쓰기를 막아 둔 폴더(Go 모듈 캐시)도 풀고 지운다 — 코어가 만든 캐시를 치울 때만 쓴다.
     */
    async remove(name: string, unlock = false): Promise<void> {
        const st = await this.op(name, (p) => fsp.lstat(p)).catch(ignoreMissing);
        if (st) await (st.isDirectory() ? this.removeDir(name, 0, unlock) : this.unlink(name));
    }

    private async removeDir(name: string, depth: number, unlock: boolean): Promise<void> {
        if (depth >= HELD_DEPTH_MAX) throw new Error(`폴더가 너무 깊어 지우지 않았습니다(${HELD_DEPTH_MAX}단계): ${this.real}/${name}`);
        const dir = await this.child(name).catch(ignoreMissing);
        if (!dir) return;
        try {
            if (unlock) await dir.fh.chmod(0o700);
            const entries = await dir.op('', (p) => fsp.readdir(p, { withFileTypes: true }));
            const files = entries.filter((e) => !e.isDirectory());
            for (let i = 0; i < files.length; i += HELD_REMOVE_PARALLEL) {
                await Promise.all(files.slice(i, i + HELD_REMOVE_PARALLEL).map((e) => dir.unlink(e.name)));
            }
            for (const e of entries) if (e.isDirectory()) await dir.removeDir(e.name, depth + 1, unlock);
        } finally { await dir.close(); }
        await this.op(name, (p) => fsp.rmdir(p)).catch(ignoreMissing);
    }
}

/** 지우기 직전에 자리를 확인할 것을 연다 — 열 수 없는 것(심링크·소켓·읽기를 막은 파일)은 부모 폴더로 대신한다. */
async function openToVerify(real: string, st: fs.Stats): Promise<{ fh: fs.promises.FileHandle; at: string }> {
    const changed = (e: unknown): void => { if (['ELOOP', 'ENOTDIR', 'ENOENT'].includes(codeOf(e) ?? '')) throw new HeldPathChangedError(); };
    const own = st.isDirectory() || st.isFile() ? await openReal(real, fs.constants.O_RDONLY).catch(changed) : undefined;
    if (own) return { fh: own, at: real };
    const at = path.dirname(real);
    return { fh: await openReal(at, fs.constants.O_RDONLY).catch((e: unknown) => { changed(e); throw e; }), at };
}

/**
 * 붙잡지 못하는 곳에서 통째로 지운다 — 하나씩 열어 연 것이 정말 그 자리의 것인지 본 뒤, **연 채로** 지운다. 종전에는 `rm` 하나가 폴더를 다 도는 내내
 * 상위 폴더 바꿔치기에 열려 있었다. 확인과 삭제 사이는 NTFS 의 규칙에 기댄다: 안의 것이 열려 있는 폴더와 그 상위는 이름을 바꿔 주지 않는다. 부모로 대신
 * 확인한 것(심링크 등)과 그 규칙이 없는 볼륨에는 그 한 호출만큼의 틈이 남는다.
 */
export async function removeUnheld(real: string, depth = 0): Promise<void> {
    if (depth > HELD_DEPTH_MAX) throw new Error(`폴더가 너무 깊어 지우지 않았습니다(${HELD_DEPTH_MAX}단계): ${real}`);
    const st = await fsp.lstat(real).catch(ignoreMissing);
    if (!st) return;
    const { fh, at } = await openToVerify(real, st);
    try {
        if (!(await isOpenedAt(fh, at))) throw new HeldPathChangedError();
        if (!st.isDirectory()) return await fsp.unlink(real).catch(ignoreMissing);
        const names = await fsp.readdir(real);
        for (let i = 0; i < names.length; i += HELD_REMOVE_PARALLEL) {
            await Promise.all(names.slice(i, i + HELD_REMOVE_PARALLEL).map((n) => removeUnheld(path.join(real, n), depth + 1)));
        }
        await fsp.rmdir(real).catch(ignoreMissing);
    } finally { await fh.close(); }
}
