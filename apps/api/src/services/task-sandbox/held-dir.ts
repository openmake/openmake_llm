/**
 * 심링크를 하나도 거치지 않고 연 폴더(보안 점검 H-5) — 경로를 검사한 뒤 쓰는 사이에 컨테이너의 셸이 중간 폴더를 바깥을 가리키는
 * 심링크로 바꿔 놓으면, 호스트의 삭제·쓰기·읽기가 작업 폴더 밖에 닿는다(실측: 1.2초에 삭제 1,027번).
 *
 * 그래서 작업 폴더에서 시작해 한 단계씩 O_NOFOLLOW 로 열며 내려가고, 그 뒤의 일은 **연 폴더 자체를 기준으로 한 경로**로만 한다.
 * Node 에는 openat·unlinkat 이 없어 커널이 주는 경로를 쓴다 — 폴더가 옮겨지거나 그 자리가 바뀌어도 연 폴더를 가리킨다:
 *  - Linux: `/proc/self/fd/<n>/이름`
 *  - macOS: `/.vol/<장치>/<inode>/이름` (volfs — 여는 동안 inode 가 다시 쓰이지 않는다)
 * 둘 다 쓸 수 없는 볼륨에서는 오류를 낸다 — 경로로 되돌아가지 않는다.
 *
 * @module services/task-sandbox/held-dir
 */
import { constants } from 'fs';
import { lstat, mkdir, open, realpath, stat, type FileHandle } from 'fs/promises';
import { join, relative, resolve, sep } from 'path';
import { WorkspacePathEscapeError } from './executor';

const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

/** 연 파일·폴더 자체를 가리키는 경로 — 여는 동안 이름이 바뀌거나 그 자리가 바꿔치기돼도 그대로다 */
export async function heldPath(handle: FileHandle): Promise<string> {
    if (process.platform === 'linux') return `/proc/self/fd/${handle.fd}`;
    const { dev, ino } = await handle.stat({ bigint: true });
    return `/.vol/${dev}/${ino}`;
}

export class HeldDir {
    private constructor(private readonly handle: FileHandle, /** 연 폴더 자체를 가리키는 경로 */ readonly path: string) {}

    static async open(path: string): Promise<HeldDir> {
        const handle = await open(path, DIR_FLAGS);
        try {
            return new HeldDir(handle, await heldPath(handle));
        } catch (e) {
            await handle.close();
            throw e;
        }
    }

    /** 이 폴더 안의 이름. 마지막 이름이 심링크일 수는 있다 — 여는 쪽이 O_NOFOLLOW 를 주거나 링크 자체를 다루는 호출을 쓴다 */
    at(name: string): string { return join(this.path, name); }

    /** 하위 폴더를 연다 — 그 자리가 심링크면 거절한다 */
    async child(name: string): Promise<HeldDir> {
        try {
            return await HeldDir.open(this.at(name));
        } catch (e) {
            const isLink = await lstat(this.at(name)).then((st) => st.isSymbolicLink(), () => false);
            if (isLink || (e as NodeJS.ErrnoException).code === 'ELOOP') throw new WorkspacePathEscapeError(`workspace 경로 탈출 차단(폴더가 심링크로 바뀜): ${name}`);
            throw e;
        }
    }

    close(): Promise<void> { return this.handle.close(); }
}

/**
 * 작업 폴더 안의 폴더를 연 채로 run 을 돌린다.
 * @param realDir safeRealWorkspacePath 로 푼 경로 — 푼 뒤에 바뀌었으면 거절한다
 * @param opts.create 없는 폴더를 만들며 내려간다
 */
export async function withHeldDir<T>(
    hostWorkdir: string, realDir: string, run: (dir: HeldDir) => Promise<T>, opts: { create?: boolean } = {},
): Promise<T> {
    const root = await realpath(resolve(hostWorkdir));
    let dir = await HeldDir.open(root);
    try {
        // 이런 경로가 없는 볼륨이면 여기서 멈춘다 — 그대로 가면 "없는 파일"과 구분되지 않아 지우지 않고도 지운 것으로 보인다
        await stat(dir.path).catch((e) => { throw new Error(`작업 폴더를 연 채로 다룰 수 없는 볼륨입니다(TASK_SANDBOX_ROOT 를 옮기세요): ${root}`, { cause: e }); });
        for (const name of relative(root, realDir).split(sep).filter(Boolean)) {
            if (name === '..') throw new WorkspacePathEscapeError(`workspace 경로 탈출 차단: ${realDir}`);
            if (opts.create) await mkdir(dir.at(name)).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'EEXIST') throw e; });
            const next = await dir.child(name);
            await dir.close();
            dir = next;
        }
        return await run(dir);
    } finally {
        await dir.close();
    }
}
