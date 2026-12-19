/**
 * 승인을 받지 못한 도구 호출의 도구 카드 — 시작 알림 없이 거절 요약을 담은 결과 알림을 한 번 보낸다(2026-12-19).
 *
 * 배경: #2670 으로 "시작을 알린 호출은 결과도 알린다"가 tool-call-notice 한 자리에 모였지만, 거절된 호출은 시작도 결과도
 * 알리지 않아 도구 카드가 아예 없었다(승인 대기 카드는 결정과 함께 사라진다). 이제 배치의 거절 갈래가 notifyToolCallDenied 를 부른다.
 * 모델에게 가는 거절 글은 그대로다(getChatApprovalDeniedResult). 실행부는 실제 executeExternalTool(→ runToolCallWithNotice)을 탄다 —
 * 승인된 호출은 종전대로 시작 1·결과 1.
 */
const executeTool = jest.fn();

jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool, normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }) }),
}));
jest.mock('../../tool-result-truncation-recorder', () => ({ recordToolResultTruncation: jest.fn() }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../org/effective-policy', () => ({
    ...jest.requireActual('../../org/effective-policy'),
    resolveEffectivePolicy: jest.fn(),
}));

import { runToolCallBatch, createToolBatchState, EVAL_DRY_RUN_TOOL_RESULT } from '../external-tool-batch';
import { summarizeToolCall } from '../tool-call-notice';
import { getChatApprovalRegistry } from '../chat-approval';
import { getChatApprovalDeniedResult } from '../../../prompts/chat-approval';
import { ASK_USER_NOT_A_QUESTION, ASK_USER_TOOL_NAME } from '../ask-user';
import { CHAT_TOOL_APPROVAL } from '../../../config/chat-approval';
import { resolveEffectivePolicy } from '../../org/effective-policy';
import type { ExternalProviderDeps } from '../external-provider-types';
import type { ToolCallSummary } from '../tool-call-notice';

const effective = resolveEffectivePolicy as jest.Mock;

type Pending = Parameters<NonNullable<ExternalProviderDeps['chatApprovalPendingCallback']>>[0];
type Event =
    | { kind: 'pending'; toolName: string }
    | { kind: 'decided'; decision: string }
    | { kind: 'start'; toolName: string }
    | { kind: 'result'; toolName: string; summary?: ToolCallSummary };

/** 조직 하한으로 정책을 고정한다 — 테스트 환경의 채팅 기본은 none 이라 하한이 곧 정책이다(없으면 none). */
function usePolicy(min: 'high-risk' | undefined): void {
    effective.mockResolvedValue(min ? { approvalPolicyMin: min } : {});
}

function setup(opts: {
    channel?: boolean;
    onPending?: (p: Pending) => void;
    abortSignal?: AbortSignal;
    dryRun?: boolean;
    throwingResult?: boolean;
} = {}) {
    const events: Event[] = [];
    const messages: Array<{ role: string; content: string; tool_name?: string }> = [];
    const state = createToolBatchState('q');
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user' as const },
        allowedTools: [],
        chatApprovalPendingCallback: (p: Pending) => { events.push({ kind: 'pending', toolName: p.toolName }); opts.onPending?.(p); },
        chatApprovalDecidedCallback: (d: { decision: string }) => { events.push({ kind: 'decided', decision: d.decision }); },
        mcpToolStartCallback: (e: { toolName: string }) => { events.push({ kind: 'start', toolName: e.toolName }); },
        mcpToolResultCallback: (e: { toolName: string; summary?: ToolCallSummary }) => {
            events.push({ kind: 'result', toolName: e.toolName, ...(e.summary ? { summary: e.summary } : {}) });
            if (opts.throwingResult) throw new Error('ws closed');
        },
    } as unknown as ExternalProviderDeps;
    const req = {
        message: 'q',
        sessionId: 's1',
        approvalCards: opts.channel ?? true,
        ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
        ...(opts.dryRun ? { evalToolObserver: { dryRun: true } } : {}),
    } as never;
    const run = (toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>) =>
        runToolCallBatch({ deps, req, ctx: {} as never, tools: [], messages: messages as never, toolCalls: toolCalls as never, state });
    return { events, messages, state, run };
}

const kinds = (events: Event[]) => events.map((e) => e.kind);
const results = (events: Event[]) => events.filter((e): e is Extract<Event, { kind: 'result' }> => e.kind === 'result');
const reject = (p: Pending) => { void getChatApprovalRegistry().reject(p.approvalId); };
const approve = (p: Pending) => { void getChatApprovalRegistry().approve(p.approvalId); };

/** 거절 요약의 기대값 — 인자 가림·앞부분 자름은 다른 카드와 같은 규칙(summarizeToolCall), 시간은 0, ok=false, denied=true */
function deniedSummary(args: Record<string, unknown>, text: string, reason: string): ToolCallSummary {
    const base = summarizeToolCall(args, text, 0);
    return { ...base, ok: false, durationMs: 0, denied: true, deniedReason: reason as ToolCallSummary['deniedReason'] };
}

let clock = 1_700_000_000_000;

beforeEach(() => {
    executeTool.mockReset().mockImplementation(async () => { clock += 250; return { content: [{ type: 'text', text: 'ok' }] }; });
    effective.mockReset();
});
afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('runToolCallBatch — 거절된 호출은 시작 없이 거절 결과를 한 번 알린다', () => {
    it('사람이 거절(user) — 승인 카드가 결정으로 사라진 뒤 거절 결과 1(시작 0), 인자는 가리고 미리보기는 모델에게 준 거절 글', async () => {
        usePolicy('high-risk');
        const args = { command: 'rm -rf x', token: 'tok-placeholder' };
        const { events, messages, run } = setup({ onPending: reject });
        await run([{ id: 't1', name: 'bash', args }]);

        const text = getChatApprovalDeniedResult('bash', 'user');
        expect(executeTool).not.toHaveBeenCalled();
        expect(kinds(events)).toEqual(['pending', 'decided', 'result']);
        expect(results(events)[0]).toEqual({ kind: 'result', toolName: 'bash', summary: deniedSummary(args, text, 'user') });
        expect(results(events)[0].summary!.args).not.toContain('tok-placeholder');
        expect(results(events)[0].summary!.preview).toMatch(/^Error: /);
        expect(messages[0].content).toContain(text); // 모델에게 가는 글은 그대로
    });

    it('무응답(timeout) — 기다린 시간과 상관없이 걸린 시간 0, 같은 요청의 다음 호출은 기다리지 않고 timeout 으로 또 알린다', async () => {
        usePolicy('high-risk');
        jest.useFakeTimers();
        const { events, state, run } = setup();
        const done = run([{ id: 't1', name: 'bash', args: { command: 'ls' } }, { id: 't2', name: 'bash', args: { command: 'pwd' } }]);
        await jest.advanceTimersByTimeAsync(CHAT_TOOL_APPROVAL.TIMEOUT_MS);
        await done;

        expect(state.approvalUnanswered).toBe(true);
        expect(executeTool).not.toHaveBeenCalled();
        expect(kinds(events)).toEqual(['pending', 'decided', 'result', 'result']);
        for (const e of results(events)) expect(e.summary).toMatchObject({ ok: false, durationMs: 0, denied: true, deniedReason: 'timeout' });
    });

    it('승인 채널 없음(unattended — 카드를 그리지 못하는 클라이언트) — 대기 카드 없이 거절 결과 1', async () => {
        usePolicy('high-risk');
        const args = { command: 'ls' };
        const { events, run } = setup({ channel: false });
        await run([{ id: 't1', name: 'bash', args }]);

        expect(kinds(events)).toEqual(['result']);
        expect(results(events)[0].summary).toEqual(deniedSummary(args, getChatApprovalDeniedResult('bash', 'unattended'), 'unattended'));
    });

    it('바닥 거절(policy_floor — 정책 none 의 외부 MCP) — 대기 카드 없이 거절 결과 1', async () => {
        usePolicy(undefined);
        const { events, run } = setup();
        await run([{ id: 'c1', name: 'srv::create_item', args: {} }]);

        expect(executeTool).not.toHaveBeenCalled();
        expect(kinds(events)).toEqual(['result']);
        expect(results(events)[0]).toMatchObject({ toolName: 'srv::create_item', summary: { ok: false, durationMs: 0, denied: true, deniedReason: 'policy_floor' } });
        expect(results(events)[0].summary!.args).toBeUndefined(); // 빈 인자는 싣지 않는다(다른 카드와 같은 규칙)
    });

    it('승인된 호출은 종전대로 시작 1·결과 1(denied 없음) — 같은 배치의 거절은 시작 없이 결과만', async () => {
        usePolicy('high-risk');
        jest.spyOn(Date, 'now').mockImplementation(() => clock);
        let n = 0;
        const { events, run } = setup({ onPending: (p) => { n += 1; if (n === 1) approve(p); else reject(p); } });
        await run([{ id: 't1', name: 'bash', args: { command: 'ls' } }, { id: 't2', name: 'bash', args: { command: 'rm -rf x' } }]);

        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(kinds(events)).toEqual(['pending', 'decided', 'start', 'result', 'pending', 'decided', 'result']);
        const [ran, denied] = results(events);
        expect(ran.summary).toMatchObject({ ok: true, durationMs: 250 });
        expect(ran.summary).not.toHaveProperty('denied');
        expect(ran.summary).not.toHaveProperty('deniedReason');
        expect(denied.summary).toMatchObject({ ok: false, durationMs: 0, denied: true, deniedReason: 'user' });
    });

    it('결과 알림 콜백이 던져도(WS 전송 실패) 배치는 끝나고 모델에게는 거절 글이 간다', async () => {
        usePolicy('high-risk');
        const { events, messages, run } = setup({ channel: false, throwingResult: true });
        await expect(run([{ id: 't1', name: 'bash', args: { command: 'ls' } }])).resolves.toEqual([getChatApprovalDeniedResult('bash', 'unattended')]);
        expect(kinds(events)).toEqual(['result']);
        expect(messages[0].content).toContain(getChatApprovalDeniedResult('bash', 'unattended'));
    });
});

describe('runToolCallBatch — 거절이 아닌 미실행 갈래는 알리지 않는다', () => {
    it('ask_user 잔여(질문이 아니었다) — 사람이 거절한 것이 아니라 카드 없음', async () => {
        usePolicy('high-risk');
        const { events, messages, run } = setup();
        await run([{ id: 'a1', name: ASK_USER_TOOL_NAME, args: { question: '' } }]);
        expect(events).toEqual([]);
        expect(messages[0].content).toContain(ASK_USER_NOT_A_QUESTION);
    });

    it('승인 대기 중 중단(abort) — 결정 알림만, 도구 카드 없음', async () => {
        usePolicy('high-risk');
        const ac = new AbortController();
        const { events, messages, run } = setup({ abortSignal: ac.signal, onPending: () => { queueMicrotask(() => ac.abort()); } });
        await run([{ id: 't1', name: 'bash', args: { command: 'ls' } }]);
        expect(kinds(events)).toEqual(['pending', 'decided']);
        expect(messages[0].content).toContain(getChatApprovalDeniedResult('bash', 'abort'));
    });

    it('이미 중단된 요청의 건너뜀 — 알림 0', async () => {
        usePolicy('high-risk');
        const ac = new AbortController();
        ac.abort();
        const { events, run } = setup({ abortSignal: ac.signal });
        await run([{ id: 't1', name: 'bash', args: { command: 'ls' } }]);
        expect(events).toEqual([]);
    });

    it('평가 dry-run — 알림 0', async () => {
        usePolicy('high-risk');
        const { events, messages, run } = setup({ dryRun: true });
        await run([{ id: 't1', name: 'bash', args: { command: 'ls' } }]);
        expect(events).toEqual([]);
        expect(messages[0].content).toBe(EVAL_DRY_RUN_TOOL_RESULT);
    });
});
