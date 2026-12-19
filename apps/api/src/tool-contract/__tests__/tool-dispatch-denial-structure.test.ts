/**
 * 정책 거절의 구조 표지 — MCPToolResult.denial (2026-12-19)
 *
 * 채팅 도구 카드가 "실패"와 "거절됨"을 가르려면 정책이 막은 호출임을 거절한 자리가 직접 실어 올려야 한다.
 * 결과 글로 되짚지 않는다 — 분류기의 permission 범주는 글 정규식이라 외부 API 의 401/403 도 잡는다(그것이 "거절됨"으로 보이면 안 된다).
 *
 * 싣는 자리: 디스패처의 역할 게이트(role)·pre 훅 deny(hook, fail-closed 예외 포함)·반출 관문(egress), 보안 실행기의 인자·경로 차단(args),
 * SSRF 가드를 쓰는 내장 웹 도구(ssrf — 도구 결과에 실어 디스패처가 이어 싣는다). 서킷 차단은 circuit(공급자 상태 — 화면은 "일시 차단").
 * 바뀌지 않아야 하는 것: 모델에게 가는 글·오류 분류·서킷 기록·감사.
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
import { __resetToolHooksForTest, registerToolHook } from '../tool-hooks';
import { executeToolSecurely } from '../tool-execution-guard';
import { TOOL_CIRCUIT } from '../../config/tool-health';

const handler = jest.fn(async (): Promise<MCPToolResult> => ({ content: [{ type: 'text', text: 'ok' }] }));
const builtin = (name: string, h: MCPToolDefinition['handler'] = handler) =>
    ({ tool: { name, description: 't', inputSchema: { type: 'object', properties: {} } }, handler: h }) as unknown as MCPToolDefinition;
const externalExecute = jest.fn(async (): Promise<MCPToolResult | undefined> => ({ content: [{ type: 'text', text: 'ext ok' }] }));
const external: ExternalToolDispatch = { execute: externalExecute, knownToolNames: async () => [] };
let extraTools: MCPToolDefinition[] = [];
const deps: DispatchDeps = { builtInTools: () => [builtin('fake_search'), builtin('ops_metrics'), ...extraTools], external };

const USER: UserContext = { userId: 'u1', role: 'user' };
const GUEST: UserContext = { userId: 'guest', role: 'guest' };
const INTERNAL_ONLY: UserContext = { userId: 'u1', role: 'user', egressInternalOnly: true };
const textOf = (r: MCPToolResult): string => (r.content ?? []).map((c) => ('text' in c ? c.text : '')).join('\n');
const failure = (text: string, extra: Partial<MCPToolResult> = {}): MCPToolResult => ({ content: [{ type: 'text', text }], isError: true, ...extra });
/** 보안 실행기 → 디스패처 — 런타임 포트의 내장 전용 구현과 같은 조립 */
const secure = (name: string, args: Record<string, unknown>, ctx: UserContext) =>
    executeToolSecurely((n, a, c) => dispatchTool(n, a, c, deps), name, args, ctx);

beforeEach(() => {
    handler.mockClear(); externalExecute.mockClear(); logAudit.mockClear();
    extraTools = [];
    __resetCircuitsForTest(); __resetToolHooksForTest();
});

describe('디스패처의 정책 거절은 종류를 싣는다', () => {
    it.each([
        ['역할 게이트 — 외부 서버 도구(user)', () => dispatchTool('Python REPL::run_python', {}, USER, deps), 'role'],
        ['역할 게이트 — 관리자 전용 내장 도구(user)', () => dispatchTool('ops_metrics', {}, USER, deps), 'role'],
        ['역할 게이트 — 손님', () => dispatchTool('Playwright Browser::browser_network_requests', {}, GUEST, deps), 'role'],
        ['반출 관문 — 내부 전용 문맥', () => dispatchTool('fake_search', {}, INTERNAL_ONLY, deps), 'egress'],
        ['pre 훅 deny', async () => {
            registerToolHook({ id: 'deny', pre: () => ({ deny: '셸 금지' }) });
            return dispatchTool('fake_search', {}, USER, deps);
        }, 'hook'],
        ['pre 훅 fail-closed 예외', async () => {
            registerToolHook({ id: 'sec', failClosed: true, pre: () => { throw new Error('boom'); } });
            return dispatchTool('srv::run', {}, USER, deps);
        }, 'hook'],
    ] as const)('%s', async (_label, call, kind) => {
        const r = await call();
        expect(r.isError).toBe(true);
        expect(r.denial).toEqual({ kind });
        expect(handler).not.toHaveBeenCalled();
        expect(externalExecute).not.toHaveBeenCalled();
        // 오류 분류는 종전 그대로(정책 거절 = permission)
        expect([r.errorCategory, r.retryable]).toEqual(['permission', false]);
    });

    it('서킷 차단은 circuit 을 싣는다 — 정책이 아니라 공급자 상태라 분류는 종전대로 provider(재시도 가능)', async () => {
        for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD + 1; i++) recordToolResult('srv::search', false, 'provider');
        const r = await dispatchTool('srv::search', {}, USER, deps);
        expect(r.isError).toBe(true);
        expect([r.errorCategory, r.retryable]).toEqual(['provider', true]);
        expect(r.denial).toEqual({ kind: 'circuit', retryAfterMs: expect.any(Number) }); // 자세한 것은 tool-dispatch-circuit-denial·circuit-retry-after 시험
        expect(externalExecute).not.toHaveBeenCalled();
    });

    it('표지는 글을 바꾸지 않는다 — 같은 거절 글에 표지만 더해진다', async () => {
        const r = await dispatchTool('ops_metrics', {}, USER, deps);
        expect(textOf(r).split('\n')[0]).toBe('도구 "ops_metrics" 은 현재 역할(user)로 실행할 수 없습니다.');
        expect(Object.keys(r).sort()).toEqual(['content', 'denial', 'errorCategory', 'isError', 'retryable']);
    });
});

describe('실행 실패에는 싣지 않는다 — 외부 API 의 401/403·forbidden 글은 거절이 아니다(오탐 방지)', () => {
    it.each([
        ['403 Forbidden'],
        ['HTTP 401 Unauthorized — token expired'],
        ['permission denied: /repos/x'],
        ['현재 역할(user)로 실행할 수 없습니다'], // 표지 글을 흉내 낸 결과도 글로는 거절이 되지 않는다
    ])('외부 도구가 돌려준 실패 글 "%s"', async (text) => {
        externalExecute.mockResolvedValueOnce(failure(text));
        const r = await dispatchTool('srv::fetch', {}, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.errorCategory).toBe('permission'); // 분류는 종전 그대로 — 카드 표지와 별개
        expect(r.denial).toBeUndefined();
    });

    it('외부 도구가 던진 403 오류', async () => {
        externalExecute.mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
        const r = await dispatchTool('srv::fetch', {}, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.denial).toBeUndefined();
    });

    it('내장 도구의 401 실패 글', async () => {
        extraTools = [builtin('api_call', async () => failure('요청 실패: 401 unauthorized'))];
        const r = await dispatchTool('api_call', {}, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.denial).toBeUndefined();
    });

    it('외부 MCP 서버의 결과는 거절을 자칭할 수 없다 — 결과에 denial 이 있어도 받지 않는다', async () => {
        externalExecute.mockResolvedValueOnce(failure('거절', { denial: { kind: 'role' } }));
        const r = await dispatchTool('srv::fetch', {}, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.denial).toBeUndefined();
    });
});

describe('내장 도구 결과의 표지는 이어 싣는다 — SSRF 가드·안쪽 실행을 다시 거치는 메타 도구', () => {
    it('내장 도구가 실은 ssrf 표지가 정규화 뒤에도 남는다(글·분류·답변 조각 그대로)', async () => {
        const text = '오류: SSRF blocked: resolved to blocked IP range: 127.0.0.1';
        extraTools = [builtin('extract_webpage', async () => failure(text, { denial: { kind: 'ssrf' }, answer: '이어서 할 일' }))];
        const r = await dispatchTool('extract_webpage', {}, USER, deps);
        expect(r.denial).toEqual({ kind: 'ssrf' });
        expect(r.errorCategory).toBe('permission');
        expect(r.answer).toBe('이어서 할 일');
        expect(textOf(r).split('\n')[0]).toBe(text);
    });

    it('성공 결과에 표지가 있어도 거절로 바꾸지 않는다(isError 와 함께만)', async () => {
        extraTools = [builtin('odd', async () => ({ content: [{ type: 'text', text: 'ok' }], denial: { kind: 'ssrf' } }))];
        const r = await dispatchTool('odd', {}, USER, deps);
        expect(r.isError).toBeFalsy();
    });

    it('표지는 종류만 옮긴다 — 다른 값이 섞여 와도 싣지 않는다', async () => {
        extraTools = [builtin('extract_webpage', async () => failure('x', { denial: { kind: 'ssrf', extra: 'leak' } as unknown as MCPToolResult['denial'] }))];
        expect((await dispatchTool('extract_webpage', {}, USER, deps)).denial).toEqual({ kind: 'ssrf' });
    });

    it('메타 도구가 안쪽 실행(보안 실행기 → 디스패처)의 거절을 돌려주면 바깥 결과에도 남는다', async () => {
        extraTools = [builtin('meta_call', async (args, ctx) =>
            executeToolSecurely((n, a, c) => dispatchTool(n, a, c, deps), String(args.tool), (args.args ?? {}) as Record<string, unknown>, ctx!, { deepArgScan: true }))];
        const role = await secure('meta_call', { tool: 'Python REPL::run_python', args: {} }, USER);
        expect(role.denial).toEqual({ kind: 'role' });
        const blocked = await secure('meta_call', { tool: 'srv::exec', args: { nested: { command: 'ls; rm -rf /' } } }, USER);
        expect(blocked.denial).toEqual({ kind: 'args' });
        expect(externalExecute).not.toHaveBeenCalled();
    });

    it('표지가 있어도 서킷 기록은 같다 — 내장 도구의 실패는 종전대로 센다', async () => {
        extraTools = [
            builtin('with_denial', async () => failure('SSRF blocked: x', { denial: { kind: 'ssrf' } })),
            builtin('without_denial', async () => failure('SSRF blocked: x')),
        ];
        for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD; i++) {
            await dispatchTool('with_denial', {}, USER, deps);
            await dispatchTool('without_denial', {}, USER, deps);
        }
        const snap = Object.fromEntries(getCircuitSnapshot().map(({ tool, ...rest }) => [tool, rest]));
        expect(snap.with_denial).toEqual(snap.without_denial);
    });
});

describe('보안 실행기(인자·경로 차단)는 args 를 싣는다', () => {
    it.each([
        ['위험 인자(셸 글자)', 'srv::tool', { command: 'ls; cat x' }],
        ['작업 폴더 밖 경로', 'srv::tool', { path: '/opt/elsewhere/secret-plan.txt' }],
        ['내장 도구의 위험 인자', 'fake_search', { command: 'echo $(id)' }],
    ] as const)('%s', async (_label, name, args) => {
        const r = await secure(name, { ...args }, USER);
        expect(r.isError).toBe(true);
        expect(r.denial).toEqual({ kind: 'args' });
        expect(handler).not.toHaveBeenCalled();
        expect(externalExecute).not.toHaveBeenCalled();
        // 차단은 mcp_tool_call 감사를 남기지 않는다(종전 그대로 — security.tool_args_blocked 만)
        await new Promise((r2) => setImmediate(r2));
        expect(logAudit).not.toHaveBeenCalled();
    });

    it('보안 실행기를 지나도 디스패처의 표지는 남고, 내부 전용 분류 필드만 지워진다', async () => {
        const r = await secure('ops_metrics', {}, USER);
        expect(r.denial).toEqual({ kind: 'role' });
        expect(r.errorCategory).toBeUndefined();
        expect(r.retryable).toBeUndefined();
        await new Promise((r2) => setImmediate(r2));
        expect(logAudit.mock.calls[0][0].details).toMatchObject({ isError: true, errorCategory: 'permission', retryable: false });
        expect(logAudit.mock.calls[0][0].details).not.toHaveProperty('denial');
    });

    it('정상 실행은 표지가 없다', async () => {
        const r = await secure('fake_search', { query: 'q' }, USER);
        expect(r.isError).toBeFalsy();
        expect(r.denial).toBeUndefined();
    });
});
