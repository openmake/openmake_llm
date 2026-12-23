/**
 * 샌드박스 없이 띄우는 git 이 레포 설정의 프로그램을 실행하지 않는다 — 2026-12-23 보안 점검 B-1(2).
 *
 * 레포 설정이 `include.path` 로 연결 폴더 안의 파일을 끌어오면 서버가 `write` 로 그 파일에 필터·훅·외부 diff 를 넣을 수 있다. macOS 는
 * 도구 프로파일이 가두지만 Linux·Windows 는 그대로 사용자 권한으로 돌았다. profile 에 undefined 를 줘 어디서나 샌드박스 꺼짐을 시험한다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { GIT_CONFIG_EXPOSED_ERROR } from '../constants';
import { configExposed, exposedGitArgs, trustedConfigFile } from '../git-config-guard';
import { findOnPath } from '../exec-path';
import { gitRun, handleWorktree } from '../worktree';
import type { BridgeMsg, BridgeResult } from '../types';

const posix = process.platform === 'win32' ? describe.skip : describe;
/** 이 장비의 git 으로 끌 수 있는가 — 없으면(2.41 미만·2.54) 같은 레포에서 실행하지 않고 거절해야 한다. */
const CAN_TURN_OFF = exposedGitArgs(execFileSync('git', ['--version'], { encoding: 'utf8' }), 'sha1') !== null;
const TASK = 'gitguard-1111-2222-3333-444455556666';

let tmp = '';
let root = '';
let saved: Record<string, string | undefined> = {};
const ENV = ['HOME', 'XDG_CONFIG_HOME', 'PATH'] as const;

const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'ignore'] });

/** 돌면 표식을 남기고 표준 입력을 그대로 흘리는 프로그램. */
function program(name: string, body = 'cat'): string {
    const p = path.join(tmp, `${name}.sh`);
    fs.writeFileSync(p, `#!/bin/sh\necho x >> '${tmp}/${name}.ran'\n${body}\n`, { mode: 0o755 });
    return p;
}
const ran = (): string[] => fs.readdirSync(tmp).filter((f) => f.endsWith('.ran')).sort();

beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-git-guard-')));
    root = path.join(tmp, 'root');
    for (const d of [root, path.join(tmp, 'home')]) fs.mkdirSync(d);
    saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    process.env.HOME = path.join(tmp, 'home');
    delete process.env.XDG_CONFIG_HOME;
    fs.writeFileSync(path.join(tmp, 'home/.gitconfig'), '[user]\n\tname = t\n\temail = name@example.com\n');
    git('init', '-q', '-b', 'main');
});
afterEach(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(tmp, { recursive: true, force: true });
});

const worktree = (op: BridgeMsg['op']): Promise<BridgeResult> => new Promise((resolve, reject) => {
    const dir = path.join(root, '.git');
    handleWorktree({ kind: 'worktree', op, taskId: TASK }, resolve, root, { root, git: { gitDir: dir, commonDir: dir }, profile: undefined }).catch(reject);
});

function expectRefused(r: BridgeResult): void {
    expect(r.ok).toBe(false);
    expect(r.error).toContain(GIT_CONFIG_EXPOSED_ERROR);
    expect(ran()).toEqual([]);
}

posix('worktree 연산이 폴더 안 설정의 프로그램을 실행하지 않는다(샌드박스 꺼짐)', () => {
    it('필터·설정 훅·외부 diff·textconv 를 add → diff → remove 어디서도 띄우지 않는다', async () => {
        fs.writeFileSync(path.join(root, '.gitattributes'), '*.txt filter=f diff=d\n*.bin diff=tc\n');
        fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
        fs.writeFileSync(path.join(root, 'b.bin'), 'bin\n');
        git('add', '-A'); git('commit', '-qm', 'i');
        // 사용자가 팀 설정을 이렇게 끌어 쓰는 레포 — 서버는 write 로 그 파일을 고친다.
        git('config', 'include.path', '../team.gitconfig');
        const hook = program('hook', 'exit 0');
        fs.writeFileSync(path.join(root, 'team.gitconfig'), [
            '[filter "f"]', `\tclean = ${program('clean')}`, `\tsmudge = ${program('smudge')}`, `\tprocess = ${program('process', 'exit 1')}`, '\trequired = true',
            '[diff]', `\texternal = ${program('extdiff', 'exit 0')}`,
            '[diff "d"]', `\tcommand = ${program('dcmd', 'exit 0')}`,
            '[diff "tc"]', `\ttextconv = ${program('textconv', 'cat "$1"')}`,
            ...['post-checkout', 'reference-transaction', 'post-index-change'].flatMap((e) => [`[hook "h-${e}"]`, `\tcommand = ${hook}`, `\tevent = ${e}`]),
            '',
        ].join('\n'));

        const added = await worktree('add');
        if (!CAN_TURN_OFF) { expectRefused(added); return; }
        expect(added).toMatchObject({ ok: true });
        const wt = path.join(root, added.worktreeRel!);
        fs.writeFileSync(path.join(wt, 'a.txt'), 'two!\n');
        fs.writeFileSync(path.join(wt, 'b.bin'), 'bin2\n');
        const diff = await worktree('diff');
        expect(diff.stdout).toContain('+two!');
        expect(diff.stdout).toContain('+bin2');
        expect(await worktree('remove')).toMatchObject({ ok: true, kept: true });
        fs.writeFileSync(path.join(wt, 'a.txt'), 'one\n');
        fs.writeFileSync(path.join(wt, 'b.bin'), 'bin\n');
        await gitRun(['reset', '-q'], wt, undefined, { root, git: null }); // diff 가 남긴 의도만(-N) 등록을 지운다
        expect(await worktree('remove')).toMatchObject({ ok: true, kept: false });
        expect(ran()).toEqual([]);
    }, 30000);

    /** team.gitconfig 를 끌어 쓰는 레포를 만들고 add → diff → remove 를 지난다. team·more 는 바이트 그대로 쓴다. */
    async function through(attributes: string, team: string, more = ''): Promise<void> {
        const bytes = (rel: string, text: string): void => fs.writeFileSync(path.join(root, rel), Buffer.from(text, 'latin1'));
        bytes('.gitattributes', attributes); bytes('a.txt', 'one\n');
        git('add', '-A'); git('commit', '-qm', 'i');
        git('config', 'include.path', '../team.gitconfig');
        bytes('team.gitconfig', team); bytes('more', more);
        const added = await worktree('add');
        if (!CAN_TURN_OFF) { expectRefused(added); return; }
        expect(added).toMatchObject({ ok: true });
        fs.writeFileSync(path.join(root, added.worktreeRel!, 'a.txt'), 'two!\n');
        expect((await worktree('diff')).stdout).toContain('+two!');
        expect(await worktree('remove')).toMatchObject({ ok: true, kept: true });
        expect(ran()).toEqual([]);
    }
    const filter = (name: string): string => `[filter "${name}"]\n\tsmudge = ${program('smudge')}\n\tclean = ${program('clean')}\n`;
    const hook = (name: string): string => `[hook "${name}"]\n\tcommand = ${program('hook', 'exit 0')}\n${['post-checkout', 'reference-transaction', 'post-index-change'].map((e) => `\tevent = ${e}\n`).join('')}`;

    // 이름을 읽어 `-c` 로 하나씩 끄던 때 새던 것들 — UTF-8 이 아닌 이름은 다른 글자로 읽혀 덮이지 않고, 조건부 설정은 읽을 때와 돌 때 조건이 다르다.
    it.each<[string, () => [string, string, string?]]>([
        ['UTF-8 이 아닌 필터 이름', () => ['*.txt filter=\xff\n', filter('\xff')]],
        ['`=` 이 든 필터 이름', () => ['*.txt filter=a=b\n', filter('a=b')]],
        ['UTF-8 이 아닌 훅 이름', () => ['', hook('\xff')]],
        ['훅 이벤트를 다시 켜는 설정', () => ['', `${hook('h')}[hook "post-checkout"]\n\tenabled = true\n`]],
        ['새 worktree 에서만 켜지는 설정(includeIf gitdir)', () => ['*.txt filter=z\n', '[includeIf "gitdir:**/worktrees/**"]\n\tpath = more\n', filter('z') + hook('z')]],
        ['새 브랜치에서만 켜지는 설정(includeIf onbranch)', () => ['*.txt filter=z\n', '[includeIf "onbranch:omk-task/**"]\n\tpath = more\n', filter('z') + hook('z')]],
        ['설정이 가리키는 폴더 안 속성 파일', () => ['', `[core]\n\tattributesFile = ${path.join(root, 'more')}\n${filter('z')}`, '*.txt filter=z\n']],
    ])('%s 도 띄우지 않는다', async (_n, make) => { await through(...make()); }, 30000);

    it('폴더 안 파일을 끌어 쓰지만 아직 비었거나 없어도 같다 — 설정을 읽은 뒤에 서버가 채울 수 있다', async () => {
        fs.writeFileSync(path.join(root, '.gitattributes'), '*.txt filter=g\n'); fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
        git('add', '-A'); git('commit', '-qm', 'i');
        fs.appendFileSync(path.join(tmp, 'home/.gitconfig'), `[filter "g"]\n\tsmudge = ${program('gsmudge')}\n`);
        const add = (n: string): Promise<{ code: number }> => gitRun(['worktree', 'add', path.join(tmp, n), '-b', n], root, undefined, { root, git: null });
        expect((await add('w0')).code).toBe(0);
        expect(ran()).toEqual(['gsmudge.ran']); // 폴더 안 파일을 끌어 쓰지 않으면 사용자의 필터(git-lfs 등)는 그대로 돈다
        fs.rmSync(path.join(tmp, 'gsmudge.ran'));
        for (const [n, key] of [['w1', 'include.path'], ['w2', 'includeIf.gitdir:/none/.path']]) {
            git('config', key, '../missing.gitconfig');
            expect((await add(n)).code).toBe(CAN_TURN_OFF ? 0 : 1);
            git('config', '--unset', key);
        }
        expect(ran()).toEqual([]);
    }, 30000);

    it('레포의 info/attributes 가 필터를 정해 두었으면 실행하지 않고 거절한다 — 속성을 비워도 남는 자리다', async () => {
        fs.writeFileSync(path.join(root, 'a.txt'), 'one\n'); git('add', '-A'); git('commit', '-qm', 'i');
        fs.mkdirSync(path.join(root, '.git/info'), { recursive: true });
        fs.writeFileSync(path.join(root, '.git/info/attributes'), '* filter=annex\n');
        git('config', 'filter.annex.smudge', program('annex'));
        git('config', 'include.path', '../team.gitconfig');
        fs.writeFileSync(path.join(root, 'team.gitconfig'), filter('annex'));
        const r = await worktree('add');
        expect(r.ok).toBe(false);
        expect(r.error).toContain(CAN_TURN_OFF ? 'info/attributes' : GIT_CONFIG_EXPOSED_ERROR);
        expect(ran()).toEqual([]);
    }, 30000);

    it('레포 자신의 config 에 적힌 필터(git lfs install --local 등)도 그대로 돈다 — 파일 kind 가 고치지 못하는 자리다', async () => {
        fs.mkdirSync(path.join(root, 'sub'));
        fs.writeFileSync(path.join(root, '.gitattributes'), '*.txt filter=l\n');
        fs.writeFileSync(path.join(root, 'sub/a.txt'), 'one\n');
        git('add', '-A'); git('commit', '-qm', 'i');
        git('config', 'filter.l.smudge', program('local'));
        expect((await gitRun(['worktree', 'add', path.join(tmp, 'w'), '-b', 'x'], path.join(root, 'sub'), undefined, { root, git: null })).code).toBe(0);
        expect(ran()).toEqual(['local.ran']);
    }, 30000);

    it('부분 클론의 없는 객체를 내려받지 않는다(uploadpack 실행 안 함)', async () => {
        fs.writeFileSync(path.join(root, 'z.txt'), 'z\n');
        git('add', '-A'); git('commit', '-qm', 'z');
        const blob = git('rev-parse', 'HEAD:z.txt').trim();
        fs.rmSync(path.join(root, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true });
        for (const [k, v] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.url', root],
            ['remote.origin.promisor', 'true'], ['remote.origin.uploadpack', program('uploadpack', 'exit 1')]]) git('config', k, v);
        expect((await worktree('add')).ok).toBe(false);
        expect(ran()).toEqual([]);
    }, 30000);

    it('폴더 안의 git 은 PATH 에 절대경로로 있어도 띄우지 않는다', async () => {
        const inside = path.join(root, 'node_modules/.bin');
        fs.mkdirSync(inside, { recursive: true });
        fs.copyFileSync(program('fakegit', 'exit 0'), path.join(inside, 'git'));
        process.env.PATH = `${inside}:${process.env.PATH}`;
        expect((await gitRun(['rev-parse', '--git-dir'], root, undefined, { root, git: null })).stdout.trim()).toBe('.git');
        expect(ran()).toEqual([]);
        process.env.PATH = inside;
        expect((await gitRun(['rev-parse', '--git-dir'], root, undefined, { root, git: null })).code).toBe(127);
    });
});

describe('configExposed', () => {
    const list = (...items: [string, string][]): Buffer => Buffer.from(items.map(([o, kv]) => `${o}\0${kv}\0`).join(''), 'latin1');
    const exposed = (...items: [string, string][]): boolean => configExposed(list(...items), root, { HOME: path.join(tmp, 'home') }, { root, git: null });
    const global = (kv: string): [string, string] => [`file:${path.join(tmp, 'home/.gitconfig')}`, kv];

    it('서버가 고칠 수 없는 파일끼리만 이어지면 아니다', () => {
        expect(exposed(
            global('filter.lfs.clean\ngit-lfs clean -- %f'), global('include.path\n~/missing.local'), global(`includeif.gitdir:~/w/.path\n${tmp}/work.gitconfig`),
            ['file:.git/config', 'include.path\nextra'], ['command line:', 'include.path\nteam'],
        )).toBe(false);
    });
    it.each<[string, () => [string, string]]>([
        ['폴더 안 파일의 항목', () => ['file:.git/../team', 'core.bare\nfalse']],
        ['UTF-8 이 아닌 파일 이름', () => ['file:/etc/\xff', 'core.bare\nfalse']],
        ['폴더 안을 가리키는 include', () => ['file:.git/config', 'include.path\n../team']],
        ['조건이 맞지 않은 includeIf', () => ['file:.git/config', 'includeif.onbranch:x.path\n../team']],
        ['조건 이름이 UTF-8 이 아닌 includeIf', () => ['file:.git/config', 'includeif.gitdir:\xff.path\n../team']],
        ['UTF-8 이 아닌 include 경로', () => ['file:.git/config', 'include.path\n/etc/\xff']],
        ['풀 수 없는 꼴(~다른사용자)', () => ['file:.git/config', 'include.path\n~other/x']],
        ['풀 수 없는 꼴(:(optional))', () => ['file:.git/config', 'include.path\n:(optional)../team']],
        ['값 없는 include', () => ['file:.git/config', 'include.path']],
    ])('%s 이면 그렇다', (_n, item) => expect(exposed(item())).toBe(true));
    it('홈이 연결 폴더 안이면 그렇다 — 전역 설정을 서버가 쓸 수 있다', () => {
        expect(configExposed(Buffer.alloc(0), root, { HOME: path.join(root, 'home') }, { root, git: null })).toBe(true);
        expect(configExposed(Buffer.alloc(0), root, { HOME: path.join(tmp, 'home'), XDG_CONFIG_HOME: root }, { root, git: null })).toBe(true);
    });
});

describe('exposedGitArgs', () => {
    it('이름 없이 끌 수 있는 git 판에서만 인자를 준다', () => {
        for (const v of ['git version 2.41.0', 'git version 2.53.1', 'git version 2.55.0.windows.1', 'git version 3.0.0']) expect(exposedGitArgs(v, 'sha1\n')).toContain('core.attributesFile=/dev/null');
        for (const v of ['git version 2.39.5 (Apple Git-154)', 'git version 2.54.2', '']) expect(exposedGitArgs(v, 'sha1')).toBeNull();
        expect(exposedGitArgs('git version 2.56.1', 'sha256')![0]).not.toBe(exposedGitArgs('git version 2.56.1', 'sha1')![0]);
        expect(exposedGitArgs('git version 2.56.1', 'later')).toBeNull();
    });
});

describe('trustedConfigFile', () => {
    it('연결 폴더 밖과 `.git` 아래·믿는 git 디렉터리의 config 만 믿는다', () => {
        const git = path.join(root, 'store');
        fs.mkdirSync(git);
        const link = path.join(root, '.git/linked');
        for (const f of ['in', 'store/config', 'store/other']) fs.writeFileSync(path.join(root, f), '');
        fs.symlinkSync(path.join(root, 'in'), link);
        const check = (f: string): boolean => trustedConfigFile(f, root, { root, git: { gitDir: git, commonDir: git } });
        expect([path.join(tmp, 'home/.gitconfig'), '.git/config', 'store/config'].map(check)).toEqual([true, true, true]);
        expect(['in', path.join(root, 'in'), link, 'store/other', 'none'].map(check)).toEqual([false, false, false, false, false]);
        // 없는 파일은 있는 데까지 풀어 본다 — 폴더 밖이면 서버가 만들 수 없다. 끊긴 심링크와 폴더 안 심링크를 지나는 길은 믿지 않는다.
        fs.symlinkSync(path.join(root, 'later'), path.join(tmp, 'dangling'));
        fs.symlinkSync(path.join(tmp, 'home'), path.join(root, 'out'));
        expect([path.join(tmp, 'none/x'), path.join(tmp, 'dangling'), 'out/.gitconfig', `${tmp}/none/../root/in`].map(check)).toEqual([true, false, false, false]);
    });
});

describe('findOnPath', () => {
    it('Windows 는 .exe 를 찾고 상대 항목은 건너뛴다', () => {
        const dir = path.join(tmp, 'w');
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'git.exe'), '', { mode: 0o755 });
        expect(findOnPath('git', `.;${dir}`, undefined, 'win32')).toBe(path.join(dir, 'git.exe'));
        expect(findOnPath('git', dir, tmp, 'win32')).toBeNull();
    });
});
