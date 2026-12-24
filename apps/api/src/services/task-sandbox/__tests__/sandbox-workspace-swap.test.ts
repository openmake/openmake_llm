/**
 * 작업 폴더의 중간 폴더를 실제 폴더와 바깥을 가리키는 심링크로 쉬지 않고 바꿔 놓는 프로세스가 있어도(컨테이너의 셸이 할 수 있다)
 * 호스트의 삭제·쓰기·복사·읽기·목록(H-5)과 실시간 화면(H-9)이 작업 폴더 밖에 닿지 않는다(보안 점검). 내려받기는 routes 쪽 시험이 본다.
 */
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import { LIVE_VIEW } from '../../../config/agent-task-live-view';
import { readLiveView } from '../live-view';
import { TaskSandbox } from '../sandbox';
import { dirSizeBytes } from '../sandbox-workspace-fs';
import { race, startSwapping, stopSwapping } from './swap-support';

let base: string;
let ws: string;
let outside: string;
let box: TaskSandbox;

beforeEach(async () => {
    base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'ws-swap-')));
    box = new TaskSandbox('t1', { ...getTaskSandboxConfig(), workspaceRoot: path.join(base, 'root'), workspaceQuota: 1_000_000 });
    ws = box.hostWorkdir;
    outside = path.join(base, 'outside');
    await fsp.mkdir(path.join(ws, 'd'), { recursive: true });
    await fsp.mkdir(path.join(outside, 'x'), { recursive: true });
    await fsp.writeFile(path.join(outside, 'x', 'keep'), 'HOST');
    await fsp.writeFile(path.join(outside, 'secret'), 'HOST');
    await fsp.writeFile(path.join(ws, 'd', 'secret'), '안쪽');
});
afterEach(async () => {
    await stopSwapping();
    await fsp.rm(base, { recursive: true, force: true });
});

const swap = (rel: string): Promise<void> => startSwapping(path.join(ws, rel), path.join(ws, '.aside'), outside);
const lost = async (p: string): Promise<boolean> => fsp.lstat(p).then(() => false, () => true);

it('삭제 — 상위 폴더를 바꿔 놓아도 밖의 폴더는 지워지지 않는다', async () => {
    await swap('d');
    const r = await race(() => box.deleteFile('d/x'), async () => {
        if (!await lost(path.join(outside, 'x', 'keep'))) return false;
        await fsp.mkdir(path.join(outside, 'x'), { recursive: true });
        await fsp.writeFile(path.join(outside, 'x', 'keep'), 'HOST');
        return true;
    });
    expect(r).toEqual({ escapes: 0, succeeded: expect.any(Number) });
    expect(r.succeeded).toBeGreaterThan(0);
});

it('삭제 — 지우는 폴더 안의 하위 폴더를 바꿔 놓아도 밖으로 내려가지 않는다', async () => {
    await fsp.mkdir(path.join(ws, 'tree', 'sub'), { recursive: true });
    await swap('tree/sub');
    const r = await race(async () => {
        await fsp.mkdir(path.join(ws, 'tree', 'sub'), { recursive: true }).catch(() => undefined);
        for (let i = 0; i < 20; i++) await fsp.writeFile(path.join(ws, 'tree', `f${i}`), '').catch(() => undefined);
        await box.deleteFile('tree');
    }, async () => {
        if (!await lost(path.join(outside, 'secret')) && !await lost(path.join(outside, 'x', 'keep'))) return false;
        await fsp.mkdir(path.join(outside, 'x'), { recursive: true });
        for (const f of ['secret', 'x/keep']) await fsp.writeFile(path.join(outside, f), 'HOST');
        return true;
    });
    expect(r.escapes).toBe(0);
    expect(r.succeeded).toBeGreaterThan(0);
});

it('사용량 합산 — 밖의 크기가 섞이지 않는다', async () => {
    await fsp.writeFile(path.join(outside, 'secret'), 'H'.repeat(100_000));
    await swap('d');
    const r = await race(() => dirSizeBytes(ws), async (size) => (size as number) > 50_000);
    expect(r).toEqual({ escapes: 0, succeeded: expect.any(Number) });
    expect(r.succeeded).toBeGreaterThan(0);
});

it('쓰기(호스트)·첨부 복사 — 밖에 파일을 만들거나 덮어쓰지 않는다', async () => {
    const src = path.join(base, 'src');
    await fsp.writeFile(src, 'IMPORTED');
    await swap('d');
    let n = 0;
    const r = await race(() => (n++ % 2 ? box.writeFile('d/secret', 'WRITTEN') : box.importFile('d/secret', src)), async () => {
        const [entries, secret] = [await fsp.readdir(outside), await fsp.readFile(path.join(outside, 'secret'), 'utf8')];
        if (secret === 'HOST' && entries.length === 2) return false;
        for (const e of entries) if (e !== 'x') await fsp.rm(path.join(outside, e));
        await fsp.writeFile(path.join(outside, 'secret'), 'HOST');
        return true;
    });
    expect(r.escapes).toBe(0);
    expect(r.succeeded).toBeGreaterThan(0);
});

it('읽기 — 밖의 내용이 나오지 않는다', async () => {
    await swap('d');
    const r = await race(() => box.readFile('d/secret'), async (text) => text === 'HOST');
    expect(r.escapes).toBe(0);
    expect(r.succeeded).toBeGreaterThan(0);
});

it('목록 — 밖의 파일 이름이 나오지 않는다', async () => {
    await swap('d');
    const names = race(() => box.listDir('d'), async (list) => !!(list as string[] | undefined)?.includes('x/'));
    expect(await names).toEqual({ escapes: 0, succeeded: expect.any(Number) });
    const files = await race(() => box.listWorkspaceFiles(), async (list) => !!(list as string[] | undefined)?.includes(path.join('d', 'x', 'keep')));
    expect(files.escapes).toBe(0);
    expect(files.succeeded).toBeGreaterThan(0);
});

it('실시간 화면 — 터미널 파일이 작업 폴더 안의 링크여도 밖의 내용이 나오지 않는다', async () => {
    const state = (output: string): string => JSON.stringify({ command: 'ls', output, truncatedHead: false, startedAt: 1, endedAt: null, exitCode: null });
    await fsp.writeFile(path.join(outside, 'secret'), state('HOST'));
    await fsp.writeFile(path.join(ws, 'd', 'secret'), state('안쪽'));
    await fsp.symlink(path.join('d', 'secret'), path.join(ws, LIVE_VIEW.TERMINAL_FILE));
    await swap('d');
    const noBrowser = async () => ({ browserControl: 'none' as const, frame: null }); // 브라우저(docker)를 부르지 않는다
    let inside = 0;
    const r = await race(async () => {
        const output = (await readLiveView('t1', ws, { skipFrame: true }, undefined, noBrowser)).terminal?.output;
        if (output === '안쪽') inside++;
        return output;
    }, async (output) => output === 'HOST');
    expect(r.escapes).toBe(0);
    expect(inside).toBeGreaterThan(0);
});
