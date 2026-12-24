/**
 * worktree 격리 — 실제 git 레포(tmpdir)로 add/diff/remove 수명주기와 보존 규칙을 검증.
 * diff 기준점(omk-base)이 '생성 시점 커밋'인 것이 핵심 — HEAD 기준이면 에이전트가 중간에
 * 커밋한 변경이 diff 에서 사라진다(2026-08-09 라이브에서 실제 발생했던 결함의 회귀 가드).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { SANDBOX_ENABLED } from '../constants';
import { SHARED_TMP } from './conformance-exec-support';
import { detectGit } from '../git-trust';
import { buildSandboxProfile } from '../sandbox';
import { handleWorktree, type WorktreeCtx } from '../worktree';
import type { BridgeMsg, BridgeResult } from '../types';

const TASK = 'aaaabbbb-1111-2222-3333-444455556666';

function git(args: string[], cwd: string): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

/** 코어가 연결 때 고정하는 것 — 믿기로 한 git 디렉터리와 도구 프로파일(macOS 면 실제 sandbox-exec 안에서 돈다). */
function ctxFor(base: string): WorktreeCtx {
    const root = fs.realpathSync.native(base);
    const git = detectGit(root);
    const profile = SANDBOX_ENABLED ? buildSandboxProfile(root, git, true) : undefined;
    return { root, git, profile };
}

function run(m: BridgeMsg, base: string): Promise<BridgeResult> {
    const ctx = ctxFor(base);
    return new Promise((resolve, reject) => { handleWorktree(m, resolve, base, ctx).catch(reject); });
}

describe('handleWorktree', () => {
    let repo: string;
    beforeEach(() => {
        repo = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-wt-'));
        git(['init', '-q'], repo);
        git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-q', '-m', 'init'], repo);
        fs.writeFileSync(path.join(repo, 'a.txt'), 'v1\n');
        git(['add', '.'], repo);
        git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'base'], repo);
    });
    afterEach(() => { fs.rmSync(repo, { recursive: true, force: true }); });

    it('잘못된 taskId(경로·옵션 주입)는 거부한다', async () => {
        const r = await run({ kind: 'worktree', op: 'add', taskId: '../evil' }, repo);
        expect(r.ok).toBe(false);
        expect(r.error).toContain('taskId');
    });

    it('add: worktree 생성 + 브랜치 + info/exclude 등록 + 재호출 재사용', async () => {
        const r = await run({ kind: 'worktree', op: 'add', taskId: TASK }, repo);
        expect(r.ok).toBe(true);
        expect(r.worktreeRel).toBe(`.openmake/worktrees/${TASK}`);
        expect(r.branch).toBe(`omk-task/${TASK.slice(0, 8)}`);
        expect(fs.existsSync(path.join(repo, r.worktreeRel!))).toBe(true);
        expect(fs.readFileSync(path.join(repo, '.git/info/exclude'), 'utf8')).toContain('.openmake/');
        // 사용자 status 오염 없음
        expect(git(['status', '--porcelain'], repo).trim()).toBe('');
        // 재개 시 재사용 (같은 worktreeRel, 실패 아님)
        const again = await run({ kind: 'worktree', op: 'add', taskId: TASK }, repo);
        expect(again.ok).toBe(true);
        expect(again.worktreeRel).toBe(r.worktreeRel);
    });

    it('diff: 에이전트가 중간 커밋해도 생성 시점 기준(omk-base)으로 잡힌다', async () => {
        const add = await run({ kind: 'worktree', op: 'add', taskId: TASK }, repo);
        const wt = path.join(repo, add.worktreeRel!);
        fs.writeFileSync(path.join(wt, 'a.txt'), 'v2\n');
        git(['add', '.'], wt);
        git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'agent commit'], wt);
        fs.writeFileSync(path.join(wt, 'new.txt'), 'brand new\n'); // 미커밋 신규 파일
        const d = await run({ kind: 'worktree', op: 'diff', taskId: TASK }, repo);
        expect(d.ok).toBe(true);
        expect(d.stdout).toContain('v2');       // 커밋된 변경도 포함 (HEAD 기준이면 사라짐)
        expect(d.stdout).toContain('brand new'); // -N 로 신규 파일 포함
    });

    it('remove: 변경 없으면 정리(kept=false), 변경·커밋 있으면 보존(kept=true)', async () => {
        const add = await run({ kind: 'worktree', op: 'add', taskId: TASK }, repo);
        const wt = path.join(repo, add.worktreeRel!);
        // 변경 없음 → 제거 + 브랜치 정리
        const clean = await run({ kind: 'worktree', op: 'remove', taskId: TASK }, repo);
        expect(clean).toMatchObject({ ok: true, kept: false });
        expect(fs.existsSync(wt)).toBe(false);
        // 다시 만들고 커밋 → 보존
        const add2 = await run({ kind: 'worktree', op: 'add', taskId: TASK.replace('aaaa', 'cccc') }, repo);
        const wt2 = path.join(repo, add2.worktreeRel!);
        fs.writeFileSync(path.join(wt2, 'a.txt'), 'v3\n');
        git(['add', '.'], wt2);
        git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'work'], wt2);
        const kept = await run({ kind: 'worktree', op: 'remove', taskId: TASK.replace('aaaa', 'cccc') }, repo);
        expect(kept).toMatchObject({ ok: true, kept: true });
        expect(fs.existsSync(wt2)).toBe(true); // 사용자 작업 결과를 임의 삭제하지 않는다
    });

    it('remove: 무시 파일만 만든 작업 폴더는 지우지 않는다', async () => {
        fs.writeFileSync(path.join(repo, '.gitignore'), '*.zip\nout/\n');
        git(['add', '.'], repo);
        git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'ignore'], repo);
        const add = await run({ kind: 'worktree', op: 'add', taskId: TASK }, repo);
        const wt = path.join(repo, add.worktreeRel!);
        fs.mkdirSync(path.join(wt, 'out'));
        fs.writeFileSync(path.join(wt, 'out/report.md'), 'r');
        fs.writeFileSync(path.join(wt, 'sample.zip'), 'z');
        const r = await run({ kind: 'worktree', op: 'remove', taskId: TASK }, repo);
        expect(r).toMatchObject({ ok: true, kept: true, ignoredOnly: true });
        expect(fs.existsSync(path.join(wt, 'out/report.md'))).toBe(true);
    });

    it('레포 하위 폴더 base: show-prefix 만큼 내려간 worktreeRel 을 돌려준다', async () => {
        const sub = path.join(repo, 'apps', 'web');
        fs.mkdirSync(sub, { recursive: true });
        fs.writeFileSync(path.join(sub, 'x.txt'), 'x\n');
        git(['add', '.'], repo);
        git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'sub'], repo);
        const r = await run({ kind: 'worktree', op: 'add', taskId: TASK }, sub);
        expect(r.ok).toBe(true);
        expect(r.worktreeRel).toBe(`.openmake/worktrees/${TASK}/apps/web`);
    });

    it('untracked 하위 폴더 base: 체크아웃에 없는 경로를 빈 디렉토리로 보장한다 (exec cwd ENOENT 회귀)', async () => {
        // HEAD 에 없는(untracked) 하위 폴더를 연결/선택한 경우 — worktree 체크아웃에 해당
        // 경로가 없어 exec cwd 가 실패하던 결함의 회귀 가드.
        const sub = path.join(repo, 'newdir');
        fs.mkdirSync(sub, { recursive: true }); // 커밋하지 않는다
        const r = await run({ kind: 'worktree', op: 'add', taskId: TASK }, sub);
        expect(r.ok).toBe(true);
        expect(r.worktreeRel).toBe(`.openmake/worktrees/${TASK}/newdir`);
        // 서버가 합성하는 실행 cwd(base + worktreeRel)가 실제로 존재해야 한다
        expect(fs.existsSync(path.join(sub, r.worktreeRel!))).toBe(true);
        // 재사용 경로에서도 보장된다
        fs.rmSync(path.join(sub, r.worktreeRel!), { recursive: true, force: true });
        const again = await run({ kind: 'worktree', op: 'add', taskId: TASK }, sub);
        expect(again.ok).toBe(true);
        expect(fs.existsSync(path.join(sub, again.worktreeRel!))).toBe(true);
    });

    // 검사(요청 첫머리)와 git worktree add·remove 사이에 git 여러 번이 낀다 — 그 사이에 .openmake 를 폴더 밖 심링크로
    // 바꾸면 밖에 만들고 지울 수 있다. 가짜 git 이 첫 rev-parse --absolute-git-dir(git 디렉터리 대조) 때 한 번 바꿔 그 틈을 흉내 낸다.
    describe('git 실행 바로 앞 재검사', () => {
        let out: string;
        let swap: string;
        let savedPath: string | undefined;
        beforeEach(() => {
            out = fs.realpathSync(fs.mkdtempSync(path.join(SHARED_TMP, 'omk-wt-out-'))); // 가짜 git 이 도구 프로파일 안에서 쓴다
            const bin = path.join(out, 'bin');
            fs.mkdirSync(bin);
            swap = path.join(out, 'swap.sh');
            const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
            fs.writeFileSync(path.join(bin, 'git'), [
                '#!/bin/sh',
                // 앞 네 인자는 고정 인자(-c core.fsmonitor=false -c core.hooksPath=/dev/null)다.
                // 바꿔치기는 시스템 도구로만 한다 — 이 스크립트는 도구 프로파일 안에서 돌아, PATH 앞의 `rm` 이 프로파일이 막는 곳
                // (~/.claude 등 — 코딩 에이전트가 끼워 넣는 rm)에 있으면 실행되지 않고 swap 이 남는다.
                `if [ "$5" = rev-parse ] && [ "$6" = --absolute-git-dir ] && [ -e '${swap}' ]; then (PATH=/usr/bin:/bin; sh '${swap}'; rm -f '${swap}'); fi`,
                `exec '${realGit}' "$@"`, '',
            ].join('\n'), { mode: 0o755 });
            savedPath = process.env.PATH;
            process.env.PATH = `${bin}${path.delimiter}${savedPath ?? ''}`;
        });
        afterEach(() => {
            process.env.PATH = savedPath;
            fs.rmSync(out, { recursive: true, force: true });
        });

        it('add: 검사 뒤 .openmake 가 밖 심링크로 바뀌면 worktree add 를 하지 않는다', async () => {
            fs.writeFileSync(swap, `ln -s '${out}' '${repo}/.openmake'\n`);
            const r = await run({ kind: 'worktree', op: 'add', taskId: TASK }, repo);
            expect(fs.existsSync(swap)).toBe(false); // 바꿔치기가 실제로 일어났다
            expect(r).toEqual({ ok: false, error: '심링크 스코프 탈출 거부: .openmake/worktrees' });
            expect(fs.existsSync(path.join(out, 'worktrees'))).toBe(false);
        });

        it('remove: 검사 뒤 .openmake 가 밖 심링크로 바뀌면 worktree remove 를 하지 않는다', async () => {
            expect((await run({ kind: 'worktree', op: 'add', taskId: TASK }, repo)).ok).toBe(true);
            fs.writeFileSync(swap, `mv '${repo}/.openmake' '${out}/om' && ln -s '${out}/om' '${repo}/.openmake'\n`);
            const r = await run({ kind: 'worktree', op: 'remove', taskId: TASK }, repo);
            expect(fs.existsSync(swap)).toBe(false);
            expect(r).toEqual({ ok: false, error: '심링크 스코프 탈출 거부: .openmake/worktrees' });
            expect(fs.existsSync(path.join(out, 'om', 'worktrees', TASK, 'a.txt'))).toBe(true);
        });
    });

    it('git 레포가 아니면 add 를 거부한다', async () => {
        const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-plain-'));
        try {
            const r = await run({ kind: 'worktree', op: 'add', taskId: TASK }, plain);
            expect(r.ok).toBe(false);
            expect(r.error).toContain('git 레포가 아닙니다');
        } finally { fs.rmSync(plain, { recursive: true, force: true }); }
    });
});
