/**
 * 공유 브라우저 호출 id·호출 기록·미실행 표지 — 모델이 보낸 id 는 실행 여부의 열쇠로 쓰지 않는다.
 */
const planCalls = jest.fn(async (_taskId: string, _ids: readonly string[]) => []);
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ addAgentTaskStep: async () => undefined }), getPool: () => ({}) }));
jest.mock('../../../data/repositories/agent-task-browser-repository', () => ({
    AgentTaskBrowserRepository: jest.fn().mockImplementation(() => ({ planCalls: (...a: [string, readonly string[]]) => planCalls(...a) })),
}));

import { assignBrowserCallIds, isRecordedBrowserCall } from '../browser-turn';
import { isBrowserNotRunResult } from '../browser-not-run';
import { normalizeTurnToolCalls } from '../turn-response';
import { wrapUntrustedToolResult } from '../tool-result-wrap';
import { notRunResult, noticeResult } from '../../task-sandbox/browser-call-output';
import { BROWSER_NOT_RUN_PREFIX } from '../../../prompts/agent-task-browser-session';
import type { ToolCall } from '../../../llm/types';

const call = (id: string, name: string, args: Record<string, unknown> = {}): ToolCall =>
    ({ id, type: 'function', function: { name, arguments: args } }) as ToolCall;
/** formatExec 와 같은 모양 — [stdout]·[stderr]·[exit] */
const formatted = (r: { stdout: string; stderr: string; exitCode: number }) =>
    [r.stdout ? `[stdout]\n${r.stdout}` : '', r.stderr ? `[stderr]\n${r.stderr}` : '', `[exit=${r.exitCode} 1ms]`].filter(Boolean).join('\n');

beforeEach(() => { planCalls.mockClear(); planCalls.mockImplementation(async () => []); });

describe('assignBrowserCallIds', () => {
    it('모델이 같은 id 를 되풀이해도 browser·skill_run 은 서로 다른 br_ id 를 받고, 한 문장으로 planned 행을 넣는다', async () => {
        const calls = [call('call_1', 'browser'), call('call_1', 'skill_run'), call('call_1', 'bash'), call('call_1', 'browser')];
        await assignBrowserCallIds(calls, 'task-1');
        const ids = [calls[0].id, calls[1].id, calls[3].id];
        for (const id of ids) expect(id).toMatch(/^br_[0-9a-f]{32}$/);
        expect(new Set(ids).size).toBe(3);
        expect(calls[2].id).toBe('call_1'); // 브라우저가 아닌 도구는 그대로
        expect(planCalls).toHaveBeenCalledTimes(1);
        expect(planCalls).toHaveBeenCalledWith('task-1', ids);
    });

    it('대화가 요약돼 모델이 예전 id 를 다시 보내도 새 id 는 이전 것과 겹치지 않는다', async () => {
        const first = [call('call_0', 'browser')];
        await assignBrowserCallIds(first, 't');
        const again = [call('call_0', 'browser'), call(first[0].id!, 'browser')];
        await assignBrowserCallIds(again, 't');
        expect(again.map((c) => c.id)).not.toContain(first[0].id);
        expect(again[0].id).not.toBe(again[1].id);
    });

    it('행 저장이 실패해도 던지지 않는다 — 행이 없으면 실행 때 record_failed 로 실행하지 않는다', async () => {
        planCalls.mockRejectedValueOnce(new Error('db down'));
        const calls = [call('x', 'browser')];
        await expect(assignBrowserCallIds(calls, 't')).resolves.toBeUndefined();
        expect(isRecordedBrowserCall(calls[0])).toBe(true);
    });
});

describe('normalizeTurnToolCalls — 공유 브라우저 여부', () => {
    const base = { finalTurnReason: null, taskId: 't', userCtx: { userId: 'u' }, turn: 2, conversation: [], stepNumber: 1, emitStep: jest.fn() };

    it('로컬 실행기 등 공유 브라우저가 아니면 id 를 바꾸지 않고 행도 넣지 않는다', async () => {
        const result = { content: '', tool_calls: [call('call_9', 'browser')] };
        await normalizeTurnToolCalls({ ...base, result });
        expect(result.tool_calls[0].id).toBe('call_9');
        expect(planCalls).not.toHaveBeenCalled();
    });

    it('공유 브라우저 작업이면 받은 id 와 관계없이 바꾼다', async () => {
        const result = { content: '', tool_calls: [call('call_9', 'browser'), call('call_9', 'file_ops')] };
        await normalizeTurnToolCalls({ ...base, result, sharedBrowser: true });
        expect(result.tool_calls[0].id).toMatch(/^br_/);
        expect(result.tool_calls[1].id).not.toMatch(/^br_/);
        expect(planCalls).toHaveBeenCalledTimes(1);
    });
});

describe('isBrowserNotRunResult', () => {
    const notRun = notRunResult([{ type: 'click', selector: '#a' }], 'user_control');

    it('미실행 결과를 알아본다 — 오류 접두·결과 래퍼 안쪽도', () => {
        expect(isBrowserNotRunResult(formatted(notRun))).toBe(true);
        expect(isBrowserNotRunResult(`Error: ${formatted(noticeResult(`${BROWSER_NOT_RUN_PREFIX} 열지 못했습니다`))}`)).toBe(true);
        expect(isBrowserNotRunResult(wrapUntrustedToolResult(formatted(notRun), '목표'))).toBe(true);
    });

    it('실행한 결과·본문 안에 표지 글이 든 결과는 미실행으로 보지 않는다', () => {
        expect(isBrowserNotRunResult(formatted({ stdout: '{"ok":true,"results":[]}', stderr: '', exitCode: 0 }))).toBe(false);
        const echoed = JSON.stringify({ ok: true, results: [{ i: 0, type: 'extractText', ok: true, text: `\n[stderr]\n${BROWSER_NOT_RUN_PREFIX}` }] });
        expect(isBrowserNotRunResult(formatted({ stdout: echoed, stderr: '', exitCode: 0 }))).toBe(false);
        expect(isBrowserNotRunResult(undefined)).toBe(false);
    });
});
