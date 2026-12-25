/**
 * code_nav 의 훑기–읽기 사이 틈 — 2026-12-24 보안 점검 F-3.
 *
 * 훑기는 심링크를 건너뛰지만, 훑은 뒤 경로로 다시 열었다. 그 사이 폴더 안의 다른 프로세스가 폴더나 파일을 밖을 가리키는 심링크로 바꾸면
 * grep 이 폴더 밖 내용을 돌려줬다(승인 창이 없는 도구다). `readdir` 직후에 바꿔치기해 흉내 낸다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCodeNav } from '../code-nav';

const posix = process.platform === 'win32' ? describe.skip : describe;
const fsp = jest.requireActual<typeof import('fs')>('fs').promises;

let tmp = '';
let root = '';
let out = '';
beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-nav-swap-')));
    [root, out] = [path.join(tmp, 'root'), path.join(tmp, 'out')];
    for (const d of [path.join(root, 'sub'), path.join(out, 'sub')]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(root, 'top.txt'), 'needle top\n');
    fs.writeFileSync(path.join(root, 'sub/a.txt'), 'needle inside\n');
    fs.writeFileSync(path.join(out, 'sub/a.txt'), 'needle OUTSIDE\n\n\n');
    fs.writeFileSync(path.join(out, 'sub/only-outside.txt'), 'needle OUTSIDE\n');
});
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(tmp, { recursive: true, force: true }); });

const swapDir = (): void => { fs.renameSync(path.join(root, 'sub'), path.join(root, 'old')); fs.symlinkSync(path.join(out, 'sub'), path.join(root, 'sub')); };
const swapFile = (): void => { fs.rmSync(path.join(root, 'sub/a.txt')); fs.symlinkSync(path.join(out, 'sub/a.txt'), path.join(root, 'sub/a.txt')); };
/**
 * 연결 폴더의 `dir` 을 읽은 직후 한 번 바꿔치기한다 — `.` 은 `sub` 를 읽기 전, `sub` 는 다 훑은 뒤. 부른 횟수로 세지 않는다: fs 는 같은 작업자의 시험
 * 파일끼리 한 객체라, 앞 파일이 띄운 명령의 뒷정리(`pruneExecCaches`)가 여기서 폴더를 읽으면 바꿔치기가 앞당겨졌다.
 */
function swapAfterReading(swap: () => void, dir: string): void {
    const readdir = fsp.readdir.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
    let done = false;
    jest.spyOn(fsp, 'readdir').mockImplementation((async (...a: unknown[]) => {
        const r = await readdir(...a);
        if (!done && a[0] === path.join(root, dir)) { done = true; swap(); }
        return r;
    }) as never);
}
const SWAPS = [['훑은 뒤 폴더', swapDir, 'sub'], ['훑은 뒤 파일', swapFile, 'sub'], ['훑는 도중 폴더', swapDir, '.']] as const;

posix('code_nav — 훑은 뒤 바꿔치기(F-3)', () => {
    it.each(SWAPS)('grep: %s 자리를 폴더 밖 심링크로 바꾸면 그 내용을 돌려주지 않는다', async (_n, swap, dir) => {
        swapAfterReading(swap, dir);
        expect((await runCodeNav(root, root, { op: 'grep', pattern: 'needle' })).matches).toEqual(['top.txt:1:needle top']);
    });

    it.each(SWAPS)('files: %s 자리를 바꾸면 그 이름과 줄 수를 싣지 않는다', async (_n, swap, dir) => {
        swapAfterReading(swap, dir);
        expect((await runCodeNav(root, root, { op: 'files' })).files).toEqual([{ path: 'top.txt', lines: 1 }]);
    });

    it('시작 경로 자체가 확인 뒤 폴더 밖 심링크로 바뀌었으면 거절한다', async () => {
        swapDir();
        await expect(runCodeNav(root, path.join(root, 'sub'), { op: 'grep', pattern: 'needle' })).rejects.toThrow('심링크 스코프 탈출 거부: sub');
    });

    it('연결 폴더 안을 가리키는 시작 심링크는 종전처럼 따라가고 요청한 이름으로 싣는다', async () => {
        fs.symlinkSync('sub', path.join(root, 'alias'));
        fs.symlinkSync('sub/a.txt', path.join(root, 'one'));
        expect((await runCodeNav(root, path.join(root, 'alias'), { op: 'grep', pattern: 'needle' })).matches).toEqual(['alias/a.txt:1:needle inside']);
        expect((await runCodeNav(root, path.join(root, 'one'), { op: 'files' })).files).toEqual([{ path: 'one', lines: 1 }]);
    });

    it('연결 폴더를 심링크 경로로 열어도 된다', async () => {
        fs.symlinkSync(root, path.join(tmp, 'link'));
        const base = path.join(tmp, 'link');
        expect((await runCodeNav(base, path.join(base, 'sub'), { op: 'grep', pattern: 'needle' })).matches).toEqual(['sub/a.txt:1:needle inside']);
    });

    it('읽을 권한이 없는 파일은 종전처럼 줄 수 0 으로 싣는다', async () => {
        if (process.getuid?.() === 0) return;
        fs.chmodSync(path.join(root, 'sub/a.txt'), 0);
        expect((await runCodeNav(root, root, { op: 'files' })).files).toEqual([{ path: 'sub/a.txt', lines: 0 }, { path: 'top.txt', lines: 1 }]);
    });
});
