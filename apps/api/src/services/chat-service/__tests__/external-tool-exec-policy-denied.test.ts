/**
 * 도구 실행 안에서 정책이 막은 호출의 도구 카드 — 시작 1·결과 1, 결과 요약에 denied·deniedPolicy (2026-12-19).
 *
 * 거절한 자리(디스패처·보안 실행기·SSRF 가드를 쓰는 내장 도구)가 도구 결과에 실은 표지(MCPToolResult.denial)를 실행부가 요약으로 넘긴다.
 * 결과 글로 되짚지 않는다 — 외부 API 의 401/403 실패는 종전대로 실패. 모델에게 가는 글은 그대로다.
 * 배치 안에서의 순서도 고정한다: 실행 안 거절은 늘 그 호출의 시작 뒤에 오고(웹이 그 "실행 중" 항목을 닫는다),
 * 승인 거절은 시작 없이 오며 같은 이름의 실행 중 항목과 겹치지 않는다(순차 루프).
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

import { executeExternalTool } from '../external-tool-exec';
import { runToolCallBatch, createToolBatchState } from '../external-tool-batch';
import { summarizePolicyDeniedToolCall, summarizeToolCall, type ToolCallSummary } from '../tool-call-notice';
import { getChatApprovalRegistry } from '../chat-approval';
import { resolveEffectivePolicy } from '../../org/effective-policy';
import type { ExternalProviderDeps } from '../external-provider-types';
import type { MCPToolResult, ToolPolicyDenialKind } from '../../../tool-contract/types';

const effective = resolveEffectivePolicy as jest.Mock;
type Pending = Parameters<NonNullable<ExternalProviderDeps['chatApprovalPendingCallback']>>[0];
type Event =
    | { kind: 'pending'; toolName: string }
    | { kind: 'decided'; decision: string }
    | { kind: 'start'; toolName: string }
    | { kind: 'result'; toolName: string; summary?: ToolCallSummary };

const failure = (text: string, extra: Partial<MCPToolResult> = {}): MCPToolResult => ({ content: [{ type: 'text', text }], isError: true, ...extra });

function noticeDeps(events: Event[], extra: Record<string, unknown> = {}): ExternalProviderDeps {
    return {
        currentUserContext: { userId: 'u1', role: 'user' as const },
        allowedTools: [],
        mcpToolStartCallback: (e: { toolName: string }) => { events.push({ kind: 'start', toolName: e.toolName }); },
        mcpToolResultCallback: (e: { toolName: string; summary?: ToolCallSummary }) => {
            events.push({ kind: 'result', toolName: e.toolName, ...(e.summary ? { summary: e.summary } : {}) });
        },
        ...extra,
    } as unknown as ExternalProviderDeps;
}
const results = (events: Event[]) => events.filter((e): e is Extract<Event, { kind: 'result' }> => e.kind === 'result');

beforeEach(() => {
    executeTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    effective.mockReset();
});

describe('executeExternalTool — 실행 안 정책 거절은 결과 요약에 denied·deniedPolicy', () => {
    it.each(['role', 'hook', 'egress', 'args', 'ssrf', 'circuit'] as const)('%s — 시작 1·결과 1, ok=false·denied=true·deniedPolicy', async (kind: ToolPolicyDenialKind) => {
        const text = `막힌 호출(${kind})`;
        executeTool.mockResolvedValue(failure(text, { denial: { kind } }));
        const events: Event[] = [];
        const args = { url: 'http://127.0.0.1:52416/health' };
        const out = await executeExternalTool(noticeDeps(events), 'extract_webpage', args);

        expect(out).toBe(`Error: ${text}`); // 모델에게 가는 글은 종전 그대로
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
        const summary = results(events)[0].summary!;
        expect(summary).toMatchObject({ ok: false, denied: true, deniedPolicy: kind, args: JSON.stringify(args), preview: `Error: ${text}` });
        expect(summary).not.toHaveProperty('deniedReason'); // 승인 거절 사유와 섞이지 않는다
        expect(typeof summary.durationMs).toBe('number');
    });

    it('모델에게 가는 글은 표지가 있든 없든 같다', async () => {
        executeTool.mockResolvedValueOnce(failure('같은 글', { denial: { kind: 'ssrf' } })).mockResolvedValueOnce(failure('같은 글'));
        const withDenial = await executeExternalTool(noticeDeps([]), 'extract_webpage', {});
        const without = await executeExternalTool(noticeDeps([]), 'extract_webpage', {});
        expect(withDenial).toBe(without);
    });

    it.each([
        ['외부 API 403', 'HTTP 403 Forbidden'],
        ['외부 API 401', '401 Unauthorized'],
        ['정책 거절 글과 닮은 실패', '도구 "x" 은 현재 역할(user)로 실행할 수 없습니다.'],
    ])('표지 없는 실패(%s)는 종전대로 실패 — denied 없음', async (_label, text) => {
        executeTool.mockResolvedValue(failure(text));
        const events: Event[] = [];
        await executeExternalTool(noticeDeps(events), 'srv::fetch', {});
        expect(results(events)[0].summary).toMatchObject({ ok: false });
        expect(results(events)[0].summary).not.toHaveProperty('denied');
        expect(results(events)[0].summary).not.toHaveProperty('deniedPolicy');
    });

    it('성공 결과에 표지가 섞여 와도 거절로 보이지 않는다', async () => {
        executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }], denial: { kind: 'ssrf' } });
        const events: Event[] = [];
        await executeExternalTool(noticeDeps(events), 'extract_webpage', {});
        expect(results(events)[0].summary).toMatchObject({ ok: true });
        expect(results(events)[0].summary).not.toHaveProperty('denied');
    });

    it('실행부가 던진 오류(런타임 예외)는 종전대로 실패', async () => {
        executeTool.mockRejectedValue(new Error('403 Forbidden'));
        const events: Event[] = [];
        const out = await executeExternalTool(noticeDeps(events), 'srv::fetch', {});
        expect(out).toBe('Error: 403 Forbidden');
        expect(results(events)[0].summary).not.toHaveProperty('denied');
    });
});

describe('summarizePolicyDeniedToolCall (PURE)', () => {
    it('실패 글이면 summarizeToolCall 에 denied·deniedPolicy 를 더한다(시간은 잰 값 그대로)', () => {
        expect(summarizePolicyDeniedToolCall({ q: 1 }, 'Error: x', 12, { kind: 'hook' }))
            .toEqual({ ...summarizeToolCall({ q: 1 }, 'Error: x', 12), denied: true, deniedPolicy: 'hook' });
    });
    it('성공 글이면 종전 요약 그대로', () => {
        expect(summarizePolicyDeniedToolCall({}, 'ok', 3, { kind: 'role' })).toEqual(summarizeToolCall({}, 'ok', 3));
    });
});

describe('runToolCallBatch — 실행 안 거절과 승인 거절의 순서', () => {
    function batch(onPending?: (p: Pending) => void) {
        const events: Event[] = [];
        const deps = noticeDeps(events, {
            chatApprovalPendingCallback: (p: Pending) => { events.push({ kind: 'pending', toolName: p.toolName }); onPending?.(p); },
            chatApprovalDecidedCallback: (d: { decision: string }) => { events.push({ kind: 'decided', decision: d.decision }); },
        });
        const messages: Array<{ role: string; content: string }> = [];
        const req = { message: 'q', sessionId: 's1', approvalCards: true } as never;
        const run = (toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>) =>
            runToolCallBatch({ deps, req, ctx: {} as never, tools: [], messages: messages as never, toolCalls: toolCalls as never, state: createToolBatchState('q') });
        return { events, messages, run };
    }
    /** 승인 거절 결과가 올 때 같은 이름의 "실행 중"(시작했는데 결과가 아직 없는) 호출 수 — 0 이어야 겹치지 않는다 */
    function runningAtApprovalDenials(events: Event[]): number[] {
        const open = new Map<string, number>();
        const seen: number[] = [];
        for (const e of events) {
            if (e.kind === 'start') open.set(e.toolName, (open.get(e.toolName) ?? 0) + 1);
            if (e.kind !== 'result') continue;
            if (e.summary?.deniedReason) { seen.push(open.get(e.toolName) ?? 0); continue; }
            open.set(e.toolName, Math.max(0, (open.get(e.toolName) ?? 0) - 1));
        }
        return seen;
    }

    it('승인된 호출이 실행 안에서 막히고(시작 → 정책 거절) 다음 같은 이름 호출이 승인 거절(시작 없음) — 둘이 겹치지 않는다', async () => {
        effective.mockResolvedValue({ approvalPolicyMin: 'high-risk' });
        executeTool.mockResolvedValue(failure('도구 "bash" 호출이 정책 훅에 의해 거절되었습니다: 막음', { denial: { kind: 'hook' } }));
        let n = 0;
        const { events, messages, run } = batch((p) => {
            n += 1;
            void (n === 1 ? getChatApprovalRegistry().approve(p.approvalId) : getChatApprovalRegistry().reject(p.approvalId));
        });
        await run([{ id: 't1', name: 'bash', args: { command: 'ls' } }, { id: 't2', name: 'bash', args: { command: 'pwd' } }]);

        expect(events.map((e) => e.kind)).toEqual(['pending', 'decided', 'start', 'result', 'pending', 'decided', 'result']);
        const [inner, approval] = results(events);
        expect(inner.summary).toMatchObject({ ok: false, denied: true, deniedPolicy: 'hook' });
        expect(approval.summary).toMatchObject({ ok: false, denied: true, deniedReason: 'user', durationMs: 0 });
        expect(approval.summary).not.toHaveProperty('deniedPolicy');
        expect(runningAtApprovalDenials(events)).toEqual([0]);
        expect(messages[0].content).toContain('정책 훅에 의해 거절되었습니다'); // 모델에게 가는 글 그대로
    });

    it('읽기 전용 선실행(같은 이름 둘 동시) — 정책 거절은 늘 앞선 시작 뒤에 온다(웹이 실행 중 항목을 닫을 수 있다)', async () => {
        effective.mockResolvedValue({});
        executeTool.mockImplementation(async (_name: string, args: Record<string, unknown>) => (String(args.url).includes('127.0.0.1')
            ? failure('오류: SSRF blocked: resolved to blocked IP range: 127.0.0.1', { denial: { kind: 'ssrf' } })
            : { content: [{ type: 'text', text: '본문' }] }));
        const { events, run } = batch();
        await run([
            { id: 'r1', name: 'extract_webpage', args: { url: 'https://example.com/a' } },
            { id: 'r2', name: 'extract_webpage', args: { url: 'http://127.0.0.1:52416/health' } },
        ]);

        expect(events.filter((e) => e.kind === 'start')).toHaveLength(2);
        const rs = results(events);
        expect(rs).toHaveLength(2);
        const denied = rs.find((e) => e.summary?.denied)!;
        expect(denied.summary).toMatchObject({ deniedPolicy: 'ssrf', args: JSON.stringify({ url: 'http://127.0.0.1:52416/health' }) });
        const deniedAt = events.indexOf(denied);
        const startsBefore = events.slice(0, deniedAt).filter((e) => e.kind === 'start').length;
        const resultsBefore = events.slice(0, deniedAt).filter((e) => e.kind === 'result').length;
        expect(startsBefore - resultsBefore).toBeGreaterThan(0);
    });
});
