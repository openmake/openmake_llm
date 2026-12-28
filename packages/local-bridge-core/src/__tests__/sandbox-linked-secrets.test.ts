/**
 * 비밀 자리가 링크일 때 — 커널은 링크를 다 푼 경로로 견주므로 링크 이름과 가리키는 곳을 함께 닫는다.
 * 제품이 연결할 때 부르는 buildSandboxProfiles 로 본다. 홈은 임시 폴더다. 아래쪽은 닫힌 자리의 쓰기와 이름 바꾸기(링크가 아닌 자리도 같다).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { SANDBOX_BIN, SANDBOX_ENABLED, SECRET_LINK_SCAN_MAX } from '../constants';
import { buildSandboxProfiles, reachable, secretLinks } from '../sandbox';

(process.platform === 'win32' ? describe.skip : describe)('링크인 비밀', () => {
    let home = '';
    const at = (p: string): string => path.join(home, p);
    const put = (p: string): void => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), 'body'); };
    const profiles = (root: string) => buildSandboxProfiles(at(root), null, [], {}, home)!;
    beforeEach(() => {
        home = fs.mkdtempSync(path.join(fs.realpathSync(os.userInfo().homedir), '.omk-linked-secrets-'));
        for (const p of ['dots/ssh/id', 'dots/ssh/sub/id', 'dots/config/gcloud/key', 'dots/config/other', 'dots/npmrc', 'dots/x', 'own/config.json', 'own/online/llm/.env', 'own/new-secret', 'own/bin/omk', 'repo/x']) put(p);
        for (const [to, from] of [['dots/ssh', '.ssh'], ['dots/config', '.config'], ['dots/npmrc', '.npmrc'], ['own', '.openmake']]) fs.symlinkSync(to, at(from));
    });
    afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

    const CLOSED = ['.ssh/id', 'dots/ssh/id', 'dots/ssh/sub/id', '.config/gcloud/key', 'dots/config/gcloud/key', '.openmake/config.json', 'own/config.json', 'own/online/llm/.env', 'own/new-secret'];

    it('도구가 미리 훑을 때도 가리키는 곳은 닿지 않는 것으로 본다', () => {
        const { scope } = profiles('dots');
        expect(['dots/ssh/id', 'dots/config/gcloud/key', 'dots/npmrc', 'dots/x', 'dots/config/other'].filter((p) => reachable(scope, at(p)))).toEqual(['dots/x', 'dots/config/other']);
    });

    it('홈이나 그 위를 가리키는 링크는 따라가지 않는다 — 막으면 아무 명령도 돌지 못한다', () => {
        fs.symlinkSync('.', at('.aws'));
        fs.symlinkSync('/', at('.kube'));
        const { exec } = profiles('repo');
        expect(exec).not.toContain(`(subpath "${home}")`);
        expect(exec).not.toContain('(subpath "/")');
    });

    it('연결 때 정한 전용 캐시 자리를 명령과 도구가 같이 쓴다 — 도구가 이름으로 다시 정하지 않는다', () => {
        const cache = at('own/exec-cache/key');
        const { exec, tool } = buildSandboxProfiles(at('repo'), null, [], {}, home, cache)!;
        for (const text of [exec, tool]) expect(text).toContain(`(subpath "${cache}")`);
        expect(tool).not.toContain(at('.openmake/exec-cache'));
        expect(tool).not.toContain(`(allow file-write* (subpath "${cache}"))`); // 쓰기는 전처럼 명령에만 연다
    });

    describe('비밀 폴더 안의 링크', () => {
        const link = (to: string, from: string): void => { fs.mkdirSync(path.dirname(at(from)), { recursive: true }); fs.symlinkSync(at(to), at(from)); };
        const closed = (): string[] => (profiles('repo').scope.closed ?? []).map((p) => path.relative(home, p));
        it.each([['링크일 때', true], ['폴더일 때', false]] as const)('앱의 지원 폴더 — %s 바로 아래의 링크까지만 따라간다', (_n, linked) => {
            const app = 'Library/Application Support/OpenMakeCompanion';
            for (const p of ['moved/x', 'profile/x', 'deep/x']) put(p);
            if (linked) link('moved', app); else put(`${app}/x`);
            link('profile', `${app}/profile`);
            link('deep/x', `${app}/sub/deep`);
            expect(closed()).toContain('profile');
            expect(closed().includes('moved')).toBe(linked);
            expect(closed()).not.toContain('deep/x');
        });
        it('두 단계까지 가리키는 곳을 닫는다 — 실행 파일과 홈을 가리키는 것은 뺀다', () => {
            for (const p of ['dots/cred', 'dots/deep', 'dots/deeper', 'dots/plugin']) put(p);
            fs.writeFileSync(at('dots/plugin'), '#!/bin/sh\n');
            fs.chmodSync(at('dots/plugin'), 0o755);
            link('dots/cred', '.aws/credentials');
            link('dots/deep', '.aws/a/k');
            link('dots/deeper', '.aws/a/b/k');
            link('dots/plugin', '.docker/cli-plugins/p');
            link('.', '.kube/home');
            link('dots/ssh/id', 'dots/ssh/again'); // 이미 닫힌 자리 안
            expect(closed()).toEqual(expect.arrayContaining(['dots/ssh', 'dots/cred', 'dots/deep']));
            for (const p of ['dots/deeper', 'dots/plugin', '', 'dots/ssh/id']) expect(closed()).not.toContain(p);
        });
        it('실행 권한이 붙은 비밀도 닫는다 — 도구로 가는 링크는 파일 머리로 알아보고 연 채 둔다', () => {
            const files: [string, string][] = [['dots/cred', '[default]\nkey = x\n'], ['dots/empty', ''], ['dots/script', '#!/bin/sh\n'], ['dots/elf', '\x7fELF\x02\x01'], ['dots/macho', '\xcf\xfa\xed\xfe\x0c'], ['dots/exe', 'MZ\x90']];
            files.forEach(([p, body], i) => { put(p); fs.writeFileSync(at(p), body, 'latin1'); fs.chmodSync(at(p), 0o777); link(p, `.aws/${i}`); });
            expect(files.map(([p]) => p).filter((p) => closed().includes(p))).toEqual(['dots/cred', 'dots/empty']);
        });
        it('도구 전용 자격 폴더 안의 링크도 따라간다 — 도구에게만 닫는다', () => {
            for (const p of ['repo/hosts', 'repo/deep', 'repo/tool']) put(p);
            fs.writeFileSync(at('repo/tool'), '#!body');
            fs.chmodSync(at('repo/tool'), 0o755);
            link('repo/hosts', '.config/gh/hosts.yml');
            link('repo/deep', '.azure/a/token');
            link('repo/tool', '.terraform.d/plugins/p');
            const { secrets = [], toolSecrets = [] } = secretLinks(home, at('repo'));
            expect(toolSecrets).toEqual(expect.arrayContaining([at('repo/hosts'), at('repo/deep')]));
            expect([...secrets, ...toolSecrets]).not.toContain(at('repo/tool'));
            expect(secrets).not.toContain(at('repo/hosts')); // 승인된 명령은 전처럼 읽는다
        });
        it('거쳐 가는 링크가 없으면 프로파일에 줄을 더하지 않는다', () => {
            for (const p of ['.config', '.openmake']) fs.rmSync(at(p)); // 비밀까지 가는 길의 폴더가 링크인 것 — 남는 `.ssh`·`.npmrc` 는 곧바로 가리킨다
            const { ways, toolWays, missed } = secretLinks(home, at('repo'));
            expect({ ways, toolWays, missed }).toEqual({ ways: undefined, toolWays: undefined, missed: undefined });
            expect(profiles('repo').tool).not.toMatch(/^\(deny file-write\* \(literal/m);
        });
        it('링크가 상한보다 많으면 상한까지만 본다', () => {
            for (let i = 0; i <= SECRET_LINK_SCAN_MAX; i++) link('repo/x', `.aws/${i}`);
            put('dots/late');
            link('dots/late', '.kube/late');
            expect(closed()).toContain('repo/x');
            expect(closed()).not.toContain('dots/late');
        });
        it('도구 전용 자격 폴더 안의 링크가 연결한 폴더나 그 위를 가리키면 닫지 않고 알린다 — 다른 폴더를 연결하면 닫는다', () => {
            put('work/repo/x');
            put('work/other/x');
            link('work/repo', '.terraform.d/plugins/mine');
            link('work', '.azure/ext/mine');
            link('work/other', '.config/gh/other');
            const mine = secretLinks(home, at('work/repo'));
            expect(mine.toolSecrets).toContain(at('work/other'));
            for (const p of ['work', 'work/repo']) expect(mine.toolSecrets).not.toContain(at(p));
            expect(mine.missed).toMatch(/~\/\S+\/mine 등 2개 가 연결한 폴더나/);
            const { toolSecrets, missed } = secretLinks(home, at('repo'));
            expect(toolSecrets).toContain(at('work'));
            expect(missed).toBeUndefined();
            // 비밀 폴더 안의 링크는 전처럼 닫는다.
            link('work/repo', '.aws/mine');
            expect(secretLinks(home, at('work/repo')).secrets).toContain(at('work/repo'));
        });
        it('링크가 가리키는 폴더 안의 링크도 따라간다 — 보통 하위 폴더가 먼저고, 고리와 홈을 품은 곳은 보지 않는다', () => {
            for (const p of ['more/x', 'dots/one', 'dots/two', 'dots/three']) put(p);
            link('more', '.aws/a'); // 이름순으로는 보통 폴더보다 앞이다
            link('dots/one', 'more/one');
            link('.aws', 'more/back');
            link('.', 'more/home');
            link('dots/two', '.aws/sub/-two'); // 아래의 숫자 이름보다 앞이다
            expect(closed()).toEqual(expect.arrayContaining(['more', 'dots/one', 'dots/two']));
            expect(closed()).not.toContain('');
            expect(secretLinks(home, at('repo')).missed).toBeUndefined();
            fs.mkdirSync(at('more/deep'));
            link('dots/three', 'more/deep/three'); // 한 단계 더 깊다
            expect(closed()).not.toContain('dots/three');
            expect(secretLinks(home, at('repo')).missed).toContain('/more/deep/three 가');
            for (let i = 0; i < SECRET_LINK_SCAN_MAX - 3; i++) fs.writeFileSync(at(`.aws/sub/${i}`), '');
            expect(closed()).toContain('dots/two');
            expect(closed()).not.toContain('dots/one');
        });
        it('주인이 다른 폴더는 닫기만 하고 그 안의 링크는 따라가지 않는다', () => {
            fs.mkdirSync(at('.aws'));
            fs.symlinkSync('/etc', at('.aws/sys')); // 안의 `localtime` 이 밖을 가리킨다
            const etc = fs.realpathSync('/etc');
            if (fs.statSync(etc).uid === fs.statSync(home).uid) return; // 관리자로 돈다
            expect(secretLinks(home, at('repo')).secrets?.filter((p) => !p.startsWith(home))).toEqual([etc]);
        });
        it('읽지 못하는 폴더가 있으면 알리고 나머지는 닫는다', () => {
            put('dots/late');
            link('repo/x', '.aws/locked/key');
            link('dots/late', '.kube/late');
            fs.chmodSync(at('.aws/locked'), 0);
            try {
                if (process.getuid?.() === 0) return; // 관리자는 권한과 상관없이 읽는다
                expect(secretLinks(home, at('repo')).missed).toContain('~/.aws/locked 는 읽을 권한이 없어');
                expect(closed()).toContain('dots/late');
            } finally { fs.chmodSync(at('.aws/locked'), 0o755); }
        });
        it('머리를 읽지 못하는 파일은 프로그램으로 보지 않는다', () => {
            put('repo/key');
            fs.chmodSync(at('repo/key'), 0o111);
            link('repo/key', '.aws/key');
            expect(closed()).toContain('repo/key');
        });
        it('알림은 까닭마다 이어 적고, 여럿이면 수를 적고, 화면을 바꾸는 글자는 가린다', () => {
            for (const n of ['a\u202e\u001b\u200bb', 'c']) link('repo/x', `.aws/1/2/${n}`);
            link('repo', '.azure/mine');
            const missed = secretLinks(home, at('repo')).missed ?? '';
            expect(missed).toContain('~/.aws/1/2/a???b 등 2개 가 가리키는 파일은');
            expect(missed).toContain('다시 연결하세요. 도구의 자격증명 폴더 안의 링크 ~/.azure/mine 가 연결한 폴더나');
        });
        it('비밀이나 그 안의 링크가 `/dev` 아래를 가리키면 뺀다 — 닫으면 `>/dev/null` 이 다 막힌다', () => {
            put('dots/cred');
            fs.symlinkSync('/dev/null', at('.ssh/known_hosts')); // 비밀 폴더 안의 링크
            fs.mkdirSync(at('.aws'), { recursive: true });
            fs.symlinkSync(at('dots/cred'), at('.aws/credentials'));
            fs.symlinkSync('/dev/null', at('.netrc')); // 비밀 자리 자신이 링크
            const { secrets = [], toolSecrets = [] } = secretLinks(home, at('repo'));
            expect([...secrets, ...toolSecrets]).not.toContain('/dev/null');
            expect(secrets).toContain(at('dots/cred')); // 진짜 비밀은 그대로 닫는다
        });
    });

    (SANDBOX_ENABLED ? describe : describe.skip)('커널(sandbox-exec)', () => {
        const readable = (root: string, kind: 'exec' | 'tool', list: string[]): string[] => {
            const profile = profiles(root)[kind];
            return list.filter((p) => spawnSync(SANDBOX_BIN, ['-p', profile, '/bin/cat', at(p)], { encoding: 'utf8' }).stdout === 'body');
        };
        it.each([['repo', 'exec'], ['repo', 'tool'], ['dots', 'exec'], ['dots', 'tool'], ['', 'exec'], ['', 'tool']] as const)('"%s" 를 연결해도 링크 이름으로도 가리키는 곳으로도 못 읽는다 — %s', (root, kind) => {
            expect(readable(root, kind, CLOSED)).toEqual([]);
            expect(readable(root, kind, [`${root || 'repo'}/x`])).toEqual([`${root || 'repo'}/x`]);
        });
        it('`.ssh/known_hosts` 가 `/dev/null` 이어도 `>/dev/null` 을 쓸 수 있다', () => {
            fs.symlinkSync('/dev/null', at('.ssh/known_hosts'));
            expect(spawnSync(SANDBOX_BIN, ['-p', profiles('repo').exec, '/bin/sh', '-c', 'echo hi >/dev/null'], { encoding: 'utf8' }).status).toBe(0);
        });
        it('도구 전용 자격 폴더 안의 링크가 가리키는 파일은 도구만 못 읽는다', () => {
            put('repo/hosts');
            fs.mkdirSync(at('.config/gh'), { recursive: true });
            fs.symlinkSync(at('repo/hosts'), at('.config/gh/hosts.yml'));
            expect([readable('repo', 'exec', ['repo/hosts', 'repo/x']), readable('repo', 'tool', ['repo/hosts', 'repo/x'])]).toEqual([['repo/hosts', 'repo/x'], ['repo/x']]);
        });
        describe('닫는 자리까지 링크를 여럿 거칠 때', () => {
            const ok = (profile: string, file: string, ...args: string[]): boolean => spawnSync(SANDBOX_BIN, ['-p', profile, file, ...args], { encoding: 'utf8' }).status === 0;
            const link = (to: string, from: string): void => { fs.mkdirSync(path.dirname(at(from)), { recursive: true }); fs.rmSync(at(from), { force: true }); fs.symlinkSync(at(to), at(from)); };
            it('거쳐 가는 링크도 지킨다 — 바꾸거나 옮기거나 그 폴더의 이름을 바꾸지 못하고, 옆의 것은 그대로 된다', () => {
                for (const p of ['keys/id', 'token', 'other/id', 'repo/in/x', 'plain/x']) put(p);
                link('keys', 'repo/in/a');
                link('repo/in/a', '.ssh');
                // 가운데 폴더가 링크인 것, 도구의 자격, 비밀 폴더 안의 링크에서 이어진 것.
                link('plain', 'repo/d');
                link('repo/d/x', '.kube');
                link('dots/npmrc', 'repo/n');
                link('repo/n', '.netrc');
                link('token', 'repo/t');
                link('repo/t', '.aws/token');
                link('other', 'repo/mine');
                const made = profiles('repo');
                for (const kind of ['exec', 'tool'] as const) {
                    const run = (file: string, ...args: string[]): boolean => ok(made[kind], file, ...args);
                    for (const a of ['repo/in/a', 'repo/d', 'repo/t']) {
                        expect([kind, a, run('/bin/ln', '-sfn', at('other'), at(a)), run('/bin/rm', at(a)), run('/bin/mv', at(a), at('repo/moved'))]).toEqual([kind, a, false, false, false]);
                    }
                    // 승인된 명령은 도구의 자격을 다룬다.
                    expect([kind, run('/bin/rm', at('repo/n'))]).toEqual([kind, kind === 'exec']);
                    link('dots/npmrc', 'repo/n');
                    expect(run('/bin/mv', at('repo/in'), at('repo/out'))).toBe(false);
                    expect([run('/bin/ln', '-sfn', at('plain'), at('repo/mine')), run('/usr/bin/touch', at('repo/in/y')), run('/bin/rm', at('repo/in/y'))]).toEqual([true, true, true]);
                }
                expect(ok(made.exec, '/bin/ls', `${at('repo/d')}/`)).toBe(true); // 거쳐 가는 것은 막지 않는다
                expect(readable('repo', 'exec', ['keys/id', 'token'])).toEqual([]);
            });
            it('연결 폴더 밖에서 쓰기를 여는 자리에 있어도 지킨다 — 그 폴더의 이름은 못 바꾸고, 링크와 상관없는 폴더는 바꾼다', () => {
                put('keys/id');
                const tmp = fs.realpathSync(fs.mkdtempSync('/private/tmp/omk-ways-'));
                const git = { gitDir: at('store/git'), commonDir: at('store/git') };
                const cache = at('cache/k');
                try {
                    for (const [i, top] of [tmp, git.gitDir, cache].entries()) {
                        for (const d of ['in', 'free']) fs.mkdirSync(path.join(top, d), { recursive: true });
                        fs.symlinkSync(at('keys'), path.join(top, 'in/a'));
                        fs.mkdirSync(at('.aws'), { recursive: true });
                        fs.symlinkSync(path.join(top, 'in/a'), at(`.aws/${i}`));
                        const { exec } = buildSandboxProfiles(at('repo'), git, [git], {}, home, cache)!;
                        const moved = (d: string): boolean => ok(exec, '/bin/mv', path.join(top, d), path.join(top, `${d}-moved`));
                        expect([top, moved('in'), moved('free')]).toEqual([top, false, true]);
                    }
                    fs.mkdirSync(path.join(git.gitDir, 'worktrees/a'), { recursive: true });
                    const { exec } = buildSandboxProfiles(at('repo'), git, [git], {}, home, cache)!;
                    expect(ok(exec, '/bin/rm', '-r', path.join(git.gitDir, 'worktrees'))).toBe(true); // git 이 치우는 것
                } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
            });
            it('링크에 적힌 표기가 디스크와 달라도 지킨다', () => {
                for (const p of ['keys/id', 'other/id']) put(p);
                link('keys', 'repo/In/way\u00e9');
                link('REPO/in/WAYe\u0301', '.ssh');
                if (!fs.existsSync(at('REPO/in/WAYe\u0301'))) return; // 대소문자를 가리는 볼륨
                const { exec } = profiles('repo');
                const way = at('repo/In/way\u00e9');
                expect([ok(exec, '/bin/rm', way), ok(exec, '/bin/ln', '-sfn', at('other'), way), ok(exec, '/bin/mv', at('repo/In'), at('repo/out'))]).toEqual([false, false, false]);
            });
        });
        it('비밀이 아닌 옆 파일과 도구는 읽고, 승인된 명령은 `.npmrc` 를 읽는다', () => {
            expect(readable('repo', 'exec', ['dots/config/other', '.openmake/bin/omk', '.npmrc'])).toEqual(['dots/config/other', '.openmake/bin/omk', '.npmrc']);
            expect(readable('dots', 'tool', ['dots/config/other', 'dots/npmrc'])).toEqual(['dots/config/other']);
        });
        it('`.openmake` 가 가리키는 곳의 설치본을 연결하면 그 안은 읽고 밖의 비밀은 못 읽는다', () => {
            expect(readable('own/online/llm', 'exec', ['own/online/llm/.env', ...CLOSED])).toEqual(['own/online/llm/.env', 'own/online/llm/.env']);
        });
        it('비밀 자리가 다른 볼륨처럼 홈 밖을 가리켜도 닫는다', () => {
            const away = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-away-')));
            try {
                fs.writeFileSync(path.join(away, 'credentials'), 'body');
                fs.symlinkSync(away, at('.aws'));
                for (const kind of ['exec', 'tool'] as const) expect(spawnSync(SANDBOX_BIN, ['-p', profiles('repo')[kind], '/bin/cat', path.join(away, 'credentials')], { encoding: 'utf8' }).stdout).toBe('');
            } finally { fs.rmSync(away, { recursive: true, force: true }); }
        });

        describe('닫힌 자리는 쓰지도 옮기지도 못한다', () => {
            const RENAME = 'import os,sys; os.rename(sys.argv[1], sys.argv[2])';
            const git = () => ({ gitDir: at('store/git'), commonDir: at('store/git') });
            const run = (root: string, kind: 'exec' | 'tool', file: string, ...args: string[]) => spawnSync(SANDBOX_BIN, ['-p', buildSandboxProfiles(at(root), git(), [git()], {}, home)![kind], file, ...args], { cwd: home, encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH } });
            const moved = (kind: 'exec' | 'tool', from: string, to: string): boolean => run('', kind, '/usr/bin/python3', '-c', RENAME, from, to).status === 0;
            beforeEach(() => { for (const p of ['.aws/credentials', '.kube/config', 'Library/Keychains/k', 'Library/other/x', 'store/git/hooks/h', 'store/x', 'own/worktrees/a/x', 'dots/cred', 'free/x']) put(p); fs.symlinkSync(at('dots/cred'), at('.kube/cred')); });

            it.each(['exec', 'tool'] as const)('홈을 연결해도 비밀과, 그 자리까지 가는 폴더·링크의 이름은 그대로다 — %s', (kind) => {
                const kept = ['.aws', '.aws/credentials', '.ssh', '.config', '.openmake', '.openmake/online', '.openmake/config.json', 'Library', 'dots', 'dots/ssh', 'dots/ssh/id', 'dots/cred', 'dots/config', 'own', 'store', 'store/git'];
                expect(kept.filter((p) => moved(kind, p, 'moved'))).toEqual([]);
                fs.symlinkSync('free', at('n'));
                expect(['.ssh', '.config', '.openmake'].filter((p) => moved(kind, 'n', p))).toEqual([]); // 그 이름을 덮어쓰지도 못한다
                expect(run('', kind, '/bin/ln', '.aws/credentials', 'hard').status).not.toBe(0);
            });
            it('자격 파일은 도구만 못 옮긴다 — 승인된 명령은 쓴다', () => {
                expect([moved('tool', '.npmrc', 'n1'), moved('exec', '.npmrc', 'n2')]).toEqual([false, true]);
            });
            it('비밀 폴더나 그 안쪽을 연결해도 쓰지 못한다', () => {
                for (const root of ['.aws', 'dots/ssh/sub']) {
                    run(root, 'exec', '/bin/sh', '-c', `echo made > "${at(root)}/new"`);
                    expect(fs.existsSync(at(`${root}/new`))).toBe(false);
                }
            });
            it('그 옆에 만들고 옮기는 것과 도구 자리·설치본에 쓰는 것은 전처럼 된다', () => {
                const script = 'set -e; mkdir .config/new; echo a > .config/new/a; mv .config/new .config/n2; mv .config/other .config/o2; mv Library/other Library/o2; mv free f2; mv store/x store/y; echo a > .openmake/bin/new; mv .openmake/worktrees/a .openmake/worktrees/b; echo a > .aws2; echo done';
                expect(run('', 'exec', '/bin/sh', '-c', script)).toMatchObject({ status: 0, stdout: 'done\n', stderr: '' });
                expect(run('own/online/llm', 'exec', '/bin/sh', '-c', `cd "${at('own/online/llm')}" && echo a > new && mv new n2 && echo done`).stdout).toBe('done\n');
            });
        });
    });
});
