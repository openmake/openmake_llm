/**
 * 승인 기록의 대상 서버(259) — request 가 서버를 저장하고, 대기 목록에 서버 이름이 나온다.
 */
import { ApprovalRegistry, type ApprovalStore } from '../approval-gate';
import { approvalServerOf } from '../../../tool-contract/canonical-tool-name';
import type { ApprovalRow } from '../../../data/repositories/agent-task-approval-repository';

/** 진행적 공개 호출을 `서버::도구` 로 푸는 런타임 */
const runtime = {
    normalizeToolCall: (name: string, args: Record<string, unknown>) =>
        (name === 'mcp_call' ? { name: `${String(args.server ?? '')}::${String(args.tool ?? '')}`, args: {} } : { name, args }),
};

function fakeStore() {
    const inserted: Array<Record<string, unknown>> = [];
    const takeoverArgs: unknown[][] = [];
    let pendingRow: ApprovalRow | undefined;
    const store: ApprovalStore = {
        insertPending: async (row) => {
            inserted.push({ ...row });
            pendingRow = {
                approval_id: row.approvalId, task_id: row.taskId, user_id: row.userId, tool_name: row.toolName,
                args: row.args, args_hash: row.argsHash, risk_class: row.riskClass ?? null, status: 'pending',
                answer_text: null, created_at: new Date().toISOString(),
                expires_at: new Date(Date.now() + row.timeoutMs).toISOString(),
                decided_at: null, consumed_at: null,
                server_id: row.serverId ?? null, server_name: row.serverName ?? null,
            };
        },
        markDecided: async () => true,
        listPending: async () => (pendingRow ? [pendingRow] : []),
        getPending: async () => pendingRow,
        takeoverForCall: async (...a: unknown[]) => { takeoverArgs.push(a); return undefined; },
        expirePendingForTask: async () => undefined,
    };
    return { store, inserted, takeoverArgs };
}

describe('승인 기록의 대상 서버', () => {
    it('request 가 서버를 저장하고 이어받기 조회에도 서버 id 를 넘긴다', async () => {
        const { store, inserted, takeoverArgs } = fakeStore();
        const registry = new ApprovalRegistry(store);
        const result = registry.request(
            { taskId: 't1', userId: '3', toolName: 'crm::search', args: { q: 'x' }, server: { serverId: 'mcp-a', serverName: 'crm' } },
            { timeoutMs: 60_000 },
        );
        await new Promise((r) => setImmediate(r));
        expect(inserted[0]).toMatchObject({ serverId: 'mcp-a', serverName: 'crm' });
        expect(takeoverArgs[0]?.[3]).toBe('mcp-a');
        const pending = await registry.list('3');
        expect(pending).toHaveLength(1);
        expect(pending[0]?.serverName).toBe('crm');
        await registry.approve(pending[0]!.approvalId, '3');
        await expect(result).resolves.toMatchObject({ decision: 'approved' });
    });

    it('서버를 정하지 못하면 이름만 저장한다', async () => {
        const { store, inserted, takeoverArgs } = fakeStore();
        const registry = new ApprovalRegistry(store);
        const result = registry.request(
            { taskId: 't1', userId: '3', toolName: 'mcp_call', args: { server: 'crm', tool: 'search' }, server: { serverId: null, serverName: 'crm' } },
            { timeoutMs: 60_000 },
        );
        await new Promise((r) => setImmediate(r));
        expect(inserted[0]).toMatchObject({ serverId: null, serverName: 'crm' });
        expect(takeoverArgs[0]?.[3]).toBeNull();
        const pending = await registry.list('3');
        expect(pending[0]?.serverName).toBe('crm');
        await registry.reject(pending[0]!.approvalId, '3');
        await expect(result).resolves.toMatchObject({ decision: 'rejected' });
    });

    it('같은 호출을 다른 서버로 물으면 앞의 대기는 답 없이 끝나고, 그 카드에는 답할 수 없다', async () => {
        const registry = new ApprovalRegistry();
        const ask = (serverId: string | null, q = 'x') => registry.request(
            { taskId: 't1', userId: '3', toolName: 'crm::search', args: { q }, server: { serverId, serverName: 'crm' } }, { timeoutMs: 60_000 });
        const first = ask('mcp-a');
        const other = ask('mcp-a', 'y');
        const [a, y] = await registry.list('3');
        const second = ask('mcp-b');
        await expect(first).resolves.toMatchObject({ decision: 'rejected', reason: 'timeout' });
        await expect(registry.approve(a!.approvalId, '3')).resolves.toBe(false);
        const left = await registry.list('3');
        expect(left.map((p) => p.approvalId)).toEqual([y!.approvalId, left[1]!.approvalId]);
        const same = ask('mcp-b'); // 같은 서버로 물은 것은 끝내지 않는다
        for (const p of await registry.list('3')) await registry.approve(p.approvalId, '3');
        for (const r of [other, second, same]) await expect(r).resolves.toMatchObject({ decision: 'approved' });
    });

    it('승인 기록에 남길 서버 — 정한 서버의 id·이름, 못 정했으면 호출이 댄 이름만, 외부 호출이 아니면 없음', () => {
        const resolved = { serverId: 'mcp-a', serverName: 'crm', toolName: 'crm::search' };
        expect(approvalServerOf(runtime, 'crm::search', {}, resolved)).toEqual({ serverId: 'mcp-a', serverName: 'crm' });
        expect(approvalServerOf(runtime, 'mcp_call', { server: 'crm', tool: 'search' }, null)).toEqual({ serverId: null, serverName: 'crm' });
        expect(approvalServerOf(runtime, 'crm::search', {}, null)).toEqual({ serverId: null, serverName: 'crm' });
        expect(approvalServerOf(runtime, 'mcp__crm__search', {}, null)).toEqual({ serverId: null, serverName: 'crm' });
        expect(approvalServerOf(runtime, 'web_search', {}, null)).toBeNull();
        expect(approvalServerOf(runtime, 'mcp_call', { tool: 'search' }, null)).toBeNull();
    });
});
