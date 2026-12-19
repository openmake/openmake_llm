/**
 * 작업 경로 runTool 의 서킷 차단 표지(2026-12-19) — 실제 보안 실행기 → 디스패처를 지난 결과의 denial(circuit)을 onDenial 로 넘기고,
 * 스텝 표지는 {deniedPolicy:'circuit'} 다(작업 화면·채팅 작업 카드가 "일시 차단 · 사유"로 보인다).
 * 돌려주는 글(모델에게 가는 글)은 onDenial 유무와 상관없이 같다. 서킷을 여는 실패·닫힌 서킷의 일반 실패에는 남지 않는다.
 */
const logAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../AuditService', () => ({ getAuditService: () => ({ logAudit }) }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../tool-result-truncation-recorder', () => ({ recordToolResultTruncation: () => undefined }));

import { runTool } from '../task-steps';
import { policyStepDenial } from '../step-denial';
import { dispatchTool, type DispatchDeps, type ExternalToolDispatch } from '../../../tool-contract/tool-dispatch';
import { executeToolSecurely } from '../../../tool-contract/tool-execution-guard';
import { __resetCircuitsForTest, recordToolResult } from '../../../tool-contract/tool-health';
import type { MCPToolResult, ToolPolicyDenial, UserContext } from '../../../tool-contract/types';
import type { ToolRuntime } from '../../../runtime-ports/tool-runtime';
import { TOOL_CIRCUIT } from '../../../config/tool-health';

const externalExecute = jest.fn(async (): Promise<MCPToolResult | undefined> => ({ content: [{ type: 'text', text: 'ext ok' }] }));
const external: ExternalToolDispatch = { execute: externalExecute, knownToolNames: async () => [] };
const deps: DispatchDeps = { builtInTools: () => [], external };
/** 작업 경로의 런타임 포트와 같은 조립 — 보안 실행기 → 디스패처 */
const mcp = { executeTool: (n: string, a: Record<string, unknown>, c: UserContext) => executeToolSecurely((nn, aa, cc) => dispatchTool(nn, aa, cc, deps), n, a, c) } as unknown as ToolRuntime;
const USER: UserContext = { userId: 'u1', role: 'user' };
const TOOL = 'srv::search';
const failure = (text: string): MCPToolResult => ({ content: [{ type: 'text', text }], isError: true });

async function call() {
    const denials: ToolPolicyDenial[] = [];
    const withCb = await runTool(mcp, TOOL, {}, USER, undefined, undefined, undefined, undefined, (d) => denials.push(d));
    const without = await runTool(mcp, TOOL, {}, USER);
    return { denials, withCb, without };
}

beforeEach(() => {
    externalExecute.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'ext ok' }] });
    __resetCircuitsForTest();
});

describe('runTool — 서킷 차단', () => {
    it('서킷이 열린 도구 → circuit, 부르지 않고 글은 종전 그대로, 스텝 표지는 {deniedPolicy:circuit, deniedRetryAfterMs}(시계 고정)', async () => {
        let now = 1_700_000_000_000;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            for (let i = 0; i < Math.max(TOOL_CIRCUIT.FAILURE_THRESHOLD, TOOL_CIRCUIT.MIN_CALLS); i++) recordToolResult(TOOL, false, 'provider');
            now += 30_000; // 차단 30초 뒤에 부른다
            const r = await call();
            expect(externalExecute).not.toHaveBeenCalled();
            // 남은 차단 시간은 막힌 순간 기준 — 종류와 함께 onDenial 까지 간다
            expect(r.denials).toEqual([{ kind: 'circuit', retryAfterMs: TOOL_CIRCUIT.OPEN_MS - 30_000 }]);
            expect(r.withCb).toMatch(/^Error: /);
            expect(r.withCb).toBe(r.without);
            expect(r.withCb).not.toContain(String(TOOL_CIRCUIT.OPEN_MS - 30_000)); // 모델에게 가는 글에는 시간을 넣지 않는다
            expect(policyStepDenial(r.denials[0])).toEqual({ deniedPolicy: 'circuit', deniedRetryAfterMs: TOOL_CIRCUIT.OPEN_MS - 30_000 });
        } finally {
            clock.mockRestore();
        }
    });

    it('서킷을 여는 실패들(실행한 호출)에는 넘기지 않는다 — 그 뒤 호출부터 circuit', async () => {
        externalExecute.mockResolvedValue(failure('upstream unavailable (503)'));
        const denials: ToolPolicyDenial[] = [];
        for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD; i++) {
            await runTool(mcp, TOOL, {}, USER, undefined, undefined, undefined, undefined, (d) => denials.push(d));
        }
        expect(denials).toEqual([]);
        await runTool(mcp, TOOL, {}, USER, undefined, undefined, undefined, undefined, (d) => denials.push(d));
        expect(denials).toEqual([{ kind: 'circuit', retryAfterMs: expect.any(Number) }]);
    });
});

describe('스텝 표지 — 남은 차단 시간은 서킷 차단의 0 이상 정수만(tool-contract/tool-denial 한 규칙)', () => {
    it.each([
        [{ kind: 'circuit', retryAfterMs: 0 }, { deniedPolicy: 'circuit', deniedRetryAfterMs: 0 }],
        [{ kind: 'circuit', retryAfterMs: 600_000 }, { deniedPolicy: 'circuit', deniedRetryAfterMs: 600_000 }],
        [{ kind: 'circuit' }, { deniedPolicy: 'circuit' }],
        [{ kind: 'circuit', retryAfterMs: -1 }, { deniedPolicy: 'circuit' }],
        [{ kind: 'circuit', retryAfterMs: 1.5 }, { deniedPolicy: 'circuit' }],
        [{ kind: 'circuit', retryAfterMs: Number.NaN }, { deniedPolicy: 'circuit' }],
        [{ kind: 'hook', retryAfterMs: 60_000 }, { deniedPolicy: 'hook' }], // 정책 거절에는 풀리는 시각이 없다
    ] as Array<[ToolPolicyDenial, unknown]>)('%j → %j', (denial, step) => {
        expect(policyStepDenial(denial)).toEqual(step);
    });
});
