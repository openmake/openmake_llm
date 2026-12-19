/**
 * 내장 전용 런타임(MCP add-on 없음)도 정책 거절 표지(MCPToolResult.denial)를 그대로 돌려준다(2026-12-19).
 * 포트 → 보안 실행기 → 디스패처 → 실제 내장 도구(extract_webpage — SSRF 가드)를 실제 조립으로 지난다(주소가 IP 숫자라 네트워크를 쓰지 않는다).
 */
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../../security/security-audit', () => ({
    ...jest.requireActual('../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
const handler = jest.fn(async () => ({ content: [{ type: 'text', text: 'ran' }] }));
jest.mock('../../tools/builtin-tools', () => {
    const { extractWebpageTool } = jest.requireActual('../../tools/web-search/tools');
    const fake = (name: string) => ({ tool: { name, description: 'd', inputSchema: { type: 'object', properties: {} } }, handler });
    // ops_metrics 는 관리자 전용 내장 도구다(config/ops-metrics BUILTIN_TOOL_REQUIRED_ROLE) — 역할 게이트는 이름으로 판정한다
    return { getBuiltInTools: () => [extractWebpageTool, fake('fake_tool'), fake('ops_metrics')] };
});

import { getToolRuntime, resetToolRuntime } from '../tool-runtime';
import type { UserContext } from '../../tool-contract/types';

const USER: UserContext = { userId: 'u1', role: 'user' };

beforeEach(() => { resetToolRuntime(); handler.mockClear(); });

describe('BUILTIN_ONLY_RUNTIME.executeTool — 정책 거절 표지', () => {
    it.each([
        ['SSRF 가드(extract_webpage, 내부 주소)', 'extract_webpage', { url: 'http://127.0.0.1:52416/health' }, USER, 'ssrf'],
        ['역할 게이트(관리자 전용 도구)', 'ops_metrics', {}, USER, 'role'],
        ['반출 관문(내부 전용 문맥)', 'extract_webpage', { url: 'https://example.com/' }, { ...USER, egressInternalOnly: true }, 'egress'],
        ['보안 실행기(작업 폴더 밖 경로)', 'fake_tool', { path: '/opt/elsewhere/plan.txt' }, USER, 'args'],
    ] as const)('%s', async (_label, name, args, ctx, kind) => {
        const r = await getToolRuntime().executeTool(name, { ...args }, ctx);
        expect(r.isError).toBe(true);
        expect(r.denial).toEqual({ kind });
        expect(handler).not.toHaveBeenCalled();
        // 내부 전용 분류 필드는 보안 실행기가 지운다(종전 그대로) — 표지만 소비자에게 간다
        expect(r.errorCategory).toBeUndefined();
    });

    it('정상 실행은 표지가 없다', async () => {
        const r = await getToolRuntime().executeTool('fake_tool', {}, USER);
        expect(r.isError).toBeFalsy();
        expect(r.denial).toBeUndefined();
    });
});
