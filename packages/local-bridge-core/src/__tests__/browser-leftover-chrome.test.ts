/** 예전 판이 남긴 Chrome — 전용 프로필을 쥔 고아만 끝내고, 그 밖의 프로세스는 건드리지 않는다. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';
import { endLeftoverChrome } from '../browser/leftover-chrome';

(process.platform === 'win32' ? describe.skip : describe)('endLeftoverChrome', () => {
    let profile = '';
    const pids: number[] = [];
    beforeEach(() => { profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-left over-'))); });
    afterEach(() => {
        for (const p of pids.splice(0)) try { process.kill(p, 'SIGKILL'); } catch { /* 이미 끝났다 */ }
        fs.rmSync(profile, { recursive: true, force: true });
    });
    const NODE = [process.execPath, '-e', 'setInterval(() => {}, 1e6)', '--'];
    const PORT = '--remote-debugging-port=0';
    /** 띄운 셸이 먼저 끝나 고아가 된 프로세스. */
    const orphan = (...args: string[]): number => {
        const r = spawnSync('/bin/sh', ['-c', '"$@" >/dev/null 2>&1 & echo $!', 'sh', ...NODE, ...args], { encoding: 'utf8' });
        pids.push(Number(r.stdout));
        return Number(r.stdout);
    };
    const lock = (pid: number, host = os.hostname()): void => fs.symlinkSync(`${host}-${pid}`, path.join(profile, 'SingletonLock'));
    const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

    it('디버깅 포트로 이 프로필을 쥔 고아를 끝낸다', async () => {
        const pid = orphan(PORT, `--user-data-dir=${profile}`, 'about:blank');
        lock(pid);
        expect(await endLeftoverChrome(profile)).toBe(true);
        expect(alive(pid)).toBe(false);
    });

    it.each<[string, (dir: string) => string[], string]>([
        ['다른 프로필의 Chrome(잠금의 번호가 다시 쓰였다)', (d) => [PORT, `--user-data-dir=${d}-2`], os.hostname()],
        ['사용자가 이 프로필로 직접 연 Chrome(포트 없음)', (d) => [`--user-data-dir=${d}`], os.hostname()],
        ['다른 PC 의 잠금', (d) => [PORT, `--user-data-dir=${d}`], 'other-host'],
    ])('%s 은 건드리지 않는다', async (_n, args, host) => {
        const pid = orphan(...args(profile));
        lock(pid, host);
        expect([await endLeftoverChrome(profile), alive(pid)]).toEqual([false, true]);
    });

    it('띄운 호스트가 살아 있으면 건드리지 않는다', async () => {
        const child = spawn(NODE[0], [...NODE.slice(1), PORT, `--user-data-dir=${profile}`], { stdio: 'ignore' });
        pids.push(child.pid!);
        lock(child.pid!);
        expect([await endLeftoverChrome(profile), alive(child.pid!)]).toEqual([false, true]);
    });

    it('잠금이 없거나 끝난 프로세스의 것이면 아무 일도 하지 않는다', async () => {
        expect(await endLeftoverChrome(profile)).toBe(false);
        lock(spawnSync('/usr/bin/true').pid);
        expect(await endLeftoverChrome(profile)).toBe(false);
    });
});
