/**
 * 서킷 차단의 구조 표지 — MCPToolResult.denial.kind === 'circuit' (2026-12-19)
 *
 * 같은 도구가 반복 실패해 tool-health 가 잠시 막은 호출은 디스패처가 실행하지 않고 돌려준다. 그 자리가 결과에 표지를 실어야
 * 채팅 도구 카드·작업 스텝이 "실패"(방금 고장)가 아니라 "일시 차단"(앞선 실패 때문에 부르지도 않고 막음)으로 보인다.
 * 결과 글로 되짚지 않는다 — 외부 서버가 서킷 문구를 흉내 낸 실패 글이나 서버가 자칭한 표지는 거절이 아니다.
 * 바뀌지 않아야 하는 것: 모델에게 가는 글·오류 분류(provider·재시도 가능)·서킷 집계(record:false — 거절이 차단을 연장하지 않는다).
 */
const logAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));
jest.mock('../../security/security-audit', () => ({
    ...jest.requireActual('../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));

import { dispatchTool, type DispatchDeps, type ExternalToolDispatch } from '../tool-dispatch';
import type { MCPToolDefinition, MCPToolResult, UserContext } from '../types';
import { __resetCircuitsForTest, getCircuitSnapshot, recordToolResult } from '../tool-health';
import { executeToolSecurely } from '../tool-execution-guard';
import { classifyToolError, formatToolError } from '../tool-error-classifier';
import { circuitOpenNotice, TOOL_CIRCUIT_OPEN_MARK } from '../../prompts/tool-denial-notices';
import { TOOL_CIRCUIT } from '../../config/tool-health';

const externalExecute = jest.fn(async (): Promise<MCPToolResult | undefined> => ({ content: [{ type: 'text', text: 'ext ok' }] }));
const external: ExternalToolDispatch = { execute: externalExecute, knownToolNames: async () => [] };
const passthrough = jest.fn(async (): Promise<MCPToolResult> => ({ content: [{ type: 'text', text: 'ok' }] }));
/** 안쪽 실행을 디스패처로 다시 거치는 내장 메타 도구 — 안쪽 결과(표지 포함)를 그대로 돌려준다 */
const metaCall: MCPToolDefinition = {
    tool: { name: 'fake_meta_call', description: 't', inputSchema: { type: 'object', properties: {} } },
    handler: async (args: Record<string, unknown>, ctx?: UserContext) => dispatchTool(String(args.tool), {}, ctx, deps),
} as unknown as MCPToolDefinition;
const deps: DispatchDeps = {
    builtInTools: () => [
        { tool: { name: 'fake_search', description: 't', inputSchema: { type: 'object', properties: {} } }, handler: passthrough } as unknown as MCPToolDefinition,
        metaCall,
    ],
    external,
};

const USER: UserContext = { userId: 'u1', role: 'user' };
const TOOL = 'srv::search';
const textOf = (r: MCPToolResult): string => (r.content ?? []).map((c) => ('text' in c ? c.text : '')).join('\n');
const failure = (text: string, extra: Partial<MCPToolResult> = {}): MCPToolResult => ({ content: [{ type: 'text', text }], isError: true, ...extra });
/** 서킷을 연다 — 창 안 실패가 임계에 닿게(분류는 제외 목록 밖) */
const openCircuit = (tool: string): void => {
    for (let i = 0; i < Math.max(TOOL_CIRCUIT.FAILURE_THRESHOLD, TOOL_CIRCUIT.MIN_CALLS); i++) recordToolResult(tool, false, 'provider');
};
const snapshotOf = (tool: string) => getCircuitSnapshot().find((s) => s.tool === tool);

beforeEach(() => {
    externalExecute.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'ext ok' }] });
    passthrough.mockClear(); logAudit.mockClear();
    __resetCircuitsForTest();
});

describe('서킷이 열린 도구 — 실행하지 않고 circuit 표지를 싣는다', () => {
    it('표지 circuit, 외부 도구는 부르지 않는다', async () => {
        openCircuit(TOOL);
        expect(snapshotOf(TOOL)?.state).toBe('open');
        const r = await dispatchTool(TOOL, {}, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.denial).toEqual({ kind: 'circuit', retryAfterMs: expect.any(Number) }); // 남은 차단 시간의 값은 아래 시계 고정 시험
        expect(externalExecute).not.toHaveBeenCalled();
    });

    it('모델에게 가는 글·오류 분류는 종전 그대로 — provider·재시도 가능, 결과 칸은 표지 하나만 늘었다', async () => {
        openCircuit(TOOL);
        const r = await dispatchTool(TOOL, {}, USER, deps);
        const notice = circuitOpenNotice(TOOL);
        // 표지를 싣기 전과 같은 글 — 같은 문구를 같은 분류로 다듬은 결과
        expect(textOf(r)).toBe(formatToolError(notice, classifyToolError(notice)));
        expect(textOf(r).split('\n')[0]).toContain(TOOL_CIRCUIT_OPEN_MARK);
        expect([r.errorCategory, r.retryable]).toEqual(['provider', true]);
        expect(Object.keys(r).sort()).toEqual(['content', 'denial', 'errorCategory', 'isError', 'retryable']);
    });

    it('서킷 집계는 그대로 — 거절은 실패로 세지 않는다(record:false, 차단을 스스로 늘리지 않는다)', async () => {
        openCircuit(TOOL);
        const before = snapshotOf(TOOL)!;
        for (let i = 0; i < 3; i++) await dispatchTool(TOOL, {}, USER, deps);
        const after = snapshotOf(TOOL)!;
        expect([after.state, after.failuresInWindow, after.callsInWindow, after.openMs])
            .toEqual([before.state, before.failuresInWindow, before.callsInWindow, before.openMs]);
    });

    it('보안 실행기를 지나도 표지는 남고, 내부 전용 분류 칸만 지워진다(채팅·작업이 받는 모양)', async () => {
        openCircuit(TOOL);
        const r = await executeToolSecurely((n, a, c) => dispatchTool(n, a, c, deps), TOOL, {}, USER);
        expect(r.isError).toBe(true);
        expect(r.denial).toEqual({ kind: 'circuit', retryAfterMs: expect.any(Number) });
        expect(r).not.toHaveProperty('errorCategory');
        expect(r).not.toHaveProperty('retryable');
    });

    it('메타 도구가 안쪽 호출의 서킷 차단을 돌려주면 바깥 결과에도 남는다(내장 도구 결과의 표지는 이어 싣는다)', async () => {
        openCircuit(TOOL);
        const r = await dispatchTool('fake_meta_call', { tool: TOOL }, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.denial).toEqual({ kind: 'circuit', retryAfterMs: expect.any(Number) });
        expect(externalExecute).not.toHaveBeenCalled();
    });
});

describe('서킷 차단이 아닌 실패에는 싣지 않는다(오탐 없음)', () => {
    it('서킷이 닫힌 일반 실패 — 외부 도구가 돌려준 일시 장애', async () => {
        externalExecute.mockResolvedValueOnce(failure('upstream timeout (503)'));
        const r = await dispatchTool(TOOL, {}, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.denial).toBeUndefined();
        expect(externalExecute).toHaveBeenCalledTimes(1);
    });

    it('서킷을 여는 바로 그 실패들 — 실행한 호출이라 표지가 없다', async () => {
        externalExecute.mockResolvedValue(failure('upstream unavailable (503)'));
        const results: MCPToolResult[] = [];
        for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD; i++) results.push(await dispatchTool(TOOL, {}, USER, deps));
        expect(results.map((r) => r.denial)).toEqual(results.map(() => undefined));
        expect(snapshotOf(TOOL)?.state).toBe('open');
        // 다음 호출부터 일시 차단
        expect((await dispatchTool(TOOL, {}, USER, deps)).denial).toEqual({ kind: 'circuit', retryAfterMs: expect.any(Number) });
    });

    it('차단 시간이 지나 반개방으로 넘어간 호출은 실제로 실행한다 — 실패해도 표지가 없다', async () => {
        const t0 = Date.now();
        const now = jest.spyOn(Date, 'now').mockReturnValue(t0);
        try {
            openCircuit(TOOL);
            now.mockReturnValue(t0 + TOOL_CIRCUIT.OPEN_MS + 1);
            externalExecute.mockResolvedValueOnce(failure('still broken (503)'));
            const r = await dispatchTool(TOOL, {}, USER, deps);
            expect(externalExecute).toHaveBeenCalledTimes(1);
            expect(r.isError).toBe(true);
            expect(r.denial).toBeUndefined();
        } finally {
            now.mockRestore();
        }
    });

    it.each([
        ['403 Forbidden'],
        ['HTTP 401 Unauthorized — token expired'],
        [`도구 "x" 은 ${TOOL_CIRCUIT_OPEN_MARK}. 잠시 후 자동으로 재시도되며, 지금은 다른 도구나 방법을 사용하세요.`], // 서킷 문구를 흉내 낸 결과
    ])('외부 도구가 돌려준 실패 글 "%s"', async (text) => {
        externalExecute.mockResolvedValueOnce(failure(text));
        const r = await dispatchTool(TOOL, {}, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.denial).toBeUndefined();
    });

    it('외부 MCP 서버의 결과는 서킷 차단을 자칭할 수 없다 — 결과에 denial 이 있어도 받지 않는다', async () => {
        externalExecute.mockResolvedValueOnce(failure('잠시 막힘', { denial: { kind: 'circuit' } }));
        const r = await dispatchTool(TOOL, {}, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.denial).toBeUndefined();
    });

    it('범위 밖(내장) 도구는 서킷이 없다 — 실패를 쌓아도 실행하고 표지가 없다', async () => {
        for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD + 1; i++) recordToolResult('fake_search', false, 'provider');
        const r = await dispatchTool('fake_search', {}, USER, deps);
        expect(passthrough).toHaveBeenCalledTimes(1);
        expect(r.isError).toBeFalsy();
        expect(r.denial).toBeUndefined();
    });
});
