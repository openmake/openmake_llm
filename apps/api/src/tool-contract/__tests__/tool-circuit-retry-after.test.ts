/**
 * 서킷 차단의 남은 시간(2026-12-19) — tool-health 가 계산하고(getToolCircuitRetryAfterMs, 스냅샷 opensInMs 와 한 계산),
 * 디스패처의 서킷 거절 자리가 표지에 싣는다(denial.retryAfterMs). 화면은 이 값으로 "약 N분 뒤 다시"를 보인다.
 *
 * 시계는 손으로 움직인다(08129535c 선례) — 남은 시간은 그 순간 시각으로 계산돼 1ms 만 흘러도 값이 달라진다.
 * 바뀌지 않아야 하는 것: 모델에게 가는 글·오류 분류(provider·재시도 가능)·서킷 집계(record:false)·다른 종류 거절·일반 실패.
 */
const logAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));
jest.mock('../../security/security-audit', () => ({
    ...jest.requireActual('../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));

import { dispatchTool, type DispatchDeps, type ExternalToolDispatch } from '../tool-dispatch';
import type { MCPToolDefinition, MCPToolResult, UserContext } from '../types';
import {
    __resetCircuitsForTest, getCircuitSnapshot, getToolCircuitRetryAfterMs, isToolCircuitOpen, recordToolResult,
} from '../tool-health';
import { copyToolPolicyDenial, denialRetryAfterMs } from '../tool-denial';
import { classifyToolError, formatToolError } from '../tool-error-classifier';
import { circuitOpenNotice } from '../../prompts/tool-denial-notices';
import { TOOL_CIRCUIT } from '../../config/tool-health';

const TOOL = 'srv::search';
const T0 = 1_700_000_000_000;
let now = T0;
let clock: jest.SpyInstance<number, []>;

/** 서킷을 연다 — 창 안 실패가 임계에 닿게(분류는 제외 목록 밖) */
const openCircuit = (tool: string = TOOL): void => {
    for (let i = 0; i < Math.max(TOOL_CIRCUIT.FAILURE_THRESHOLD, TOOL_CIRCUIT.MIN_CALLS); i++) recordToolResult(tool, false, 'provider');
};
const snapshotOf = (tool: string = TOOL) => getCircuitSnapshot().find((s) => s.tool === tool);

beforeEach(() => {
    now = T0;
    clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    __resetCircuitsForTest();
});
afterEach(() => clock.mockRestore());

describe('getToolCircuitRetryAfterMs — 차단이 풀릴 때까지 남은 시간(ms)', () => {
    it('열림 직후 = 차단 시간 전부, 중간 = 흐른 만큼 줄어든 값, 만료 직전 = 1', () => {
        openCircuit();
        expect(getToolCircuitRetryAfterMs(TOOL)).toBe(TOOL_CIRCUIT.OPEN_MS);
        now = T0 + 100_000;
        expect(getToolCircuitRetryAfterMs(TOOL)).toBe(TOOL_CIRCUIT.OPEN_MS - 100_000);
        now = T0 + TOOL_CIRCUIT.OPEN_MS - 1;
        expect(getToolCircuitRetryAfterMs(TOOL)).toBe(1);
    });

    it('값은 0 이상 정수 — cooldown 이 지났는데 아직 반개방으로 바뀌지 않았으면 0, 이 함수는 상태를 바꾸지 않는다', () => {
        openCircuit();
        now = T0 + TOOL_CIRCUIT.OPEN_MS + 5_000;
        expect(getToolCircuitRetryAfterMs(TOOL)).toBe(0);
        expect(snapshotOf()?.state).toBe('open'); // 반개방 전이는 isToolCircuitOpen 만 한다
        for (const t of [0, 1, 99_999, TOOL_CIRCUIT.OPEN_MS - 1]) {
            now = T0 + t;
            const v = getToolCircuitRetryAfterMs(TOOL)!;
            expect(Number.isSafeInteger(v) && v >= 0).toBe(true);
        }
    });

    it('닫힘 — 엔트리 없음·임계 미만 실패·성공으로 복구면 undefined', () => {
        expect(getToolCircuitRetryAfterMs(TOOL)).toBeUndefined();
        recordToolResult(TOOL, false, 'provider');
        expect(snapshotOf()?.state).toBe('closed');
        expect(getToolCircuitRetryAfterMs(TOOL)).toBeUndefined();
        openCircuit();
        now = T0 + TOOL_CIRCUIT.OPEN_MS;
        expect(isToolCircuitOpen(TOOL)).toBe(false); // 반개방
        recordToolResult(TOOL, true);
        expect(snapshotOf()?.state).toBe('closed');
        expect(getToolCircuitRetryAfterMs(TOOL)).toBeUndefined();
    });

    it('반개방 — undefined(한 번의 실제 호출로 복구를 본다 — 막고 있지 않다)', () => {
        openCircuit();
        now = T0 + TOOL_CIRCUIT.OPEN_MS;
        expect(isToolCircuitOpen(TOOL)).toBe(false);
        expect(snapshotOf()?.state).toBe('half_open');
        expect(getToolCircuitRetryAfterMs(TOOL)).toBeUndefined();
    });

    it('재차단(반개방 실패) — 늘어난 차단 시간이 그대로 반영된다(상한까지)', () => {
        openCircuit();
        let openMs = TOOL_CIRCUIT.OPEN_MS;
        for (let round = 0; round < 6; round++) {
            now += openMs;
            expect(isToolCircuitOpen(TOOL)).toBe(false); // 반개방
            recordToolResult(TOOL, false, 'provider'); // 복구 시도 실패 → 재차단
            openMs = Math.min(openMs * TOOL_CIRCUIT.OPEN_BACKOFF_FACTOR, TOOL_CIRCUIT.OPEN_MS_MAX);
            expect(getToolCircuitRetryAfterMs(TOOL)).toBe(openMs);
            now += 1_000;
            expect(getToolCircuitRetryAfterMs(TOOL)).toBe(openMs - 1_000);
            now -= 1_000;
        }
        expect(openMs).toBe(TOOL_CIRCUIT.OPEN_MS_MAX);
    });

    it('범위 밖(내장) 도구는 추적하지 않는다 — undefined', () => {
        openCircuit('fake_search');
        expect(getToolCircuitRetryAfterMs('fake_search')).toBeUndefined();
    });

    it('관측 스냅샷의 opensInMs 와 같은 계산이다', () => {
        openCircuit();
        for (const t of [0, 1, 123_456, TOOL_CIRCUIT.OPEN_MS - 1, TOOL_CIRCUIT.OPEN_MS + 1]) {
            now = T0 + t;
            expect(snapshotOf()?.opensInMs).toBe(getToolCircuitRetryAfterMs(TOOL));
        }
    });
});

describe('디스패처 — 서킷 거절 표지에 남은 시간을 싣는다', () => {
    const externalExecute = jest.fn(async (): Promise<MCPToolResult | undefined> => ({ content: [{ type: 'text', text: 'ext ok' }] }));
    const external: ExternalToolDispatch = { execute: externalExecute, knownToolNames: async () => [] };
    let builtinResult: MCPToolResult = { content: [{ type: 'text', text: 'ok' }] };
    const deps: DispatchDeps = {
        builtInTools: () => [{ tool: { name: 'fake_builtin', description: 't', inputSchema: { type: 'object', properties: {} } }, handler: async () => builtinResult } as unknown as MCPToolDefinition],
        external,
    };
    const USER: UserContext = { userId: 'u1', role: 'user' };
    const textOf = (r: MCPToolResult): string => (r.content ?? []).map((c) => ('text' in c ? c.text : '')).join('\n');

    beforeEach(() => {
        externalExecute.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'ext ok' }] });
        builtinResult = { content: [{ type: 'text', text: 'ok' }] };
    });

    it('막힌 순간 기준 남은 시간 — 글·분류·결과 칸·집계는 종전 그대로', async () => {
        openCircuit();
        const before = snapshotOf()!;
        now = T0 + 90_000;
        const r = await dispatchTool(TOOL, {}, USER, deps);
        expect(r.denial).toEqual({ kind: 'circuit', retryAfterMs: TOOL_CIRCUIT.OPEN_MS - 90_000 });
        const notice = circuitOpenNotice(TOOL);
        expect(textOf(r)).toBe(formatToolError(notice, classifyToolError(notice))); // 모델에게 가는 글에 시간을 넣지 않는다
        expect([r.errorCategory, r.retryable]).toEqual(['provider', true]);
        expect(Object.keys(r).sort()).toEqual(['content', 'denial', 'errorCategory', 'isError', 'retryable']);
        const after = snapshotOf()!;
        expect([after.state, after.failuresInWindow, after.callsInWindow, after.openMs])
            .toEqual([before.state, before.failuresInWindow, before.callsInWindow, before.openMs]);
        expect(externalExecute).not.toHaveBeenCalled();
    });

    it('재차단으로 늘어난 차단 — 늘어난 값이 실린다', async () => {
        openCircuit();
        now = T0 + TOOL_CIRCUIT.OPEN_MS;
        externalExecute.mockResolvedValueOnce({ content: [{ type: 'text', text: 'still broken (503)' }], isError: true });
        const probe = await dispatchTool(TOOL, {}, USER, deps); // 반개방 — 실제로 부르고 실패 → 재차단
        expect(probe.denial).toBeUndefined();
        const r = await dispatchTool(TOOL, {}, USER, deps);
        const reopened = Math.min(TOOL_CIRCUIT.OPEN_MS * TOOL_CIRCUIT.OPEN_BACKOFF_FACTOR, TOOL_CIRCUIT.OPEN_MS_MAX);
        expect(r.denial).toEqual({ kind: 'circuit', retryAfterMs: reopened });
    });

    it('일반 실패에는 표지가 없다', async () => {
        externalExecute.mockResolvedValueOnce({ content: [{ type: 'text', text: 'upstream timeout (503)' }], isError: true });
        const r = await dispatchTool(TOOL, {}, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.denial).toBeUndefined();
    });

    it('내장 도구가 다른 종류 거절에 남은 시간을 붙여도 옮기지 않는다 — 서킷 차단만 남은 시간을 가진다', async () => {
        builtinResult = { content: [{ type: 'text', text: '막힘' }], isError: true, denial: { kind: 'ssrf', retryAfterMs: 60_000 } };
        const r = await dispatchTool('fake_builtin', {}, USER, deps);
        expect(r.denial).toEqual({ kind: 'ssrf' });
    });
});

describe('표지 옮기기 규칙(tool-denial)', () => {
    it.each([
        [{ kind: 'circuit', retryAfterMs: 0 }, 0],
        [{ kind: 'circuit', retryAfterMs: 300_000 }, 300_000],
        [{ kind: 'circuit' }, undefined],
        [{ kind: 'circuit', retryAfterMs: -1 }, undefined],
        [{ kind: 'circuit', retryAfterMs: 0.5 }, undefined],
        [{ kind: 'circuit', retryAfterMs: Number.POSITIVE_INFINITY }, undefined],
        [{ kind: 'circuit', retryAfterMs: '60000' as unknown as number }, undefined],
        [{ kind: 'role', retryAfterMs: 60_000 }, undefined],
    ] as const)('%j → %s', (denial, expected) => {
        expect(denialRetryAfterMs(denial)).toBe(expected);
        expect(copyToolPolicyDenial(denial)).toEqual(expected === undefined ? { kind: denial.kind } : { kind: denial.kind, retryAfterMs: expected });
    });

    it('종류와 남은 시간 말고는 옮기지 않는다', () => {
        const odd = { kind: 'circuit', retryAfterMs: 1_000, by: 'server', reason: 'x' } as unknown as Parameters<typeof copyToolPolicyDenial>[0];
        expect(copyToolPolicyDenial(odd)).toEqual({ kind: 'circuit', retryAfterMs: 1_000 });
    });
});
