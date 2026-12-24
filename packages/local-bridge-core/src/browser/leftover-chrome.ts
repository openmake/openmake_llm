/**
 * 예전 판이 남긴 Chrome 정리 — 파이프로 바꾸기 전 판(디버깅 포트)의 Chrome 은 호스트가 갑자기 죽어도 창이 남아 전용 프로필을 쥐고 있다. 그러면 새로
 * 띄운 Chrome 은 그쪽에 창만 열어 주고 곧바로 끝나, 사용자가 그 창을 찾아 닫을 때까지 브라우저를 시작할 수 없었다. 열린 디버깅 포트도 함께 남는다(F-1).
 *
 * 끝내는 것은 셋을 모두 확인한 프로세스 하나뿐이다: ① 프로필의 `SingletonLock`(Chrome 이 두는 `<호스트>-<pid>` 심링크)이 가리키고 ② 명령줄에 이 프로필과
 * 디버깅 포트가 함께 있으며(사용자가 연 Chrome 이나 지금 판이 띄운 것이 아니다) ③ 띄운 호스트가 이미 없다(고아). 호스트가 살아 있으면 두 판이 함께
 * 떠 있는 것이라 건드리지 않는다. Windows 의 Chrome 은 이 심링크를 두지 않아 찾지 못한다 — 종전처럼 창을 닫아 달라는 오류로 끝난다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { BROWSER_EXIT_WAIT_MS, BROWSER_POLL_MS } from '../constants';

const PS_TIMEOUT_MS = 3000;
/** 부모가 죽은 프로세스를 넘겨받는 것 — pid 1(macOS·Linux), 사용자 세션의 systemd(Linux). */
const REAPER_NAMES = ['systemd', 'init'];

/** 프로세스 하나의 ps 칸 하나 — 없거나 ps 가 실패하면 빈 글자. */
function ps(pid: number, column: string): Promise<string> {
    return new Promise((resolve) => {
        execFile('ps', ['-ww', '-o', `${column}=`, '-p', String(pid)], { encoding: 'utf8', timeout: PS_TIMEOUT_MS }, (err, out) => resolve(err ? '' : out.trim()));
    });
}

/** `SingletonLock` 이 가리키는 이 PC 의 pid — 없으면 null. */
async function lockedPid(profileDir: string): Promise<number | null> {
    const target = await fs.promises.readlink(path.join(profileDir, 'SingletonLock')).catch(() => '');
    const at = target.lastIndexOf('-');
    const pid = Number(target.slice(at + 1));
    return at > 0 && target.slice(0, at) === os.hostname() && Number.isInteger(pid) && pid > 1 ? pid : null;
}

async function isLeftover(pid: number, profileDir: string): Promise<boolean> {
    const command = `${await ps(pid, 'command')} `;
    if (!command.includes(` --user-data-dir=${profileDir} `) || !command.includes(' --remote-debugging-port=')) return false;
    const parent = Number(await ps(pid, 'ppid'));
    return parent === 1 || (parent > 1 && REAPER_NAMES.includes(path.basename(await ps(parent, 'comm'))));
}

/** 전용 프로필을 쥔 예전 판의 고아 Chrome 이 있으면 끝내고 끝날 때까지 기다린다. 끝냈으면 true. */
export async function endLeftoverChrome(profileDir: string): Promise<boolean> {
    const pid = await lockedPid(profileDir);
    if (pid === null || !await isLeftover(pid, profileDir)) return false;
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
        try { process.kill(pid, signal); } catch { return true; }
        for (const end = Date.now() + BROWSER_EXIT_WAIT_MS; Date.now() < end;) {
            await new Promise((r) => setTimeout(r, BROWSER_POLL_MS));
            if (!await isLeftover(pid, profileDir)) return true; // 끝났다(그 번호가 다른 프로세스에 다시 쓰여도 멈춘다)
        }
    }
    return false;
}
