/**
 * 바꿔치기 경쟁 시험의 도구 — 한 자리를 원래 것과 바깥을 가리키는 심링크로 쉬지 않고 바꿔 놓는 별도 프로세스(컨테이너의 셸이
 * 할 수 있는 일)와, 그동안 되풀이해 밖에 닿은 횟수를 세는 반복.
 */
import { spawn, type ChildProcess } from 'child_process';

/** 한 시험이 경쟁하는 시간 — 고치기 전에는 이 안에 수십~수천 번 밖에 닿았다 */
const RACE_MS = 1_200;
/**
 * argv: 바꿀 자리, 치워 둘 자리, 심링크가 가리킬 바깥. 그 자리를 심링크와 원래 것(폴더면 안에 secret)으로 번갈아 바꾸고 무작위로
 * 잠깐씩 머문다 — 여러 단계가 이어지는 작업의 틈도 맞고, 쓰는 쪽이 그 자리에 폴더를 만들어도 되찾는다
 */
const SWAPPER = `
const fs = require('fs'); const [at, aside, outside] = process.argv.slice(1);
const go = (run) => { try { run(); } catch {} };
const dwell = () => { for (const until = process.hrtime.bigint() + BigInt(Math.floor(Math.random() * 400_000)); process.hrtime.bigint() < until;); };
process.stdout.write('ready');
for (;;) {
    go(() => fs.renameSync(at, aside)); go(() => fs.symlinkSync(outside, at)); dwell();
    go(() => fs.unlinkSync(at)); go(() => fs.renameSync(aside, at)); go(() => fs.writeFileSync(at + '/secret', '안쪽', { flag: 'wx' })); dwell();
    go(() => { if (!fs.lstatSync(at).isSymbolicLink()) fs.rmSync(aside, { recursive: true, force: true }); }); // 원래 것이 제자리에 없으면 다음에 되돌린다
}`;

let swapper: ChildProcess | undefined;

/** at 자리를 target 을 가리키는 심링크와 번갈아 바꾸기 시작한다. aside 는 원래 것을 치워 둘 빈 자리 */
export async function startSwapping(at: string, aside: string, target: string): Promise<void> {
    const child = spawn(process.execPath, ['-e', SWAPPER, at, aside, target], { stdio: ['ignore', 'pipe', 'ignore'] });
    swapper = child;
    await new Promise((resolve) => child.stdout.once('data', resolve));
}

export async function stopSwapping(): Promise<void> {
    const child = swapper;
    swapper = undefined;
    if (!child) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await exited;
}

/** 경쟁하는 동안 되풀이하고 밖에 닿은 횟수를 센다. 거절(예외)은 정상이다. 한 번이라도 제대로 된 결과가 있어야 시험이 뜻이 있다 */
export async function race(attempt: () => Promise<unknown>, escaped: (result: unknown) => Promise<boolean>): Promise<{ escapes: number; succeeded: number }> {
    const counts = { escapes: 0, succeeded: 0 };
    for (const until = Date.now() + RACE_MS; Date.now() < until;) {
        const result = await attempt().then((value) => { counts.succeeded++; return value; }, () => undefined);
        if (await escaped(result)) counts.escapes++;
    }
    return counts;
}
