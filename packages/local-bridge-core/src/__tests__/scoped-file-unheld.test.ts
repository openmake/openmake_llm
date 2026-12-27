/**
 * 폴더를 붙잡지 못하는 OS(Windows)의 지우기 — 확인을 지난 뒤 상위 폴더가 폴더 밖으로 바뀌어도 그 너머를 지우지 않는다.
 *
 * 이 시험은 Windows 의 갈래를 다른 OS 에서 돌린다(`process.platform` 을 바꿔 모듈을 새로 읽는다). NTFS 의 규칙 — 안의 것이 열려 있는 폴더는 이름을 바꿔
 * 주지 않는다 — 은 **흉내 낸 것**이다: 바꿔치기하는 쪽은 열린 것이 없는 순간이 올 때까지 기다린다. 그 규칙 아래에서 틈이 없음을 보일 뿐, 규칙 자체를
 * 실제 Windows 에서 확인한 것은 아니다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Closed } from '../closed';

type Scoped = typeof import('../scoped-file');
const real = process.platform;
let scoped: Scoped;
beforeAll(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    jest.isolateModules(() => { scoped = require('../scoped-file') as Scoped; });
});
afterAll(() => { Object.defineProperty(process, 'platform', { value: real }); });

const TREE = ['a', 'b', 'e/f', 'e/g'];
/** 바꿔치기를 끼울 호출 — `rm` 은 종전 코드가 쓰던 것. */
const CALLS = ['lstat', 'open', 'realpath', 'readdir', 'rm'] as const;
/** 이 호출에서는 바꿔치기할 순간이 없다 — 훑기는 늘 연 채로만 하고, `rm` 은 이제 부르지 않는다. */
const NEVER: readonly string[] = ['readdir', 'rm'];

(real === 'win32' ? describe.skip : describe)('붙잡지 못하는 OS 의 지우기', () => {
    let [tmp, root, out] = ['', '', ''];
    beforeEach(() => {
        tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-unheld-')));
        [root, out] = [path.join(tmp, 'root'), path.join(tmp, 'out')];
        for (const base of [path.join(root, 'sub/d'), path.join(out, 'd')]) for (const f of TREE) {
            fs.mkdirSync(path.dirname(path.join(base, f)), { recursive: true });
            fs.writeFileSync(path.join(base, f), 'x');
        }
    });
    afterEach(() => { jest.restoreAllMocks(); fs.rmSync(tmp, { recursive: true, force: true }); });
    const outside = (): string[] => TREE.filter((f) => fs.existsSync(path.join(out, 'd', f)));

    it('바꾸지 않으면 통째로 지운다 — 심링크는 링크만', async () => {
        fs.symlinkSync(out, path.join(root, 'sub/d/link'));
        await scoped.deleteScoped({ root, base: root, closed: Closed.NONE }, 'sub/d', null);
        expect(fs.existsSync(path.join(root, 'sub/d'))).toBe(false);
        expect(outside()).toEqual(TREE);
    });

    /** n 번째 `call` 부터, 열린 것이 없는 첫 순간에 상위를 바꿔치기한다. 부른 횟수와 바꿨는지를 돌려준다. */
    async function deleteWhileSwapping(call: (typeof CALLS)[number], nth: number): Promise<{ seen: number; swapped: boolean }> {
        const sub = path.join(root, 'sub');
        let [seen, open, swapped] = [0, 0, false];
        for (const name of CALLS) {
            const orig = fs.promises[name] as (...a: unknown[]) => Promise<unknown>;
            jest.spyOn(fs.promises, name).mockImplementation((async (...a: unknown[]) => {
                // fs 는 같은 작업자의 시험 파일끼리 한 객체다 — 앞 파일이 남긴 뒷일의 호출은 세지 않는다
                if (!String(a[0]).startsWith(root)) return orig.apply(fs.promises, a);
                if (name === call) seen++;
                if (seen >= nth && !swapped && open === 0) { swapped = true; fs.renameSync(sub, path.join(root, 'moved')); fs.symlinkSync(out, sub); }
                if (name !== 'open') return orig.apply(fs.promises, a);
                const inside = String(a[0]).startsWith(sub + path.sep);
                if (inside) open++; // 여는 도중도 센다 — 커널이 열고 나서 돌려주기까지 사이가 있다
                const fh = await orig.apply(fs.promises, a).catch((e: unknown) => { if (inside) open--; throw e; }) as fs.promises.FileHandle;
                const close = fh.close.bind(fh);
                fh.close = async () => { await close(); if (inside) open--; };
                return fh;
            }) as never);
        }
        await scoped.deleteScoped({ root, base: root, closed: Closed.NONE }, 'sub/d', null).catch(() => undefined);
        jest.restoreAllMocks();
        return { seen, swapped };
    }

    it.each(CALLS)('%s 를 부를 때마다 상위를 폴더 밖 심링크로 바꾸려 해도 밖의 것은 남는다', async (call) => {
        let swaps = 0;
        for (let nth = 1; nth <= 60; nth++) {
            const { seen, swapped } = await deleteWhileSwapping(call, nth);
            expect({ call, nth, outside: outside() }).toEqual({ call, nth, outside: TREE });
            if (swapped) swaps++;
            if (seen < nth) { expect(swaps > 0).toBe(!NEVER.includes(call)); return; } // 모든 자리를 지났고, 실제로 바꾼 적이 있다
            fs.rmSync(path.join(root), { recursive: true, force: true });
            for (const f of TREE) { fs.mkdirSync(path.dirname(path.join(root, 'sub/d', f)), { recursive: true }); fs.writeFileSync(path.join(root, 'sub/d', f), 'x'); }
        }
        throw new Error('부르는 횟수가 시험의 상한보다 많다');
    });
});
