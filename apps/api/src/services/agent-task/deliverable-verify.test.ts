// VERIFY_MODE 는 .env 의 AGENT_TASK_VERIFY_MODE 에 좌우된다(운영 'run').
// 이 스위트는 기본 모드(syntax: python compile · node --check)를 검증하므로 고정해 결정적으로 만든다.
jest.mock('../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../config/runtime-limits');
    return {
        ...actual,
        AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, VERIFY_MODE: 'syntax' },
    };
});

import { failureReport, verifyCodeArtifacts } from './deliverable-verify';
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { markRunStart, workspaceResultFiles } from './workspace-result-files';
import type { TaskRuntime } from '../task-sandbox/runtime';
import type { ExtractedArtifact } from '../../llm/artifact-parser';
import type { ExecResult } from '../task-sandbox/sandbox';

function artifact(partial: Partial<ExtractedArtifact>): ExtractedArtifact {
    return { id: 'a', kind: 'code', title: 't', lang: 'python', content: 'print(1)', ...partial };
}

/** exec 결과를 스텁하고 실행된 명령을 기록하는 가짜 runtime. */
function fakeRuntime(execImpl: (cmd: string) => ExecResult): {
    runtime: TaskRuntime;
    writes: Array<{ path: string; content: string }>;
    cmds: string[];
    deletes: string[];
} {
    const writes: Array<{ path: string; content: string }> = [];
    const cmds: string[] = [];
    const deletes: string[] = [];
    const runtime = {
        writeWorkspaceFile: async (path: string, content: string | Buffer) => {
            writes.push({ path, content: String(content) });
        },
        execRaw: async (cmd: string): Promise<ExecResult> => {
            cmds.push(cmd);
            return execImpl(cmd);
        },
        deleteWorkspaceFile: async (path: string) => {
            deletes.push(path);
        },
    } as unknown as TaskRuntime;
    return { runtime, writes, cmds, deletes };
}

const OK: ExecResult = { stdout: '', stderr: '', exitCode: 0, truncated: false, timedOut: false, durationMs: 5 };
const FAIL: ExecResult = { stdout: '', stderr: 'SyntaxError: invalid syntax', exitCode: 1, truncated: false, timedOut: false, durationMs: 5 };

describe('verifyCodeArtifacts', () => {
    it('검사 대상 없음(마크다운) → ok', async () => {
        const { runtime, cmds } = fakeRuntime(() => OK);
        const r = await verifyCodeArtifacts(runtime, [artifact({ kind: 'markdown', lang: null })]);
        expect(r.ok).toBe(true);
        expect(r.status).toBe('not_run');
        expect(cmds).toHaveLength(0);
    });

    it('파이썬 통과 → ok, 컴파일만 실행', async () => {
        const { runtime, cmds } = fakeRuntime(() => OK);
        const r = await verifyCodeArtifacts(runtime, [artifact({ lang: 'python' })]);
        expect(r.ok).toBe(true);
        expect(r.status).toBe('passed');
        expect(cmds[0]).toMatch(/^python3 -c "import sys; compile\(/);
    });

    it('문법 오류 → ok=false + stderr 리포트', async () => {
        const { runtime } = fakeRuntime(() => FAIL);
        const r = await verifyCodeArtifacts(runtime, [artifact({ lang: 'python', title: '분석 스크립트' })]);
        expect(r.ok).toBe(false);
        expect(r.status).toBe('failed');
        expect(r.report).toContain('SyntaxError');
        expect(r.report).toContain('분석 스크립트');
    });

    it('쓴 파일만 지운다 — 실행마다 다른 이름이라 사용자 폴더의 파일과 겹치지 않는다', async () => {
        const names = new Set<string>();
        for (const exec of [() => OK, () => FAIL, () => { throw new Error('docker down'); }]) {
            const { runtime, writes, deletes, cmds } = fakeRuntime(exec);
            await verifyCodeArtifacts(runtime, [artifact({}), artifact({ lang: 'js' })]);
            expect(deletes).toEqual(writes.map((w) => w.path));
            expect(cmds.every((c, n) => c.endsWith(` ${writes[n].path}`))).toBe(true);
            for (const { path } of writes) { expect(path).toMatch(/^\.verify_[0-9a-f-]{36}_\d\.(py|js)$/); names.add(path); }
        }
        expect(names.size).toBe(6);
    });

    it('사용자 폴더에 있던 .verify_0.py 는 그대로다', async () => {
        const files = new Map([['.verify_0.py', 'mine']]);
        const runtime = {
            writeWorkspaceFile: async (path: string, content: string) => { files.set(path, content); },
            execRaw: async () => OK,
            deleteWorkspaceFile: async (path: string) => { files.delete(path); },
        } as unknown as TaskRuntime;
        await verifyCodeArtifacts(runtime, [artifact({})]);
        expect([...files]).toEqual([['.verify_0.py', 'mine']]);
    });

    it('js 는 node --check 로 검사', async () => {
        const { runtime, cmds } = fakeRuntime(() => OK);
        await verifyCodeArtifacts(runtime, [artifact({ lang: 'js', content: 'const x=1' })]);
        expect(cmds[0]).toContain('node --check');
    });

    it('검사 불가 언어(ts) → 통과(스킵)', async () => {
        const { runtime, cmds } = fakeRuntime(() => FAIL);
        const r = await verifyCodeArtifacts(runtime, [artifact({ lang: 'typescript' })]);
        expect(r.ok).toBe(true);
        expect(cmds).toHaveLength(0);
    });

    it('execRaw throw → 막지 않되(ok) 판정불가(inconclusive)', async () => {
        const { runtime } = fakeRuntime(() => { throw new Error('docker down'); });
        const r = await verifyCodeArtifacts(runtime, [artifact({ lang: 'python' })]);
        expect(r.ok).toBe(true);
        expect(r.status).toBe('inconclusive');
    });

    it('일부만 검사하고 나머지는 예외 → 판정불가', async () => {
        let n = 0;
        const { runtime } = fakeRuntime(() => { if (n++ > 0) throw new Error('docker down'); return OK; });
        expect(await verifyCodeArtifacts(runtime, [artifact({}), artifact({})])).toEqual({ ok: true, status: 'inconclusive', report: '' });
    });

    it('검사 도중 중단 → 판정불가', async () => {
        const ac = new AbortController();
        const { runtime, cmds } = fakeRuntime(() => { ac.abort(); return OK; });
        expect((await verifyCodeArtifacts(runtime, [artifact({}), artifact({})], ac.signal)).status).toBe('inconclusive');
        expect(cmds).toHaveLength(1);
    });

    it('일부가 예외여도 실패가 하나라도 있으면 failed', async () => {
        let n = 0;
        const { runtime } = fakeRuntime(() => { if (n++ > 0) throw new Error('docker down'); return FAIL; });
        expect((await verifyCodeArtifacts(runtime, [artifact({}), artifact({})])).status).toBe('failed');
    });

    it('aborted signal → 즉시 ok', async () => {
        const { runtime, cmds } = fakeRuntime(() => OK);
        const ac = new AbortController();
        ac.abort();
        const r = await verifyCodeArtifacts(runtime, [artifact({ lang: 'python' })], ac.signal);
        expect(r.ok).toBe(true);
        expect(cmds).toHaveLength(0);
    });
});

describe('failureReport — 진짜 오류가 환경 경고에 가리지 않는다', () => {
    const NOISE = Array.from({ length: 60 }, () => 'Fontconfig error: No writable cache directories').join('\n');

    it('읽기 전용 홈의 경고를 빼고, 끝에 있는 오류와 종료 코드를 남긴다', async () => {
        const { runtime } = fakeRuntime(() => ({ ...FAIL, exitCode: 77, stderr: `${NOISE}\n(process:9): dconf-CRITICAL **: unable to create file\nUser installation could not be completed` }));
        const r = await verifyCodeArtifacts(runtime, [artifact({ lang: 'python' })]);
        expect(r.report).toContain('종료 코드 77');
        expect(r.report).toContain('User installation could not be completed');
        expect(r.report).not.toMatch(/Fontconfig|dconf/);
    });

    it('긴 출력은 앞이 아니라 끝을 남긴다 — 오류의 까닭은 맨 뒤에 있다', () => {
        const text = failureReport({ stdout: '', stderr: `${'x'.repeat(5000)}\nValueError: 마디 7`, exitCode: 1 });
        expect(text).toContain('ValueError: 마디 7');
        expect(text.length).toBeLessThan(2100);
    });

    it('stderr 가 경고뿐이면 표준 출력을, 둘 다 없으면 없다고 적는다', () => {
        expect(failureReport({ stdout: '검사 실패: 3장', stderr: NOISE, exitCode: 1 })).toContain('검사 실패: 3장');
        expect(failureReport({ stdout: '', stderr: NOISE, exitCode: 1 })).toContain('(출력 없음)');
        expect(failureReport({ stdout: '', stderr: '', exitCode: null, timedOut: true })).toContain('시간 초과');
    });

    it('경고만 있고 종료 코드가 0 이면 통과다', async () => {
        const { runtime } = fakeRuntime(() => ({ ...OK, stderr: NOISE }));
        expect((await verifyCodeArtifacts(runtime, [artifact({ lang: 'python' })])).status).toBe('passed');
    });
});

describe('실패 보고의 상한', () => {
    it('여럿이 실패해도 전체가 상한 안이고, 저마다 까닭(끝부분)이 남는다', async () => {
        let n = 0;
        const { runtime } = fakeRuntime(() => ({ stdout: '', stderr: `${'x'.repeat(5000)}\nError: 까닭${++n}`, exitCode: 1, timedOut: false }) as ExecResult);
        const { report } = await verifyCodeArtifacts(runtime, [1, 2, 3].map((i) => artifact({ id: `a${i}`, title: `t${i}`.repeat(200) })));
        expect(report.length).toBeLessThanOrEqual(2000);
        for (const i of [1, 2, 3]) expect(report).toContain(`Error: 까닭${i}`);
    });

    it.each([8, 9, 19, 200])('실패가 %i건이어도 전체가 상한 안이고, 다 적지 못한 것은 건수로 알린다', async (count) => {
        let n = 0;
        const { runtime } = fakeRuntime(() => ({ stdout: '', stderr: `${'x'.repeat(50_000)}\nError: 까닭${++n}.`, exitCode: 1, timedOut: false }) as ExecResult);
        const { report } = await verifyCodeArtifacts(runtime, Array.from({ length: count }, (_, i) => artifact({ id: `a${i}`, title: '가'.repeat(200), lang: 'javascript' })));
        expect(report.length).toBeLessThanOrEqual(2000);
        const told = (report.match(/Error: 까닭\d+\./g) ?? []).length;
        expect(told).toBeGreaterThan(0);
        expect(told + Number(/외 (\d+)건도 실패했습니다/.exec(report)?.[1] ?? 0)).toBe(count);
    });

    it('남는 자리가 없을 만큼 짧은 상한에도 전문을 돌려주지 않는다', () => {
        for (const max of [-50, 0, 1, 12]) expect(failureReport({ stdout: '', stderr: 'x'.repeat(50_000), exitCode: 1 }, max).length).toBeLessThan(20);
    });
});

describe('workspaceResultFiles', () => {
    let dir: string;
    beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'result-files-')); });
    afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

    /** 명령을 실제 셸에서 돌리는 작업 공간 — 표시 파일만 이 시험의 폴더로 옮긴다 */
    const sandbox = (over: Record<string, unknown> = {}): TaskRuntime => ({
        localWorkdir: dir,
        execRaw: async (cmd: string) => {
            // macOS 의 find 에는 -printf 가 없다 — 같은 뜻으로 바꿔 돌린다
            const portable = cmd.replaceAll('/tmp/.omk-run-started', join(dir, '.mark')).replace("-printf '%P\\n'", "-print | sed 's#^\\./##'");
            const r = spawnSync('sh', ['-c', portable], { cwd: dir, encoding: 'utf8' });
            return { stdout: r.stdout, stderr: r.stderr, exitCode: r.status, timedOut: false };
        },
        listWorkspace: async () => (readdirSync(dir, { recursive: true }) as string[]).filter((f) => !f.startsWith('.')),
        ...over,
    }) as unknown as TaskRuntime;
    const put = (name: string, at: number): void => {
        mkdirSync(dirname(join(dir, name)), { recursive: true });
        writeFileSync(join(dir, name), 'x');
        utimesSync(join(dir, name), at, at);
    };
    const now = Date.now() / 1000;

    it('이번 실행에서 만든 문서·이미지만 고르고, 전부터 있던 것·코드·올린 파일은 뺀다', async () => {
        put('old.pptx', now - 3600);
        await markRunStart(sandbox());
        for (const f of ['deck.PPTX', 'build.py', 'data.json', 'uploads/score.pdf', 'out/preview.png']) put(f, now + 60);
        expect((await workspaceResultFiles(sandbox())).sort()).toEqual(['deck.PPTX', 'out/preview.png']);
        // 재개해 다시 표시해도 처음 시각을 지킨다
        utimesSync(join(dir, '.mark'), now - 10, now - 10);
        await markRunStart(sandbox());
        expect(statSync(join(dir, '.mark')).mtimeMs / 1000).toBeCloseTo(now - 10, 0);
        // 전부터 있던 파일도 이번에 고치면 결과다
        put('old.pptx', now + 60);
        expect(await workspaceResultFiles(sandbox())).toContain('old.pptx');
    });

    it('시작 표시가 없거나, 로컬 실행기이거나, 조회가 실패하면 빈 목록', async () => {
        put('deck.pptx', now + 60);
        expect(await workspaceResultFiles(sandbox())).toEqual([]);
        const execRaw = jest.fn();
        const local = sandbox({ localWorkdir: null, execRaw });
        await markRunStart(local);
        expect(await workspaceResultFiles(local)).toEqual([]);
        expect(execRaw).not.toHaveBeenCalled(); // 사용자의 컴퓨터에 표시 파일을 남기지 않는다
        const broken = sandbox({ execRaw: async () => { throw new Error('gone'); } });
        await expect(markRunStart(broken)).resolves.toBeUndefined();
        expect(await workspaceResultFiles(broken)).toEqual([]);
    });
});
