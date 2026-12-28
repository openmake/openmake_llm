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
import type { BridgeCore } from '../core';
import type { BridgeMsg, BridgeResult, ConfirmFn } from '../types';
/** 코어가 보는 홈 — 비어 있으면 진짜 홈이다. */
let mockHome = '';
jest.mock('os', () => {
    const actual = jest.requireActual<typeof import('os')>('os');
    return { ...actual, homedir: (): string => mockHome || actual.homedir() };
});

import { blockedText, bwrapArgs as build, findLinuxSandbox, wornOut, type LinuxSandboxSpec } from '../linux-sandbox';
import { clean, once, Record as Journal, Seen } from '../linux-seen';

const SECRETS = [
    '.ssh/id_ed25519', '.aws/credentials', '.openmake/config.json', '.openmake/sessions/s.jsonl', '.openmake/agent.json',
    '.openmake/online/llm/.env', '.openmake/some-new-secret', 'Library/Application Support/OpenMakeCompanion/x', 'Documents/private.txt',
];
/** 연결할 때 본 것 — 기록을 읽어 와 지금 막 연결한 것으로 본다. */
const see = (spec: LinuxSandboxSpec): Seen => Seen.see(spec, Journal.load(spec.home));
/** 인자를 만든다 — git 자리의 모습을 따로 주지 않으면 지금 막 연결한 것으로 본다. */
const bwrapArgs = (spec: LinuxSandboxSpec, cwd: string, seen = see(spec)): string[] => build(spec, seen, cwd);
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
    afterEach(() => { mockHome = ''; fs.rmSync(home, { recursive: true, force: true }); });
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
            expect(args.indexOf(path.join(home, OWN_DIR))).toBeLessThan(args.indexOf(root)); // 덮기는 연결 폴더 앞, 잠금(remount-ro)은 맨 끝
            expect(mounts(args, root)).toEqual(['bind']);
        });
        it.each(['.ssh/sub', '.openmake/sessions/a'])('비밀의 안쪽(%s)을 연결하면 비밀을 덮은 뒤 그 폴더를 빈 폴더로 다시 만든다', (folder) => {
            put(`${folder}/x`);
            connect(folder);
            const args = bwrapArgs(spec, spec.root);
            expect(mounts(args, spec.root)).toEqual(['bind', 'tmpfs']);
            const last = (p: string): number => args.slice(0, args.indexOf('--chdir')).lastIndexOf(p);
            expect(last(path.dirname(spec.root))).toBeLessThan(last(spec.root));
        });
        it('git 의 훅·config 는 읽기 전용이고, 서브모듈은 상위 git 디렉터리를 고정한 뒤에 덮는다', () => {
            const sub = path.join(spec.root, '.git/modules/s');
            fs.mkdirSync(path.join(sub, 'hooks'), { recursive: true });
            const args = bwrapArgs({ ...spec, protect: [{ gitDir: sub, commonDir: sub }, ...spec.protect] }, spec.root);
            expect(mounts(args, path.join(sub, 'hooks'))).toEqual(['ro-bind']);
            expect(args.lastIndexOf(path.join(spec.root, '.git'))).toBeLessThan(args.indexOf(path.join(sub, 'hooks')));
        });
        it('git 의 훅·config 가 링크면 가리키는 곳이 쓰기로 열려 있을 때만 그곳을 읽기 전용으로 덮는다', () => {
            const git = path.join(spec.root, '.git');
            put('Documents/repo/tools/hooks/pre-commit');
            fs.rmSync(path.join(git, 'hooks'), { recursive: true });
            fs.symlinkSync('../tools/hooks', path.join(git, 'hooks'));
            fs.symlinkSync('../../private.txt', path.join(git, 'config.worktree'));
            fs.symlinkSync('/etc/hosts', path.join(git, 'commondir'));
            fs.symlinkSync('../..', path.join(git, 'worktrees'));
            const args = bwrapArgs(spec, spec.root);
            expect(mounts(args, path.join(spec.root, 'tools/hooks'))).toEqual(['ro-bind']);
            for (const p of [...['hooks', 'config.worktree', 'commondir', 'worktrees'].map((n) => path.join(git, n)), path.join(home, 'Documents/private.txt'), fs.realpathSync('/etc/hosts')]) expect(args).not.toContain(p);
        });
        it('앞서 덮은 자리를 품은 곳을 가리키는 링크에는 붙이지 않는다', () => {
            put('.git/config');
            fs.symlinkSync('..', path.join(home, '.git/config.worktree'));
            const args = bwrapArgs({ ...spec, root: home, protect: [{ gitDir: path.join(home, '.git'), commonDir: path.join(home, '.git') }] }, home);
            expect(mounts(args, home)).toEqual(['bind']);
            expect(mounts(args, path.join(home, '.git/config'))).toEqual(['ro-bind']);
        });
        it('git 디렉터리로 가는 길에 링크가 있으면 붙이지 않는다', () => {
            put('Documents/repo/real/y/config');
            fs.symlinkSync('real', path.join(spec.root, 'gits'));
            const git = path.join(spec.root, 'gits/y');
            expect(bwrapArgs({ ...spec, protect: [{ gitDir: git, commonDir: git }] }, spec.root).filter((a) => a.startsWith(git))).toEqual([]);
        });
        it('붙인 자리의 상위 폴더는 그 폴더를 연 바로 뒤에 고정한다 — 쓰기로 열지 않은 곳은 두고 본다', () => {
            put('.config/gcloud/k');
            const args = bwrapArgs({ ...spec, root: home, protect: [] }, home);
            expect(mounts(args, path.join(home, '.config'))).toEqual(['bind']);
            expect(args.indexOf(path.join(home, '.config'))).toBeLessThan(args.indexOf(path.join(home, '.config/gcloud')));
            expect(bwrapArgs(spec, spec.root)).not.toContain(path.join(home, '.config'));
        });
        it('연결할 때 없던 이름과, 있다가 링크로 바뀐 이름은 붙이지 않고 바뀌었다고 알린다 — 처음부터 링크였으면 가리키는 곳을 덮는다', () => {
            const [git, dir] = [path.join(spec.root, '.git'), path.join(spec.root, 'd')];
            fs.mkdirSync(dir);
            const seen = see(spec);
            fs.writeFileSync(path.join(git, 'new'), 'x');
            fs.renameSync(path.join(git, 'new'), path.join(git, 'config')); // 다른 창의 `git config` 는 이렇게 바꾼다
            expect(seen.changed()).toBeNull();
            fs.symlinkSync(dir, path.join(git, 'commondir'));
            expect(seen.changed()).toContain('commondir');
            expect(mounts(bwrapArgs(spec, spec.root, seen), dir)).toEqual([]);
            fs.unlinkSync(path.join(git, 'commondir'));
            fs.rmdirSync(path.join(git, 'hooks'));
            fs.symlinkSync(dir, path.join(git, 'hooks'));
            expect(seen.changed()).toContain('hooks');
            expect(mounts(bwrapArgs(spec, spec.root, seen), dir)).toEqual([]);
            expect(see(spec).changed()).toBeNull();
            expect(mounts(bwrapArgs(spec, spec.root), dir)).toEqual(['ro-bind']);
        });
        it('전용 캐시 자리가 링크로 바뀌었으면 인자를 만들지 않는다', () => {
            const cache = spec.cache;
            for (const p of [`${cache}-tmp`, cache]) {
                fs.rmSync(p, { recursive: true, force: true });
                fs.symlinkSync(path.join(home, 'Documents'), p);
                expect(() => bwrapArgs(spec, spec.root)).toThrow('바뀌었습니다');
                fs.unlinkSync(p);
                fs.mkdirSync(p);
            }
        });
        it('덮은 폴더는 읽기 전용으로 잠그고(맨 끝에), 임시 자리·연결 폴더·전용 캐시는 잠그지 않는다', () => {
            const args = bwrapArgs(spec, spec.root);
            const at = args.indexOf('--remount-ro');
            expect(at).toBeGreaterThan(-1);
            expect(args.slice(at).some((a) => /bind$/.test(a) || a === '--tmpfs')).toBe(false); // 마운트를 다 붙인 뒤에 잠근다
            const locked = args.flatMap((a, i) => (a === '--remount-ro' ? [args[i + 1]] : []));
            for (const p of ['.ssh', '.aws', OWN_DIR]) expect(locked).toContain(path.join(home, p));
            for (const p of ['/tmp', '/run', spec.root, spec.cache]) expect(locked).not.toContain(p);
        });
        it('전용 캐시가 연결 폴더 안이면 `/tmp` 로 붙인 폴더도 제자리에 고정하고, `.git/worktrees` 는 붙이지 않는다', () => {
            const cache = path.join(spec.root, 'cache/k');
            fs.mkdirSync(path.join(cache, 'tmp'), { recursive: true });
            fs.mkdirSync(path.join(spec.root, '.git/worktrees'), { recursive: true });
            const args = bwrapArgs({ ...spec, cache }, spec.root);
            const tmp = `${cache}-tmp`;
            const has = (w: [string, string, string]): boolean => args.some((_, i) => args[i] === w[0] && args[i + 1] === w[1] && args[i + 2] === w[2]);
            expect(has(['--bind', tmp, '/tmp'])).toBe(true);
            expect(has(['--bind', tmp, tmp])).toBe(true);
            expect(args).not.toContain(path.join(spec.root, '.git/worktrees'));
        });
        it('이름에 넣은 제어·방향 문자는 알리는 글에 드러나지 않는다', () => {
            const git = path.join(home, 'Documents/a\u202eb\u001b[2J\nc\u200b/.git');
            fs.mkdirSync(git, { recursive: true });
            const seen = see({ ...spec, protect: [{ gitDir: git, commonDir: git }] });
            fs.writeFileSync(path.join(git, 'commondir'), '');
            for (const why of [seen.changed() as string, blockedText(git), wornOut(git)]) {
                expect(why).toContain('ab [2J c/.git');
                expect(why).toContain('뒤에 띄워 둔 명령');
                expect(/\p{Cc}|\u202e/u.test(why)).toBe(false);
            }
        });
        it('기록이 있는데 다 읽지 못하면 잊은 채 이어 가지 않고 거절하며, 읽지 못한 파일은 덮어쓰지 않는다', () => {
            const file = path.join(home, OWN_DIR, 'linux-sandbox.json');
            fs.mkdirSync(path.join(home, 'dots/ssh'), { recursive: true });
            fs.rmSync(path.join(home, '.ssh'), { recursive: true });
            fs.symlinkSync('dots/ssh', path.join(home, '.ssh'));
            const big = `{"places":{".ssh":["/${'x'.repeat(1 << 18)}"]}}`;
            for (const bad of ['', '{', '[1]', '{"places":{".ssh":[1]}}', '{"worked":3}', big]) {
                fs.rmSync(file, { force: true });
                const held = Journal.load(home);
                held.mark('llm-exec', '/bin/sh');
                fs.writeFileSync(file, bad);
                expect(() => Journal.load(home)).toThrow(`~/${OWN_DIR}/linux-sandbox.json`);
                held.save();
                expect(fs.readFileSync(file, 'utf8')).toBe(bad); // 덮어쓰지 않는다
            }
            fs.rmSync(file, { force: true });
            fs.mkdirSync(file); // 보통 파일이 아니다
            expect(() => Journal.load(home)).toThrow();
            fs.rmdirSync(file);
            const r = Journal.load(home);
            Seen.see(spec, r);
            r.save();
            const now = JSON.parse(fs.readFileSync(file, 'utf8'));
            expect(now.places).toEqual({ '.ssh': [fs.realpathSync(path.join(home, 'dots/ssh'))] });
            expect(fs.statSync(file).mode & 0o777).toBe(0o600);
            fs.unlinkSync(path.join(home, '.ssh'));
            const old: LinuxSandboxSpec = { ...spec, root: fs.realpathSync(path.join(home, 'dots/ssh')), protect: [] };
            expect(see(old).onceSecret(old)).toContain('~/.ssh');
            expect(see(spec).onceSecret(spec)).toBeNull();
        });
        it('비밀 자리가 아무리 많아도 다음에 읽을 수 있게 적는다 — 오래된 자리와 `worked` 는 남는다', () => {
            const file = path.join(home, OWN_DIR, 'linux-sandbox.json');
            const long = (n: number): string => `/${n}/${'x'.repeat(4080)}`;
            const subs = ['.ssh', '.aws', '.kube', '.gnupg'];
            const places: { [k: string]: string[] } = {};
            for (const sub of subs) places[sub] = Array.from({ length: 16 }, (_, i) => long(i));
            fs.writeFileSync(file, JSON.stringify({ places, worked: { exec: 'was' } }));
            const mine = Journal.load(home);
            mine.mark('llm-exec', '/bin/sh');
            for (const sub of subs) {
                const deep = path.join(home, `deep-${sub.slice(1)}`);
                fs.mkdirSync(deep, { recursive: true });
                fs.rmSync(path.join(home, sub), { recursive: true, force: true });
                fs.symlinkSync(deep, path.join(home, sub));
            }
            Seen.see(spec, mine);
            mine.save();
            expect(fs.statSync(file).size).toBeLessThanOrEqual(1 << 18);
            const now = Journal.load(home);
            expect(now.worked('llm-exec', '/bin/sh')).toBe(true);
            const text = fs.readFileSync(file, 'utf8');
            expect(text.includes('"was"') && text.includes(long(0))).toBe(true); // 다른 프로그램의 칸과 오래된 자리는 남는다
        });
        it('기록이 넘칠 때 openmake_code 와 같은 것을 남긴다 — 크기는 바이트로 세고, 같으면 이름이 뒤인 칸부터 버린다', () => {
            const file = path.join(home, OWN_DIR, 'linux-sandbox.json');
            const list = (n: number, tail: string): string[] => Array.from({ length: n }, (_, i) => `/${String(i).padStart(4, '0')}/${tail}`);
            const save = (places: { [k: string]: string[] }): { text: string; places: { [k: string]: string[] } } => {
                fs.writeFileSync(file, JSON.stringify({ places, worked: { exec: 'was' } }));
                Journal.load(home).save();
                const text = fs.readFileSync(file, 'utf8');
                return { text, places: JSON.parse(text).places };
            };
            const max = 1 << 18;
            // 두 칸 들여쓴 글이 한계에 드는 만큼 남긴다.
            const full = save({ links: list(500, 'x'.repeat(513)) });
            const want = (n: number): string => `${JSON.stringify({ places: { links: list(n, 'x'.repeat(513)) }, worked: { exec: 'was' } }, null, 2)}\n`;
            const kept = full.places.links.length;
            expect(full.text).toBe(want(kept));
            expect(Buffer.byteLength(want(kept + 1))).toBeGreaterThan(max);
            // 글자 수는 links 가 많고 바이트는 toolLinks 가 많다.
            const wide = save({ links: list(300, 'x'.repeat(400)), toolLinks: list(300, '한'.repeat(150)) });
            expect([wide.places.links.length, wide.places.toolLinks.length < 300]).toEqual([300, true]);
            // 크기가 같다 — 파일에 적힌 순서와 상관없다.
            const even = save({ toolLinks: list(250, 'x'.repeat(513)), links: list(250, 'x'.repeat(513)) });
            expect(even.places.links.length - even.places.toolLinks.length).toBe(1);
            // 경로 한계도 바이트다.
            expect(save({ '.ssh': ['/a', `/${'한'.repeat(1400)}`] }).places['.ssh']).toEqual(['/a']);
        });
        it('이름에 `/` 가 있는 서브모듈도 모두 지키고, `gitdir` 이 생기면 알린다', () => {
            const git = path.join(spec.root, '.git');
            const real = path.join(git, 'modules/libs/foo');
            for (const d of ['objects/ab', 'modules/in/ner']) fs.mkdirSync(path.join(real, d), { recursive: true });
            for (const d of [real, path.join(real, 'modules/in/ner')]) { fs.writeFileSync(path.join(d, 'HEAD'), ''); fs.writeFileSync(path.join(d, 'config'), ''); }
            const kept = (): boolean => {
                const args = bwrapArgs(spec, spec.root);
                const has = (p: string): boolean => args.includes(path.join(real, p, 'config'));
                return has('') && has('modules/in/ner');
            };
            expect(kept()).toBe(true);
            fs.writeFileSync(path.join(git, 'modules/libs/HEAD'), '');
            fs.writeFileSync(path.join(git, 'modules/libs/foo/modules/in/HEAD'), '');
            expect(kept()).toBe(true);
            const seen = see(spec);
            expect(seen.changed()).toBeNull();
            fs.writeFileSync(path.join(real, 'gitdir'), '/x/.git');
            expect(seen.changed()).toContain('libs/foo/gitdir');
        });
        it('연결 폴더 자신이 worktree 일 때 그 `.git` 파일이 바뀌면 알린다', () => {
            const git = path.join(home, 'Documents/repo/.git');
            const root = path.join(home, 'work/tree');
            const own = path.join(git, 'worktrees/tree');
            for (const d of [own, path.join(git, 'worktrees/old')]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'gitdir'), `${root}/.git\n`); }
            fs.mkdirSync(root, { recursive: true });
            fs.writeFileSync(path.join(root, '.git'), `gitdir: ${own}\n`);
            for (const link of [false, true]) {
                if (link) { fs.unlinkSync(path.join(root, '.git')); fs.symlinkSync(own, path.join(root, '.git')); }
                const wt: LinuxSandboxSpec = { ...spec, root, protect: [{ gitDir: own, commonDir: git }] };
                const seen = see(wt);
                expect(seen.changed()).toBeNull();
                fs.rmSync(path.join(root, '.git'), { force: true });
                fs.mkdirSync(path.join(root, '.git'));
                expect(seen.changed()).toContain('work/tree/.git');
                fs.rmdirSync(path.join(root, '.git'));
                fs.writeFileSync(path.join(root, '.git'), 'x');
            }
        });
        it('서브모듈·worktree 가 많으면 앞의 것만 보고 그렇다고 알린다 — 심은 FIFO 를 읽다 멈추지 않는다', () => {
            const make = (n: number): void => {
                const d = path.join(spec.root, `.git/modules/a/m${String(n).padStart(3, '0')}`);
                fs.mkdirSync(d, { recursive: true });
                fs.writeFileSync(path.join(d, 'HEAD'), '');
                fs.writeFileSync(path.join(d, 'config'), '');
            };
            for (let n = 0; n < 100; n++) make(n);
            expect(spawnSync('mkfifo', [path.join(spec.root, '.git/modules/a/m000/gitdir')]).status).toBe(0);
            expect(see(spec).cut).toBe(false);
            make(100);
            const seen = see(spec);
            expect(seen.cut).toBe(true);
            const args = bwrapArgs(spec, spec.root, seen);
            expect(args.filter((a) => a.endsWith('/m099/config')).length).toBe(2); // --ro-bind <p> <p>
        });
        it('비밀 폴더 안의 파일이 링크면 가리키는 곳을 덮고, 실행 파일과 /dev/null 로 가는 링크는 둔다', () => {
            put('dots/cred');
            put('dots/tool');
            fs.writeFileSync(path.join(home, 'dots/tool'), '#!body');
            for (const p of ['dots/tool', 'dots/cred']) fs.chmodSync(path.join(home, p), 0o755); // 비밀은 실행 권한이 붙어도 덮는다
            fs.symlinkSync(path.join(home, 'dots/cred'), path.join(home, '.aws/cred'));
            fs.symlinkSync(path.join(home, 'dots/tool'), path.join(home, '.aws/exe'));
            fs.symlinkSync('/dev/null', path.join(home, '.aws/known'));
            const args = bwrapArgs(spec, spec.root);
            const covered = (t: string): boolean => args.some((_, i) => args[i] === '--ro-bind' && args[i + 1] === '/dev/null' && args[i + 2] === t);
            expect(covered(path.join(home, 'dots/cred'))).toBe(true);
            expect(covered(path.join(home, 'dots/tool'))).toBe(false); // 실행 파일은 열어 둔다
            expect(args).not.toContain(path.join(home, 'dots/tool'));
        });
        it('이름이 git 의 폴더와 같은 서브모듈도 찾는다 — 보통 저장소의 `logs/HEAD` 를 git 디렉터리로 보지는 않는다', () => {
            const up = path.join(spec.root, '.git/modules/terraform');
            const names = ['modules', 'worktrees', 'logs', 'info', 'lfs', 'objects', 'refs', 'branches'];
            for (const n of names) {
                for (const d of ['objects/ab', 'refs', 'hooks', 'logs', 'worktrees/t']) fs.mkdirSync(path.join(up, n, d), { recursive: true });
                for (const f of ['HEAD', 'config', 'logs/HEAD', 'logs/config']) fs.writeFileSync(path.join(up, n, f), '');
            }
            for (const planted of [false, true]) {
                if (planted) fs.writeFileSync(path.join(up, 'HEAD'), '');
                const args = bwrapArgs(spec, spec.root);
                for (const n of names) expect(args).toContain(path.join(up, n, 'config'));
            }
        });
        it('기록이 넘치면 비밀 자리가 가리키던 곳보다 비밀 폴더 안의 링크부터 버린다', () => {
            const file = path.join(home, OWN_DIR, 'linux-sandbox.json');
            const long = (n: number): string => `/${n}/${'x'.repeat(4000)}`;
            const ssh = Array.from({ length: 30 }, (_, n) => long(n));
            const mk = (pad: number): string => JSON.stringify({ places: { '.ssh': ssh, '.aws': ssh.slice(0, 15), links: Array.from({ length: 29 }, (_, n) => `/f${n}${'y'.repeat(pad)}`) } });
            const pad = Math.floor(((1 << 18) - mk(0).length) / 29);
            fs.writeFileSync(file, mk(pad));
            const r = Journal.load(home);
            r.mark('llm-exec', '/bin/sh');
            r.save();
            const now = JSON.parse(fs.readFileSync(file, 'utf8'));
            expect(now.places['.ssh'].length).toBe(30);
            expect(now.places.links.length).toBeLessThan(29);
            expect(typeof now.worked['llm-exec']).toBe('string');
        });
        it('도구 전용 자격 폴더 안의 링크가 가리키는 곳은 따로 적는다 — 링크가 없어져도 기억하고, 명령에는 덮지 않는다', () => {
            put('dots/hosts');
            fs.mkdirSync(path.join(home, '.config/gh'), { recursive: true });
            const [link, to] = [path.join(home, '.config/gh/hosts.yml'), path.join(home, 'dots/hosts')];
            fs.symlinkSync(to, link);
            for (const _ of [0, 1]) {
                const r = Journal.load(home);
                const seen = Seen.see(spec, r);
                r.save();
                const now = JSON.parse(fs.readFileSync(path.join(home, OWN_DIR, 'linux-sandbox.json'), 'utf8'));
                expect(now.places).toEqual({ toolLinks: [to] });
                expect(bwrapArgs(spec, spec.root, seen)).not.toContain(to);
                expect(once(home, spec.root).secrets).toContain(to);
                fs.rmSync(link, { force: true });
            }
        });
        it('연결한 뒤에 바뀐 링크가 가리키는 곳도 덮고 적는다 — 다른 창이 적은 것도 알고, 기록이 깨져도 아는 것은 덮는다', () => {
            for (const p of ['far/key', 'new/key', 'third/key', 'theirs/key']) put(p);
            const [hop, file] = [path.join(home, 'hop'), path.join(home, OWN_DIR, 'linux-sandbox.json')];
            const turn = (to: string): void => { fs.rmSync(hop, { force: true }); fs.symlinkSync(path.join(home, to), hop); };
            turn('far');
            fs.symlinkSync(hop, path.join(home, '.aws/more'));
            const seen = see(spec);
            const covered = (): string[] => {
                expect(seen.lookAgain(spec)).toBeNull();
                const args = bwrapArgs(spec, spec.root, seen);
                return ['far', 'new', 'third', 'theirs'].filter((p) => args.includes(path.join(home, p)));
            };
            const links = (): string[] => JSON.parse(fs.readFileSync(file, 'utf8')).places.links;
            expect(covered()).toEqual(['far']);
            turn('new');
            expect(covered()).toEqual(['far', 'new']);
            fs.writeFileSync(file, JSON.stringify({ places: { links: [...links(), path.join(home, 'theirs')] } }));
            fs.rmSync(hop);
            expect(covered()).toEqual(['far', 'new', 'theirs']);
            expect(links()).toEqual(expect.arrayContaining(['far', 'new', 'theirs'].map((p) => path.join(home, p))));
            fs.writeFileSync(file, '{');
            turn('third');
            expect(covered()).toEqual(['far', 'new', 'third', 'theirs']);
            expect(fs.readFileSync(file, 'utf8')).toBe('{'); // 읽지 못한 것은 덮어쓰지 않는다
        });
        it('연결한 폴더가 그 사이 비밀 자리가 되면 까닭을 돌려준다', () => {
            put('far/key');
            const hop = path.join(home, 'hop');
            fs.symlinkSync(path.join(home, 'far'), hop);
            fs.symlinkSync(hop, path.join(home, '.ssh/more'));
            const seen = see(spec);
            expect(seen.lookAgain(spec)).toBeNull();
            fs.rmSync(hop);
            fs.symlinkSync(spec.root, hop);
            expect(seen.lookAgain(spec)).toContain('linux-sandbox.json');
        });
        it('openmake_code 가 적은 새 기록도, `toolLinks` 를 모르던 판의 기록도 읽고 서로의 칸을 지우지 않는다', () => {
            const file = path.join(home, OWN_DIR, 'linux-sandbox.json');
            const many = (name: string): string[] => Array.from({ length: 40 }, (_, i) => path.join(home, name, String(i)));
            const old = { places: { '.ssh': ['/old/ssh'], links: many('l') }, worked: { exec: 'rust', server: 'rust' } };
            const now = { places: { ...old.places, toolLinks: many('t') }, worked: old.worked };
            for (const made of [old, now]) {
                fs.writeFileSync(file, `${JSON.stringify(made, null, 4)}\n`);
                const r = Journal.load(home);
                Seen.see(spec, r);
                r.mark('llm-exec', '/bin/sh');
                r.save();
                const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
                expect(kept.places).toEqual(made.places); // 링크 칸은 비밀 자리마다의 한계(32)로 자르지 않는다
                expect(kept.worked).toMatchObject(made.worked);
                expect(once(home, spec.root).secrets).toEqual(expect.arrayContaining(Object.values(made.places).flat()));
            }
        });
        it('링크인 `~/.openmake` 가 가리키는 곳을 기록한다', () => {
            moveAndLink('.openmake', 'elsewhere/own');
            const places = Journal.load(home).placesNow(home);
            expect(places.get(OWN_DIR)).toContain(fs.realpathSync(path.join(home, 'elsewhere/own')));
        });
        it('기록 파일의 글자가 깨져 있으면 읽지 못한 것으로 보고 거절한다', () => {
            const file = path.join(home, OWN_DIR, 'linux-sandbox.json');
            fs.writeFileSync(file, Buffer.concat([Buffer.from('{"places":{".ssh":["/'), Buffer.from([0xff]), Buffer.from('"]},"worked":{}}')]));
            expect(() => Journal.load(home)).toThrow(/linux-sandbox\.json/);
        });
        it('기록에 반쪽 글자가 든 경로가 있으면 읽지 못한 것으로 보고 거절한다', () => {
            const file = path.join(home, OWN_DIR, 'linux-sandbox.json');
            fs.writeFileSync(file, '{"places":{".ssh":["/\\ud800"]},"worked":{}}');
            expect(() => Journal.load(home)).toThrow(/linux-sandbox\.json/);
        });
        it('clean 은 C1 제어 문자(U+0080~U+009F)도 빈칸으로 바꾼다', () => {
            expect(clean('a\u009bb\u0080c\u009fd')).toBe('a b c d');
        });
    });

    const bin = process.platform === 'linux' ? ['/usr/bin/bwrap'].find((p) => fs.existsSync(p) && spawnSync(p, ['--unshare-user', '--ro-bind', '/', '/', '/bin/true']).status === 0) : undefined;
    (bin ? describe : describe.skip)('커널(bwrap)', () => {
        const sh = (script: string, ...args: string[]): string => {
            const r = spawnSync(bin!, [...bwrapArgs(spec, spec.root), '/bin/sh', '-c', script, 'sh', ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
            return r.stdout + r.stderr;
        };
        /** 이 폴더를 연결한 코어 — 확인 창이 뜨면 허용한다. */
        const connectCore = (env: Record<string, string>, confirm: ConfirmFn = jest.fn(async () => 'yes' as const)): { bridge: BridgeCore; run: (command: string) => Promise<BridgeResult>; asked: () => number } => {
            const before = { ...process.env };
            Object.assign(process.env, env);
            try {
                let mod!: typeof import('../core');
                jest.isolateModules(() => { mod = require('../core') as typeof import('../core'); });
                const core = new mod.BridgeCore({ folder: spec.root, confirm, sandboxProfileDir: spec.root });
                core.prepare();
                return {
                    bridge: core,
                    run: (command) => new Promise<BridgeResult>((done) => { void core.handleExec({ kind: 'exec', command } as BridgeMsg, done); }),
                    asked: () => (confirm as jest.Mock).mock.calls.length,
                };
            } finally { process.env = before; }
        };
        const viaCore = async (command: string, env: Record<string, string>): Promise<{ r: BridgeResult; asked: number }> => {
            const core = connectCore(env);
            return { r: await core.run(command), asked: core.asked() };
        };
        const readable = (list: string[]): string[] => list.filter((p) => sh('cat "$1" 2>/dev/null', path.join(home, p)) === 'body');

        it('연결할 때 찾은 bwrap 은 이 인자로 실제로 돈다', () => { expect(findLinuxSandbox(spec)).toMatchObject({ bin, blocked: null }); });
        it('이 폴더에서만 뜨지 않으면 까닭을 돌려준다', () => {
            const { bin: found, blocked } = findLinuxSandbox({ ...spec, root: path.join(home, 'gone') });
            expect(found).toBeNull();
            expect(blocked).toContain('bwrap: ');
        });
        it('이 폴더에서만 뜨지 않으면 묻지 않고 거절하고, 사용자가 끈 연결은 전처럼 돈다', async () => {
            const cache = { OMK_BRIDGE_EXEC_CACHE: path.join(home, '.npmrc/cache') }; // 파일 아래라 만들지 못한다
            const no = await viaCore('echo x > made', { ...cache, OMK_BRIDGE_SANDBOX: '' });
            expect(no).toMatchObject({ asked: 0, r: { ok: false, exitCode: 126 } });
            expect(no.r.error).toMatch(/샌드박스가 뜨지 않아.*다시 연결하세요/);
            expect(fs.existsSync(path.join(spec.root, 'made'))).toBe(false);
            expect(await viaCore('echo ran', { ...cache, OMK_BRIDGE_SANDBOX: '0' })).toMatchObject({ asked: 1, r: { ok: true, stdout: 'ran\n' } });
        });
        it('비밀 자리와 `.openmake` 의 나머지는 못 읽고, 도구와 다른 파일은 읽는다', () => {
            expect(readable(SECRETS)).toEqual([]);
            expect(readable(OPEN)).toEqual(OPEN);
        });
        it('비밀 폴더 안의 링크가 가리키는 비밀은 실행 권한이 붙어도 못 읽고, 도구와 도구 자격은 전처럼 읽는다', () => {
            for (const p of ['dots/cred', 'dots/tool', 'dots/hosts', '.config/gh/x']) put(p);
            fs.writeFileSync(path.join(home, 'dots/tool'), '#!body');
            for (const p of ['dots/cred', 'dots/tool']) fs.chmodSync(path.join(home, p), 0o755);
            for (const [to, from] of [['dots/cred', '.aws/cred'], ['dots/tool', '.aws/tool'], ['dots/hosts', '.config/gh/hosts.yml']]) fs.symlinkSync(path.join(home, to), path.join(home, from));
            expect(readable(['dots/cred', 'dots/hosts'])).toEqual(['dots/hosts']);
            expect(sh('cat "$1"', path.join(home, 'dots/tool'))).toBe('#!body');
        });
        it('닫는 자리까지 거치는 링크가 연결한 뒤에 바뀌어도 원래 자리와 새 자리가 닫혀 있다 — 다시 연결해도 같다', async () => {
            const bad: string[] = [];
            const env = { OMK_BRIDGE_SANDBOX: '' };
            mockHome = home;
            for (const [i, [link, to, old, fresh]] of ([
                ['.aws', 'mid/aws', 'far', 'new'], ['.aws', 'mid', 'far/aws', 'new/aws'],
                ['.ssh/key', 'mid/aws/key', 'far', 'new'], ['.ssh/key', 'mid', 'far/aws/key', 'new/aws/key'],
            ] as const).entries()) {
                const [a, b, mid] = [`${i}/${old}`, `${i}/${fresh}`, path.join(spec.root, 'mid')];
                for (const p of ['far/aws/key', 'far/note', 'new/note']) put(`${i}/${p}`);
                fs.mkdirSync(path.join(home, `${i}/new/aws`));
                for (const p of ['.aws', '.ssh/key', 'Documents/repo/mid', `${OWN_DIR}/linux-sandbox.json`]) fs.rmSync(path.join(home, p), { recursive: true, force: true });
                fs.symlinkSync(path.join(home, a), mid);
                fs.symlinkSync(path.join(spec.root, to), path.join(home, link));
                const look = async (core: ReturnType<typeof connectCore>, when: string): Promise<void> => {
                    const list = ['far/aws/key', 'new/aws/key', 'far/note', 'new/note'].map((p) => `'${path.join(home, String(i), p)}'`);
                    const { stdout } = await core.run(`for p in ${list.join(' ')}; do cat "$p" 2>/dev/null || printf -; echo; done`);
                    if (stdout !== '-\n-\nbody\nbody\n') bad.push(`${i} ${when}: ${stdout}`);
                };
                const core = connectCore(env);
                await look(core, '처음');
                await core.run(`ln -sfn '${path.join(home, b)}' mid`);
                expect(fs.readlinkSync(mid)).toBe(path.join(home, b));
                put(`${i}/new/aws/key`); // 사용자가 그 자리에 비밀을 쓴다
                await look(core, '돌린 뒤');
                await core.run('rm mid');
                await look(core, '지운 뒤');
                await look(connectCore(env), '다시 연결한 뒤');
            }
            expect(bad).toEqual([]);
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
                expect(findLinuxSandbox(spec).bin).toBe(bin);
                expect(sh('cat x 2>/dev/null; echo made > new; echo ran').replace(/^sh:.*\n/gm, '')).toBe(open ? 'bodyran\n' : 'ran\n');
                expect(fs.existsSync(path.join(spec.root, 'new'))).toBe(open);
                expect(sh('cat ../beside/x "$1" 2>/dev/null; echo made > ../beside/new; echo ran', path.join(home, path.dirname(folder), 'beside/x')).replace(/^sh:.*\n/gm, '')).toBe(beside ? 'bodybodyran\n' : 'ran\n');
                expect(fs.existsSync(path.join(home, path.dirname(folder), 'beside/new'))).toBe(false);
                expect(readable(SECRETS.filter((p) => !p.startsWith('Documents') && !(open && fs.realpathSync(path.join(home, p)).startsWith(`${spec.root}/`))))).toEqual([]);
            };
            it.each(['.openmake/sessions/a', '.openmake/evidence/a/b', '.ssh/sub', '.aws/sub', '.config/gcloud/a/b', 'AppData/Roaming/openmake-companion-desktop/a'])('비밀의 안쪽 — %s', (folder) => expectConnected(folder, false));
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
                expect(findLinuxSandbox(spec).bin).toBe(bin);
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
        describe('git 폴더 안의 이름이 링크인 저장소', () => {
            const NAMES = ['hooks', 'config.worktree', 'commondir', 'worktrees'];
            it.each([['상대', true], ['절대', false]])('%s 링크가 덮어 둔 곳을 가리켜도 명령은 갇힌 채 돌고 그곳은 닫혀 있다', (_n, up) => {
                fs.rmdirSync(path.join(spec.root, '.git/hooks'));
                const bad: string[] = [];
                for (const secret of ['Documents/private.txt', 'Documents', '.ssh', '.ssh/id_ed25519', '.openmake/config.json']) {
                    for (const name of NAMES) {
                        const link = path.join(spec.root, '.git', name);
                        const to = up ? path.join('../../..', secret) : path.join(home, secret);
                        sh('ln -s "$1" ".git/$2"', to, name);
                        expect(fs.readlinkSync(link)).toBe(to);
                        const out = sh('cat ".git/$1" ".git/$1/private.txt" ".git/$1/id_ed25519" 2>/dev/null; echo ran', name);
                        if (out !== 'ran\n') bad.push(`${name} -> ${secret}: ${out.includes('body') ? '읽힘' : '명령이 돌지 못함'}`);
                        if (readable(SECRETS).length) bad.push(`${name} -> ${secret}: 제자리에서 읽힘`);
                        if (findLinuxSandbox(spec).bin !== bin) bad.push(`${name} -> ${secret}: 다시 연결하면 갇히지 않음`);
                        fs.unlinkSync(link);
                    }
                }
                expect(bad).toEqual([]);
            });
            it('git 디렉터리로 가는 길에 링크가 있어도 덮어 둔 폴더는 닫혀 있다', () => {
                put('Documents/modules/s/private.txt');
                fs.mkdirSync(path.join(spec.root, '.git/modules/s'), { recursive: true });
                sh('mv .git/modules .git/m2 && ln -s ../../modules .git/modules');
                const sub = path.join(spec.root, '.git/modules/s');
                spec = { ...spec, protect: [...spec.protect, { gitDir: sub, commonDir: sub }] };
                expect(findLinuxSandbox(spec).bin).toBe(bin);
                expect(sh('cat .git/modules/s/private.txt 2>/dev/null; echo ran')).toBe('ran\n');
            });
            it('훅 폴더가 저장소 안을 가리키면 전처럼 돈다 — 훅은 실행되고 고치지는 못한다', () => {
                fs.rmSync(path.join(spec.root, '.git'), { recursive: true });
                spawnSync('git', ['init', '-q', spec.root]);
                fs.rmSync(path.join(spec.root, '.git/hooks'), { recursive: true });
                put('Documents/repo/tools/hooks/pre-commit');
                fs.writeFileSync(path.join(spec.root, 'tools/hooks/pre-commit'), '#!/bin/sh\necho hooked > hooked\n', { mode: 0o755 });
                fs.chmodSync(path.join(spec.root, 'tools/hooks/pre-commit'), 0o755);
                fs.symlinkSync('../tools/hooks', path.join(spec.root, '.git/hooks'));
                expect(findLinuxSandbox(spec).bin).toBe(bin);
                sh('echo bad > tools/hooks/pre-commit; echo bad > .git/hooks/post-commit; echo a > f && git add f && git -c user.name=a -c user.email=name@example.com commit -qm x');
                expect(fs.readdirSync(path.join(spec.root, 'tools/hooks'))).toEqual(['pre-commit']);
                expect(fs.readFileSync(path.join(spec.root, 'tools/hooks/pre-commit'), 'utf8')).toContain('hooked');
                expect(fs.existsSync(path.join(spec.root, 'hooked'))).toBe(true);
                expect(spawnSync('git', ['-C', spec.root, 'log', '--oneline'], { encoding: 'utf8' }).stdout).toContain(' x');
            });
            it.each([
                ['링크인 훅 폴더를 진짜 폴더로', true, 'rm .git/hooks && mkdir .git/hooks && echo x > .git/hooks/pre-push', 'hooks'],
                ['링크를 다른 링크로', true, 'rm .git/hooks && ln -s ../evil .git/hooks', 'hooks'],
                ['없던 훅 폴더', false, 'mkdir .git/hooks && echo x > .git/hooks/pre-push', 'hooks'],
                ['없던 commondir', false, 'echo ../evil > .git/commondir', 'commondir'],
                ['명령이 끝난 뒤에', false, '(sleep 0.3; echo x > .git/config.worktree) >/dev/null 2>&1 &', 'config.worktree'],
            ])('마운트로 지키지 못하는 자리를 명령이 바꾸면 알리고, 다시 연결할 때까지 묻지 않고 거절한다 — %s', async (_n, link, plant, name) => {
                const git = path.join(spec.root, '.git');
                fs.rmSync(git, { recursive: true });
                spawnSync('git', ['init', '-q', spec.root]);
                fs.rmSync(path.join(git, 'hooks'), { recursive: true, force: true });
                if (link) fs.symlinkSync('../githooks', path.join(git, 'hooks'));
                const env = { OMK_BRIDGE_EXEC_CACHE: path.join(home, 'cache'), OMK_BRIDGE_SANDBOX: '' };
                const core = connectCore(env);
                expect(await core.run('echo ran')).toMatchObject({ ok: true, stdout: 'ran\n', stderr: '' });
                const r = await core.run(`${plant}\necho ran`);
                expect(r.stdout).toBe('ran\n');
                if (plant.endsWith('&')) await new Promise((ok) => setTimeout(ok, 900));
                else expect(r.stderr).toContain(`/.git/${name} 가 연결한 뒤에 바뀌었습니다`);
                const asked = core.asked();
                for (let i = 0; i < 2; i++) {
                    const no = await core.run('echo ran');
                    expect(no).toMatchObject({ ok: false, exitCode: 126 });
                    expect(no.error).toContain(`/.git/${name} 가 연결한 뒤에 바뀌었습니다`);
                    fs.rmSync(path.join(git, 'commondir'), { force: true }); // 되돌려도 다시 연결할 때까지는 거절한다
                }
                expect(core.asked()).toBe(asked);
                expect(await connectCore(env).run('echo ran')).toMatchObject({ ok: true, stdout: 'ran\n' });
            });
            it('소켓이 다시 붙어 되돌아와도(prepare 재호출) 같은 코어의 거절은 풀리지 않고, 바뀐 것이 없으면 돈다. 새 코어는 다시 잡는다', async () => {
                const git = path.join(spec.root, '.git');
                fs.rmSync(git, { recursive: true });
                spawnSync('git', ['init', '-q', spec.root]);
                const env = { OMK_BRIDGE_EXEC_CACHE: path.join(home, 'cache'), OMK_BRIDGE_SANDBOX: '' };
                const { bridge, run } = connectCore(env);
                // 바뀐 것이 없으면 소켓이 다시 붙어도(prepare) 돈다.
                expect(await run('echo ran')).toMatchObject({ ok: true, stdout: 'ran\n' });
                bridge.prepare();
                expect((await run('echo ran')).ok).toBe(true);
                // 연결한 뒤 git 자리를 바꾸면 거절 상태가 선다.
                await run('echo ../evil > .git/commondir\necho ran');
                expect((await run('echo ran')).ok).toBe(false);
                // 되돌리고 소켓이 다시 붙어도(prepare) 같은 코어는 다시 연결할 때까지 거절한다.
                fs.rmSync(path.join(git, 'commondir'), { force: true });
                bridge.prepare();
                const no = await run('echo ran');
                expect(no).toMatchObject({ ok: false, exitCode: 126 });
                expect(no.error).toContain('가 연결한 뒤에 바뀌었습니다');
                // 새 코어는 (되돌린) 지금을 기준으로 다시 잡아 돈다.
                expect(await connectCore(env).run('echo ran')).toMatchObject({ ok: true, stdout: 'ran\n' });
            });
            it('허락을 기다리는 사이 다른 명령이 git 자리를 바꿔 거절이 서면, 허락돼도 실행하지 않는다', async () => {
                const git = path.join(spec.root, '.git');
                fs.rmSync(git, { recursive: true });
                spawnSync('git', ['init', '-q', spec.root]);
                const env = { OMK_BRIDGE_EXEC_CACHE: path.join(home, 'cache'), OMK_BRIDGE_SANDBOX: '' };
                let release!: () => void;
                const gate = new Promise<void>((r) => { release = r; });
                const confirm = jest.fn(async () => { if (confirm.mock.calls.length === 1) await gate; return 'yes' as const; });
                const { run } = connectCore(env, confirm as unknown as ConfirmFn);
                const first = run('echo made > a\necho a'); // 확인 창에서 멈춘다
                while (confirm.mock.calls.length === 0) await new Promise((r) => setTimeout(r, 5));
                fs.writeFileSync(path.join(git, 'commondir'), '../evil'); // 그 사이 git 자리를 바꾼다
                expect((await run('echo b')).ok).toBe(false); // 다음 명령이 거절되며 거절 상태가 선다
                release();
                expect((await first).ok).toBe(false); // 허락됐지만 실행하지 않는다
                expect(fs.existsSync(path.join(spec.root, 'a'))).toBe(false);
            });
            it('worktree 와 서브모듈은 전처럼 커밋된다', () => {
                const git = (dir: string, ...args: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=a', '-c', 'user.email=name@example.com', '-c', 'protocol.file.allow=always', ...args], { encoding: 'utf8' });
                const [main, lib, tree] = ['Documents/main', 'Documents/lib', 'code/tree'].map((p) => path.join(home, p));
                for (const d of [main, lib]) { fs.mkdirSync(d, { recursive: true }); git(d, 'init', '-q'); git(d, 'commit', '-q', '--allow-empty', '-m', 'first'); }
                git(main, 'submodule', 'add', '-q', lib, 'sub');
                git(main, 'commit', '-qm', 'sub');
                fs.mkdirSync(path.dirname(tree), { recursive: true });
                git(main, 'worktree', 'add', '-q', tree);
                for (const [root, gitDir, commonDir] of [[tree, '.git/worktrees/tree', '.git'], [path.join(main, 'sub'), '.git/modules/sub', '.git/modules/sub']]) {
                    spec = { ...spec, root, protect: [{ gitDir: path.join(main, gitDir), commonDir: path.join(main, commonDir) }] };
                    expect(findLinuxSandbox(spec).bin).toBe(bin);
                    sh('echo a > made && git add made && git -c user.name=a -c user.email=name@example.com commit -qm made');
                    expect(git(root, 'log', '--oneline').stdout).toContain(' made');
                }
            });
        });
        describe('앞 명령이 폴더의 이름이나 링크를 바꿔도 다음 명령에 덮어 둔 것이 보이지 않는다', () => {
            it.each([
                ['덮은 자리의 상위 폴더', '', 'mv .config c', 'cat c/gcloud/k .config/gcloud/k'],
                ['더 위의 폴더', '', 'mv deep d2', 'cat d2/a/keys/k deep/a/keys/k'],
                ['git 폴더의 상위 폴더', 'w', 'mv gits g2 && ln -s ../Documents gits', 'cat gits/y/k ../Documents/y/k'],
                ['덮은 자리의 상위로 가는 링크', '', 'ln -s .. .git/config.worktree', 'cat .openmake/online/llm/.env .config/gcloud/k'],
                ['옮긴 캐시', 'w', 'rm -r cache/k-tmp && ln -s ../../Documents/y cache/k-tmp', 'cat /tmp/k'],
                ['옮긴 캐시의 상위 폴더', 'w', 'mv cache c2; mkdir cache; ln -s ../../Documents/y cache/k-tmp; ln -s ../c2/k cache/k', 'cat /tmp/k'],
            ])('%s', (_name, folder, first, next) => {
                for (const p of ['.config/gcloud/k', 'deep/a/keys/k', 'Documents/y/k', 'w/x']) put(p);
                fs.symlinkSync(path.join(home, 'deep/a/keys'), path.join(home, '.kube'));
                const [w, own, apart] = [path.join(home, 'w'), path.join(home, '.git'), path.join(home, 'w/gits/y')];
                fs.mkdirSync(path.dirname(apart));
                spawnSync('git', ['init', '-q', home]);
                spawnSync('git', ['init', '-q', '--separate-git-dir', apart, w]);
                const git = folder ? apart : own;
                spec = { ...spec, root: path.join(home, folder), protect: [{ gitDir: git, commonDir: git }], cache: path.join(w, 'cache/k') };
                fs.mkdirSync(spec.cache, { recursive: true });
                expect(sh('echo ran')).toBe('ran\n');
                sh(first);
                let out = '';
                try { out = sh(`${next} 2>/dev/null; echo ran`); } catch (e) { out = (e as Error).message; }
                expect(out).toMatch(/^ran\n$|바뀌었습니다|^bwrap: /);
                const again = findLinuxSandbox(spec);
                expect(again.bin ?? again.blocked).not.toBeNull();
            });
        });
        it('홈을 연결해도 커밋되고, 고정한 폴더 안에서 쓰고 옮긴다', () => {
            put('.config/gcloud/k');
            spawnSync('git', ['init', '-q', home]);
            spec = { ...spec, root: home, protect: [{ gitDir: path.join(home, '.git'), commonDir: path.join(home, '.git') }] };
            sh('echo a > f && git add f && git -c user.name=a -c user.email=name@example.com commit -qm x; echo x > .git/hooks/pre-push');
            expect(spawnSync('git', ['-C', home, 'log', '--oneline'], { encoding: 'utf8' }).stdout).toContain(' x');
            expect(fs.existsSync(path.join(home, '.git/hooks/pre-push'))).toBe(false);
            expect(sh('echo a > .config/a && mv .config/a b && mkdir .config/d && mv .config/d .config/e && rmdir .config/e && cat b')).toBe('a\n');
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
