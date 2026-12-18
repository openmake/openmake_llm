/**
 * 작업 런타임의 공유 브라우저 연결 — 실행 중 표식 선택(브라우저 절차만), ask_human 브라우저 인계(handoff), 주차 전달.
 */
import { __setChatTurnIntegrationsForTest } from '../../chat-service/turn-integrations';

jest.mock('../browser-url-guard', () => ({ findBlockedBrowserUrls: async () => [] }));
jest.mock('../../../data/models/unified-database', () => ({
    ...jest.requireActual('../../../data/models/unified-database'),
    getPool: jest.fn(() => ({ query: async () => ({ rows: [], rowCount: 0 }) })),
}));
const procedures: Record<string, { id: string; kind: 'browser' | 'script'; actions?: unknown[]; lang?: 'bash'; code?: string }> = {
    web: { id: 'web', kind: 'browser', actions: [{ type: 'goto', url: 'https://example.com' }] },
    sh: { id: 'sh', kind: 'script', lang: 'bash', code: 'echo hi' },
};
jest.mock('../../../runtime-ports/skill-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/skill-runtime'),
    getSkillRuntime: () => ({
        ...jest.requireActual('../../../runtime-ports/skill-runtime').getSkillRuntime(),
        proceduralHooks: () => ({ save: async () => ({ id: 'x', version: 1, updated: false }), load: async (id: string) => procedures[id] ?? null }),
    }),
}));

import { TaskRuntime } from '../runtime';
import { getApprovalRegistry, type PendingApproval } from '../approval-gate';
import { waitFor } from './helpers/wait-for';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import { BROWSER_HANDOFF_LINE } from '../../../prompts/agent-task-browser-session';
import { ASK_HUMAN_EMPTY_QUESTION_ERROR } from '../../../prompts/agent-task-tools';
import { AgentTaskParked } from '../../agent-task/types';
import type { TaskExecutor, ExecResult } from '../executor';

beforeAll(() => __setChatTurnIntegrationsForTest([]));
afterAll(() => __setChatTurnIntegrationsForTest(null));

const ok = (stdout: string): ExecResult => ({ stdout, stderr: '', exitCode: 0, truncated: false, timedOut: false, durationMs: 1 });

function sandboxExecutor(runBrowserActions: (spec: unknown) => Promise<ExecResult> = async () => ok('{"ok":true,"results":[]}')) {
    return {
        taskId: 't', label: 'sandbox', localWorkdir: '/tmp/x', isBrowserEnabled: true,
        exec: jest.fn(async () => ok('hi')), runBrowserActions: jest.fn(runBrowserActions),
        writeFile: async () => undefined, readFile: async () => '', listDir: async () => [], deleteFile: async () => undefined,
    } as unknown as TaskExecutor;
}
const runtime = (taskId: string, executor: TaskExecutor) =>
    new TaskRuntime(taskId, 'u1', { ...getTaskSandboxConfig(), approvalPolicy: 'none' }, undefined, undefined, executor, '작업');

describe('TaskRuntime — 공유 브라우저', () => {
    it('공유 브라우저를 쓰는 실행기만 usesSharedBrowser 다(로컬 runBrowserSpec·브라우저 꺼짐은 아님)', () => {
        expect(runtime('t-s1', sandboxExecutor()).usesSharedBrowser).toBe(true);
        const local = { ...sandboxExecutor(), runBrowserSpec: async () => ok('') } as unknown as TaskExecutor;
        expect(runtime('t-s2', local).usesSharedBrowser).toBe(false);
        const off = { ...sandboxExecutor(), isBrowserEnabled: false } as unknown as TaskExecutor;
        expect(runtime('t-s3', off).usesSharedBrowser).toBe(false);
    });

    it.each([
        ['browser', {}, true],
        ['skill_run', { skill_id: 'web' }, true],
        ['skill_run', { skill_id: 'sh' }, false],
        ['bash', { command: 'ls' }, false],
    ] as const)('%s %j 실행 직전 sharedBrowser=%s 를 알린다(브라우저 절차만 호출 기록이 실행 여부를 정한다)', async (name, extra, shared) => {
        const info: Array<{ sharedBrowser: boolean }> = [];
        const args = name === 'browser' ? { actions: [{ type: 'goto', url: 'https://example.com' }] } : { ...extra };
        await runtime(`t-b-${name}-${shared}`, sandboxExecutor()).executeTaskTool(name, args as Record<string, unknown>, {
            onBeforeExecute: async (i) => { info.push(i); },
        });
        expect(info).toEqual([{ sharedBrowser: shared }]);
    });

    it('브라우저 확인 대기의 주차(AgentTaskParked)를 결과로 삼키지 않고 다시 던진다', async () => {
        const parked = sandboxExecutor(async () => { throw new AgentTaskParked(); });
        await expect(runtime('t-park', parked).executeTaskTool('browser', { actions: [{ type: 'click', selector: '#a' }] })).rejects.toBeInstanceOf(AgentTaskParked);
        await expect(runtime('t-park2', parked).executeTaskTool('skill_run', { skill_id: 'web' })).rejects.toBeInstanceOf(AgentTaskParked);
    });

    it('ask_human 의 handoff:browser 는 공유 브라우저 작업에서만 인자에 남고, 질문 끝에 안내 한 줄이 붙는다', async () => {
        let pending: PendingApproval | undefined;
        const asked = runtime('t-handoff', sandboxExecutor()).executeTaskTool('ask_human', { question: '로그인해 주세요', handoff: 'browser' }, { onApprovalPending: (p) => { pending = p; } });
        await waitFor(() => pending, '질문 대기');
        expect(pending!.args).toMatchObject({ handoff: 'browser', question: `로그인해 주세요\n${BROWSER_HANDOFF_LINE}` });
        await getApprovalRegistry().approve(pending!.approvalId);
        await asked;

        let localPending: PendingApproval | undefined;
        const local = { ...sandboxExecutor(), runBrowserSpec: async () => ok('') } as unknown as TaskExecutor;
        const plain = runtime('t-handoff-local', local).executeTaskTool('ask_human', { question: '로그인해 주세요', handoff: 'browser' }, { onApprovalPending: (p) => { localPending = p; } });
        await waitFor(() => localPending, '질문 대기(로컬)');
        expect(localPending!.args).not.toHaveProperty('handoff');
        expect((localPending!.args as { question: string }).question).toBe('로그인해 주세요');
        await getApprovalRegistry().approve(localPending!.approvalId);
        await plain;
    });

    it('handoff 만 있고 물을 내용이 없는 ask_human 은 사용자에게 묻지 않고 모델에게 오류로 되돌린다', async () => {
        const request = jest.spyOn(getApprovalRegistry(), 'request');
        try {
            for (const args of [{ handoff: 'browser' }, { question: ' ', handoff: 'browser' }]) {
                const out = await runtime('t-handoff-empty', sandboxExecutor()).executeTaskTool('ask_human', args);
                expect(out).toBe(`Error: ${ASK_HUMAN_EMPTY_QUESTION_ERROR}`);
            }
            expect(request).not.toHaveBeenCalled();
        } finally {
            request.mockRestore();
        }
    });

    it('도구 스키마는 공유 브라우저 작업에서만 handoff 를 보인다', () => {
        const schemaOf = (rt: TaskRuntime) => JSON.stringify((rt as unknown as { defs: Array<{ tool: { name: string; inputSchema: unknown } }> }).defs.find((d) => d.tool.name === 'ask_human')!.tool.inputSchema);
        expect(schemaOf(runtime('t-sc1', sandboxExecutor()))).toContain('"handoff"');
        const local = { ...sandboxExecutor(), runBrowserSpec: async () => ok('') } as unknown as TaskExecutor;
        expect(schemaOf(runtime('t-sc2', local))).not.toContain('"handoff"');
    });
});
