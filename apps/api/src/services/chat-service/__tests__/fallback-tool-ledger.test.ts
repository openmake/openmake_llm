/**
 * 모델 폴백의 도구 실행 기록(하네스 C2) — 기록 규칙과 도구 배치의 소비. 실제 전송 재현은 fallback-tool-ledger-fixture.test.ts.
 */
const executeTool = jest.fn();
const requestChatApproval = jest.fn(async () => ({ decision: 'approved', waitedMs: 0 }));
const approval = { policy: 'none' as string };
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool, normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }) }),
}));
jest.mock('../../tool-result-truncation-recorder', () => ({ recordToolResultTruncation: jest.fn() }));
jest.mock('../chat-approval', () => ({
    ...jest.requireActual('../chat-approval'),
    resolveChatApprovalPolicy: async () => approval.policy,
    hasChatApprovalChannel: () => true,
    requestChatApproval: (...a: unknown[]) => (requestChatApproval as jest.Mock)(...a),
}));

import { carriedToolMessages, noteToolStart, noteToolTurn, startFallbackAttempt, takePriorResult, toolCallKey, type FallbackToolLedger } from '../fallback-tool-ledger';
import { runToolCallBatch, createToolBatchState } from '../external-tool-batch';
import type { ChatMessage } from '../../../llm';

type Ctx = { toolLedger?: FallbackToolLedger };

beforeEach(() => {
    executeTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    requestChatApproval.mockClear();
    approval.policy = 'none';
});

describe('기록 규칙', () => {
    it('키는 인자 키 순서와 무관하고 도구 이름·값이 다르면 다르다', () => {
        expect(toolCallKey('w', { a: 1, b: 2 })).toBe(toolCallKey('w', { b: 2, a: 1 }));
        expect(toolCallKey('w', { a: 1 })).not.toBe(toolCallKey('w', { a: 2 }));
        expect(toolCallKey('w', { a: 1 })).not.toBe(toolCallKey('v', { a: 1 }));
    });

    it('첫 시도에서는 앞 기록이 없다 — 같은 시도 안의 반복은 꺼내지 않는다', () => {
        const ctx: Ctx = {};
        noteToolStart(ctx, 'w', { p: 1 }).result = 'r1';
        expect(takePriorResult(ctx, 'w', { p: 1 })).toBeNull();
    });

    it('폴백 시도는 앞 시도의 결과를 한 번만 꺼낸다 — 두 번째 같은 호출은 실행한다', () => {
        const ctx: Ctx = {};
        noteToolStart(ctx, 'w', { p: 1 }).result = 'r1';
        startFallbackAttempt(ctx);
        expect(takePriorResult(ctx, 'w', { p: 1 })).toBe('r1');
        expect(takePriorResult(ctx, 'w', { p: 1 })).toBeNull();
    });

    it('결과 없이 시작만 적힌 호출(실행 중 실패)은 결과 불명 문구', () => {
        const ctx: Ctx = {};
        noteToolStart(ctx, 'w', { p: 1 });
        startFallbackAttempt(ctx);
        expect(takePriorResult(ctx, 'w', { p: 1 })).toContain('결과를 알 수 없습니다');
    });

    it('끝난 도구 턴만 남기고 provider 전용 값(추론·thought signature)은 뺀다', () => {
        const ctx: Ctx = {};
        const turn: ChatMessage[] = [
            { role: 'assistant', content: '', thinking: 'hidden', reasoning_details: [{ x: 1 }], tool_calls: [{ type: 'function', id: 'c1', extra_content: { sig: 's' }, function: { name: 'w', arguments: { p: 1 } } } as never] },
            { role: 'tool', content: 'ok', tool_name: 'w', tool_call_id: 'c1' },
        ];
        noteToolTurn(ctx, turn);
        expect(carriedToolMessages(ctx, true)).toEqual([]); // 아직 이번 시도 몫
        startFallbackAttempt(ctx);
        const carried = carriedToolMessages(ctx, true);
        expect(carried).toHaveLength(2);
        expect(carried[0]).toEqual({ role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'c1', function: { name: 'w', arguments: { p: 1 } } }] });
        expect(carried[1]).toMatchObject({ role: 'tool', tool_call_id: 'c1', content: 'ok' });
        expect(carriedToolMessages(ctx, false)).toEqual([]); // 도구를 못 쓰는 모델에는 붙이지 않는다
    });

    it('짝이 맞지 않거나 id 가 없는 턴은 남기지 않는다(로컬 서빙 400 방지)', () => {
        const ctx: Ctx = {};
        noteToolTurn(ctx, [{ role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'c1', function: { name: 'w', arguments: {} } }] }]);
        noteToolTurn(ctx, [{ role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { name: 'w', arguments: {} } }] }, { role: 'tool', content: 'ok' }]);
        startFallbackAttempt(ctx);
        expect(carriedToolMessages(ctx, true)).toEqual([]);
    });
});

describe('도구 배치 — 폴백 시도의 소비', () => {
    const batch = (ctx: Ctx, toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>) => {
        const messages: Array<{ role: string; content: string; tool_call_id?: string }> = [];
        return runToolCallBatch({
            deps: { currentUserContext: { userId: '3', role: 'user' }, allowedTools: [], chatApprovalPendingCallback: () => undefined } as never,
            req: { message: 'q', approvalCards: true } as never,
            ctx: ctx as never, tools: [], messages: messages as never, state: createToolBatchState(), toolCalls: toolCalls as never,
        }).then(() => messages);
    };

    it('앞 시도가 실행하다 끊긴 부작용 호출은 실행하지 않고 결과 불명 문구를 돌려준다', async () => {
        const ctx: Ctx = {};
        noteToolStart(ctx, 'save_note', { p: 'a' });
        startFallbackAttempt(ctx);
        const messages = await batch(ctx, [{ id: 'l1', name: 'save_note', args: { p: 'a' } }]);
        expect(executeTool).not.toHaveBeenCalled();
        expect(messages[0]).toMatchObject({ role: 'tool', tool_call_id: 'l1' });
        expect(messages[0].content).toContain('결과를 알 수 없습니다');
    });

    it('앞 시도가 실행한 호출은 승인 정책이 묻는 것이어도 다시 묻지 않는다(이미 결정·실행됨)', async () => {
        approval.policy = 'all';
        const ctx: Ctx = {};
        noteToolStart(ctx, 'save_note', { p: 'a' }).result = '저장함';
        startFallbackAttempt(ctx);
        const messages = await batch(ctx, [{ id: 'l1', name: 'save_note', args: { p: 'a' } }]);
        expect(requestChatApproval).not.toHaveBeenCalled();
        expect(executeTool).not.toHaveBeenCalled();
        expect(messages[0].content).toContain('저장함');
    });

    it('읽기 등급 호출은 기록하지 않아 폴백 시도에서 다시 실행한다(앞 결과는 낡았을 수 있다)', async () => {
        const ctx: Ctx = {};
        await batch(ctx, [{ id: 'e1', name: 'file_ops', args: { op: 'read', path: 'a' } }]);
        startFallbackAttempt(ctx);
        await batch(ctx, [{ id: 'l1', name: 'file_ops', args: { op: 'read', path: 'a' } }]);
        expect(executeTool).toHaveBeenCalledTimes(2);
    });

    it('첫 시도의 배치는 실행한 부작용 호출을 적는다', async () => {
        const ctx: Ctx = {};
        await batch(ctx, [{ id: 'e1', name: 'save_note', args: { p: 'a' } }]);
        expect(executeTool).toHaveBeenCalledTimes(1);
        startFallbackAttempt(ctx);
        expect(takePriorResult(ctx, 'save_note', { p: 'a' })).toContain('ok');
    });
});
