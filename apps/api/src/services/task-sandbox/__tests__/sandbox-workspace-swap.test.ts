/**
 * 작업 폴더의 중간 폴더를 실제 폴더와 바깥을 가리키는 심링크로 쉬지 않고 바꿔 놓는 프로세스가 있어도(컨테이너의 셸이 할 수 있다)
 * 호스트의 삭제·쓰기·복사·읽기·목록이 작업 폴더 밖에 닿지 않는다(보안 점검 H-5).
 */
import { spawn, type ChildProcess } from 'child_process';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import { TaskSandbox } from '../sandbox';

/** 한 시험이 경쟁하는 시간 — 고치기 전에는 이 안에 수십~수천 번 밖에 닿았다 */
const RACE_MS = 1_200;
/**
 * argv: 바꿀 자리, 치워 둘 자리, 바깥 폴더. 그 자리를 심링크와 실제 폴더(안에 secret)로 번갈아 바꾸고 무작위로 잠깐씩 머문다 —
 * 여러 단계가 이어지는 작업의 틈도 맞고, 쓰는 쪽이 그 자리에 폴더를 만들어도 되찾는다
 */
const SWAPPER = `
const fs = require('fs'); const [at, aside, outside] = process.argv.slice(1);
const go = (run) => { try { run(); } catch {} };
const dwell = () => { for (const until = process.hrtime.bigint() + BigInt(Math.floor(Math.random() * 400_000)); process.hrtime.bigint() < until;); };
process.stdout.write('ready');
for (;;) {
    go(() => fs.renameSync(at, aside)); go(() => fs.symlinkSync(outside, at)); dwell();
    go(() => fs.unlinkSync(at)); go(() => fs.renameSync(aside, at)); go(() => fs.writeFileSync(at + '/secret', '안쪽', { flag: 'wx' })); dwell();
    go(() => fs.rmSync(aside, { recursive: true, force: true }));
}`;

let base: string;
let ws: string;
let outside: string;
let box: TaskSandbox;
let swapper: ChildProcess | undefined;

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

async function swap(rel: string): Promise<void> {
    const child = spawn(process.execPath, ['-e', SWAPPER, path.join(ws, rel), path.join(ws, '.aside'), outside], { stdio: ['ignore', 'pipe', 'ignore'] });
    swapper = child;
    await new Promise((resolve) => child.stdout.once('data', resolve));
}
async function stopSwapping(): Promise<void> {
    const child = swapper;
    swapper = undefined;
    if (!child) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await exited;
}
/** 경쟁하는 동안 되풀이하고 밖에 닿은 횟수를 센다. 거절(예외)은 정상이다. 한 번이라도 제대로 된 결과가 있어야 시험이 뜻이 있다 */
async function race(attempt: () => Promise<unknown>, escaped: (result: unknown) => Promise<boolean>): Promise<{ escapes: number; succeeded: number }> {
    const counts = { escapes: 0, succeeded: 0 };
    for (const until = Date.now() + RACE_MS; Date.now() < until;) {
        const result = await attempt().then((value) => { counts.succeeded++; return value; }, () => undefined);
        if (await escaped(result)) counts.escapes++;
    }
    return counts;
}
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
