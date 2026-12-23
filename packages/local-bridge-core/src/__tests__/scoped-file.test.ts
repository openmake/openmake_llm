/**
 * 파일 kind 의 검사–사용 사이 틈 — 2026-12-23 보안 점검 B-3.
 *
 * 스코프 검사를 지난 뒤 여는 순간에 경로가 폴더 밖 심링크로 바뀌는 경우를 `fs.promises.open`(지우기는 `lstat`) 직전에 바꿔치기해 흉내 낸다.
 * 고치기 전에는 읽기가 폴더 밖 내용을 돌려주고 쓰기가 폴더 밖 파일을 덮어썼다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BridgeCore } from '../core';
import type { BridgeMsg, BridgeResult } from '../types';

const posix = process.platform === 'win32' ? describe.skip : describe;
const fsp = jest.requireActual<typeof import('fs')>('fs').promises;

let tmp = '';
let root = '';
let out = '';
beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-scoped-file-')));
    [root, out] = [path.join(tmp, 'root'), path.join(tmp, 'out')];
    for (const d of [path.join(root, 'sub'), path.join(out, 'sub')]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(root, 'sub/a.txt'), 'inside');
    fs.writeFileSync(path.join(out, 'sub/a.txt'), 'OUTSIDE');
});
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function run(m: BridgeMsg): Promise<BridgeResult> {
    const core = new BridgeCore({ folder: root, confirm: async () => 'no', sandboxProfileDir: '' });
    return new Promise((resolve, reject) => { core.handleExec(m, resolve).catch(reject); });
}
const write = (p: string, text: string): BridgeMsg => ({ kind: 'write', path: p, contentB64: Buffer.from(text).toString('base64') });

/** n 번째 `open` 직전에 바꿔치기한다. */
function swapBeforeOpen(swap: () => void, n = 1): void {
    const open = fsp.open.bind(fsp);
    let calls = 0;
    jest.spyOn(fsp, 'open').mockImplementation((...a) => { if (++calls === n) swap(); return open(...a); });
}
const swapDir = (): void => { fs.renameSync(path.join(root, 'sub'), path.join(root, 'old')); fs.symlinkSync(path.join(out, 'sub'), path.join(root, 'sub')); };
const swapFile = (): void => { fs.rmSync(path.join(root, 'sub/a.txt')); fs.symlinkSync(path.join(out, 'sub/a.txt'), path.join(root, 'sub/a.txt')); };
/** macOS 는 커널이 열지 않고(경로가 바뀜), 그 밖은 연 뒤 다시 풀어 알아낸다(스코프 탈출) */
const REFUSED = /심링크 스코프 탈출 거부|경로가 바뀌어 거부/;
const outside = (): string => fs.readFileSync(path.join(out, 'sub/a.txt'), 'utf8');

posix('검사 뒤 바꿔치기(B-3)', () => {
    it.each([['중간 폴더', swapDir], ['파일', swapFile]] as const)('read: %s 자리를 폴더 밖 심링크로 바꾸면 내용을 돌려주지 않는다', async (_n, swap) => {
        swapBeforeOpen(swap);
        await expect(run({ kind: 'read', path: 'sub/a.txt' })).rejects.toThrow(REFUSED);
    });

    it('read: 연 뒤 원래대로 되돌려도 다른 파일이면 거절한다', async () => {
        swapBeforeOpen(swapDir);
        const realpath = fsp.realpath.bind(fsp) as (p: string) => Promise<string>;
        let calls = 0;
        jest.spyOn(fsp, 'realpath').mockImplementation((async (p: string) => {
            if (fs.lstatSync(path.join(root, 'sub')).isSymbolicLink() && ++calls === 1) {
                fs.unlinkSync(path.join(root, 'sub'));
                fs.renameSync(path.join(root, 'old'), path.join(root, 'sub'));
            }
            return realpath(p);
        }) as never);
        await expect(run({ kind: 'read', path: 'sub/a.txt' })).rejects.toThrow('확인하는 사이 경로가 바뀌어 거부했습니다: sub/a.txt');
    });

    // 2026-12-24 — 확인이 "다시 풀기"와 "stat" 두 번이라, 그 사이에 폴더와 심링크를 번갈아 놓으면 둘 다 지났다(쉬지 않고 번갈아 놓는 프로세스로 실측).
    it('read: 다시 푸는 순간에는 되돌리고 stat 하는 순간에는 또 바꿔도 폴더 밖 내용을 돌려주지 않는다', async () => {
        const [sub, old] = [path.join(root, 'sub'), path.join(root, 'old')];
        const restore = (): void => { if (fs.existsSync(old)) { fs.unlinkSync(sub); fs.renameSync(old, sub); } };
        let opened = false;
        const open = fsp.open.bind(fsp);
        jest.spyOn(fsp, 'open').mockImplementation(async (...a) => { swapDir(); try { return await open(...a); } finally { opened = true; } });
        const realpath = fsp.realpath.bind(fsp) as (p: string) => Promise<string>;
        jest.spyOn(fsp, 'realpath').mockImplementation((async (p: string) => { if (opened) restore(); return realpath(p); }) as never);
        const stat = fsp.stat.bind(fsp) as (p: string, o?: fs.StatOptions) => Promise<fs.Stats>;
        jest.spyOn(fsp, 'stat').mockImplementation((async (p: string, o?: fs.StatOptions) => { if (opened && !fs.existsSync(old)) swapDir(); return stat(p, o); }) as never);
        await expect(run({ kind: 'read', path: 'sub/a.txt' })).rejects.toThrow('경로가 바뀌어 거부했습니다: sub/a.txt');
    });

    it.each([['중간 폴더', swapDir], ['파일', swapFile]] as const)('write: %s 자리를 바꿔도 폴더 밖 파일을 자르거나 쓰지 않는다', async (_n, swap) => {
        swapBeforeOpen(swap);
        await expect(run(write('sub/a.txt', 'x'))).rejects.toThrow(REFUSED);
        expect(outside()).toBe('OUTSIDE');
    });

    it('write(새 파일): 폴더 밖에 만들어졌으면 지우고 거절한다', async () => {
        swapBeforeOpen(swapDir, 2); // 첫 open 은 "없음", 둘째가 배타적 생성
        await expect(run(write('sub/new.txt', 'x'))).rejects.toThrow(REFUSED);
        expect(fs.readdirSync(path.join(out, 'sub'))).toEqual(['a.txt']);
    });

    it('write: 검사 뒤 폴더 안 심링크로 .git/config 를 가리키게 바꿔도 쓰지 않는다', async () => {
        fs.mkdirSync(path.join(root, '.git'));
        fs.writeFileSync(path.join(root, '.git/config'), 'keep');
        swapBeforeOpen(() => { fs.rmSync(path.join(root, 'sub'), { recursive: true }); fs.mkdirSync(path.join(root, 'x')); fs.symlinkSync(path.join(root, '.git'), path.join(root, 'sub')); });
        await expect(run(write('sub/config', 'x'))).rejects.toThrow(/경로가 바뀌어 거부/);
        expect(fs.readFileSync(path.join(root, '.git/config'), 'utf8')).toBe('keep');
    });

    it('delete: 폴더를 재확인하는 사이 상위가 폴더 밖 심링크로 바뀌면 지우지 않는다', async () => {
        fs.mkdirSync(path.join(root, 'sub/d'));
        fs.mkdirSync(path.join(out, 'sub/d'));
        fs.writeFileSync(path.join(out, 'sub/d/keep'), '');
        const lstat = fsp.lstat.bind(fsp) as (p: string) => Promise<fs.Stats>;
        jest.spyOn(fsp, 'lstat').mockImplementation((async (p: string) => {
            const st = await lstat(p);
            // deleteScoped 가 부모를 확정한 뒤 대상을 보는 lstat — 그 직후에 바꾼다.
            const stack = new Error().stack ?? '';
            if (stack.includes('deleteScoped') && !/assertGitPathAllowed|safeFromAsync|realInScope/.test(stack) && String(p) === path.join(root, 'sub/d')) swapDir();
            return st;
        }) as never);
        await expect(run({ kind: 'delete', path: 'sub/d' })).rejects.toThrow(/심링크 스코프 탈출 거부|경로가 바뀌어 거부/);
        expect(fs.existsSync(path.join(out, 'sub/d/keep'))).toBe(true);
    });
});

posix('바꾸지 않으면 종전대로', () => {
    it('폴더 안 심링크로 읽고 쓰며, 심링크를 지우면 링크만 지운다', async () => {
        fs.symlinkSync(path.join(root, 'sub/a.txt'), path.join(root, 'link'));
        expect(await run({ kind: 'read', path: 'link' })).toEqual({ ok: true, content: 'inside' });
        await run(write('link', 'via link'));
        expect(fs.readFileSync(path.join(root, 'sub/a.txt'), 'utf8')).toBe('via link');
        await run({ kind: 'delete', path: 'link' });
        expect([fs.existsSync(path.join(root, 'link')), fs.existsSync(path.join(root, 'sub/a.txt'))]).toEqual([false, true]);
    });
    it('짧은 내용으로 덮어쓰면 뒤가 남지 않고, 새 하위 폴더도 만든다', async () => {
        await run(write('sub/a.txt', 'x'));
        await run(write('n/e/w.txt', 'new'));
        expect([fs.readFileSync(path.join(root, 'sub/a.txt'), 'utf8'), fs.readFileSync(path.join(root, 'n/e/w.txt'), 'utf8')]).toEqual(['x', 'new']);
    });
    it('없는 것을 지우면 성공이고, 폴더는 통째로 지운다', async () => {
        expect(await run({ kind: 'delete', path: 'none/x' })).toEqual({ ok: true });
        expect(await run({ kind: 'delete', path: 'sub' })).toEqual({ ok: true });
        expect(fs.existsSync(path.join(root, 'sub'))).toBe(false);
    });
});
