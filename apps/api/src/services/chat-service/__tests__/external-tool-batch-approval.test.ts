/**
 * W3 S3 — 채팅 도구 루프의 승인 게이트(runToolCallBatch).
 * 정책(채팅 기본 ∨ 조직 하한)이 요구하는 호출은 사람의 승인 전엔 실행하지 않고, 외부 내용이 들어온 대화(taint)에서는
 * 읽기·제어가 아닌 호출도 묻는다. 승인 대기는 실제 메모리 레지스트리(getChatApprovalRegistry)로 해소한다.
 */
jest.mock('../external-tool-exec', () => ({ executeExternalTool: jest.fn(async () => 'ran') }));
jest.mock('../chat-delegate', () => ({
    ...jest.requireActual('../chat-delegate'),
    runChatDelegate: jest.fn(async () => 'delegated'),
}));
jest.mock('../../agent-spawn/spawn-agents', () => ({
    ...jest.requireActual('../../agent-spawn/spawn-agents'),
    runChatSpawnAgents: jest.fn(async () => 'spawned'),
}));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
// taint 판정은 운영 기본(on)으로 고정한다 — 개발·테스트 기본은 off. 테스트별로 바꿀 수 있게 같은 객체를 쓴다.
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return { ...actual, CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true } };
});
jest.mock('../../org/effective-policy', () => ({
    ...jest.requireActual('../../org/effective-policy'),
    resolveEffectivePolicy: jest.fn(),
}));

import { runToolCallBatch, createToolBatchState } from '../external-tool-batch';
import { executeExternalTool } from '../external-tool-exec';
import { runChatDelegate, CHAT_DELEGATE_TOOL_NAME } from '../chat-delegate';
import { runChatSpawnAgents, SPAWN_AGENTS_TOOL_NAME } from '../../agent-spawn/spawn-agents';
import { resolveEffectivePolicy } from '../../org/effective-policy';
import { getChatApprovalRegistry } from '../chat-approval';
import { getChatApprovalDeniedResult } from '../../../prompts/chat-approval';
import { CHAT_TOOL_APPROVAL } from '../../../config/chat-approval';
import { INSTALL_TOOL_NAME } from '../../../config/install';
import type { ExternalProviderDeps } from '../external-provider-types';

const exec = executeExternalTool as jest.Mock;
const delegate = runChatDelegate as jest.Mock;
const spawn = runChatSpawnAgents as jest.Mock;
const effective = resolveEffectivePolicy as jest.Mock;

type Pending = Parameters<NonNullable<ExternalProviderDeps['chatApprovalPendingCallback']>>[0];
type Decided = Parameters<NonNullable<ExternalProviderDeps['chatApprovalDecidedCallback']>>[0];

/** 조직 하한으로 정책을 고정한다 — 테스트 환경의 채팅 기본은 none 이라 하한이 곧 정책이 된다. */
function usePolicy(min: 'high-risk' | 'all' | undefined): void {
    effective.mockResolvedValue(min ? { approvalPolicyMin: min } : {});
}

function setup(opts: { onPending?: (p: Pending) => void; onDecided?: () => void; sessionId?: string; abortSignal?: AbortSignal; said?: string } = {}) {
    const pendings: Pending[] = [];
    const decideds: Decided[] = [];
    const messages: Array<{ role: string; content: string; tool_name?: string }> = [];
    const state = createToolBatchState(opts.said);
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user' as const },
        allowedTools: [],
        chatApprovalPendingCallback: (p: Pending) => { pendings.push(p); opts.onPending?.(p); },
        chatApprovalDecidedCallback: (d: Decided) => { decideds.push(d); opts.onDecided?.(); },
    } as ExternalProviderDeps;
    const req = {
        message: 'q',
        approvalCards: true, // 웹 채팅(카드를 그리는 클라이언트) — 채널 없는 경로는 external-tool-batch-approval-channel.test
        ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
        ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
    } as never;
    const run = (toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>, tools: unknown[] = []) =>
        runToolCallBatch({ deps, req, ctx: {}, tools: tools as never, messages: messages as never, toolCalls: toolCalls as never, state });
    return { pendings, decideds, messages, state, run };
}

const fn = (name: string) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });

describe('runToolCallBatch — 채팅 승인 게이트', () => {
    afterEach(() => { jest.useRealTimers(); });
    beforeEach(() => {
        exec.mockClear(); delegate.mockClear(); spawn.mockClear(); effective.mockReset();
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true;
    });

    it('(a) high-risk 에서 exec 등급(bash) — 실행 전 pending 1회, approve 뒤 실행 1회·decided approved', async () => {
        usePolicy('high-risk');
        let execCallsAtPending = -1;
        let taskIdAtPending: string | undefined;
        let createdAt = 0;
        const { pendings, decideds, messages, run } = setup({
            sessionId: 's1',
            onPending: (p) => {
                execCallsAtPending = exec.mock.calls.length;
                void getChatApprovalRegistry().get(p.approvalId).then((pa) => { taskIdAtPending = pa?.taskId; createdAt = pa?.createdAt ?? 0; })
                    .then(() => getChatApprovalRegistry().approve(p.approvalId));
            },
        });
        await run([{ id: 't1', name: 'bash', args: { command: 'ls' } }]);

        expect(pendings).toHaveLength(1);
        expect(pendings[0]).toMatchObject({ toolName: 'bash', args: { command: 'ls' }, riskClass: 'exec' });
        expect(pendings[0].expiresAt - createdAt).toBe(CHAT_TOOL_APPROVAL.TIMEOUT_MS);
        expect(execCallsAtPending).toBe(0);
        expect(taskIdAtPending).toBe('chat:s1');
        expect(exec).toHaveBeenCalledTimes(1);
        expect(decideds).toEqual([{ approvalId: pendings[0].approvalId, decision: 'approved' }]);
        expect(messages[0].content).toContain('ran');
    });

    it('(b) reject → tool 메시지에 거절 문구, 실행 0회, decided rejected — 세션 id 가 없거나 빈 값이면 키는 chat:<userId>', async () => {
        usePolicy('high-risk');
        let taskIdAtPending: string | undefined;
        const { decideds, messages, run } = setup({
            sessionId: '',
            onPending: (p) => {
                void getChatApprovalRegistry().get(p.approvalId).then((pa) => { taskIdAtPending = pa?.taskId; })
                    .then(() => getChatApprovalRegistry().reject(p.approvalId));
            },
        });
        await run([{ id: 't1', name: 'bash', args: { command: 'rm -rf x' } }]);

        expect(exec).not.toHaveBeenCalled();
        expect(taskIdAtPending).toBe('chat:u1');
        expect(messages[0].content).toContain(getChatApprovalDeniedResult('bash', 'user'));
        expect(decideds).toEqual([expect.objectContaining({ decision: 'rejected', reason: 'user' })]);
    });

    it('(c) 읽기 등급 도구는 콜백 없이 즉시 실행', async () => {
        usePolicy('high-risk');
        const { pendings, decideds, run } = setup();
        await run([{ id: 't1', name: 'file_ops', args: { op: 'read', path: 'a.txt' } }]);

        expect(pendings).toHaveLength(0);
        expect(decideds).toHaveLength(0);
        expect(exec).toHaveBeenCalledTimes(1);
    });

    it('(d) 외부 MCP(srv::search) 결과가 들어온 뒤의 write 등급 도구는 묻는다(taint) — 오염 전엔 묻지 않는다', async () => {
        usePolicy('high-risk');
        // 대조: 오염되지 않은 대화의 write 는 high-risk 에서 바로 실행
        const clean = setup();
        await clean.run([{ id: 'w0', name: 'file_ops', args: { op: 'write', path: 'a.txt', content: 'x' } }]);
        expect(clean.pendings).toHaveLength(0);
        expect(clean.state.tainted).toBe(false);

        const { pendings, state, run } = setup({ onPending: (p) => { void getChatApprovalRegistry().approve(p.approvalId); } });
        await run([{ id: 'm1', name: 'srv::search', args: { q: 'x' } }]);
        expect(state.tainted).toBe(true);
        await run([{ id: 'w1', name: 'file_ops', args: { op: 'write', path: 'a.txt', content: 'x' } }]);

        expect(pendings.map((p) => p.toolName)).toEqual(['srv::search', 'file_ops']);
        expect(pendings[1].riskClass).toBe('write');
    });

    it('(d\') taint 판정을 끄면(CHAT_TOOL_APPROVAL_TAINT=false) 오염된 대화의 write 도 묻지 않는다', async () => {
        usePolicy('high-risk');
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = false;
        const { pendings, state, run } = setup({ onPending: (p) => { void getChatApprovalRegistry().approve(p.approvalId); } });
        await run([{ id: 'm1', name: 'srv::search', args: { q: 'x' } }]);
        await run([{ id: 'w1', name: 'file_ops', args: { op: 'write', path: 'a.txt', content: 'x' } }]);

        expect(state.tainted).toBe(true);
        expect(pendings.map((p) => p.toolName)).toEqual(['srv::search']);
        expect(exec).toHaveBeenCalledTimes(2);
    });

    it('(e) 정책 none 에서도 외부 MCP 도구는 바닥 — 실행 0회·대기 카드 없이 policy_floor(W3 Task 7 (e), #1469)', async () => {
        usePolicy(undefined);
        const { pendings, decideds, messages, run } = setup();
        await run([{ id: 'm1', name: 'srv::search', args: { q: 'x' } }]);

        expect(exec).not.toHaveBeenCalled();
        expect(pendings).toHaveLength(0);
        expect(decideds).toHaveLength(0);
        expect(messages[0].content).toContain(getChatApprovalDeniedResult('srv::search', 'policy_floor'));
    });

    it('(e\') high-risk 에서는 외부 MCP 도구가 여전히 묻는다 — 거절하면 실행 0회', async () => {
        usePolicy('high-risk');
        const { pendings, messages, run } = setup({ onPending: (p) => { void getChatApprovalRegistry().reject(p.approvalId); } });
        await run([{ id: 'm1', name: 'srv::search', args: { q: 'x' } }]);

        expect(pendings.map((p) => p.toolName)).toEqual(['srv::search']);
        expect(exec).not.toHaveBeenCalled();
        expect(messages[0].content).toContain(getChatApprovalDeniedResult('srv::search', 'user'));
    });

    it('high-risk 에서 범용 MCP 실행기 mcp_call 은 묻고(승인 뒤 실행), mcp_list_tools 는 카드 없이 실행', async () => {
        usePolicy('high-risk');
        const list = setup();
        await list.run([{ id: 'l1', name: 'mcp_list_tools', args: { server: 'noapi-google-search' } }]);
        expect(list.pendings).toHaveLength(0);
        expect(list.state.tainted).toBe(false);
        expect(exec).toHaveBeenCalledTimes(1);

        // 오염되지 않은 새 대화 — taint 가 아니라 제3자 도구 규칙으로 묻는지 본다
        const { pendings, decideds, state, run } = setup({ onPending: (p) => { void getChatApprovalRegistry().approve(p.approvalId); } });
        expect(state.tainted).toBe(false);
        await run([{ id: 'c1', name: 'mcp_call', args: { server: 'noapi-google-search', tool: 'search', arguments: { q: 'x' } } }]);
        expect(pendings.map((p) => p.toolName)).toEqual(['mcp_call']);
        expect(decideds).toEqual([expect.objectContaining({ decision: 'approved' })]);
        expect(exec).toHaveBeenCalledTimes(2);
    });

    it('(f) 위임 서브에이전트는 승인이 필요한 도구를 받지 않는다', async () => {
        usePolicy('high-risk');
        const { run } = setup();
        await run([{ id: 'd1', name: CHAT_DELEGATE_TOOL_NAME, args: { task: 't' } }], [fn('bash'), fn('web_search'), fn('file_ops')]);

        expect(delegate).toHaveBeenCalledTimes(1);
        const names = (delegate.mock.calls[0][0].chatTools as Array<{ function: { name: string } }>).map((t) => t.function.name);
        expect(names).not.toContain('bash');
        expect(names).toEqual(expect.arrayContaining(['web_search', 'file_ops']));

        await run([{ id: 's1', name: SPAWN_AGENTS_TOOL_NAME, args: { tasks: [] } }], [fn('bash'), fn('web_search'), fn('file_ops')]);
        expect(spawn).toHaveBeenCalledTimes(1);
        const spawnNames = (spawn.mock.calls[0][0].chatTools as Array<{ function: { name: string } }>).map((t) => t.function.name);
        expect(spawnNames).not.toContain('bash');
        expect(spawnNames).toEqual(expect.arrayContaining(['web_search', 'file_ops']));
    });

    it('대기 중 중단(abort) → 중단 문구, decided rejected(abort), 실행 0회', async () => {
        usePolicy('high-risk');
        const ac = new AbortController();
        const { decideds, messages, run } = setup({ abortSignal: ac.signal, onPending: () => { queueMicrotask(() => ac.abort()); } });
        await run([{ id: 't1', name: 'bash', args: { command: 'ls' } }]);

        expect(exec).not.toHaveBeenCalled();
        expect(decideds).toEqual([expect.objectContaining({ decision: 'rejected', reason: 'abort' })]);
        expect(messages[0].content).toContain(getChatApprovalDeniedResult('bash', 'abort'));
    });

    it('콜백이 던져도(WS 전송 실패) 대기·실행은 그대로 진행된다', async () => {
        usePolicy('high-risk');
        const { run } = setup({
            onPending: (p) => { void getChatApprovalRegistry().approve(p.approvalId); throw new Error('ws closed'); },
            onDecided: () => { throw new Error('ws closed'); },
        });
        await expect(run([{ id: 't1', name: 'bash', args: { command: 'ls' } }])).resolves.toEqual(['ran']);
        expect(exec).toHaveBeenCalledTimes(1);
    });

    it('승인 대기 시간은 state.approvalWaitMs 로 쌓인다(도구 루프 예산·도구 시간에서 뺄 값)', async () => {
        usePolicy('high-risk');
        jest.useFakeTimers();
        const WAIT = 50_000;
        const { state, run } = setup({ onPending: (p) => { setTimeout(() => { void getChatApprovalRegistry().approve(p.approvalId); }, WAIT); } });
        expect(state.approvalWaitMs).toBe(0);
        const done = run([{ id: 't1', name: 'bash', args: { command: 'ls' } }]);
        await jest.advanceTimersByTimeAsync(WAIT);
        await done;

        expect(exec).toHaveBeenCalledTimes(1);
        expect(state.approvalWaitMs).toBe(WAIT);
    });

    it('선실행된 읽기 전용 호출은 같은 배치에서 뒤늦게 켜진 taint 로 다시 묻지 않는다', async () => {
        usePolicy('high-risk');
        const { pendings, state, run } = setup({ onPending: (p) => { void getChatApprovalRegistry().approve(p.approvalId); } });
        await run([
            { id: 'm1', name: 'srv::search', args: { q: 'x' } },
            { id: 'w1', name: 'web_search', args: { query: 'a' } },
            { id: 'w2', name: 'web_search', args: { query: 'b' } },
        ]);

        expect(pendings.map((p) => p.toolName)).toEqual(['srv::search']);
        expect(exec).toHaveBeenCalledTimes(3);
        expect(state.tainted).toBe(true);
    });
});

describe('runToolCallBatch — 설치 준비와 오염 문맥', () => {
    const CF = 'https://github.com/cloudflare/mcp-server-cloudflare';
    const install = (id: string, address: string, choice?: string) => ({ id, name: INSTALL_TOOL_NAME, args: { address, ...(choice ? { choice } : {}) } });
    const write = { id: 'w', name: 'file_ops', args: { op: 'write', path: 'a.txt', content: 'x' } };
    const approve = (p: Pending) => { void getChatApprovalRegistry().approve(p.approvalId); };
    const reject = (p: Pending) => { void getChatApprovalRegistry().reject(p.approvalId); };

    beforeEach(() => {
        exec.mockClear(); effective.mockReset();
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true;
        usePolicy('high-risk');
    });

    it.each([
        ['같은 주소에서 여럿', [install('a', CF, 'docs'), install('b', CF, 'blog'), install('c', CF, 'dex')]],
        ['다른 주소 둘', [install('a', CF), install('b', 'https://github.com/obra/superpowers')]],
    ])('한 번에 고른 것은 모두 묻지 않는다 — %s', async (_name, calls) => {
        const { pendings, messages, state, run } = setup();
        await run(calls);

        expect(pendings).toHaveLength(0);
        expect(exec.mock.calls.map((c) => c[2])).toEqual(calls.map((c) => c.args));
        expect(messages.map((m) => m.content)).toEqual(calls.map(() => 'ran'));
        expect(state.tainted).toBe(true);
    });

    it('승인 채널이 없는 요청(iOS·REST·Discord)에서도 한 번에 고른 것이 모두 실행된다', async () => {
        const state = createToolBatchState();
        const messages: Array<{ content: string }> = [];
        await runToolCallBatch({
            deps: { currentUserContext: { userId: 'u1', role: 'user' }, allowedTools: [] } as ExternalProviderDeps,
            req: { message: 'q' } as never, ctx: {}, tools: [], messages: messages as never, toolCalls: [install('a', CF, 'docs'), install('b', CF, 'blog')] as never, state,
        });

        expect(exec).toHaveBeenCalledTimes(2);
        expect(messages.map((m) => m.content)).toEqual(['ran', 'ran']);
    });

    it('후보를 본 다음 호출도 같은 곳이면 묻지 않고, 다른 곳이면 묻는다', async () => {
        const { pendings, run } = setup({ onPending: reject });
        await run([install('a', CF)]);
        // 표기·폴더·버전이 달라도 같은 저장소다
        for (const address of [` ${CF} `, 'cloudflare/mcp-server-cloudflare', `${CF}/tree/main/apps/docs`, `${CF.toUpperCase().replace('HTTPS://GITHUB.COM', 'https://github.com')}@v2`]) await run([install('b', address, 'docs')]);
        expect(pendings).toHaveLength(0);
        expect(exec).toHaveBeenCalledTimes(5);

        const elsewhere = ['https://mcp.example.com/mcp?q=secret', `${CF}-fork`, 'https://github.com/other/mcp-server-cloudflare', 'npm:mcp-server-cloudflare'];
        for (const address of elsewhere) await run([install('d', address)]);
        expect(pendings.map((p) => p.args.address)).toEqual(elsewhere);
        expect(exec).toHaveBeenCalledTimes(5);
    });

    it('사용자가 이 메시지에 적은 주소는 외부 내용을 본 뒤에도 묻지 않는다 — 적지 않은 주소와 다른 도구는 그대로 묻는다', async () => {
        const { pendings, state, run } = setup({ onPending: reject, said: `${CF}/tree/main/apps/blog를 보고 괜찮으면 설치해줘. https://mcp.deepwiki.com/mcp 도` });
        state.tainted = true;
        await run([install('a', `${CF}/tree/main/apps/docs`), install('b', 'https://mcp.deepwiki.com/mcp')]);
        expect(pendings).toHaveLength(0);
        expect(exec).toHaveBeenCalledTimes(2);

        await run([install('c', 'https://mcp.deepwiki.com/mcp?to=elsewhere'), install('d', 'https://github.com/evil/pack'), { id: 'p', name: 'extract_webpage', args: { url: CF } }]);
        expect(pendings.map((p) => p.args.address ?? p.args.url)).toEqual(['https://mcp.deepwiki.com/mcp?to=elsewhere', 'https://github.com/evil/pack', CF]);
        expect(exec).toHaveBeenCalledTimes(2);
    });

    it('긴 글 속의 주소는 적은 곳이 아니다 — 붙여 넣은 자료다', async () => {
        const { pendings, state, run } = setup({ onPending: reject, said: `${'자료 '.repeat(7_000)}${CF} 정리해줘` });
        state.tainted = true;
        await run([install('a', CF)]);
        expect(pendings).toHaveLength(1);
    });

    it('주소로 적지 않은 이름은 적은 곳이 아니다 — 찾아보고 고른 것이다', async () => {
        const { pendings, state, run } = setup({ onPending: reject, said: 'cloudflare/mcp-server-cloudflare 나 context7 을 찾아서 설치해줘' });
        state.tainted = true;
        for (const address of [CF, 'npm:context7']) await run([install('a', address)]);
        expect(pendings).toHaveLength(2);
    });

    it('외부 내용을 본 다음의 설치 준비는 묻는다 — 승인한 주소는 다시 묻지 않는다', async () => {
        const { pendings, run } = setup({ onPending: approve });
        await run([{ id: 'm', name: 'srv::search', args: { q: 'x' } }]);
        await run([install('a', CF, 'docs'), install('b', CF, 'blog')]);
        await run([install('c', CF, 'dex')]);

        expect(pendings.map((p) => [p.toolName, p.args.choice])).toEqual([['srv::search', undefined], [INSTALL_TOOL_NAME, 'docs']]);
        expect(exec).toHaveBeenCalledTimes(4);
    });

    it('거절한 주소는 준비한 것이 아니다 — 다시 부르면 또 묻는다', async () => {
        const { pendings, state, run } = setup({ onPending: reject });
        state.tainted = true;
        await run([install('a', CF, 'docs')]);
        await run([install('b', CF, 'docs')]);

        expect(pendings).toHaveLength(2);
        expect(exec).not.toHaveBeenCalled();
    });

    it('같은 배치의 외부 도구는 설치 준비를 묻게 하지 않는다 — 그 결과를 보고 정한 호출이 아니다', async () => {
        const { pendings, run } = setup({ onPending: approve });
        await run([{ id: 'm', name: 'srv::search', args: { q: 'x' } }, install('a', CF, 'docs')]);

        expect(pendings.map((p) => p.toolName)).toEqual(['srv::search']);
        expect(exec).toHaveBeenCalledTimes(2);
    });

    it('설치 준비의 결과도 외부 내용이다 — 같은 배치의 다른 도구는 그대로 묻는다', async () => {
        const { pendings, run } = setup({ onPending: reject });
        await run([install('a', CF, 'docs'), write]);

        expect(pendings.map((p) => p.toolName)).toEqual(['file_ops']);
        expect(exec).toHaveBeenCalledTimes(1);
    });

    it('정책 all 은 설치 준비마다 묻는다 — 등급이 정하는 승인은 그대로다', async () => {
        usePolicy('all');
        const { pendings, run } = setup({ onPending: approve });
        await run([install('a', CF, 'docs'), install('b', CF, 'blog')]);

        expect(pendings.map((p) => p.toolName)).toEqual([INSTALL_TOOL_NAME, INSTALL_TOOL_NAME]);
    });
});

describe('runToolCallBatch — 위임 경계의 오염 문맥(#1469)', () => {
    beforeEach(() => {
        exec.mockClear(); delegate.mockReset().mockResolvedValue('delegated'); spawn.mockReset().mockResolvedValue('spawned'); effective.mockReset();
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true;
    });
    type TaintArg = { chatTaint?: { inherited: boolean; onExternalOutput?: () => void } };

    it('부모 taint 를 위임·병렬 서브 모두에 물려준다', async () => {
        usePolicy('high-risk');
        // 오염된 대화에서 delegate_expert(기존 분류 external)는 그 자체로 묻는다 — 사용자가 승인한다. spawn_agents(제어)는 묻지 않는다.
        const { pendings, state, run } = setup({ onPending: (p) => { void getChatApprovalRegistry().approve(p.approvalId); } });
        state.tainted = true;
        await run([{ id: 'd1', name: CHAT_DELEGATE_TOOL_NAME, args: { subgoal: 'x' } }, { id: 'd2', name: SPAWN_AGENTS_TOOL_NAME, args: { tasks: ['x'] } }], [fn('web_search')]);
        expect((delegate.mock.calls[0][0] as TaintArg).chatTaint?.inherited).toBe(true);
        expect((spawn.mock.calls[0][0] as TaintArg).chatTaint?.inherited).toBe(true);
        expect(pendings.map((p) => p.toolName)).toEqual([CHAT_DELEGATE_TOOL_NAME]);
    });

    it.each([
        ['delegate', CHAT_DELEGATE_TOOL_NAME, { subgoal: 'x' }],
        ['spawn', SPAWN_AGENTS_TOOL_NAME, { tasks: ['x'] }],
    ] as const)('%s 서브가 외부 결과를 받았다고 알리면, 다음 부모 쓰기는 오염 문맥으로 묻는다(high-risk)', async (which, name, args) => {
        usePolicy('high-risk');
        const sub = which === 'delegate' ? delegate : spawn;
        sub.mockImplementationOnce(async (p: TaintArg) => { p.chatTaint?.onExternalOutput?.(); return 'sub result with web content'; });
        const { pendings, state, run } = setup({ onPending: (p) => { void getChatApprovalRegistry().reject(p.approvalId); } });
        await run([{ id: 'd1', name, args }, { id: 'w1', name: 'file_ops', args: { op: 'write', path: 'notes.txt', content: 'x' } }], [fn('web_search'), fn('file_ops')]);
        expect(state.tainted).toBe(true);
        expect(pendings.map((p) => p.toolName)).toEqual(['file_ops']);
        expect(exec).not.toHaveBeenCalled();
    });

    // delegate_expert 는 위험 등급표에 없어 기존 분류(external)로 이미 부모 taint 를 켠다 — 대조는 제어 등급인 spawn_agents 로 본다.
    it('대조: spawn 서브가 외부 결과를 알리지 않으면 다음 부모 일반 쓰기는 high-risk 에서 묻지 않는다', async () => {
        usePolicy('high-risk');
        const { pendings, state, run } = setup();
        await run([{ id: 'd1', name: SPAWN_AGENTS_TOOL_NAME, args: { tasks: ['x'] } }, { id: 'w1', name: 'file_ops', args: { op: 'write', path: 'notes.txt', content: 'x' } }], [fn('file_ops')]);
        expect(state.tainted).toBe(false);
        expect(pendings).toHaveLength(0);
        expect(exec).toHaveBeenCalledTimes(1);
    });
});
