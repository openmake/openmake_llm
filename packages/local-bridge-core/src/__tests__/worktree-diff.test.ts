/**
 * worktree diff 가 자격증명 파일의 내용을 싣지 않는다 — 이름을 풀 수 없거나 git 두 번 사이에 바뀌어도(2026-12-24 보안 점검 F-4).
 *
 * 종전에는 이름 목록을 UTF-8 글로 읽어, 깨진 바이트가 든 이름의 제외 pathspec 이 맞지 않았다(Linux). 또 이름 조회와 본문 diff 가 git 두 번이라
 * 그 사이 고친 `.env` 가 본문에 실렸다. 깨진 바이트 이름은 macOS 파일시스템에 만들 수 없어, 그런 이름이 든 커밋을 기준점으로 둬 "지워짐"으로 본다.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BridgeCore } from '../core';
import type { BridgeMsg, BridgeResult } from '../types';
import { redactDiff } from '../worktree-diff';

jest.mock('child_process', () => ({ ...jest.requireActual('child_process') })); // spyOn 이 바꿀 수 있게
const childProcess = jest.requireMock<typeof import('child_process')>('child_process');

const SECRET = 'TOP-SECRET-VALUE';
const OMITTED = '# 내용 생략 — 자격증명 파일';
const TASK = 'diffcase-1111-2222-3333-444455556666';
let root = '';
let wt = '';

const git = (cwd: string, a: string[], input?: Buffer): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=name@example.com', ...a], { cwd, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
function run(m: BridgeMsg): Promise<BridgeResult> {
    const core = new BridgeCore({ folder: root, confirm: async () => 'yes', sandboxProfileDir: '' });
    core.prepare();
    return new Promise((resolve, reject) => { core.handleExec(m, resolve).catch(reject); });
}
const diff = async (): Promise<string> => {
    const r = await run({ kind: 'worktree', op: 'diff', taskId: TASK });
    expect(r).toMatchObject({ ok: true });
    return r.stdout ?? '';
};
/** 커밋 하나로 시작하는 레포와 worktree. */
async function start(files: Record<string, string>): Promise<void> {
    for (const [p, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), text); }
    git(root, ['init', '-q', '-b', 'main']); git(root, ['add', '-A']); git(root, ['commit', '-qm', 'i']);
    const added = await run({ kind: 'worktree', op: 'add', taskId: TASK });
    expect(added).toMatchObject({ ok: true });
    wt = path.join(root, added.worktreeRel!);
}
/** 지금 커밋에 이 이름(바이트 그대로)의 파일을 더한 커밋을 기준점으로 둔다. */
function baseWith(name: Buffer, text: string): void {
    const blob = git(root, ['hash-object', '-w', '--stdin'], Buffer.from(text)).trim();
    git(root, ['update-index', '--add', '-z', '--index-info'], Buffer.concat([Buffer.from(`100644 ${blob}\t`), name, Buffer.from([0])]));
    const commit = git(root, ['commit-tree', git(root, ['write-tree']).trim(), '-m', 'b']).trim();
    fs.writeFileSync(path.join(git(wt, ['rev-parse', '--absolute-git-dir']).trim(), 'omk-base'), commit);
}

beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-wt-diff-'))); });
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

describe('worktree diff — 자격증명 내용(F-4)', () => {
    it.each(['true', 'false'])('깨진 바이트가 든 폴더의 .env 도 내용을 싣지 않는다(core.quotePath=%s)', async (quote) => {
        await start({ 'a.txt': 'one\n' });
        git(root, ['config', 'core.quotePath', quote]);
        baseWith(Buffer.from([0xff, ...Buffer.from('/.env')]), `${SECRET}\n`);
        const out = await diff();
        expect(out).not.toContain(SECRET);
        expect(out).toContain(OMITTED);
    }, 30000);

    it('깨진 바이트가 든 보통 파일은 내용을 싣는다', async () => {
        await start({ 'a.txt': 'one\n' });
        baseWith(Buffer.from([0xff, ...Buffer.from('/plain.txt')]), 'body\n');
        expect(await diff()).toContain('-body');
    }, 30000);

    it('git 이 이름을 본 뒤 고친 .env 의 내용이 실리지 않는다', async () => {
        await start({ 'a.txt': 'one\n', '.env': 'OLD\n' });
        fs.writeFileSync(path.join(wt, 'a.txt'), 'two\n');
        const real = childProcess.execFile as unknown as (...a: unknown[]) => unknown;
        let changed = false;
        jest.spyOn(childProcess, 'execFile').mockImplementation(((file: string, args: string[], opts: unknown, cb: (...r: unknown[]) => void) =>
            real(file, args, opts, (...r: unknown[]) => {
                if (!changed && args.includes('diff')) { changed = true; fs.writeFileSync(path.join(wt, '.env'), `${SECRET}\n`); }
                cb(...r);
            })) as never);
        const out = await diff();
        expect(changed).toBe(true);
        expect(out).toContain('+two');
        expect(out).not.toContain(SECRET);
    }, 30000);

    it.each([['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'], ['color.diff', 'always'], ['diff.srcPrefix', 'x/']])('사용자 설정 %s=%s 여도 뺀다', async (key, value) => {
        await start({ 'a.txt': 'one\n', 'sub/.env': 'OLD\n' });
        git(root, ['config', key, value]);
        fs.writeFileSync(path.join(wt, 'a.txt'), 'two\n');
        fs.writeFileSync(path.join(wt, 'sub/.env'), `${SECRET}\n`);
        const out = await diff();
        expect(out).toContain('+two');
        expect(out).toContain(`diff --git a/sub/.env b/sub/.env\n${OMITTED}\n`);
        expect(out).not.toMatch(/SECRET|OLD/);
    }, 30000);

    it('자격증명 파일이 없으면 git 이 낸 글 그대로다 — 까다로운 이름·이름 바꾸기·종류 바뀜·diff 머리를 흉내 낸 내용', async () => {
        const names = ['x b/x', '한글 이름.txt', 'q"uote.txt', 'tab\there.txt', 'line\nbreak.txt'];
        await start({ ...Object.fromEntries(names.map((n) => [n, 'one\n'])), 'move.txt': 'same\n'.repeat(20), 'kind.txt': 'k\n', 'gone.txt': 'g\n', 'run.sh': 'r\n', 'bin': 'a\0b' });
        for (const n of names) fs.writeFileSync(path.join(wt, n), 'two\rdiff --git a/.env b/.env\r\ndiff --git a/.env b/.env\n');
        fs.renameSync(path.join(wt, 'move.txt'), path.join(wt, 'moved to.txt'));
        fs.rmSync(path.join(wt, 'kind.txt')); fs.symlinkSync('run.sh', path.join(wt, 'kind.txt'));
        fs.rmSync(path.join(wt, 'gone.txt')); fs.chmodSync(path.join(wt, 'run.sh'), 0o755);
        fs.writeFileSync(path.join(wt, 'bin'), 'a\0c'); fs.writeFileSync(path.join(wt, 'new file.txt'), 'n');
        const out = await diff();
        expect(out).toContain('rename to moved to.txt');
        expect(out).toBe(git(wt, ['diff', git(root, ['rev-parse', 'HEAD']).trim()]));
    }, 30000);
});

describe('redactDiff', () => {
    const raw = (status: string, ...names: string[]): string => `:100644 100644 aaa bbb ${status}\t${names.join('\t')}\n`;
    const redact = (...parts: string[]): string => redactDiff(Buffer.from(parts.join(''), 'latin1'));

    it('이름 바꾸기는 한쪽만 자격증명이어도 둘 다 뺀다', () => {
        const out = redact(raw('R090', '.env', 'b.txt'), raw('M', 'c.txt'), '\n', 'diff --git a/.env b/b.txt\n-S\n', 'diff --git a/c.txt b/c.txt\n+c\n');
        expect(out).toBe(`diff --git a/c.txt b/c.txt\n+c\ndiff --git a/.env b/.env\n${OMITTED}\ndiff --git a/b.txt b/b.txt\n${OMITTED}\n`);
    });
    it('목록에 없는 머리의 본문은 싣지 않는다', () => {
        expect(redact(raw('M', 'c.txt'), '\n', 'diff --git a/z b/z\n+S\n', 'diff --git a/c.txt b/c.txt\n+c\n')).toBe(`diff --git a/z b/z\n${OMITTED}\ndiff --git a/c.txt b/c.txt\n+c\n`);
        expect(redact('+S\n')).toBe(`diff --git a/? b/?\n${OMITTED}\n`);
    });
    it('같은 머리가 여럿이면 하나만 자격증명이어도 뺀다', () => {
        // `.env` → `q b/x b/q` 와 `.env b/q b/x` → `q` 는 머리의 글자가 같다
        const header = 'diff --git a/.env b/q b/x b/q\n';
        expect(redact(raw('R090', '.env', 'q b/x b/q'), raw('R090', '.env b/q b/x', 'q'), '\n', header, '-S\n', header, '-S\n')).not.toContain('-S');
    });
    it('병합되지 않은 파일의 줄은 남기고, 빈 diff 는 빈 글이다', () => {
        expect(redact(raw('U', 'u.txt'), raw('M', '.env'), '\n', 'diff --git a/.env b/.env\n-S\n', '* Unmerged path u.txt\n')).toBe(`* Unmerged path u.txt\ndiff --git a/.env b/.env\n${OMITTED}\n`);
        expect(redact('')).toBe('');
    });
});
