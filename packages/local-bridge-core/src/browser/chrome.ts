/**
 * 전용 프로필 Chrome 기동 — 디버깅 연결은 이 프로세스만 쥔 파이프(`--remote-debugging-pipe`, fd 3·4)다. 포트는 열지 않는다(cdp.ts 머리말).
 * 파이프는 띄운 프로세스의 것이라 이미 떠 있는 Chrome 에 다시 붙을 수 없다. 대신 호스트가 갑자기 죽어도 파이프가 닫혀 Chrome 이 스스로 끝난다.
 * 사용자의 평소 프로필은 건드리지 않는다 — Chrome 136 부터 기본 프로필에는 디버깅 연결을 열 수 없고, 평소 로그인 정보를 에이전트에 그대로
 * 넘기지 않으려는 뜻이기도 하다.
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import type { Readable, Writable } from 'stream';
import { BROWSER_HEADLESS, BROWSER_LAUNCH_TIMEOUT_MS, BROWSER_PROFILE_DIRECTORY } from '../constants';
import { CdpClient } from './cdp';

/** 플랫폼별 Chromium 계열 실행 파일 후보 — 앞의 것부터 찾는다. */
function candidates(): string[] {
    const home = process.env.HOME || process.env.USERPROFILE || '';
    if (process.platform === 'darwin') {
        return [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ];
    }
    if (process.platform === 'win32') {
        const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter((r): r is string => !!r);
        return roots.flatMap((r) => [
            path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ]);
    }
    return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
}

/** 쓸 수 있는 브라우저 실행 파일 — OMK_BRIDGE_CHROME 이 우선. 없으면 null. */
export function findChrome(): string | null {
    const override = process.env.OMK_BRIDGE_CHROME;
    if (override) return fs.existsSync(override) ? override : null;
    return candidates().find((p) => fs.existsSync(p)) ?? null;
}

export interface LaunchedChrome {
    /** 준비를 확인한 연결 */
    cdp: CdpClient;
    /** 이 호출이 띄운 프로세스 — 정리할 때 끈다 */
    proc: ChildProcess;
}

const EXITED_ERROR = 'Chrome 이 시작 직후 종료됐습니다 — 같은 전용 프로필을 쓰는 Chrome 이 이미 떠 있을 수 있습니다';

/**
 * 전용 프로필로 Chrome 을 띄우고 파이프로 첫 답이 올 때까지 기다린다. 준비되지 않으면 띄운 것을 끄고 던진다.
 * `onSpawn` 은 프로세스가 생긴 직후(첫 답 대기 전) 불린다 — 대기 중 호스트가 끝나도 그 Chrome 을 끄고 확인할 수 있게.
 */
export async function launchChrome(profileDir: string, signal?: AbortSignal, onSpawn?: (proc: ChildProcess) => void): Promise<LaunchedChrome> {
    const bin = findChrome();
    if (!bin) throw new Error('Chrome 을 찾지 못했습니다 — Google Chrome 을 설치하거나 OMK_BRIDGE_CHROME 에 실행 파일 경로를 지정하세요');
    fs.mkdirSync(profileDir, { recursive: true });
    const proc = spawn(bin, [
        '--remote-debugging-pipe',
        `--user-data-dir=${profileDir}`,
        // 기동 전에 Preferences 를 고친 프로필로 띄운다 — 없으면 Local State 의 마지막 사용 프로필로 뜬다(설계 B-9).
        `--profile-directory=${BROWSER_PROFILE_DIRECTORY}`,
        '--no-first-run',
        '--no-default-browser-check',
        ...(BROWSER_HEADLESS ? ['--headless=new'] : []),
        'about:blank',
    ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: false });
    const stopped = new Promise<never>((_, reject) => {
        const exited = (): void => reject(new Error(EXITED_ERROR));
        proc.once('exit', exited);
        proc.once('error', exited);
        // 호출부가 기동을 그만뒀다(LocalBrowser.dispose)
        const aborted = (): void => reject(new Error('Chrome 기동을 그만뒀습니다'));
        if (signal?.aborted) aborted(); else signal?.addEventListener('abort', aborted, { once: true });
    });
    stopped.catch(() => undefined); // 준비된 뒤의 종료는 연결(cdp)이 알린다
    onSpawn?.(proc);
    const [, , , toChrome, fromChrome] = proc.stdio;
    const cdp = new CdpClient({ toChrome: toChrome as Writable, fromChrome: fromChrome as Readable });
    const answered = cdp.send('Browser.getVersion', {}, undefined, BROWSER_LAUNCH_TIMEOUT_MS)
        .catch(() => { throw new Error(cdp.isOpen ? 'Chrome 이 응답하지 않습니다(시간 초과)' : EXITED_ERROR); });
    try {
        await Promise.race([answered, stopped]);
        return { cdp, proc };
    } catch (e) {
        cdp.close();
        try { proc.kill(); } catch { /* noop */ }
        throw e;
    }
}

/**
 * 끝났는지 — POSIX 에서는 거둬지지 않은 좀비도 끝난 것으로 본다('exit' 훅에서는 이벤트 루프가 돌지 않아 자식을 거두지 않는다).
 * ps 를 실행하지 못했거나 실패·빈 출력이면 끝났다고 보지 않는다 — 확인하지 못한 Chrome 은 SIGKILL·lingeringPid 보호를 거친다.
 * (ps 직전에 끝나 목록에서 빠진 경우는 다음 확인에서 kill(pid, 0) 이 잡는다.)
 */
function exitedSync(pid: number): boolean {
    try { process.kill(pid, 0); } catch { return true; }
    if (process.platform === 'win32') return false;
    const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
    if (r.error || r.status !== 0) return false;
    return r.stdout.trim().startsWith('Z');
}

/**
 * 띄운 Chrome 을 끄고 끝날 때까지(상한 `ms`) 동기로 기다린다 — 호스트 프로세스의 'exit' 훅에서 부른다.
 * 기다려야 호스트가 그 뒤에 놓는 자원(CLI 의 브라우저 주인 잠금)을 넘겨받은 쪽이 꺼지는 중인 Chrome 에 붙지 않는다.
 * 상한 안에 끝나지 않으면 강제로 끄고(SIGKILL) 한 번 더 상한까지 기다린다. 끝난 것을 확인했으면 true.
 */
export function killAndWaitSync(proc: ChildProcess, ms: number): boolean {
    if (proc.exitCode !== null || proc.signalCode !== null || proc.pid === undefined) return true;
    const pid = proc.pid;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    const waitExit = (): boolean => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
            if (exitedSync(pid)) return true;
            Atomics.wait(pause, 0, 0, 20);
        }
        return exitedSync(pid);
    };
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
        try { proc.kill(signal); } catch { /* 아래에서 끝났는지 본다 */ }
        if (waitExit()) return true;
    }
    return false;
}
