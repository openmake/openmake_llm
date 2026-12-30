/**
 * 별칭 이름으로 부른 외부 도구도 `서버::도구` 와 같은 깊이로 인자를 검사한다(2026-12-19, 앞 건 보고서 §8-3).
 *
 * 종전 `executeToolWithContext` 는 `deepArgScan: name.includes('::')` 라서, 외부 스킬 표기 `mcp__<키>__<도구>`
 * (플러그인 꼴 `mcp__plugin_<확장>_<키>__<도구>` 포함)로 부르면 최상위 인자만 보고 중첩 인자는 보지 않았다 —
 * 같은 중첩 위반이 `서버::도구` 로는 막히고 별칭으로는 실행됐다. 외부 이름·별칭 꼴이면 해석됐는지와 상관없이 깊이 검사한다.
 * 감사도 해석된 실제 이름(외부 도구)으로 남는다(종전: 별칭 이름이 내장 도구로 기록됐다).
 */
const logAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));

import { UnifiedMCPClient } from '../unified-client';
import { auditSecurityEvent } from '../../../security/security-audit';
import { contributeBuiltInTools, resetBuiltInToolContributions } from '../../../runtime-ports/builtin-tool-contributions';
import type { MCPTool, MCPToolDefinition, MCPToolResult } from '../../../tool-contract/types';

const audit = auditSecurityEvent as jest.Mock;
const textOf = (r: MCPToolResult): string => r.content.map((c) => ('text' in c ? c.text : '')).join('');
const ctx = { userId: 'user-1', role: 'user' as const };
const run: MCPTool = { name: 'run', description: '실행', inputSchema: { type: 'object', properties: {} } };
const NESTED_VIOLATION = { opts: { command: 'rm -rf /tmp/x; echo done' } };
const flush = () => new Promise((res) => setImmediate(res));

describe('UnifiedMCPClient — 별칭 이름 호출의 중첩 인자 검사', () => {
    const calls: Array<Record<string, unknown>> = [];
    const builtinCalls: Array<Record<string, unknown>> = [];
    let client: UnifiedMCPClient;
    beforeEach(() => {
        calls.length = 0;
        builtinCalls.length = 0;
        audit.mockClear();
        logAudit.mockClear();
        resetBuiltInToolContributions();
        client = new UnifiedMCPClient();
        client.getToolRouter().registerExternalTools('srv-global', 'everything', [run], async (_name, args) => {
            calls.push(args);
            return { content: [{ type: 'text', text: 'ran' }] };
        });
    });
    afterAll(() => resetBuiltInToolContributions());

    it.each([
        ['서버::도구', 'everything::run'],
        ['mcp__<키>__<도구>', 'mcp__everything__run'],
        ['플러그인 꼴 mcp__plugin_<확장>_<키>__<도구>', 'mcp__plugin_demo_everything__run'],
    ])('%s 로 부른 같은 중첩 위반은 실행하지 않고 막는다', async (_label, name) => {
        const r = await client.executeToolWithContext(name, NESTED_VIOLATION, ctx as never);
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('차단된 도구 인자: opts.command (도구: everything::run)');
        expect(textOf(r)).toContain('[shell]');
        expect(calls).toHaveLength(0);
        await flush();
        expect(audit).toHaveBeenCalledTimes(1);
        // 감사는 해석된 실제 이름 — 외부 도구로 남는다
        expect(audit.mock.calls[0][0]).toMatchObject({
            action: 'security.tool_args_blocked', resourceId: 'everything::run', resourceType: 'mcp_external_tool',
            details: { reason: 'shell', key: 'opts.command' },
        });
        expect(JSON.stringify(audit.mock.calls[0][0])).not.toContain('rm -rf');
    });

    it('별칭으로 부른 안전한 호출은 그대로 실행되고, 호출 감사는 실제 이름(외부 도구)으로 남는다', async () => {
        const r = await client.executeToolWithContext('mcp__everything__run', { opts: { command: 'ls' } }, ctx as never);
        expect(r.isError).toBeFalsy();
        expect(calls).toEqual([{ opts: { command: 'ls' } }]);
        await flush();
        const row = logAudit.mock.calls.map((c) => c[0]).find((a) => a.action === 'mcp_tool_call');
        expect(row).toMatchObject({ resourceId: 'everything::run', resourceType: 'mcp_external_tool', details: { server: 'everything', isError: false } });
    });

    it('해석되지 않는 별칭도 같은 깊이로 검사하고, 걸릴 것이 없으면 not-found(실행 없음)', async () => {
        const blocked = await client.executeToolWithContext('mcp__nothing__run', NESTED_VIOLATION, ctx as never);
        expect(blocked.denial).toEqual({ kind: 'args' });
        const r = await client.executeToolWithContext('mcp__nothing__run', { opts: { note: 'x' } }, ctx as never);
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('도구를 찾을 수 없습니다');
        expect(calls).toHaveLength(0);
    });

    it('내장 도구는 바뀌지 않는다 — 중첩 인자를 깊이 검사하지 않고(최상위만) 이름도 그대로', async () => {
        const echo: MCPToolDefinition = {
            tool: { name: 'echo_nested', description: '시험용', inputSchema: { type: 'object', properties: {} } },
            handler: async (args) => { builtinCalls.push(args); return { content: [{ type: 'text', text: 'echo' }] }; },
        };
        contributeBuiltInTools('test-addon', [echo]);
        const r = await client.executeToolWithContext('echo_nested', NESTED_VIOLATION, ctx as never);
        expect(r.isError).toBeFalsy();
        expect(builtinCalls).toEqual([NESTED_VIOLATION]);
        await flush();
        const row = logAudit.mock.calls.map((c) => c[0]).find((a) => a.action === 'mcp_tool_call');
        expect(row).toMatchObject({ resourceId: 'echo_nested', resourceType: 'mcp_builtin_tool' });
        // 최상위 위반은 종전대로 막는다
        const top = await client.executeToolWithContext('echo_nested', { command: 'a; b' }, ctx as never);
        expect(textOf(top)).toContain('차단된 도구 인자: command (도구: echo_nested)');
    });
});
