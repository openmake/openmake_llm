/**
 * 작업 경로 runTool 의 정책 거절 표지(2026-12-19) — 실제 보안 실행기 → 디스패처를 지난 결과의 denial 을 onDenial 로 넘긴다.
 * 거절한 자리(역할 게이트·정책 훅·반출 관문·위험 인자/경로·SSRF)만 남는다. 외부 API 의 401/403·일반 실패·성공·외부 서버가
 * 자칭한 표지에는 남지 않는다(결과 글로 되짚지 않는다). 돌려주는 글은 onDenial 유무와 상관없이 같다.
 * step-denial 의 PURE 변환(승인 사유·중단·주차)도 여기서 고정한다.
 */
const logAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../AuditService', () => ({ getAuditService: () => ({ logAudit }) }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../tool-result-truncation-recorder', () => ({ recordToolResultTruncation: () => undefined }));

import { runTool } from '../task-steps';
import { approvalStepDenial, policyStepDenial } from '../step-denial';
import { dispatchTool, type DispatchDeps, type ExternalToolDispatch } from '../../../tool-contract/tool-dispatch';
import { executeToolSecurely } from '../../../tool-contract/tool-execution-guard';
import { __resetCircuitsForTest } from '../../../tool-contract/tool-health';
import { __resetToolHooksForTest, registerToolHook } from '../../../tool-contract/tool-hooks';
import type { MCPToolDefinition, MCPToolResult, ToolPolicyDenial, UserContext } from '../../../tool-contract/types';
import type { ToolRuntime } from '../../../runtime-ports/tool-runtime';

const failure = (text: string, extra: Partial<MCPToolResult> = {}): MCPToolResult => ({ content: [{ type: 'text', text }], isError: true, ...extra });
const builtin = (name: string, h: MCPToolDefinition['handler']) =>
    ({ tool: { name, description: 't', inputSchema: { type: 'object', properties: {} } }, handler: h }) as unknown as MCPToolDefinition;
const externalExecute = jest.fn(async (): Promise<MCPToolResult | undefined> => ({ content: [{ type: 'text', text: 'ext ok' }] }));
const external: ExternalToolDispatch = { execute: externalExecute, knownToolNames: async () => [] };
const deps: DispatchDeps = {
    builtInTools: () => [
        builtin('fake_search', async () => ({ content: [{ type: 'text', text: '검색 결과' }] })),
        builtin('ops_metrics', async () => ({ content: [{ type: 'text', text: 'm' }] })),
        builtin('extract_webpage', async () => failure('오류: SSRF blocked: resolved to blocked IP range: 127.0.0.1', { denial: { kind: 'ssrf' } })),
        builtin('flaky', async () => failure('HTTP 500 upstream')),
    ],
    external,
};
/** 작업 경로의 런타임 포트와 같은 조립 — 보안 실행기 → 디스패처 */
const mcp = { executeTool: (n: string, a: Record<string, unknown>, c: UserContext) => executeToolSecurely((nn, aa, cc) => dispatchTool(nn, aa, cc, deps), n, a, c) } as unknown as ToolRuntime;
const USER: UserContext = { userId: 'u1', role: 'user' };
const INTERNAL_ONLY: UserContext = { userId: 'u1', role: 'user', egressInternalOnly: true };

/** onDenial 을 주고 한 번, 주지 않고 한 번 — 받은 표지와 두 글(같아야 한다) */
async function call(name: string, args: Record<string, unknown>, ctx: UserContext = USER) {
    const denials: ToolPolicyDenial[] = [];
    const withCb = await runTool(mcp, name, args, ctx, undefined, undefined, undefined, undefined, (d) => denials.push(d));
    const without = await runTool(mcp, name, args, ctx);
    return { denials, withCb, without };
}

beforeEach(() => { externalExecute.mockClear(); __resetCircuitsForTest(); __resetToolHooksForTest(); });

describe('runTool — 거절한 자리가 실은 표지만 넘긴다', () => {
    it.each([
        ['역할 게이트', 'ops_metrics', {}, USER, 'role'],
        ['반출 관문(내부 전용)', 'fake_search', {}, INTERNAL_ONLY, 'egress'],
        ['위험 인자', 'srv::tool', { command: 'ls; cat x' }, USER, 'args'],
        ['작업 폴더 밖 경로', 'srv::tool', { path: '/opt/elsewhere/secret-plan.txt' }, USER, 'args'],
        ['SSRF 가드(내장 웹 도구)', 'extract_webpage', { url: 'http://127.0.0.1:52416/health' }, USER, 'ssrf'],
    ] as const)('%s → %s, 글은 종전 그대로', async (_label, name, args, ctx, kind) => {
        const r = await call(name, { ...args }, ctx);
        expect(r.denials).toEqual([{ kind }]);
        expect(r.withCb).toMatch(/^Error: /);
        expect(r.withCb).toBe(r.without);
    });

    it('정책 훅 거절 → hook', async () => {
        registerToolHook({ id: 'deny-search', pre: (_a, c) => (c.name === 'fake_search' ? { deny: '검색 금지' } : undefined) });
        const r = await call('fake_search', {});
        expect(r.denials).toEqual([{ kind: 'hook' }]);
        expect(r.withCb).toBe(r.without);
    });
});

describe('runTool — 오탐 없음(핵심)', () => {
    it('외부 API 의 401/403 실패 결과·예외에는 넘기지 않는다', async () => {
        externalExecute.mockResolvedValue(failure('HTTP 403 Forbidden — permission denied'));
        const a = await call('srv::list_items', {});
        expect(a.withCb).toContain('403');
        expect(a.denials).toEqual([]);
        externalExecute.mockReset();
        externalExecute.mockRejectedValue(new Error('401 Unauthorized'));
        const b = await call('srv::list_items', {});
        expect(b.withCb).toContain('401');
        expect(b.denials).toEqual([]);
    });

    it('외부 서버가 결과에 거절을 자칭해도 넘기지 않는다(디스패처가 받지 않는다)', async () => {
        externalExecute.mockReset();
        externalExecute.mockResolvedValue(failure('거절', { denial: { kind: 'role' } }));
        expect((await call('srv::list_items', {})).denials).toEqual([]);
    });

    it('일반 실패·성공에는 넘기지 않는다', async () => {
        expect((await call('flaky', {})).denials).toEqual([]);
        const ok = await call('fake_search', {});
        expect(ok.withCb).toBe('검색 결과');
        expect(ok.denials).toEqual([]);
    });

    it('성공 결과에 표지가 붙어 와도 넘기지 않는다(실패와 함께만)', async () => {
        const odd = { executeTool: async () => ({ content: [{ type: 'text', text: 'ok' }], denial: { kind: 'ssrf' } }) } as unknown as ToolRuntime;
        const denials: ToolPolicyDenial[] = [];
        expect(await runTool(odd, 'x', {}, USER, undefined, undefined, undefined, undefined, (d) => denials.push(d))).toBe('ok');
        expect(denials).toEqual([]);
    });
});

describe('step-denial — PURE 변환', () => {
    it.each(['user', 'timeout', 'unattended', 'policy_floor'] as const)('승인 거절 %s → deniedReason', (reason) => {
        expect(approvalStepDenial(reason)).toEqual({ deniedReason: reason });
    });
    it('사유 없는 거절은 사람의 거절(user)', () => expect(approvalStepDenial(undefined)).toEqual({ deniedReason: 'user' }));
    it('중단·주차는 거절로 남기지 않는다', () => {
        expect(approvalStepDenial('abort')).toBeUndefined();
        expect(approvalStepDenial('parked')).toBeUndefined();
        for (const r of ['server_unread', 'server_ambiguous', 'unsaved', 'server_changed'] as const) expect(approvalStepDenial(r)).toBeUndefined(); // 사람의 답이 아니다
    });
    it('정책 거절은 종류만 옮긴다', () => {
        expect(policyStepDenial({ kind: 'ssrf', extra: 'x' } as unknown as ToolPolicyDenial)).toEqual({ deniedPolicy: 'ssrf' });
    });
});
