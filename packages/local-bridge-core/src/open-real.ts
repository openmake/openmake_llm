/**
 * 실경로(realpath 로 푼 경로)로 파일 열기 — 푼 뒤 여는 사이에 경로 중간이 심링크로 바뀌면 열지 않거나, 연 뒤 알아낸다.
 *
 * 경로로 다시 확인하는 것만으로는 모자란다: "다시 풀기"와 "stat" 이 따로라, 폴더와 심링크를 쉬지 않고 번갈아 놓는 프로세스가 있으면 둘 다
 * 지나간다(2026-12-24 실측 — 10만 번에 349번 폴더 밖 내용이 나왔다). 그래서 한 번의 커널 호출로 정해지는 것을 쓴다:
 *  - macOS: `O_NOFOLLOW_ANY` — 경로 어디에든 심링크가 있으면 커널이 열지 않는다.
 *  - Linux: `/proc/self/fd/<n>` — 연 파일이 실제로 있는 자리. 연 뒤 `isOpenedAt` 으로 견준다.
 *  - Windows: 둘 다 없어 경로로 다시 확인한다 — 위의 틈이 남는다.
 */
import * as fs from 'fs';

const fsp = fs.promises;

/** macOS `<sys/fcntl.h>` 의 O_NOFOLLOW_ANY — Node 상수에 없다. `O_NOFOLLOW` 와 함께 주면 EINVAL 이다. */
const DARWIN_O_NOFOLLOW_ANY = 0x20000000;
const NO_LINKS = process.platform === 'darwin' ? DARWIN_O_NOFOLLOW_ANY : fs.constants.O_NOFOLLOW ?? 0;

/** 같은 파일인가 — Windows 는 stat 과 fstat 이 볼륨 번호를 64비트·32비트로 따로 줄 수 있어 아래 32비트만 본다. */
export function sameFile(a: fs.BigIntStats, b: fs.BigIntStats): boolean {
    const dev = (s: fs.BigIntStats): bigint => (process.platform === 'win32' ? BigInt.asUintN(32, s.dev) : s.dev);
    return a.ino === b.ino && dev(a) === dev(b);
}

/** 심링크를 따라가지 않고 연다(걸리면 ELOOP). `real` 은 realpath 로 푼 경로여야 한다. 연 뒤 반드시 `isOpenedAt` 을 본다. */
export function openReal(real: string, flags: number, mode?: number): Promise<fs.promises.FileHandle> {
    return fsp.open(real, flags | NO_LINKS, mode);
}

/** 연 파일이 `real` 자리의 파일인가. */
export async function isOpenedAt(fh: fs.promises.FileHandle, real: string): Promise<boolean> {
    if (process.platform === 'darwin') return true; // 심링크가 있었으면 열리지 않았다
    if (process.platform === 'linux') return await fsp.readlink(`/proc/self/fd/${fh.fd}`).catch(() => null) === real;
    const [again, now] = await Promise.all([fsp.realpath(real), fsp.stat(real, { bigint: true })]).catch(() => [null, null] as const);
    return again === real && now !== null && sameFile(now, await fh.stat({ bigint: true }));
}
