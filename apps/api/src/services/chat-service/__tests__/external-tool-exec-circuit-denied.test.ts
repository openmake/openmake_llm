/**
 * 서킷이 막은 호출의 채팅 도구 카드 — 시작 1·결과 1, 결과 요약에 denied·deniedPolicy:'circuit' (2026-12-19).
 *
 * 실제 보안 실행기 → 디스패처를 지난다(런타임 포트의 내장 전용 조립과 같다). 같은 도구가 반복 실패해 서킷이 열리면 디스패처가
 * 실행하지 않고 돌려주며 결과에 표지(circuit)를 싣는다 — 실행부가 그것을 요약으로 넘겨 웹 카드가 "일시 차단 · 사유"로 닫는다.
 * 모델에게 가는 글은 종전 그대로다. 서킷이 닫힌 일반 실패(서킷을 여는 실패 포함)는 종전대로 실패다.
 */
const logAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../AuditService', () => ({ getAuditService: () => ({ logAudit }) }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../tool-result-truncation-recorder', () => ({ recordToolResultTruncation: jest.fn() }));

const externalExecute = jest.fn();
jest.mock('../../../runtime-ports/tool-runtime', () => {
    const { dispatchTool } = jest.requireActual('../../../tool-contract/tool-dispatch');
    const { executeToolSecurely } = jest.requireActual('../../../tool-contract/tool-execution-guard');
    // fake_meta_call: 안쪽 실행을 디스패처로 다시 거치는 내장 메타 도구(mcp_call 과 같은 모양) — 안쪽 결과(표지 포함)를 그대로 돌려준다
    const deps: Record<string, unknown> = { external: { execute: (...a: unknown[]) => externalExecute(...a), knownToolNames: async () => [] } };
    const metaCall = {
        tool: { name: 'fake_meta_call', description: 't', inputSchema: { type: 'object', properties: {} } },
        handler: (args: Record<string, unknown>, ctx: unknown) => dispatchTool(String(args.tool), {}, ctx, deps),
    };
    deps.builtInTools = () => [metaCall];
    return {
        ...jest.requireActual('../../../runtime-ports/tool-runtime'),
        getToolRuntime: () => ({
            executeTool: (n: string, a: Record<string, unknown>, c: unknown, o?: unknown) =>
                executeToolSecurely((nn: string, aa: Record<string, unknown>, cc: unknown) => dispatchTool(nn, aa, cc, deps, o), n, a, c),
            normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }),
        }),
    };
});

import { executeExternalTool } from '../external-tool-exec';
import type { ToolCallSummary } from '../tool-call-notice';
import type { ExternalProviderDeps } from '../external-provider-types';
import type { MCPToolResult } from '../../../tool-contract/types';
import { __resetCircuitsForTest, recordToolResult } from '../../../tool-contract/tool-health';
import { classifyToolError, formatToolError } from '../../../tool-contract/tool-error-classifier';
import { circuitOpenNotice } from '../../../prompts/tool-denial-notices';
import { TOOL_CIRCUIT } from '../../../config/tool-health';

type Event = { kind: 'start'; toolName: string } | { kind: 'result'; toolName: string; summary?: ToolCallSummary };
const TOOL = 'srv::search';
const failure = (text: string): MCPToolResult => ({ content: [{ type: 'text', text }], isError: true });

function noticeDeps(events: Event[]): ExternalProviderDeps {
    return {
        currentUserContext: { userId: 'u1', role: 'user' as const },
        allowedTools: [],
        mcpToolStartCallback: (e: { toolName: string }) => { events.push({ kind: 'start', toolName: e.toolName }); },
        mcpToolResultCallback: (e: { toolName: string; summary?: ToolCallSummary }) => {
            events.push({ kind: 'result', toolName: e.toolName, ...(e.summary ? { summary: e.summary } : {}) });
        },
    } as unknown as ExternalProviderDeps;
}
const resultsOf = (events: Event[]) => events.filter((e): e is Extract<Event, { kind: 'result' }> => e.kind === 'result');
const openCircuit = (): void => {
    for (let i = 0; i < Math.max(TOOL_CIRCUIT.FAILURE_THRESHOLD, TOOL_CIRCUIT.MIN_CALLS); i++) recordToolResult(TOOL, false, 'provider');
};

beforeEach(() => {
    externalExecute.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    __resetCircuitsForTest();
});

describe('executeExternalTool — 서킷 차단은 결과 요약에 denied·deniedPolicy:circuit', () => {
    it('시작 1·결과 1, ok=false·denied=true·deniedPolicy=circuit, 외부 도구는 부르지 않는다', async () => {
        openCircuit();
        const events: Event[] = [];
        const args = { query: 'q' };
        const out = await executeExternalTool(noticeDeps(events), TOOL, args);

        expect(externalExecute).not.toHaveBeenCalled();
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
        const summary = resultsOf(events)[0].summary!;
        expect(summary).toMatchObject({ ok: false, denied: true, deniedPolicy: 'circuit', args: JSON.stringify(args) });
        expect(summary).not.toHaveProperty('deniedReason');
        // 모델에게 가는 글은 종전 그대로 — 디스패처가 다듬은 서킷 문구에 실패 접두
        const notice = circuitOpenNotice(TOOL);
        expect(out).toBe(`Error: ${formatToolError(notice, classifyToolError(notice))}`);
    });

    it('서킷을 여는 실패들과 닫힌 서킷의 일반 실패는 종전대로 실패 — denied 없음', async () => {
        externalExecute.mockResolvedValue(failure('upstream unavailable (503)'));
        const events: Event[] = [];
        for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD; i++) await executeExternalTool(noticeDeps(events), TOOL, {});
        expect(externalExecute).toHaveBeenCalledTimes(TOOL_CIRCUIT.FAILURE_THRESHOLD);
        for (const r of resultsOf(events)) {
            expect(r.summary).toMatchObject({ ok: false });
            expect(r.summary).not.toHaveProperty('denied');
            expect(r.summary).not.toHaveProperty('deniedPolicy');
        }
        // 다음 호출은 부르지 않고 일시 차단
        const next: Event[] = [];
        await executeExternalTool(noticeDeps(next), TOOL, {});
        expect(externalExecute).toHaveBeenCalledTimes(TOOL_CIRCUIT.FAILURE_THRESHOLD);
        expect(resultsOf(next)[0].summary).toMatchObject({ ok: false, denied: true, deniedPolicy: 'circuit' });
    });
});

describe('executeExternalTool — 서킷 차단의 남은 시간은 요약 deniedRetryAfterMs 로 간다(시계 고정)', () => {
    let now = 1_700_000_000_000;
    let clock: jest.SpyInstance<number, []>;
    beforeEach(() => { now = 1_700_000_000_000; clock = jest.spyOn(Date, 'now').mockImplementation(() => now); });
    afterEach(() => clock.mockRestore());

    it('막힌 순간 기준 값 — 모델에게 가는 글에는 넣지 않는다', async () => {
        openCircuit();
        now += 45_000;
        const events: Event[] = [];
        const out = await executeExternalTool(noticeDeps(events), TOOL, {});
        const summary = resultsOf(events)[0].summary!;
        expect(summary).toMatchObject({ ok: false, denied: true, deniedPolicy: 'circuit', deniedRetryAfterMs: TOOL_CIRCUIT.OPEN_MS - 45_000 });
        const notice = circuitOpenNotice(TOOL);
        expect(out).toBe(`Error: ${formatToolError(notice, classifyToolError(notice))}`);
        expect(out).not.toContain(String(TOOL_CIRCUIT.OPEN_MS - 45_000));
    });

    it('mcp_call 같은 메타 도구가 안쪽 서킷 차단을 돌려줘도 값이 지워지지 않는다', async () => {
        openCircuit();
        now += 200_000;
        const events: Event[] = [];
        await executeExternalTool(noticeDeps(events), 'fake_meta_call', { tool: TOOL });
        expect(externalExecute).not.toHaveBeenCalled();
        expect(resultsOf(events)[0].summary).toMatchObject({ denied: true, deniedPolicy: 'circuit', deniedRetryAfterMs: TOOL_CIRCUIT.OPEN_MS - 200_000 });
    });

    it('일반 실패에는 없다', async () => {
        externalExecute.mockResolvedValueOnce(failure('upstream timeout (503)'));
        const events: Event[] = [];
        await executeExternalTool(noticeDeps(events), TOOL, {});
        expect(resultsOf(events)[0].summary).not.toHaveProperty('deniedRetryAfterMs');
        expect(resultsOf(events)[0].summary).not.toHaveProperty('denied');
    });
});
