/**
 * 실행 전 거절의 오류 분류 (2026-12-19)
 *
 * 디스패처가 도구를 실행하지 않고 거절한 호출 — 역할 게이트·정책 훅·반출 관문 — 은 정책 거절이다(도구 고장도 인자 오류도 아니다).
 * 종전에는 `[오류 유형: execution] 도구 실행 중 오류가 발생했습니다. 인자를 점검하거나…` 가 붙어 모델이 인자를 바꿔 다시 두드렸고,
 * 도구 이름에 낱말이 들면(`Playwright Browser::browser_network_requests` 의 network) `provider, 재시도 가능` 까지 붙었다.
 * 서킷 차단은 정책 거절이 아니라 일시 차단이라 provider(일시 장애, 재시도 가능)다.
 *
 * 바뀌지 않아야 하는 것도 묶는다: 네 거절 모두 서킷에 세지 않는다(record:false), 첫 줄(사용자 화면이 쓰는 글)은 종전 그대로.
 */
const logAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));

import { dispatchTool, type DispatchDeps, type ExternalToolDispatch } from '../tool-dispatch';
import type { MCPToolDefinition, MCPToolResult, UserContext } from '../types';
import { __resetCircuitsForTest, getCircuitSnapshot, isToolCircuitOpen, recordToolResult } from '../tool-health';
import { __resetToolHooksForTest, registerToolHook } from '../tool-hooks';
import { classifyToolError, formatToolError, toolErrorMessage } from '../tool-error-classifier';
import { executeToolSecurely } from '../tool-execution-guard';
import { TOOL_CIRCUIT } from '../../config/tool-health';

const handler = jest.fn(async (): Promise<MCPToolResult> => ({ content: [{ type: 'text', text: 'ok' }] }));
const builtin = (name: string) => ({ tool: { name, description: 't', inputSchema: { type: 'object', properties: {} } }, handler });
// ops_metrics 는 관리자 전용 내장 도구다(config/ops-metrics BUILTIN_TOOL_REQUIRED_ROLE)
const tools = [builtin('fake_search'), builtin('ops_metrics')] as unknown as MCPToolDefinition[];
const externalExecute = jest.fn(async (): Promise<MCPToolResult> => ({ content: [{ type: 'text', text: 'ext ok' }] }));
const external: ExternalToolDispatch = { execute: externalExecute, knownToolNames: async () => [] };
const deps: DispatchDeps = { builtInTools: () => tools, external };

const USER: UserContext = { userId: 'u1', role: 'user' };
const GUEST: UserContext = { userId: 'guest', role: 'guest' };
const INTERNAL_ONLY: UserContext = { userId: 'u1', role: 'user', egressInternalOnly: true };

const textOf = (r: MCPToolResult): string => (r.content ?? []).map((c) => ('text' in c ? c.text : '')).join('\n');
const EXECUTION_HINT = '도구 실행 중 오류가 발생했습니다';
const POLICY_HINT = '권한 또는 보안 정책으로 거절된 호출입니다';

beforeEach(() => {
    handler.mockClear(); externalExecute.mockClear(); logAudit.mockClear();
    __resetCircuitsForTest(); __resetToolHooksForTest();
});

/** 정책 거절 장면 — [이름, 부르는 법, 첫 줄(종전 문구 그대로)] */
const POLICY_DENIALS: ReadonlyArray<readonly [string, () => Promise<MCPToolResult>, string]> = [
    ['역할 게이트 — 외부 서버(Python REPL, user)',
        () => dispatchTool('Python REPL::run_python', {}, USER, deps),
        '도구 "Python REPL::run_python" 은 현재 역할(user)로 실행할 수 없습니다.'],
    ['역할 게이트 — 도구 이름에 network(Playwright Browser, guest)',
        () => dispatchTool('Playwright Browser::browser_network_requests', {}, GUEST, deps),
        '도구 "Playwright Browser::browser_network_requests" 은 현재 역할(guest)로 실행할 수 없습니다.'],
    ['역할 게이트 — 관리자 전용 내장 도구(ops_metrics, user)',
        () => dispatchTool('ops_metrics', {}, USER, deps),
        '도구 "ops_metrics" 은 현재 역할(user)로 실행할 수 없습니다.'],
    ['정책 훅 deny',
        async () => {
            registerToolHook({ id: 'deny', pre: () => ({ deny: '셸 금지' }) });
            return dispatchTool('fake_search', {}, USER, deps);
        },
        '도구 "fake_search" 호출이 정책 훅에 의해 거절되었습니다: 셸 금지'],
    ['정책 훅 deny — 사유에 시간 초과·연결 낱말',
        async () => {
            registerToolHook({ id: 'deny', pre: () => ({ deny: 'timeout 이 긴 network 연결은 허용하지 않음' }) });
            return dispatchTool('srv::fetch', {}, USER, deps);
        },
        '도구 "srv::fetch" 호출이 정책 훅에 의해 거절되었습니다: timeout 이 긴 network 연결은 허용하지 않음'],
    ['정책 훅 fail-closed 예외',
        async () => {
            registerToolHook({ id: 'sec', failClosed: true, pre: () => { throw new Error('boom'); } });
            return dispatchTool('fake_search', {}, USER, deps);
        },
        '도구 "fake_search" 호출이 정책 훅에 의해 거절되었습니다: 보안 검사 훅(sec)이 오류로 판정하지 못해 실행하지 않았습니다'],
    ['반출 관문 — 내장 도구',
        () => dispatchTool('fake_search', {}, INTERNAL_ONLY, deps),
        '도구 "fake_search" 은 실행하지 않았습니다 — 이 요청에는 민감 자료가 있어 외부로 자료를 보내는 도구를 쓸 수 없습니다(내부 전용). 외부 도구 없이 답하세요.'],
    ['반출 관문 — 외부 도구 이름에 connect·timeout',
        () => dispatchTool('srv::connect_with_timeout', {}, INTERNAL_ONLY, deps),
        '도구 "srv::connect_with_timeout" 은 실행하지 않았습니다 — 이 요청에는 민감 자료가 있어 외부로 자료를 보내는 도구를 쓸 수 없습니다(내부 전용). 외부 도구 없이 답하세요.'],
];

describe('역할 게이트·정책 훅·반출 관문 거절 → permission(재시도 불가)', () => {
    it.each(POLICY_DENIALS)('%s', async (_label, call) => {
        const r = await call();
        expect(r.isError).toBe(true);
        expect(handler).not.toHaveBeenCalled();
        expect(externalExecute).not.toHaveBeenCalled();
        expect([r.errorCategory, r.retryable]).toEqual(['permission', false]);
        const text = textOf(r);
        expect(text).toContain(`\n[오류 유형: permission] ${POLICY_HINT}`);
        expect(text).not.toContain(EXECUTION_HINT);
        expect(text).not.toContain('재시도 가능');
    });

    it.each(POLICY_DENIALS)('첫 줄은 종전 문구 그대로(사용자 화면·로그) — %s', async (_label, call, head) => {
        const r = await call();
        expect(textOf(r).split('\n')[0]).toBe(head);
        expect(toolErrorMessage(`Error: ${textOf(r)}`).split('\n')[0]).toBe(head);
    });

    it.each(POLICY_DENIALS)('mcp_call 이 안쪽 결과를 다시 감싸도 같은 분류·안내 한 번 — %s', async (_label, call) => {
        const inner = textOf(await call());
        expect(classifyToolError(inner).category).toBe('permission');
        expect(formatToolError(inner)).toBe(inner);
    });

    it('역할 게이트 거절은 무엇 때문인지와 할 일을 다음 줄에 싣는다(이 도구 없이·권한이 필요하다고 알리기)', async () => {
        const lines = textOf(await dispatchTool('Python REPL::run_python', {}, USER, deps)).split('\n');
        expect(lines[1]).toContain('역할 정책으로 막은 호출입니다(도구 오류가 아닙니다)');
        expect(lines[1]).toContain('현재 역할보다 높은 역할에만 허용');
        expect(lines[1]).toContain('사용자에게 이 도구를 쓸 권한이 필요하다고 알리세요');
        expect(lines[2]).toMatch(/^\[오류 유형: permission\]/);
    });

    it('반출 관문·정책 훅 거절은 안내 줄을 더하지 않는다(반출은 할 일을 이미 말하고, 훅은 사유 그대로)', async () => {
        const egress = textOf(await dispatchTool('fake_search', {}, INTERNAL_ONLY, deps)).split('\n');
        registerToolHook({ id: 'deny', pre: () => ({ deny: '셸 금지' }) });
        const hook = textOf(await dispatchTool('fake_search', {}, USER, deps)).split('\n');
        expect(egress[1]).toMatch(/^\[오류 유형: permission\]/);
        expect(hook[1]).toMatch(/^\[오류 유형: permission\]/);
    });
});

describe('서킷 차단 거절 → provider(일시 장애, 재시도 가능)', () => {
    const openCircuit = (tool: string): void => {
        for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD + 1; i++) recordToolResult(tool, false, 'provider');
        expect(isToolCircuitOpen(tool)).toBe(true);
    };

    it.each([
        ['srv::search'],
        ['srv::read_forbidden_list'], // 낱말(forbidden)이 든 이름도 같은 분류
        ['srv::validate_schema'],
    ])('%s', async (tool) => {
        openCircuit(tool);
        const r = await dispatchTool(tool, {}, USER, deps);
        expect(externalExecute).not.toHaveBeenCalled();
        expect([r.errorCategory, r.retryable]).toEqual(['provider', true]);
        const text = textOf(r);
        expect(text.split('\n')[0]).toBe(`도구 "${tool}" 은 반복 실패로 일시 비활성화되었습니다. 잠시 후 자동으로 재시도되며, 지금은 다른 도구나 방법을 사용하세요.`);
        expect(text).toContain('\n[오류 유형: provider, 재시도 가능] ');
        expect(text).not.toContain(EXECUTION_HINT);
        expect(classifyToolError(text).category).toBe('provider');
    });
});

describe('서킷 집계는 그대로 — 실행 전 거절은 세지 않는다(record:false)', () => {
    it.each(POLICY_DENIALS)('%s — 거듭 거절해도 서킷 항목이 생기지 않는다', async (_label, call) => {
        for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD * 2; i++) await call();
        expect(getCircuitSnapshot()).toEqual([]);
    });

    it('서킷 차단 거절은 실패 수를 늘리지 않는다(차단이 스스로를 연장하지 않는다)', async () => {
        // 시계를 손으로 움직인다 — 스냅숏의 남은 차단 시간(opensInMs)은 그 순간 시각으로 계산돼, 실제 시계로는
        // 두 스냅숏 사이에 1ms 만 흘러도 값이 달라진다(CI 에서 300000 → 299999 로 실패).
        // 차단 중에 시간이 흐른 뒤 거절이 들어오게 해, 거절이 차단을 다시 걸면 남은 시간이 처음 값으로 되돌아가는 것까지 잡는다.
        // 흐르는 시간은 차단 길이·집계 창보다 짧게 — 그 안에서는 차단이 풀리지도, 실패가 창 밖으로 빠지지도 않는다.
        const elapsedMs = Math.floor(Math.min(TOOL_CIRCUIT.OPEN_MS, TOOL_CIRCUIT.WINDOW_MS) / 2);
        let now = Date.now();
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const tool = 'srv::search';
            for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD + 1; i++) recordToolResult(tool, false, 'provider');
            const before = getCircuitSnapshot();
            expect(before).toEqual([expect.objectContaining({ tool, state: 'open', opensInMs: before[0]?.openMs })]);
            now += elapsedMs;
            for (let i = 0; i < 5; i++) await dispatchTool(tool, {}, USER, deps);
            // 실패 수·호출 수·차단 길이·상태는 그대로, 남은 시간은 흐른 만큼만 줄었다
            expect(getCircuitSnapshot()).toEqual([{ ...before[0], opensInMs: (before[0]?.openMs ?? 0) - elapsedMs }]);
        } finally {
            clock.mockRestore();
        }
    });
});

describe('감사(mcp_tool_call)의 errorCategory·retryable', () => {
    const audited = async (name: string, ctx: UserContext): Promise<Record<string, unknown>> => {
        await executeToolSecurely((n, a, c) => dispatchTool(n, a, c, deps), name, {}, ctx);
        await new Promise((r) => setImmediate(r));
        expect(logAudit).toHaveBeenCalledTimes(1);
        return logAudit.mock.calls[0][0].details as Record<string, unknown>;
    };

    it('역할 게이트 → permission·retryable false', async () => {
        expect(await audited('Python REPL::run_python', USER)).toMatchObject({ isError: true, errorCategory: 'permission', retryable: false });
    });

    it('반출 관문 → permission·retryable false', async () => {
        expect(await audited('fake_search', INTERNAL_ONLY)).toMatchObject({ isError: true, errorCategory: 'permission', retryable: false });
    });

    it('서킷 차단 → provider·retryable true', async () => {
        for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD + 1; i++) recordToolResult('srv::search', false, 'provider');
        expect(await audited('srv::search', USER)).toMatchObject({ isError: true, errorCategory: 'provider', retryable: true });
    });
});

describe('실제로 실행된 도구의 오류 분류는 그대로', () => {
    it.each([
        ['도구가 던진 일반 오류', new Error('boom'), 'execution'],
        ['403', new Error('HTTP 403 Forbidden'), 'permission'],
        ['시간 초과', new Error('Request timed out'), 'timeout'],
        ['인자 검증 실패', new Error('MCP error -32602: Input validation error: Invalid arguments for tool x'), 'invalid_args'],
        ['연결 거부', new Error('connect ECONNREFUSED 127.0.0.1:9'), 'provider'],
    ])('%s → %s', async (_label, error, category) => {
        externalExecute.mockRejectedValueOnce(error);
        const r = await dispatchTool('srv::search', {}, USER, deps);
        expect(r.errorCategory).toBe(category);
    });
});
