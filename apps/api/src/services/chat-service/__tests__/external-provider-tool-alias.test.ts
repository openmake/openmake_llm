/**
 * 채팅 도구 루프 — 모델이 외부 MCP 도구를 별칭(`mcp__서버__도구`)으로 불러도 승인 카드·대화 기록·실행이 모두 실제 이름을 본다.
 * 종전에는 별칭이 실행 단계에서야 풀려, 승인 판정이 모르는 이름으로 보고 묻지 않았다.
 */
jest.mock('../../../utils/logger', () => ({ createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }) }));
jest.mock('../../../chat/prompt', () => ({ getExternalProviderSystemGuards: () => '[GUARD]' }));
jest.mock('../external-tool-exec', () => ({ ...jest.requireActual('../external-tool-exec'), executeExternalTool: jest.fn(async () => 'ok') }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../org/effective-policy', () => ({
    ...jest.requireActual('../../org/effective-policy'),
    resolveEffectivePolicy: jest.fn(async () => ({ approvalPolicyMin: 'high-risk' })), // 운영 기본 정책
}));
const mockResolveCallName = jest.fn(async (_userId: string, name: string, _opts?: { startServers?: boolean; signal?: AbortSignal }) => (name === 'mcp__notion__create_page' ? 'notion::create_page' : name));
jest.mock('../../../runtime-ports/tool-runtime', () => {
    const actual = jest.requireActual('../../../runtime-ports/tool-runtime');
    return {
        ...actual,
        getToolRuntime: () => ({
            ...actual.getToolRuntime(),
            resolveCallName: (...a: Parameters<typeof mockResolveCallName>) => mockResolveCallName(...a),
        }),
    };
});

import { streamFromExternalProvider } from '../external-fallback';
import { resolveToolCallNames } from '../external-tool-batch';
import { executeExternalTool } from '../external-tool-exec';
import { getChatApprovalRegistry } from '../chat-approval';
import type { ExternalProviderDeps } from '../external-provider-types';

const exec = executeExternalTool as jest.Mock;
type Pending = Parameters<NonNullable<ExternalProviderDeps['chatApprovalPendingCallback']>>[0];

async function chat(decide: 'approve' | 'reject', abortSignal?: AbortSignal) {
    const streamChat = jest.fn()
        .mockResolvedValueOnce({ content: '', toolCalls: [{ id: 'c1', name: 'mcp__notion__create_page', args: { title: 'x' } }], finishReason: 'tool_calls' })
        .mockResolvedValue({ content: '답변', toolCalls: [], finishReason: 'stop' });
    const pendings: Pending[] = [];
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user' as const }, allowedTools: [],
        chatApprovalPendingCallback: (p: Pending) => { pendings.push(p); void getChatApprovalRegistry()[decide](p.approvalId); },
        chatApprovalDecidedCallback: () => undefined,
    } as never;
    const resolved = {
        providerId: 'local-llm', modelId: 'm', fullId: 'local-llm:m',
        provider: { getCapabilities: () => ({ vision: false, toolCalling: true }), streamChat },
    } as never;
    const req = { abortSignal, message: '노션에 정리해줘', userId: 'u1', userRole: 'user', history: [], sessionId: `s-alias-${decide}`, approvalCards: true };
    await streamFromExternalProvider(deps, resolved, req as never, () => {}, { resolvedLanguage: 'ko' });
    const messages = (streamChat.mock.calls[1] as unknown[]).flatMap((a) => {
        const m = Array.isArray(a) ? a : (a as { messages?: unknown[] } | undefined)?.messages;
        return Array.isArray(m) ? m : [];
    }) as Array<{ role: string; tool_name?: string; tool_calls?: Array<{ function: { name: string } }> }>;
    return { pendings, messages };
}

beforeEach(() => exec.mockClear());

it('실제 이름으로 승인을 묻고, 거절하면 실행하지 않는다', async () => {
    const { pendings } = await chat('reject');
    expect(pendings.map((p) => p.toolName)).toEqual(['notion::create_page']);
    expect(exec).not.toHaveBeenCalled();
});

it.each([[true, false], [undefined, true]])('내부 전용 문맥(%s)이면 이름을 풀려고 서버를 띄우지 않는다', async (egressInternalOnly, startServers) => {
    mockResolveCallName.mockClear();
    const calls = [{ id: 'c1', name: 'mcp__notion__create_page', args: {} }];
    await resolveToolCallNames({ currentUserContext: { userId: 'u1', role: 'user', egressInternalOnly } } as never, calls as never);
    expect(mockResolveCallName).toHaveBeenCalledWith('u1', 'mcp__notion__create_page', { startServers, signal: expect.any(AbortSignal) });
});

it('승인하면 실제 이름으로 실행하고, 다음 턴 대화에도 실제 이름이 남는다', async () => {
    const { messages } = await chat('approve');
    expect(exec.mock.calls.map((c) => c[1])).toEqual(['notion::create_page']);
    expect(messages.flatMap((m) => m.tool_calls ?? []).map((c) => c.function.name)).toEqual(['notion::create_page']);
    expect(messages.filter((m) => m.role === 'tool').map((m) => m.tool_name)).toEqual(['notion::create_page']);
});

it('이름을 풀려고 서버를 기다리는 동안에도 사용자의 중지가 닿는다', async () => {
    const stop = new AbortController();
    mockResolveCallName.mockClear();
    await chat('approve', stop.signal);
    const passed = mockResolveCallName.mock.calls[0][2]?.signal;
    expect(passed?.aborted).toBe(false);
    stop.abort();
    expect(passed?.aborted).toBe(true);
});
