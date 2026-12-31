/**
 * "이 대화에서 이 서버 계속 허용"(2026-12-21) — 채팅 도구 루프(runToolCallBatch)가 언제 묻고 언제 묻지 않는가.
 * 기록 저장소는 메모리 대역(실제 SQL 은 data/__tests__/chat-approval-grants.db.test), 서버 해석은 런타임 포트 대역이다
 * (실제 해석은 addons/mcp-runtime/__tests__/resolve-call-server.test). 승인 대기는 실제 레지스트리로 해소한다.
 */
// 운영자가 등급표로 서버 도구 하나를 위험 등급으로 올린 경우 — tool-policy 가 불릴 때 한 번 읽으므로 import 보다 먼저 둔다
const riskOverridesBefore = process.env.TOOL_RISK_OVERRIDES_JSON;
process.env.TOOL_RISK_OVERRIDES_JSON = '{"crm::purge":"destructive"}';
afterAll(() => {
    if (riskOverridesBefore === undefined) delete process.env.TOOL_RISK_OVERRIDES_JSON; else process.env.TOOL_RISK_OVERRIDES_JSON = riskOverridesBefore;
});
jest.mock('../external-tool-exec', () => ({ executeExternalTool: jest.fn(async () => 'ran') }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return { ...actual, CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true } };
});
jest.mock('../../org/effective-policy', () => ({
    ...jest.requireActual('../../org/effective-policy'),
    resolveEffectivePolicy: jest.fn(),
}));
const rows = new Map<string, string>();
const store = { failReads: false, failWrites: false };
const rowKey = (k: { sessionId: string; userId: string; scopeKey: string }) => [k.sessionId, k.userId, k.scopeKey].join('|');
jest.mock('../../../data/chat-approval-grants', () => ({
    insertChatApprovalGrant: jest.fn(async (g: Parameters<typeof rowKey>[0] & { scopeLabel: string }) => {
        if (store.failWrites) throw new Error('db down');
        const fresh = !rows.has(rowKey(g));
        if (fresh) rows.set(rowKey(g), g.scopeLabel);
        return fresh;
    }),
    hasChatApprovalGrant: jest.fn(async (k: Parameters<typeof rowKey>[0]) => {
        if (store.failReads) throw new Error('db down');
        return rows.has(rowKey(k));
    }),
    deleteChatApprovalGrant: jest.fn(async (k: Parameters<typeof rowKey>[0]) => {
        const label = rows.get(rowKey(k)) ?? null;
        rows.delete(rowKey(k));
        return label;
    }),
}));

import { runToolCallBatch, createToolBatchState } from '../external-tool-batch';
import { executeExternalTool } from '../external-tool-exec';
import { approveWithGrant, asksOnlyForThirdParty, hasGrantOffer, revokeGrant } from '../chat-approval-grant';
import { getChatApprovalRegistry } from '../chat-approval';
import { resolveEffectivePolicy } from '../../org/effective-policy';
import { auditSecurityEvent } from '../../../security/security-audit';
import { getToolRuntime, registerToolRuntime, resetToolRuntime, type ToolCallServer } from '../../../runtime-ports/tool-runtime';
import type { ExternalProviderDeps } from '../external-provider-types';

const exec = executeExternalTool as jest.Mock;
const effective = resolveEffectivePolicy as jest.Mock;
const audit = auditSecurityEvent as jest.Mock;
type Pending = Parameters<NonNullable<ExternalProviderDeps['chatApprovalPendingCallback']>>[0];

/** 지금 설치된 서버: 이름 → id. 지우고 다시 설치하면 같은 이름에 새 id 가 붙는다. */
const servers = new Map<string, string>();
const resolveCallServer = async (_userId: string, name: string, args: Record<string, unknown>): Promise<ToolCallServer | null> => {
    const toolName = name === 'mcp_call' ? `${String(args.server)}::${String(args.tool)}` : name;
    const serverName = toolName.split('::')[0];
    const serverId = toolName.includes('::') ? servers.get(serverName) : undefined;
    return serverId ? { serverId, serverName, toolName } : null;
};

type Call = { name: string; args?: Record<string, unknown> };
/** 카드가 뜨면 answer 대로 답한다 — allow 는 "계속 허용", once 는 "승인". */
function chat(opts: { sessionId?: string; userId?: string; role?: 'user' | 'guest'; cards?: boolean; answer?: 'allow' | 'once' } = {}) {
    const pendings: Pending[] = [];
    const messages: Array<{ role: string; content: string }> = [];
    const userId = opts.userId ?? 'u1';
    const deps = {
        currentUserContext: { userId, role: opts.role ?? 'user' },
        allowedTools: [],
        chatApprovalPendingCallback: (p: Pending) => {
            pendings.push(p);
            void (opts.answer === 'allow' && hasGrantOffer(p.approvalId)
                ? approveWithGrant(p.approvalId, userId)
                : getChatApprovalRegistry().approve(p.approvalId, userId));
        },
    } as ExternalProviderDeps;
    const state = createToolBatchState();
    let n = 0;
    const run = (...calls: Call[]) => runToolCallBatch({
        toolCalls: calls.map((c) => ({ id: `t${++n}`, name: c.name, args: c.args ?? {} })),
        deps, state, tools: [], messages,
        req: { message: 'q', approvalCards: opts.cards ?? true, sessionId: 'sessionId' in opts ? opts.sessionId : 's1' },
        ctx: {},
    } as unknown as Parameters<typeof runToolCallBatch>[0]);
    return { pendings, messages, state, run };
}
const asked = (c: { pendings: Pending[] }) => c.pendings.map((p) => p.toolName);
/** executeExternalTool 에 넘긴, 이 대화에서 계속 허용한 서버의 호출이라는 표시 */
const allowedOf = (i: number) => exec.mock.calls[i][6];
/** executeExternalTool 에 넘긴, 승인을 판정할 때 정한 서버 */
const serverOfRun = (i: number) => exec.mock.calls[i][8];

beforeEach(() => {
    rows.clear();
    store.failReads = store.failWrites = false;
    servers.clear();
    servers.set('crm', 'srv-1').set('mail', 'srv-2');
    exec.mockClear();
    audit.mockClear();
    effective.mockResolvedValue({ approvalPolicyMin: 'high-risk' });
    registerToolRuntime({ ...getToolRuntime(), resolveCallServer });
});
afterEach(() => resetToolRuntime());

describe('허용 기록이 있으면 묻지 않는다', () => {
    it('한 번 계속 허용하면 그 대화에서 그 서버의 다음 호출은 카드 없이 실행한다 — 쓰기 도구도, mcp_call 로 불러도', async () => {
        const c = chat({ answer: 'allow' });
        await c.run({ name: 'crm::search' });
        await c.run({ name: 'crm::search' }, { name: 'crm::create_record' }, { name: 'mcp_call', args: { server: 'crm', tool: 'update_record' } });
        expect(asked(c)).toEqual(['crm::search']);
        expect(c.pendings[0]).toMatchObject({ serverName: 'crm', canAllowServer: true });
        expect(exec).toHaveBeenCalledTimes(4);
    });

    it('새 요청(다시 연 대화)에서도 이어진다 — 기록은 메모리의 턴 상태가 아니라 저장소에 있다', async () => {
        await chat({ answer: 'allow' }).run({ name: 'crm::search' });
        const reopened = chat();
        await reopened.run({ name: 'crm::search' });
        expect(asked(reopened)).toEqual([]);
    });

    it('승인만 하면(계속 허용을 고르지 않으면) 다음 호출도 묻는다', async () => {
        const c = chat({ answer: 'once' });
        await c.run({ name: 'crm::search' }, { name: 'crm::search' });
        expect(asked(c)).toEqual(['crm::search', 'crm::search']);
        expect(rows.size).toBe(0);
    });

    it('다른 서버 · 다른 대화 · 다른 사용자는 묻는다', async () => {
        await chat({ answer: 'allow' }).run({ name: 'crm::search' });
        const otherServer = chat();
        await otherServer.run({ name: 'mail::send' });
        const otherChat = chat({ sessionId: 's2' });
        await otherChat.run({ name: 'crm::search' });
        const otherUser = chat({ userId: 'u2' });
        await otherUser.run({ name: 'crm::search' });
        expect([asked(otherServer), asked(otherChat), asked(otherUser)]).toEqual([['mail::send'], ['crm::search'], ['crm::search']]);
    });

    it('서버를 지우고 같은 이름으로 다시 설치하면(id 가 바뀌면) 다시 묻는다. 이름만 바뀌면 이어진다', async () => {
        await chat({ answer: 'allow' }).run({ name: 'crm::search' });
        servers.set('crm', 'srv-9');
        const reinstalled = chat();
        await reinstalled.run({ name: 'crm::search' });
        expect(asked(reinstalled)).toEqual(['crm::search']);

        servers.delete('crm');
        servers.set('crm-renamed', 'srv-1');
        const renamed = chat();
        await renamed.run({ name: 'crm-renamed::search' });
        expect(asked(renamed)).toEqual([]);
    });

    it('승인 카드를 그리지 못하는 클라이언트에서도 이미 허용한 서버는 실행하고, 다른 서버는 종전대로 거절한다', async () => {
        await chat({ answer: 'allow' }).run({ name: 'crm::search' });
        exec.mockClear();
        const noCards = chat({ cards: false });
        await noCards.run({ name: 'crm::search' }, { name: 'mail::send' });
        expect(exec.mock.calls.map((c) => c[1])).toEqual(['crm::search']);
    });

    it('거두면 다음 호출부터 다시 묻는다', async () => {
        await chat({ answer: 'allow' }).run({ name: 'crm::search' });
        expect(await revokeGrant({ sessionId: 's1', userId: 'u2', scopeKey: 'srv-1' })).toBe(false); // 남의 기록
        expect(await revokeGrant({ sessionId: 's1', userId: 'u1', scopeKey: 'srv-1' })).toBe(true);
        const c = chat();
        await c.run({ name: 'crm::search' });
        expect(asked(c)).toEqual(['crm::search']);
    });
});

describe('판정한 서버를 실행에 넘긴다', () => {
    it('계속 허용으로 묻지 않은 호출 · 카드로 승인한 호출 · mcp_call 모두 — 카드가 떠 있는 동안 바뀐 서버로 다시 정하지 않는다', async () => {
        await chat({ answer: 'allow' }).run({ name: 'crm::search' });
        const c = chat({ answer: 'once' });
        const lookups: string[] = [];
        registerToolRuntime({ ...getToolRuntime(), resolveCallServer: async (u, name, args) => {
            const found = await resolveCallServer(u, name, args);
            lookups.push(name);
            servers.set('mail', 'srv-9'); // 답한 뒤 같은 이름의 다른 서버로 바뀐다
            return found;
        } });
        await c.run({ name: 'crm::search' });
        servers.set('mail', 'srv-2');
        await c.run({ name: 'mail::send' });
        await c.run({ name: 'mcp_call', args: { server: 'crm', tool: 'update_record' } });
        expect([1, 2, 3].map(serverOfRun)).toEqual([
            { serverId: 'srv-1', serverName: 'crm', toolName: 'crm::search' },
            { serverId: 'srv-2', serverName: 'mail', toolName: 'mail::send' },
            { serverId: 'srv-1', serverName: 'crm', toolName: 'crm::update_record' },
        ]);
        expect(lookups).toEqual(['crm::search', 'mail::send', 'mcp_call']);
    });

    it('서버가 정해지지 않은 외부 호출은 묻고, 실행할 때 서버 하나로 정하라고 넘긴다 — 내장 도구는 넘길 것이 없다', async () => {
        const c = chat({ answer: 'once' });
        await c.run({ name: 'unknown::search' });
        expect(asked(c)).toEqual(['unknown::search']);
        expect(serverOfRun(0)).toEqual({ bindServer: true });
        registerToolRuntime({ ...getToolRuntime(), normalizeToolCall: (name, args) => (name === 'mcp_call' ? { name: `${String(args.server)}::${String(args.tool)}`, args: {} } : { name, args }) });
        await c.run({ name: 'mcp_call', args: { server: 'unknown', tool: 'search' } });
        expect(serverOfRun(1)).toEqual({ bindServer: true });
        await c.run({ name: 'agent_task_cancel', args: { taskId: 't' } });
        expect(serverOfRun(2)).toBeUndefined();
    });
});

describe('오염된 문맥', () => {
    it('그 서버 자신의 결과로 오염돼도, 다른 외부 내용으로 오염돼도 허용한 서버는 묻지 않는다', async () => {
        const c = chat({ answer: 'allow' });
        await c.run({ name: 'crm::search' });
        expect(c.state.tainted).toBe(true);
        await c.run({ name: 'crm::create_record' });
        const foreign = chat();
        foreign.state.tainted = true;
        await foreign.run({ name: 'crm::create_record' });
        expect([asked(c), asked(foreign)]).toEqual([['crm::search'], []]);
    });

    it('오염 뒤 다른 서버와 내장 쓰기 도구는 종전대로 묻는다', async () => {
        const c = chat({ answer: 'allow' });
        await c.run({ name: 'crm::search' });
        await c.run({ name: 'file_ops', args: { op: 'write', path: 'a.txt', content: 'x' } }, { name: 'mail::send' });
        expect(asked(c)).toEqual(['crm::search', 'file_ops', 'mail::send']);
        expect(c.pendings[1].canAllowServer).toBeUndefined();
    });
});

describe('허용이 풀지 않는 것', () => {
    it('정책 all(조직 하한)은 선택지를 주지 않고, 기록이 있어도 묻는다', async () => {
        await chat({ answer: 'allow' }).run({ name: 'crm::search' });
        effective.mockResolvedValue({ approvalPolicyMin: 'all' });
        const c = chat({ answer: 'allow' });
        await c.run({ name: 'crm::search' }, { name: 'mail::send' });
        expect(asked(c)).toEqual(['crm::search', 'mail::send']);
        expect(c.pendings.map((p) => p.canAllowServer)).toEqual([undefined, undefined]);
        expect(c.pendings[0].serverName).toBe('crm');
        expect([...rows.keys()]).toEqual(['s1|u1|srv-1']);
    });

    it('내장 도구에는 선택지가 없다', async () => {
        const c = chat({ answer: 'allow' });
        await c.run({ name: 'bash', args: { command: 'ls' } });
        expect(asked(c)).toEqual(['bash']);
        expect(c.pendings[0].canAllowServer).toBeUndefined();
        expect(rows.size).toBe(0);
    });

    it('서버를 알아도 매번 물을 호출(mustAsk — 떠 있지 않은 서버 등)이면 기록이 있어도 선택지 없이 묻고, 승인하면 그 서버로 보낸다', async () => {
        registerToolRuntime({ ...getToolRuntime(), resolveCallServer: async (u, name, args) => {
            const found = await resolveCallServer(u, name, args);
            return found && { ...found, mustAsk: true };
        } });
        rows.set('s1|u1|srv-1', 'crm');
        const c = chat({ answer: 'once' });
        await c.run({ name: 'crm::search' });
        expect(c.pendings).toHaveLength(1);
        expect(c.pendings[0]).toMatchObject({ serverName: 'crm' });
        expect(c.pendings[0].canAllowServer).toBeUndefined();
        expect(exec).toHaveBeenCalledTimes(1);
        expect(exec.mock.calls[0][8]).toMatchObject({ serverId: 'srv-1' });
    });

    it('어느 서버인지 못 찾거나 저장되지 않은 대화면 선택지 없이 묻는다. 게스트는 기록이 있어도 종전대로 거절한다', async () => {
        const unknown = chat({ answer: 'allow' });
        await unknown.run({ name: 'gone::search' });
        const unsaved = chat({ answer: 'allow', sessionId: undefined });
        await unsaved.run({ name: 'crm::search' });
        for (const c of [unknown, unsaved]) {
            expect(c.pendings).toHaveLength(1);
            expect(c.pendings[0].canAllowServer).toBeUndefined();
        }
        expect(rows.size).toBe(0);

        exec.mockClear();
        rows.set('s1|u1|srv-1', 'crm');
        const guest = chat({ role: 'guest' });
        await guest.run({ name: 'crm::search' });
        expect(guest.pendings).toHaveLength(0);
        expect(exec).not.toHaveBeenCalled();
    });

    it('운영자가 위험 등급으로 올린 도구는 허용한 서버라도 묻는다 — mcp_call 로 감싸 불러도, 선택지 없이', async () => {
        await chat({ answer: 'allow' }).run({ name: 'crm::search' });
        const c = chat({ answer: 'allow' });
        await c.run({ name: 'crm::purge' }, { name: 'mcp_call', args: { server: 'crm', tool: 'purge' } }, { name: 'mcp_call', args: { server: 'crm', tool: 'search' } });
        expect(asked(c)).toEqual(['crm::purge', 'mcp_call']);
        expect(c.pendings.map((p) => p.canAllowServer)).toEqual([undefined, undefined]);
    });

    it('정책 high-risk 의 외부 서버 도구에만 해당한다', () => {
        const call = (toolName: string) => ({ serverId: 'srv-1', serverName: 'crm', toolName });
        expect(asksOnlyForThirdParty('high-risk', 'mcp_call', { server: 'crm', tool: 'search' }, call('crm::search'))).toBe(true);
        expect(asksOnlyForThirdParty('high-risk', 'mcp_call', {}, call('web_search'))).toBe(false);
        expect(asksOnlyForThirdParty('all', 'crm::search', {}, call('crm::search'))).toBe(false);
        expect(asksOnlyForThirdParty('none', 'crm::search', {}, call('crm::search'))).toBe(false);
    });

    it('기록을 읽지 못하면 묻고, 어느 서버인지 읽지 못하면 묻지도 실행하지도 않는다', async () => {
        await chat({ answer: 'allow' }).run({ name: 'crm::search' });
        store.failReads = true;
        const c = chat();
        await c.run({ name: 'crm::search' });
        expect(asked(c)).toEqual(['crm::search']);
        store.failReads = false;
        registerToolRuntime({ ...getToolRuntime(), resolveCallServer: async () => { throw new Error('router down'); } });
        const d = chat();
        exec.mockClear();
        await d.run({ name: 'crm::search' });
        expect(asked(d)).toEqual([]);
        expect(exec).not.toHaveBeenCalled();
        expect(d.messages.at(-1)?.content).toMatch(/^Error: 서버 목록을 읽지 못해 도구 crm::search/);
    });

    it('이름이 여러 서버에 맞으면 묻지도 실행하지도 않고, 맞는 서버의 정확한 이름을 알린다', async () => {
        registerToolRuntime({ ...getToolRuntime(), resolveCallServer: async () => ({ ambiguous: ['mcp-crm', 'mcp_crm'] }) });
        const c = chat({ answer: 'allow' });
        exec.mockClear();
        await c.run({ name: 'crm::search' });
        expect(asked(c)).toEqual([]);
        expect(exec).not.toHaveBeenCalled();
        expect(c.messages.at(-1)?.content).toMatch(/^Error: 서버 이름이 여러 서버에 맞아 도구 crm::search .*맞는 서버: mcp-crm, mcp_crm\./);
    });
});

describe('기록과 승인의 순서', () => {
    /** 카드가 떠 있는 동안 approvalId 를 넘겨 준다 */
    async function withCard(fn: (approvalId: string) => Promise<void>): Promise<void> {
        const deps = {
            currentUserContext: { userId: 'u1', role: 'user' }, allowedTools: [],
            chatApprovalPendingCallback: (p: Pending) => { void fn(p.approvalId).finally(() => getChatApprovalRegistry().reject(p.approvalId, 'u1')); },
        } as unknown as ExternalProviderDeps;
        await runToolCallBatch({
            toolCalls: [{ id: 't1', name: 'crm::search', args: {} }], deps, state: createToolBatchState(), tools: [], messages: [],
            req: { message: 'q', approvalCards: true, sessionId: 's1' }, ctx: {},
        } as unknown as Parameters<typeof runToolCallBatch>[0]);
    }

    it('기록에 실패하면 던지고 승인하지 않는다 — 카드가 남아 다시 고를 수 있다', async () => {
        store.failWrites = true;
        await withCard(async (id) => {
            await expect(approveWithGrant(id, 'u1')).rejects.toThrow('db down');
            expect(await getChatApprovalRegistry().get(id)).toBeTruthy();
        });
        expect(exec).not.toHaveBeenCalled();
    });

    it('그 사이 대기가 끝났으면 방금 남긴 기록을 되돌린다. 전부터 있던 기록은 건드리지 않는다', async () => {
        const reg = getChatApprovalRegistry();
        const approve = jest.spyOn(reg, 'approve').mockResolvedValue(false);
        await withCard(async (id) => { expect(await approveWithGrant(id, 'u1')).toBe(false); });
        expect(rows.size).toBe(0);
        approve.mockRestore();
        expect(audit).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'security.chat_server_allowed' }));
    });

    it('결정이 끝난 승인에는 선택지가 남지 않는다', async () => {
        let approvalId = '';
        await withCard(async (id) => { approvalId = id; expect(hasGrantOffer(id)).toBe(true); });
        expect(hasGrantOffer(approvalId)).toBe(false);
        expect(await approveWithGrant(approvalId, 'u1')).toBe(false);
        expect(rows.size).toBe(0);
    });
});

describe('감사와 표시', () => {
    it('허용한 순간과 거둔 순간을 남기고, 묻지 않은 호출과 카드에서 허용한 호출을 구분해 넘긴다', async () => {
        const c = chat({ answer: 'allow' });
        await c.run({ name: 'crm::search' }, { name: 'crm::search' }, { name: 'mail::send' });
        // mail 도 허용을 골랐다 — 허용은 서버마다 따로 남는다
        const granted = audit.mock.calls.map(([e]) => e).filter((e) => e.action === 'security.chat_server_allowed');
        expect(granted).toEqual([
            expect.objectContaining({ userId: 'u1', resourceId: 'chat:s1', details: expect.objectContaining({ serverId: 'srv-1', serverName: 'crm', approvalId: c.pendings[0].approvalId }) }),
            expect.objectContaining({ details: expect.objectContaining({ serverId: 'srv-2' }) }),
        ]);
        expect(allowedOf(0)).toEqual({ key: 'srv-1', name: 'crm', asked: true });
        expect(allowedOf(1)).toEqual({ key: 'srv-1', name: 'crm', asked: false });
        await revokeGrant({ sessionId: 's1', userId: 'u1', scopeKey: 'srv-1' });
        expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'security.chat_server_allow_revoked', details: { serverId: 'srv-1', serverName: 'crm' } }));
    });

    it('이번만 승인한 호출에는 표시가 없다', async () => {
        const c = chat({ answer: 'once' });
        await c.run({ name: 'crm::search' });
        expect(allowedOf(0)).toBeUndefined();
    });
});
