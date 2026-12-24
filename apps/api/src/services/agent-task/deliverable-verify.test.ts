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
import { workspaceResultFiles } from './workspace-result-files';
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

describe('workspaceResultFiles', () => {
    const list = (files: string[]): TaskRuntime => ({ listWorkspace: async () => files }) as unknown as TaskRuntime;

    it('문서·이미지만 고르고 코드·중간 자료·올린 파일은 뺀다', async () => {
        expect(await workspaceResultFiles(list(['deck.PPTX', 'build.py', 'data.json', 'uploads/score.pdf', 'out/preview.png', 'README'])))
            .toEqual(['deck.PPTX', 'out/preview.png']);
    });

    it('목록을 못 읽으면 빈 목록', async () => {
        const broken = { listWorkspace: async () => { throw new Error('gone'); } } as unknown as TaskRuntime;
        expect(await workspaceResultFiles(broken)).toEqual([]);
    });
});
