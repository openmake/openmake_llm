/**
 * task 도구의 거절 표지(2026-12-19) — executeTaskTool 이 실행하지 않은 호출의 까닭을 onDenial 로 알린다(작업 스텝의 denial 칸).
 * 거절한 자리가 아는 것만: 정책 훅(hook)·승인 거절(사유)·작업 폴더 밖 경로(args — 실제 경로 가드가 던진 예외)·브라우저 주소 가드(ssrf).
 * 일반 실패·성공·ask_human 의 거절·중단에는 알리지 않는다. 돌려주는 글(모델에게 가는 글)은 종전과 같다.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { __setChatTurnIntegrationsForTest } from '../../chat-service/turn-integrations';

const blockedUrls: Array<{ url: string }> = [];
jest.mock('../browser-url-guard', () => ({ findBlockedBrowserUrls: async () => blockedUrls }));

import { TaskRuntime } from '../runtime';
import { getApprovalRegistry, type ApprovalRejectReason } from '../approval-gate';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import { registerToolHook, __resetToolHooksForTest } from '../../../tool-contract/tool-hooks';
import { safeRealWorkspacePath } from '../sandbox-workspace-fs';
import { WorkspacePathEscapeError, type TaskExecutor, type ExecResult } from '../executor';
import { getApprovalRejectedNotice } from '../../../prompts/agent-task-approval';
import type { AgentTaskStepDenial } from '../../agent-task/step-denial';

beforeAll(() => __setChatTurnIntegrationsForTest([]));
afterAll(() => __setChatTurnIntegrationsForTest(null));

const ok = (stdout: string): ExecResult => ({ stdout, stderr: '', exitCode: 0, truncated: false, timedOut: false, durationMs: 1 });
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'omk-step-denial-')); blockedUrls.length = 0; });
afterEach(() => { rmSync(root, { recursive: true, force: true }); __resetToolHooksForTest(); jest.restoreAllMocks(); });

/** 파일 I/O 는 실제 작업 폴더 경로 가드(safeRealWorkspacePath)를 거친다 — 거절의 구조가 던지는 자리에서 오는지 본다. */
function executor(over: Partial<Record<'exec', (cmd: string) => Promise<ExecResult>>> = {}): TaskExecutor {
    return {
        taskId: 't', label: 'sandbox', localWorkdir: root, isBrowserEnabled: true,
        exec: jest.fn(over.exec ?? (async () => ok('hi'))),
        runBrowserActions: jest.fn(async () => ok('{"ok":true,"results":[]}')),
        readFile: async (p: string) => (await import('node:fs/promises')).readFile(await safeRealWorkspacePath(root, p), 'utf8'),
        writeFile: async (p: string, c: string) => { await (await import('node:fs/promises')).writeFile(await safeRealWorkspacePath(root, p), c); },
        listDir: async () => [], deleteFile: async () => undefined,
    } as unknown as TaskExecutor;
}
const cfg = (approvalPolicy: 'none' | 'all') => ({ ...getTaskSandboxConfig(), approvalPolicy });
const runtime = (approvalPolicy: 'none' | 'all' = 'none', ex: TaskExecutor = executor()) =>
    new TaskRuntime(`t-${Math.random().toString(36).slice(2)}`, 'u1', cfg(approvalPolicy), undefined, undefined, ex, '작업');

/** 한 호출을 실행하고 결과 글과 받은 표지들을 돌려준다 */
async function run(rt: TaskRuntime, name: string, args: Record<string, unknown>): Promise<{ out: string; denials: AgentTaskStepDenial[] }> {
    const denials: AgentTaskStepDenial[] = [];
    const out = await rt.executeTaskTool(name, args, { onDenial: (d) => denials.push(d) });
    return { out, denials };
}
const rejectWith = (reason: ApprovalRejectReason) => jest.spyOn(getApprovalRegistry(), 'request').mockResolvedValue(
    { decision: 'rejected', reason, waitedMs: 0 } as Awaited<ReturnType<ReturnType<typeof getApprovalRegistry>['request']>>,
);

describe('task 도구 거절 표지 — 거절한 자리가 알린다', () => {
    it('정책 훅 거절 → deniedPolicy hook, 결과 글은 종전 그대로', async () => {
        registerToolHook({ id: 'no-shell', pre: (_a, c) => (c.name === 'bash' ? { deny: '셸 금지' } : undefined) });
        const { out, denials } = await run(runtime('all'), 'bash', { command: 'ls' });
        expect(out).toBe('Error: 도구 "bash" 호출이 정책 훅에 의해 거절되었습니다: 셸 금지');
        expect(denials).toEqual([{ deniedPolicy: 'hook' }]);
    });

    it('fail-closed 훅 예외도 정책 훅 거절이다(hook)', async () => {
        registerToolHook({ id: 'scan', failClosed: true, pre: () => { throw new Error('down'); } });
        const { denials } = await run(runtime(), 'bash', { command: 'ls' });
        expect(denials).toEqual([{ deniedPolicy: 'hook' }]);
    });

    it.each(['user', 'timeout', 'unattended', 'policy_floor'] as const)('승인 거절(%s) → deniedReason, 결과 글은 승인 거절 안내 그대로', async (reason) => {
        rejectWith(reason);
        const { out, denials } = await run(runtime('all'), 'bash', { command: 'rm -rf build' });
        expect(out).toBe(getApprovalRejectedNotice('bash', reason, undefined));
        expect(denials).toEqual([{ deniedReason: reason }]);
    });

    it('승인 대기 중 중단(abort)은 거절로 알리지 않는다', async () => {
        rejectWith('abort');
        const { denials } = await run(runtime('all'), 'bash', { command: 'ls' });
        expect(denials).toEqual([]);
    });

    it('ask_human 의 거절·무응답은 알리지 않는다(질문은 나갔다)', async () => {
        rejectWith('user');
        const { out, denials } = await run(runtime(), 'ask_human', { question: '진행할까요?' });
        expect(out).toContain('거절');
        expect(denials).toEqual([]);
    });

    it('작업 폴더 밖 경로(실제 경로 가드) → deniedPolicy args — file_ops·str_replace_editor', async () => {
        const a = await run(runtime(), 'file_ops', { op: 'read', path: '../../outside.txt' });
        expect(a.out).toContain('workspace 경로 탈출 차단: ../../outside.txt');
        expect(a.denials).toEqual([{ deniedPolicy: 'args' }]);
        const b = await run(runtime(), 'str_replace_editor', { command: 'view', path: '/etc/hosts' });
        expect(b.out).toContain('workspace 경로 탈출 차단');
        expect(b.denials).toEqual([{ deniedPolicy: 'args' }]);
    });

    it('핸들러가 삼키지 않은 작업 폴더 밖 경로 예외도 args(실행부 catch)', async () => {
        const ex = executor({ exec: async () => { throw new WorkspacePathEscapeError('workspace 경로 탈출 차단: ../x'); } });
        const { out, denials } = await run(runtime('none', ex), 'bash', { command: 'cat ../x' });
        expect(out).toBe('Error: workspace 경로 탈출 차단: ../x');
        expect(denials).toEqual([{ deniedPolicy: 'args' }]);
    });

    it('브라우저 주소 가드(사설망·메타데이터) → deniedPolicy ssrf, 실행하지 않는다', async () => {
        blockedUrls.push({ url: 'http://127.0.0.1:52416/health' });
        const ex = executor();
        const { out, denials } = await run(runtime('none', ex), 'browser', { actions: [{ type: 'goto', url: 'http://127.0.0.1:52416/health' }] });
        expect(out).toContain('127.0.0.1');
        expect(denials).toEqual([{ deniedPolicy: 'ssrf' }]);
        expect((ex as unknown as { runBrowserActions: jest.Mock }).runBrowserActions).not.toHaveBeenCalled();
    });
});

describe('task 도구 거절 표지 — 오탐 없음', () => {
    it('일반 실패(없는 파일·명령 실패·예외)에는 알리지 않는다', async () => {
        const missing = await run(runtime(), 'file_ops', { op: 'read', path: 'nope.txt' });
        expect(missing.out).toContain('파일 작업 실패');
        expect(missing.denials).toEqual([]);
        const failing = await run(runtime('none', executor({ exec: async () => ({ ...ok(''), stderr: 'HTTP 403 Forbidden', exitCode: 1 }) })), 'bash', { command: 'curl -f https://api.example.com' });
        expect(failing.out).toContain('403');
        expect(failing.denials).toEqual([]);
        const thrown = await run(runtime('none', executor({ exec: async () => { throw new Error('permission denied'); } })), 'bash', { command: 'ls' });
        expect(thrown.out).toBe('Error: permission denied');
        expect(thrown.denials).toEqual([]);
    });

    it('성공한 호출에는 알리지 않는다', async () => {
        const { out, denials } = await run(runtime(), 'file_ops', { op: 'write', path: 'a.txt', content: 'x' });
        expect(out).toContain('기록됨');
        expect(denials).toEqual([]);
    });

    it('브라우저 흐름 형태 오류(검사 자체)는 정책 거절이 아니다', async () => {
        const { denials } = await run(runtime(), 'browser', { actions: [{ type: 'if' }] });
        expect(denials).toEqual([]);
    });
});
