/**
 * 가둔 명령과 도구가 키체인의 항목을 읽지 못하는가. 임시 홈에 만든 키체인과, 아무 프로그램이나 묻지 않고 읽게 둔 가짜 항목으로 본다 — 창이 뜨지
 * 않는다. 사용자의 키체인 폴더에 닿으면 OS 가 그 자리에서 프로세스를 죽인다(Rust `tests/sandbox_keychain.rs` 와 같다).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync, type SpawnSyncReturns } from 'child_process';
import { SANDBOX_BIN, SANDBOX_ENABLED, sbq } from '../constants';
import { buildSandboxProfiles } from '../sandbox';

const NAME = 'omk-test-fake-item';
const VALUE = 'omk-test-fake-value';
const OPEN = '(version 1)(allow default)';

(SANDBOX_ENABLED ? describe : describe.skip)('키체인', () => {
    let home = '';
    const at = (p: string): string => path.join(home, p);
    beforeEach(() => {
        home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-kc-')));
        for (const d of ['Library/Keychains', 'Library/Preferences', 'repo']) fs.mkdirSync(at(d), { recursive: true });
    });
    afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

    const security = (profile: string, args: string[]): SpawnSyncReturns<string> => {
        const real = path.join(fs.realpathSync(os.userInfo().homedir), 'Library/Keychains');
        const trap = `(deny file* (subpath ${sbq(real)}) (with send-signal SIGKILL))`;
        return spawnSync(SANDBOX_BIN, ['-p', `${profile}\n${trap}`, '/usr/bin/security', ...args], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    };
    const finds = (profile: string): boolean => security(profile, ['find-generic-password', '-s', NAME, '-w']).stdout.trim() === VALUE;

    it('가둔 명령과 도구는 항목을 읽지 못한다', () => {
        const file = at('Library/Keychains/login.keychain-db');
        for (const args of [
            ['create-keychain', '-p', 'test', file],
            ['default-keychain', '-d', 'user', '-s', file],
            ['set-keychain-settings', file],
            ['add-generic-password', '-a', 'me', '-s', NAME, '-w', VALUE, '-A', file],
        ]) expect([args[0], security(OPEN, args)]).toEqual([args[0], expect.objectContaining({ status: 0 })]);
        expect(finds(OPEN)).toBe(true); // 가두지 않으면 읽힌다 — 이것이 서야 아래에 뜻이 있다
        for (const root of [at('repo'), home]) {
            const made = buildSandboxProfiles(root, null, [], {}, home)!;
            expect([root, finds(made.exec), finds(made.tool)]).toEqual([root, false, false]);
        }
    });
});
