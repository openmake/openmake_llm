/**
 * 호스트가 작업 폴더 파일을 읽고 지우는 자리 — 컨테이너의 셸이 심링크를 만들거나 검사와 실행 사이에 바꿔 놓아도
 * 작업 폴더 밖의 내용이 새거나 지워지지 않는다.
 */
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import { WorkspacePathEscapeError } from '../executor';
import { TaskSandbox } from '../sandbox';

let base: string;
let ws: string;
let outside: string;
let box: TaskSandbox;
const exists = (p: string) => fsp.lstat(p).then(() => true, () => false);

beforeEach(async () => {
    base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'host-rd-')));
    box = new TaskSandbox('t1', { ...getTaskSandboxConfig(), workspaceRoot: path.join(base, 'root'), workspaceQuota: 1000 });
    ws = box.hostWorkdir;
    outside = path.join(base, 'outside');
    await fsp.mkdir(path.join(ws, 'sub'), { recursive: true });
    await fsp.mkdir(outside);
    await fsp.writeFile(path.join(outside, 'a.txt'), 'HOST');
    await fsp.writeFile(path.join(ws, 'sub', 'a.txt'), '안쪽');
});
afterEach(async () => {
    jest.restoreAllMocks();
    await fsp.rm(base, { recursive: true, force: true });
});

describe('readFile', () => {
    it('작업 폴더 안 파일과 안을 가리키는 심링크는 읽는다', async () => {
        await fsp.symlink('sub/a.txt', path.join(ws, 'alias'));
        await expect(box.readFile('sub/a.txt')).resolves.toBe('안쪽');
        await expect(box.readFile('/workspace/alias')).resolves.toBe('안쪽');
        await expect(box.readFile('none.txt')).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('검사한 뒤 여는 사이에 파일이 밖을 가리키는 심링크로 바뀌면 읽지 않는다', async () => {
        swapBeforeOpen(async () => {
            await fsp.rm(path.join(ws, 'sub', 'a.txt'));
            await fsp.symlink(path.join(outside, 'a.txt'), path.join(ws, 'sub', 'a.txt'));
        });
        await expect(box.readFile('sub/a.txt')).rejects.toMatchObject({ code: 'ELOOP' });
    });

    it('검사한 뒤 여는 사이에 상위 폴더가 바뀌면 읽지 않는다 — 되돌려 놓아도 다른 파일이라 거절한다', async () => {
        const swap = async () => {
            await fsp.rename(path.join(ws, 'sub'), path.join(ws, 'moved'));
            await fsp.symlink(outside, path.join(ws, 'sub'));
        };
        swapBeforeOpen(swap);
        await expect(box.readFile('sub/a.txt')).rejects.toBeInstanceOf(WorkspacePathEscapeError);

        await fsp.rm(path.join(ws, 'sub'));
        await fsp.rename(path.join(ws, 'moved'), path.join(ws, 'sub'));
        swapBeforeOpen(swap, async () => {
            await fsp.rm(path.join(ws, 'sub'));
            await fsp.rename(path.join(ws, 'moved'), path.join(ws, 'sub'));
        });
        await expect(box.readFile('sub/a.txt')).rejects.toBeInstanceOf(WorkspacePathEscapeError);
    });

    it('폴더와 쿼터보다 큰 파일은 읽지 않는다', async () => {
        await fsp.writeFile(path.join(ws, 'big'), 'x'.repeat(1001));
        await expect(box.readFile('sub')).rejects.toMatchObject({ reason: 'not_file' });
        await expect(box.readFile('big')).rejects.toMatchObject({ reason: 'too_large' });
    });

    /** 실제 open 바로 앞뒤에 끼어든다(컨테이너의 셸이 경쟁하는 자리). */
    function swapBeforeOpen(before: () => Promise<void>, after?: () => Promise<void>): void {
        const mod = jest.requireActual<typeof fsp>('fs/promises');
        const open = mod.open;
        jest.spyOn(mod, 'open').mockImplementationOnce(async (...args) => {
            await before();
            const fh = await open(...args);
            await after?.();
            return fh;
        });
    }
});

describe('deleteFile', () => {
    it('심링크는 링크만 지운다 — 안쪽 대상도 바깥 대상도 남는다', async () => {
        await fsp.symlink('sub', path.join(ws, 'in'));
        await fsp.symlink(outside, path.join(ws, 'out'));
        await fsp.symlink(path.join(base, 'gone'), path.join(ws, 'dangling'));
        for (const name of ['in', 'out', 'dangling']) {
            await box.deleteFile(name);
            expect(await exists(path.join(ws, name))).toBe(false);
        }
        await expect(fsp.readFile(path.join(ws, 'sub', 'a.txt'), 'utf8')).resolves.toBe('안쪽');
        await expect(fsp.readFile(path.join(outside, 'a.txt'), 'utf8')).resolves.toBe('HOST');
    });

    it('폴더를 지울 때 그 안의 심링크를 따라가지 않는다', async () => {
        await fsp.symlink(outside, path.join(ws, 'sub', 'out'));
        await box.deleteFile('sub');
        expect(await exists(path.join(ws, 'sub'))).toBe(false);
        expect(await exists(path.join(outside, 'a.txt'))).toBe(true);
    });

    it('밖을 가리키는 폴더를 거친 삭제와 루트 삭제는 거절하고, 없는 것은 조용히 넘어간다', async () => {
        await fsp.symlink(outside, path.join(ws, 'out'));
        await expect(box.deleteFile('out/a.txt')).rejects.toBeInstanceOf(WorkspacePathEscapeError);
        expect(await exists(path.join(outside, 'a.txt'))).toBe(true);
        for (const root of ['.', '/workspace', 'sub/..']) await expect(box.deleteFile(root)).rejects.toThrow('루트는 삭제할 수 없습니다');
        await expect(box.deleteFile('none/none.txt')).resolves.toBeUndefined();
    });
});
