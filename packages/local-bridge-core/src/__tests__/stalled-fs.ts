/**
 * 영영 끝나지 않는 파일 호출 흉내 — `dir` 안의 것만 멈추고 나머지는 그대로 둔다(되돌리기는 `jest.restoreAllMocks`).
 *
 * `fs` 는 한 워커가 차례로 도는 모든 스위트가 함께 쓴다. 통째로 바꾸면 앞 스위트의 코어가 뒤에서 하던 캐시 치우기(`pruneExecCaches`)가
 * 폴더를 연 채 멈추고, 그 핸들이 수거될 때 마침 돌던 다른 스위트가 "FileHandle object was closed during garbage collection" 으로 실패한다.
 */
import * as fs from 'fs';
import * as path from 'path';

export function stallFs(name: 'open' | 'readdir', dir: string): void {
    const roots = [dir, fs.realpathSync(dir)];
    const real = fs.promises[name].bind(fs.promises) as (...a: unknown[]) => Promise<unknown>;
    jest.spyOn(fs.promises, name).mockImplementation(((...a: unknown[]) => (
        roots.some((d) => a[0] === d || String(a[0]).startsWith(d + path.sep)) ? new Promise(() => { /* never */ }) : real(...a)
    )) as never);
}
