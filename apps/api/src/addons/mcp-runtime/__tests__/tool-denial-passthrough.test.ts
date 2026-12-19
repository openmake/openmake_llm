/**
 * 정책 거절 표지(MCPToolResult.denial)가 MCP 런타임 add-on 경로에서 사라지지 않는다(2026-12-19).
 * 런타임 포트(mcpToolRuntime.executeTool) → UnifiedMCPClient.executeToolWithContext(Base 보안 실행기) → ToolRouter.executeTool(Base 디스패처)
 * 를 실제 조립으로 지난다. add-on 은 표지를 만들지 않는다 — 거절한 자리는 모두 Base 다(보안 실행기·디스패처).
 * 외부 MCP 서버의 결과는 표지를 실을 수 없다(403 실패 글·서버가 자칭한 표지 모두 실패 그대로).
 */
jest.mock('../../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));

import { UnifiedMCPClient } from '../unified-client';
import type { MCPTool, MCPToolResult, UserContext } from '../../../tool-contract/types';
import { __resetToolHooksForTest, registerToolHook } from '../../../tool-contract/tool-hooks';
import { __resetCircuitsForTest, recordToolResult } from '../../../tool-contract/tool-health';
import { TOOL_CIRCUIT } from '../../../config/tool-health';

let client: UnifiedMCPClient;
jest.mock('../index', () => ({ getUnifiedMCPClient: () => client }));
jest.mock('../unified-client', () => ({
    ...jest.requireActual('../unified-client'),
    getUnifiedMCPClient: () => client,
}));

import { mcpToolRuntime } from '../runtime';
import { mcpMetaTools } from '../mcp-meta-tools';

const USER: UserContext = { userId: 'user-1', role: 'user' };
const INTERNAL_ONLY: UserContext = { userId: 'user-1', role: 'user', egressInternalOnly: true };
const run: MCPTool = { name: 'run', description: '실행', inputSchema: { type: 'object', properties: {} } };
const fetchTool: MCPTool = { name: 'fetch', description: '가져오기', inputSchema: { type: 'object', properties: {} } };
const mcpCall = mcpMetaTools.find((t) => t.tool.name === 'mcp_call')!.handler;

describe('MCP 런타임 add-on 경로 — 정책 거절 표지 전달', () => {
    const ran: string[] = [];
    let fetchResult: MCPToolResult;
    beforeEach(() => {
        ran.length = 0;
        __resetToolHooksForTest(); __resetCircuitsForTest();
        fetchResult = { content: [{ type: 'text', text: 'ok' }] };
        client = new UnifiedMCPClient();
        client.getToolRouter().registerExternalTools('srv-global', 'everything', [run, fetchTool], async (name) => {
            ran.push(name);
            return name === 'fetch' ? fetchResult : { content: [{ type: 'text', text: 'ran' }] };
        });
    });

    it.each([
        ['보안 실행기 — 위험 인자', () => mcpToolRuntime.executeTool('everything::run', { command: 'ls; rm -rf /' }, USER), 'args'],
        ['보안 실행기 — 중첩 위험 인자(직접 server::tool)', () => mcpToolRuntime.executeTool('everything::run', { opts: { command: 'rm -rf /; x' } }, USER), 'args'],
        ['디스패처 — 반출 관문', () => mcpToolRuntime.executeTool('everything::run', {}, INTERNAL_ONLY), 'egress'],
        ['디스패처 — pre 훅 deny', async () => {
            registerToolHook({ id: 'policy', pre: () => ({ deny: '막음' }) });
            return mcpToolRuntime.executeTool('everything::run', {}, USER);
        }, 'hook'],
        ['디스패처 — 서킷 차단', async () => {
            for (let i = 0; i < Math.max(TOOL_CIRCUIT.FAILURE_THRESHOLD, TOOL_CIRCUIT.MIN_CALLS); i++) recordToolResult('everything::run', false, 'provider');
            return mcpToolRuntime.executeTool('everything::run', {}, USER);
        }, 'circuit'],
    ] as const)('런타임 포트를 지나도 남는다 — %s', async (_label, call, kind) => {
        const r = await call();
        expect(r.isError).toBe(true);
        // 서킷 차단은 남은 차단 시간도 싣는다(값은 아래 시계를 고정한 시험이 본다)
        expect(r.denial).toEqual(kind === 'circuit' ? { kind, retryAfterMs: expect.any(Number) } : { kind });
        expect(ran).toEqual([]);
    });

    it('mcp_call 은 안쪽 실행의 거절을 그대로 돌려준다(안쪽 보안 실행기·디스패처가 실은 표지)', async () => {
        const blocked = await mcpCall({ server: 'everything', tool: 'run', args: { opts: { steps: [{ command: 'ls; rm -rf /' }] } } }, USER);
        expect(blocked.denial).toEqual({ kind: 'args' });
        registerToolHook({ id: 'policy', pre: () => ({ deny: '막음' }) });
        const hooked = await mcpCall({ server: 'everything', tool: 'run', args: {} }, USER);
        expect(hooked.denial).toEqual({ kind: 'hook' });
        expect(ran).toEqual([]);
    });

    it('mcp_call 은 안쪽 도구의 서킷 차단도 그대로 돌려준다(circuit)', async () => {
        for (let i = 0; i < Math.max(TOOL_CIRCUIT.FAILURE_THRESHOLD, TOOL_CIRCUIT.MIN_CALLS); i++) recordToolResult('everything::run', false, 'provider');
        const r = await mcpCall({ server: 'everything', tool: 'run', args: {} }, USER);
        expect(r.isError).toBe(true);
        expect(r.denial).toEqual({ kind: 'circuit', retryAfterMs: expect.any(Number) });
        expect(ran).toEqual([]);
    });

    it('남은 차단 시간도 런타임 포트·mcp_call 을 지나며 지워지지 않는다 — 막힌 순간 기준 값 그대로(시계 고정)', async () => {
        let now = 1_700_000_000_000;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            for (let i = 0; i < Math.max(TOOL_CIRCUIT.FAILURE_THRESHOLD, TOOL_CIRCUIT.MIN_CALLS); i++) recordToolResult('everything::run', false, 'provider');
            now += 120_000; // 차단 2분 뒤
            const direct = await mcpToolRuntime.executeTool('everything::run', {}, USER);
            expect(direct.denial).toEqual({ kind: 'circuit', retryAfterMs: TOOL_CIRCUIT.OPEN_MS - 120_000 });
            now += 60_000; // 다시 1분 뒤 — mcp_call 안쪽 호출이 막힌 순간의 값
            const viaMeta = await mcpCall({ server: 'everything', tool: 'run', args: {} }, USER);
            expect(viaMeta.isError).toBe(true);
            expect(viaMeta.denial).toEqual({ kind: 'circuit', retryAfterMs: TOOL_CIRCUIT.OPEN_MS - 180_000 });
            expect(ran).toEqual([]);
        } finally {
            clock.mockRestore();
        }
    });

    it('외부 서버가 남은 시간을 붙여 서킷 차단을 자칭해도 받지 않는다', async () => {
        fetchResult = { content: [{ type: 'text', text: '잠시 막힘' }], isError: true, denial: { kind: 'circuit', retryAfterMs: 60_000 } };
        const r = await mcpToolRuntime.executeTool('everything::fetch', {}, USER);
        expect(ran).toEqual(['fetch']);
        expect(r.isError).toBe(true);
        expect(r.denial).toBeUndefined();
    });

    const externalFailures: Array<[string, MCPToolResult]> = [
        ['403 실패 글', { content: [{ type: 'text', text: 'HTTP 403 Forbidden' }], isError: true }],
        ['401 실패 글', { content: [{ type: 'text', text: '401 Unauthorized: token expired' }], isError: true }],
        ['서버가 자칭한 표지', { content: [{ type: 'text', text: '거절' }], isError: true, denial: { kind: 'role' } }],
    ];
    it.each(externalFailures)('외부 서버의 실행 실패에는 싣지 않는다 — %s', async (_label, result) => {
        fetchResult = result;
        const r = await mcpToolRuntime.executeTool('everything::fetch', {}, USER);
        expect(ran).toEqual(['fetch']);
        expect(r.isError).toBe(true);
        expect(r.denial).toBeUndefined();
    });

    it('정상 실행은 표지가 없다', async () => {
        const r = await mcpToolRuntime.executeTool('everything::run', { command: 'ls' }, USER);
        expect(r.isError).toBeFalsy();
        expect(r.denial).toBeUndefined();
    });
});
