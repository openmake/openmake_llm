/**
 * mcp_call — 서버는 있는데 그 서버에 없는 도구를 부르면, 실행기·인자 검사 전에 그 서버의 도구 이름을 돌려준다(2026-12-19).
 *
 * 운영(v1.191.1, 채팅): 모델이 `desktop-commander` 서버의 없는 도구 `execute_command` 를 불렀다. 첫 호출은 셸 글자 때문에
 * "도구 인자 차단" 이 먼저 나와 원인을 잘못 읽었고, 다음 호출은 후보 없는 "외부 도구를 찾을 수 없습니다" 만 받아 포기했다.
 * 실제 명령 실행 도구는 `start_process` 다. 이름을 대신 고르지 않는다(목록만).
 * 셸 글자 규칙(tool-execution-guard)은 바꾸지 않는다 — 있는 도구의 셸 글자 명령은 종전대로 막힌다(사용자 결정).
 */
jest.mock('../../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));

import { ToolRouter } from '../tool-router';
import { mcpMetaTools } from '../mcp-meta-tools';
import { UserMCPPool } from '../user-pool';
import type { ExternalMCPClient } from '../external-client';
import { auditSecurityEvent } from '../../../security/security-audit';
import { executeToolSecurely } from '../../../tool-contract/tool-execution-guard';
import type { MCPTool, MCPToolResult } from '../../../tool-contract/types';

const pool = new UserMCPPool();
jest.mock('../user-pool', () => ({ ...jest.requireActual('../user-pool'), getUserMCPPool: () => pool }));
jest.mock('../lifecycle-supervisor', () => ({ getLifecycleSupervisor: () => ({ ensureUserServers: jest.fn() }) }));
let router: ToolRouter;
jest.mock('../unified-client', () => ({ getUnifiedMCPClient: () => ({ getToolRouter: () => router }) }));

const audit = auditSecurityEvent as jest.Mock;
const mcpCall = mcpMetaTools.find((t) => t.tool.name === 'mcp_call')!.handler;
const textOf = (r: MCPToolResult): string => r.content.map((c) => ('text' in c ? c.text : '')).join('');
const ctx = { userId: '3', role: 'user' as const };
const tool = (name: string): MCPTool => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });
const DC_TOOLS = ['get_config', 'read_file', 'write_file', 'start_process', 'read_process_output', 'kill_process'];

function fakeClient(serverId: string, name: string, tools: string[], opts: { allowlist?: string[] } = {}) {
    const callTool = jest.fn(async (n: string) => ({ content: [{ type: 'text' as const, text: `ran ${n}` }] }));
    const client = {
        getStatus: () => ({ serverId, serverName: name, status: 'connected', toolCount: tools.length }),
        getTools: () => tools.map(tool),
        getConfig: () => ({ id: serverId, name, transport_type: 'stdio', ...(opts.allowlist ? { tool_allowlist: opts.allowlist } : {}) }),
        isAwaitingInput: () => false,
        callTool,
        disconnect: jest.fn(async () => undefined),
    };
    pool.add('3', serverId, client as unknown as ExternalMCPClient);
    return client;
}

describe('mcp_call — 서버에 없는 도구', () => {
    beforeEach(async () => {
        await pool.closeAll();
        audit.mockClear();
        router = new ToolRouter({ userPool: pool });
    });

    it('없는 도구는 실행·인자 검사 없이 그 서버의 도구 이름 목록을 돌려준다(셸 글자가 있어도 인자 차단이 먼저 나오지 않는다)', async () => {
        const dc = fakeClient('mcp_3_dc', 'desktop-commander', DC_TOOLS);
        const r = await mcpCall({ server: 'desktop-commander', tool: 'execute_command', args: { command: 'cd /tmp && python3 make.py' } }, ctx);
        const out = textOf(r);
        expect(r.isError).toBe(true);
        expect(out).toContain("'desktop-commander' 서버에서 'execute_command' 도구를 찾을 수 없습니다");
        for (const t of DC_TOOLS) expect(out).toContain(t);
        expect(out).not.toContain('차단된 도구 인자');
        expect(dc.callTool).not.toHaveBeenCalled();
        await new Promise((res) => setImmediate(res));
        expect(audit).not.toHaveBeenCalled();
    });

    it('카탈로그 allowlist 로 자동 노출에서 뺀 도구도 목록에 넣는다(mcp_call 로는 부를 수 있다)', async () => {
        fakeClient('mcp_3_dc', 'desktop-commander', DC_TOOLS, { allowlist: ['read_file'] });
        const out = textOf(await mcpCall({ server: 'desktop-commander', tool: 'execute_command', args: {} }, ctx));
        expect(out).toContain('start_process');
        expect(out).toContain('kill_process');
    });

    it('전역 서버의 없는 도구도 그 서버의 도구 이름을 돌려준다', async () => {
        const exec = jest.fn();
        router.registerExternalTools('srv-global', 'everything', [tool('echo'), tool('add')], exec);
        const r = await mcpCall({ server: 'everything', tool: 'sum', args: {} }, ctx);
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain("'everything' 서버에서 'sum' 도구를 찾을 수 없습니다");
        expect(textOf(r)).toContain('echo, add');
        expect(exec).not.toHaveBeenCalled();
    });

    it('있는 도구는 종전대로 실행한다', async () => {
        const dc = fakeClient('mcp_3_dc', 'desktop-commander', DC_TOOLS);
        const r = await mcpCall({ server: 'desktop-commander', tool: 'read_file', args: { offset: 0 } }, ctx);
        expect(textOf(r)).toBe('ran read_file');
        expect(dc.callTool).toHaveBeenCalledTimes(1);
    });

    it('별칭 해석으로 이어지는 이름은 없는 것으로 치지 않는다(실행 경로가 해석한다)', async () => {
        // `desktop-commander::execute_command` 는 이 서버에 없지만, 확장 접두가 붙은 서버의 같은 도구로 유일하게 해석된다.
        const dc = fakeClient('mcp_3_dc', 'desktop-commander', DC_TOOLS);
        const ext = fakeClient('mcp_3_ext', 'myext-desktop-commander', ['execute_command']);
        const r = await mcpCall({ server: 'desktop-commander', tool: 'execute_command', args: {} }, ctx);
        expect(textOf(r)).toBe('ran execute_command');
        expect(ext.callTool).toHaveBeenCalledTimes(1);
        expect(dc.callTool).not.toHaveBeenCalled();
    });

    it('서버가 없으면 종전 문구', async () => {
        const r = await mcpCall({ server: 'nope', tool: 'x', args: {} }, ctx);
        expect(textOf(r)).toBe("서버 'nope' 를 찾을 수 없습니다.");
    });
});

describe('직접 호출(서버::도구)의 없는 도구 — Base 디스패처 not-found 에도 그 서버의 도구 이름', () => {
    beforeEach(async () => {
        await pool.closeAll();
        router = new ToolRouter({ userPool: pool });
    });

    it('에이전트 작업·채팅의 직접 호출 경로도 같은 서버의 도구 이름을 받는다(실행하지 않는다)', async () => {
        const dc = fakeClient('mcp_3_dc', 'desktop-commander', DC_TOOLS);
        const r = await router.executeTool('desktop-commander::execute_command', {}, ctx);
        const out = textOf(r);
        expect(r.isError).toBe(true);
        expect(r.errorCategory).toBe('not_found');
        expect(out).toContain('외부 도구를 찾을 수 없습니다: desktop-commander::execute_command');
        expect(out).toContain(`'desktop-commander' 서버의 도구(${DC_TOOLS.length}개)`);
        expect(out).toContain('start_process');
        expect(dc.callTool).not.toHaveBeenCalled();
    });
});

describe('셸 글자 규칙은 바꾸지 않는다(범위 변경 2026-12-19 — B 하지 않음)', () => {
    beforeEach(async () => {
        await pool.closeAll();
        audit.mockClear();
        router = new ToolRouter({ userPool: pool });
    });

    it('있는 도구(start_process)에 셸 글자가 든 명령은 종전대로 막힌다 — 실행하지 않고 차단 감사', async () => {
        const dc = fakeClient('mcp_3_dc', 'desktop-commander', DC_TOOLS);
        const r = await mcpCall({ server: 'desktop-commander', tool: 'start_process', args: { command: 'ls | head' } }, ctx);
        expect(r.isError).toBe(true);
        // 첫 줄(차단 머리)은 종전 그대로 — 둘째 줄의 규칙 안내는 2026-12-19 추가(tool-execution-guard-block-guidance.test)
        expect(textOf(r).split('\n')[0]).toBe('차단된 도구 인자: command (도구: desktop-commander::start_process) — 위험한 패턴 감지 [shell]');
        expect(dc.callTool).not.toHaveBeenCalled();
        await new Promise((res) => setImmediate(res));
        expect(audit.mock.calls[0][0]).toMatchObject({ action: 'security.tool_args_blocked', details: { reason: 'shell', key: 'command' } });
    });

    it('직접 호출은 보안 실행기가 디스패처보다 먼저라, 없는 도구여도 셸 글자가 있으면 인자 차단이 먼저 난다(종전 그대로)', async () => {
        fakeClient('mcp_3_dc', 'desktop-commander', DC_TOOLS);
        const name = 'desktop-commander::execute_command';
        const r = await executeToolSecurely((n, a, c) => router.executeTool(n, a, c), name, { command: 'ls | head' }, ctx, { deepArgScan: true });
        expect(textOf(r)).toContain('[shell]');
        expect(textOf(r)).not.toContain('서버의 도구');
    });
});
