/**
 * Linux exec 샌드박스(bubblewrap) — 2026-12-23 보안 점검의 남은 틈: 샌드박스가 macOS 에만 있어, Linux 에서 허용한 명령은 키·토큰·대화 기록을 읽었다.
 *
 * 인자 시험은 어느 OS 에서나 돈다. 커널 시험은 bwrap 이 실제로 도는 Linux 에서만 돈다(CI 러너에 없으면 건너뛴다). 가짜 홈은 실제 홈 아래에 둔다 —
 * `/tmp` 는 통째로 가려져, 거기 두면 무엇을 가려서 못 읽는지 알 수 없다.
 */
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';
import { OWN_DIR } from '../constants';
import { bwrapArgs, findLinuxSandbox, type LinuxSandboxSpec } from '../linux-sandbox';

const SECRETS = [
    '.ssh/id_ed25519', '.aws/credentials', '.openmake/config.json', '.openmake/sessions/s.jsonl', '.openmake/agent.json',
    '.openmake/online/llm/.env', '.openmake/some-new-secret', 'Documents/private.txt',
];
const OPEN = ['.openmake/bin/omk', '.openmake/node/bin/node', '.npmrc'];

(process.platform === 'win32' ? describe.skip : describe)('Linux 샌드박스', () => {
    let home = '';
    let spec: LinuxSandboxSpec;
    beforeEach(() => {
        home = fs.mkdtempSync(path.join(fs.realpathSync(os.userInfo().homedir), '.omk-linux-sandbox-'));
        for (const p of [...SECRETS, ...OPEN]) {
            fs.mkdirSync(path.dirname(path.join(home, p)), { recursive: true });
            fs.writeFileSync(path.join(home, p), 'body');
        }
        const root = path.join(home, 'Documents/repo');
        fs.mkdirSync(path.join(root, '.git/hooks'), { recursive: true });
        fs.writeFileSync(path.join(root, '.git/config'), '');
        const cache = path.join(home, OWN_DIR, 'exec-cache/k');
        fs.mkdirSync(path.join(cache, 'tmp'), { recursive: true });
        spec = { root, protect: [{ gitDir: path.join(root, '.git'), commonDir: path.join(root, '.git') }], home, cache };
    });
    afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
    const put = (p: string): void => { fs.mkdirSync(path.dirname(path.join(home, p)), { recursive: true }); fs.writeFileSync(path.join(home, p), 'body'); };
    /** 홈의 from 을 to 로 옮기고 그 자리에 링크를 둔다 */
    const moveAndLink = (from: string, to: string): void => {
        fs.mkdirSync(path.dirname(path.join(home, to)), { recursive: true });
        fs.renameSync(path.join(home, from), path.join(home, to));
        fs.symlinkSync(path.join(home, to), path.join(home, from));
    };
    const connect = (folder: string): void => { spec = { ...spec, root: path.join(home, folder), protect: [], cache: fs.realpathSync(spec.cache) }; };

    describe('인자', () => {
        /** `[옵션, 대상]` 가운데 그 경로에 붙는 것들 — 뒤의 것이 이긴다. */
        const mounts = (args: string[], p: string): string[] => args.flatMap((a, i) => (a === p && args[i - 1] !== a && /^--(tmpfs)$/.test(args[i - 1]) ? ['tmpfs'] : a === p && args[i - 1] === p ? [args[i - 2].slice(2)] : []));
        it('비밀 자리는 연결 폴더 뒤에서 덮는다 — 폴더는 빈 폴더, 파일은 /dev/null, 심링크는 가리키는 곳', () => {
            fs.renameSync(path.join(home, '.aws'), path.join(home, 'elsewhere'));
            fs.symlinkSync(path.join(home, 'elsewhere'), path.join(home, '.aws'));
            const args = bwrapArgs({ ...spec, root: home }, home);
            const at = (p: string): number => args.lastIndexOf(p);
            for (const p of ['.ssh', 'elsewhere', OWN_DIR]) {
                expect(mounts(args, path.join(home, p))).toEqual(['tmpfs']);
                expect(at(path.join(home, p))).toBeGreaterThan(args.indexOf(home));
            }
            expect(args).not.toContain(path.join(home, '.aws'));
            expect(args).not.toContain(path.join(home, '.gnupg')); // 없는 자리는 만들지 않는다
            expect(args[args.length - 1]).toBe('--');
        });
        it('설치본을 연결하면 `.openmake` 를 먼저 덮고 그 폴더를 다시 연다', () => {
            const root = path.join(home, OWN_DIR, 'online/llm');
            const args = bwrapArgs({ ...spec, root, protect: [] }, root);
            expect(args.lastIndexOf(path.join(home, OWN_DIR))).toBeLessThan(args.indexOf(root));
            expect(mounts(args, root)).toEqual(['bind']);
        });
        it.each(['.ssh/sub', '.openmake/sessions/a'])('비밀의 안쪽(%s)을 연결하면 비밀을 덮은 뒤 그 폴더를 빈 폴더로 다시 만든다', (folder) => {
            put(`${folder}/x`);
            connect(folder);
            const args = bwrapArgs(spec, spec.root);
            expect(mounts(args, spec.root)).toEqual(['bind', 'tmpfs']);
            expect(args.lastIndexOf(path.dirname(spec.root))).toBeLessThan(args.lastIndexOf('--tmpfs'));
            expect(args[args.lastIndexOf('--tmpfs') + 1]).toBe(spec.root);
        });
        it('git 의 훅·config 는 읽기 전용이고, 서브모듈은 상위 git 디렉터리를 고정한 뒤에 덮는다', () => {
            const sub = path.join(spec.root, '.git/modules/s');
            fs.mkdirSync(path.join(sub, 'hooks'), { recursive: true });
            const args = bwrapArgs({ ...spec, protect: [{ gitDir: sub, commonDir: sub }, ...spec.protect] }, spec.root);
            expect(mounts(args, path.join(sub, 'hooks'))).toEqual(['ro-bind']);
            expect(args.lastIndexOf(path.join(spec.root, '.git'))).toBeLessThan(args.indexOf(path.join(sub, 'hooks')));
        });
    });

    const bin = process.platform === 'linux' ? ['/usr/bin/bwrap'].find((p) => fs.existsSync(p) && spawnSync(p, ['--unshare-user', '--ro-bind', '/', '/', '/bin/true']).status === 0) : undefined;
    (bin ? describe : describe.skip)('커널(bwrap)', () => {
        const sh = (script: string, ...args: string[]): string => {
            const r = spawnSync(bin!, [...bwrapArgs(spec, spec.root), '/bin/sh', '-c', script, 'sh', ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
            return r.stdout + r.stderr;
        };
        const readable = (list: string[]): string[] => list.filter((p) => sh('cat "$1" 2>/dev/null', path.join(home, p)) === 'body');

        it('연결할 때 찾은 bwrap 은 이 인자로 실제로 돈다', () => { expect(findLinuxSandbox(spec)).toBe(bin); });
        it('비밀 자리와 `.openmake` 의 나머지는 못 읽고, 도구와 다른 파일은 읽는다', () => {
            expect(readable(SECRETS)).toEqual([]);
            expect(readable(OPEN)).toEqual(OPEN);
        });
        it('홈을 연결해도 비밀 자리는 못 읽는다', () => {
            spec = { ...spec, root: home, protect: [] };
            expect(readable(SECRETS)).toEqual(['Documents/private.txt']); // 홈을 연결하면 문서 폴더는 연결한 것이다
        });
        describe('어느 폴더를 연결해도 갇혀 있고 비밀은 닫혀 있다', () => {
            /** 연결한 폴더에서 읽고 써 보고, 옆 폴더를 읽어 본다. 비밀이 아닌 폴더만 읽히고 디스크에 남는다. */
            const expectConnected = (folder: string, open: boolean, beside = false): void => {
                put(`${folder}/x`);
                put(`${path.dirname(folder)}/beside/x`);
                connect(folder);
                expect(findLinuxSandbox(spec)).toBe(bin);
                expect(sh('cat x 2>/dev/null; echo made > new; echo ran')).toBe(open ? 'bodyran\n' : 'ran\n');
                expect(fs.existsSync(path.join(spec.root, 'new'))).toBe(open);
                expect(sh('cat ../beside/x "$1" 2>/dev/null; echo made > ../beside/new; echo ran', path.join(home, path.dirname(folder), 'beside/x')).replace(/^sh:.*\n/gm, '')).toBe(beside ? 'bodybodyran\n' : 'ran\n');
                expect(fs.existsSync(path.join(home, path.dirname(folder), 'beside/new'))).toBe(false);
                expect(readable(SECRETS.filter((p) => !p.startsWith('Documents') && !(open && fs.realpathSync(path.join(home, p)).startsWith(`${spec.root}/`))))).toEqual([]);
            };
            it.each(['.openmake/sessions/a', '.openmake/evidence/a/b', '.ssh/sub', '.aws/sub', '.config/gcloud/a/b'])('비밀의 안쪽 — %s', (folder) => expectConnected(folder, false));
            it.each([['.openmake/sessions', false], ['.ssh', true]])('비밀 폴더 자신 — %s', (folder, beside) => expectConnected(folder, false, beside));
            it.each([['.openmake/online/llm', false], ['.openmake/worktrees/a', true], ['.openmake/exec-cache/z', false], ['code/a', true]])('비밀이 아닌 폴더 — %s', (folder, beside) => expectConnected(folder, true, beside));

            it('비밀 폴더가 링크면 가리키는 곳의 안쪽도 닫는다', () => {
                moveAndLink('.ssh', 'elsewhere/keys');
                expectConnected('elsewhere/keys/sub', false);
            });
            it('`.openmake` 가 링크여도 비밀의 안쪽은 닫고 설치본은 연다', () => {
                moveAndLink('.openmake', 'elsewhere/own');
                expectConnected('elsewhere/own/sessions/a', false);
                expectConnected('elsewhere/own/online/llm', true);
                expect(readable(['.openmake/bin/omk'])).toEqual(['.openmake/bin/omk']);
            });
            it('`.openmake` 안의 비밀이 밖을 가리키는 링크면 가리키는 곳도 닫는다', () => {
                moveAndLink('.openmake/sessions', 'elsewhere/sessions');
                expect(readable(['elsewhere/sessions/s.jsonl', '.openmake/sessions/s.jsonl'])).toEqual([]);
                expectConnected('elsewhere/sessions/a', false);
            });
            it('비밀 안의 git 디렉터리는 연결해도 열리지 않는다', () => {
                put('.openmake/sessions/a/x');
                put('.openmake/sessions/.git/config');
                connect('.openmake/sessions/a');
                const git = path.join(home, '.openmake/sessions/.git');
                spec = { ...spec, protect: [{ gitDir: git, commonDir: git }] };
                expect(findLinuxSandbox(spec)).toBe(bin);
                expect(readable(['.openmake/sessions/.git/config'])).toEqual([]);
            });
        });
        it('연결 폴더와 전용 캐시에만 쓰고, 그 둘은 옮기지 못한다', () => {
            sh('for p; do echo x > "$p"; done', ...['Documents/repo/a', '.openmake/exec-cache/k/b', 'c', '.openmake/exec-cache/d', '.openmake/bin/e'].map((p) => path.join(home, p)));
            expect(['Documents/repo/a', '.openmake/exec-cache/k/b', 'c', '.openmake/exec-cache/d', '.openmake/bin/e'].map((p) => fs.existsSync(path.join(home, p)))).toEqual([true, true, false, false, false]);
            for (const d of [spec.root, spec.cache, path.join(spec.root, '.git')]) { sh('mv "$1" "$1.moved"', d); expect(fs.statSync(d).isDirectory()).toBe(true); }
        });
        it('git 훅·config 는 못 바꾸고 커밋은 된다', () => {
            fs.rmSync(path.join(spec.root, '.git'), { recursive: true });
            spawnSync('git', ['init', '-q', spec.root]);
            sh('echo x > .git/hooks/pre-commit; echo "[core] hooksPath=/x" >> .git/config; mv .git/hooks .git/h2');
            expect([fs.existsSync(path.join(spec.root, '.git/hooks/pre-commit')), fs.readFileSync(path.join(spec.root, '.git/config'), 'utf8').includes('hooksPath'), fs.existsSync(path.join(spec.root, '.git/h2'))]).toEqual([false, false, false]);
            sh('echo a > f && git add f && git -c user.name=a -c user.email=name@example.com commit -qm x');
            expect(spawnSync('git', ['-C', spec.root, 'log', '--oneline'], { encoding: 'utf8' }).stdout).toContain(' x');
        });
        it('/tmp 는 명령 사이에 남되 이 PC 의 /tmp 가 아니다 — 거기 있는 소켓에 닿지 못한다', async () => {
            const sock = path.join('/tmp', `omk-ls-${process.pid}.sock`);
            const server = net.createServer().listen(sock);
            await new Promise((r) => server.once('listening', r));
            try {
                expect(sh('test -e "$1" && echo seen; echo kept > /tmp/k', sock)).toBe('');
                expect(sh('cat /tmp/k; ls /run/docker.sock /run/user 2>/dev/null')).toBe('kept\n');
            } finally { await new Promise((r) => server.close(r)); }
        });
        it('같은 사용자의 다른 프로세스를 거쳐 나가지 못한다 — /proc/<pid>/root', () => {
            expect(sh('cat "/proc/$1/root$2" 2>/dev/null; readlink "/proc/$1/cwd" "/proc/$1/fd/0"', String(process.pid), path.join(home, '.ssh/id_ed25519'))).toBe('');
        });
        it('뒤에 띄운 것은 명령이 끝나도 산다 — 개발 서버를 띄우고 다음 명령에서 쓴다', () => {
            const pid = Number(sh('sleep 30 >/dev/null 2>&1 & echo $!'));
            expect(() => process.kill(pid, 0)).not.toThrow();
            process.kill(pid, 'SIGKILL');
        });
        // AppArmor 가 exec 에서 라벨을 바꾸는 PC(Ubuntu)는 bwrap 이 건 부모 종료 신호를 잃는다 — 그 프로파일이 없는 PC 에서도 같은 상태를 만들어 본다.
        const setpriv = ['/usr/bin/setpriv', '/bin/setpriv'].find((p) => spawnSync(p, ['--pdeathsig', 'clear', '/bin/true']).status === 0);
        it.each([['', []], ...(setpriv ? [[' — bwrap 이 건 신호가 셸을 띄울 때 지워져도', [setpriv, '--pdeathsig', 'clear', '--']]] : [])] as [string, string[]][])('bwrap 이 끝나면(시간 초과·Ctrl-C) 안의 셸도 끝난다%s', async (_name, lost) => {
            const args = bwrapArgs(spec, spec.root);
            args.splice(args.indexOf('--') + 1, 0, ...lost);
            const child = spawn(bin!, [...args, '/bin/sh', '-c', 'echo $$; while :; do sleep 0.05; done'], { stdio: ['ignore', 'pipe', 'ignore'] });
            const pid = Number(await new Promise((r) => child.stdout.once('data', r)));
            child.kill('SIGKILL');
            const gone = async (): Promise<boolean> => { for (let i = 0; i < 40; i++) { try { process.kill(pid, 0); } catch { return true; } await new Promise((r) => setTimeout(r, 25)); } return false; };
            const died = await gone();
            if (!died) process.kill(pid, 'SIGKILL');
            expect(died).toBe(true);
        });
        it('캐시 안의 임시 폴더를 비밀 폴더로 가는 심링크로 바꿔 두어도 다음 명령에 드러나지 않는다', () => {
            sh('rm -r "$1/tmp" && ln -s "$2/.ssh" "$1/tmp"', spec.cache, home);
            expect(sh('cat "$1/tmp/id_ed25519" /tmp/id_ed25519 2>/dev/null', spec.cache)).toBe('');
        });
    });
});
