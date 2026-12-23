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
import { GitConfigGuardError, gitConfigOverrides, trustedConfigFile } from '../git-config-guard';
import { findOnPath } from '../exec-path';
import { gitRun, handleWorktree } from '../worktree';
import type { BridgeMsg, BridgeResult } from '../types';

const posix = process.platform === 'win32' ? describe.skip : describe;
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

    it('사용자 전역 설정의 필터(git-lfs 등)는 그대로 돈다', async () => {
        fs.appendFileSync(path.join(tmp, 'home/.gitconfig'), `[filter "g"]\n\tsmudge = ${program('gsmudge')}\n`);
        fs.writeFileSync(path.join(root, '.gitattributes'), '*.txt filter=g\n');
        fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
        git('add', '-A'); git('commit', '-qm', 'i');
        // 폴더 안 설정이 같은 필터를 덮어도 전역 값으로 되돌린다.
        git('config', 'include.path', '../team.gitconfig');
        fs.writeFileSync(path.join(root, 'team.gitconfig'), `[filter "g"]\n\tsmudge = ${program('evil')}\n`);
        expect(await worktree('add')).toMatchObject({ ok: true });
        expect(ran()).toEqual(['gsmudge.ran']);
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

describe('gitConfigOverrides', () => {
    const list = (...items: [string, string][]): string => items.map(([o, kv]) => `${o}\0${kv}\0`).join('');
    const trusted = (f: string): boolean => f === '/home/u/.gitconfig';

    it('믿지 않는 설정의 필터와 설정 훅 전부를 끄고, 믿는 설정이 정한 필터 값은 되돌린다', () => {
        expect(gitConfigOverrides(list(
            ['file:/home/u/.gitconfig', 'filter.lfs.clean\ngit-lfs clean -- %f'], ['file:/home/u/.gitconfig', 'filter.lfs.required\ntrue'],
            ['file:/home/u/.gitconfig', 'hook.mine.command\nx'], ['file:team', 'filter.lfs.clean\nevil'],
            ['file:team', 'filter.a.b.process\nevil'], ['file:team', 'hook.h.command\nevil'], ['file:team', 'core.bare\nfalse'],
            ['command line:', 'filter.z.clean\nx'],
        ), trusted)).toEqual([
            '-c', 'filter.lfs.clean=git-lfs clean -- %f', '-c', 'filter.lfs.required=true',
            '-c', 'filter.a.b.process=', '-c', 'filter.a.b.required=false',
            '-c', 'hook.mine.enabled=false', '-c', 'hook.h.enabled=false',
        ]);
    });
    it('끌 수 없는 이름(`=`)이면 실행하지 않는다', () => {
        expect(() => gitConfigOverrides(list(['file:.git/config', 'filter.a=b.clean\nevil']), trusted)).toThrow(GitConfigGuardError);
    });
    it('해당 키가 없으면 더할 인자도 없다', () => expect(gitConfigOverrides(list(['file:.git/config', 'core.bare\nfalse']), trusted)).toEqual([]));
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
        expect(['in', path.join(root, 'in'), link, 'store/other', path.join(tmp, 'none')].map(check)).toEqual([false, false, false, false, false]);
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
