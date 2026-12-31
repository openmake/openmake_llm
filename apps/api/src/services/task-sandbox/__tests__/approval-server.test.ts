/**
 * 승인 기록의 대상 서버(259) — request 가 서버를 저장하고, 대기 목록에 서버 이름이 나온다.
 */
import { ApprovalRegistry, getApprovalRegistry, type ApprovalStore } from '../approval-gate';
import { approvalServerOf } from '../../../tool-contract/canonical-tool-name';
import { AgentTaskApprovalRepository, ApprovalOutcomeUnknownError, type ApprovalRow } from '../../../data/repositories/agent-task-approval-repository';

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

jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));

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

    /** 다른 서버의 행을 닫는 저장소 — 닫은 id 를 돌려준다. fail 이 던지면 하나도 바뀌지 않는다 */
    function closingStore(fail: (serverId: string | null | undefined) => void = () => undefined) {
        const rows: Array<{ id: string; hash: string; server: string | null | undefined }> = [];
        const { store } = fakeStore();
        const insertPending: ApprovalStore['insertPending'] = async (row) => {
            fail(row.serverId);
            const closed = rows.filter((r) => r.hash === row.argsHash && r.server !== row.serverId).map((r) => r.id);
            rows.push({ id: row.approvalId, hash: row.argsHash, server: row.serverId });
            return closed;
        };
        const registry = new ApprovalRegistry({ ...store, insertPending, listPending: async () => [], getPending: async () => undefined, markDecided: async () => false });
        const ask = async (serverId: string | null, q = 'x') => {
            const p = registry.request(
                { taskId: 't1', userId: '3', toolName: 'crm::search', args: { q }, server: { serverId, serverName: 'crm' } }, { timeoutMs: 60_000 });
            await new Promise((r) => setImmediate(r));
            return { p };
        };
        return { registry, ask };
    }

    it('같은 호출을 다른 서버로 물으면 저장소가 닫은 행의 대기만 답 없이 끝나고, 그 카드에는 답할 수 없다', async () => {
        const { registry, ask } = closingStore();
        const first = await ask('mcp-a');
        const other = await ask('mcp-a', 'y');
        const [a, y] = await registry.list('3');
        const second = await ask('mcp-b');
        await expect(first.p).resolves.toMatchObject({ decision: 'rejected', reason: 'timeout' });
        await expect(registry.approve(a!.approvalId, '3')).resolves.toBe(false);
        const left = await registry.list('3');
        expect(left.map((p) => [p.approvalId, p.serverId])).toEqual([[y!.approvalId, 'mcp-a'], [expect.any(String), 'mcp-b']]);
        for (const p of left) await registry.approve(p.approvalId, '3');
        for (const r of [other, second]) await expect(r.p).resolves.toMatchObject({ decision: 'approved' });
    });

    it('새 요청을 저장하지 못한 것이 분명하면 메모리로 묻고, 앞 서버의 대기도 그대로 답을 받는다', async () => {
        const { registry, ask } = closingStore((serverId) => { if (serverId === 'mcp-b') throw new Error('db down'); });
        const both = [await ask('mcp-a'), await ask('mcp-b')];
        const cards = await registry.list('3');
        expect(cards.map((p) => p.serverId)).toEqual(['mcp-a', 'mcp-b']);
        for (const p of cards) await registry.approve(p.approvalId, '3');
        for (const r of both) await expect(r.p).resolves.toMatchObject({ decision: 'approved' });
    });

    it('요청이 저장됐는지 모르면 묻지도 실행하지도 않고, 묻지 않았다고 표시한다', async () => {
        const { registry, ask } = closingStore(() => { throw new ApprovalOutcomeUnknownError(new Error('read ECONNRESET')); });
        await expect((await ask('mcp-a')).p).resolves.toEqual({ decision: 'rejected', reason: 'timeout', unasked: true, waitedMs: 0 });
        await expect(registry.list('3')).resolves.toEqual([]);
    });

    it('재시작 뒤 저장소에서 읽은 대기에도 서버 이름과 id 가 나온다', async () => {
        const { store } = fakeStore();
        await store.insertPending({ approvalId: 'p1', taskId: 't1', userId: '3', toolName: 'crm::search', args: {}, argsHash: 'h', timeoutMs: 60_000, serverId: 'mcp-a', serverName: 'crm' });
        await expect(new ApprovalRegistry(store).list('3')).resolves.toMatchObject([{ approvalId: 'p1', serverName: 'crm', serverId: 'mcp-a' }]);
    });

    it('운영 레지스트리도 서버 id 를 저장소의 이어받기까지 넘긴다', async () => {
        const row = { approval_id: 'p1', status: 'approved', answer_text: null, decided_at: new Date().toISOString(), consumed_at: new Date().toISOString() };
        const spy = jest.spyOn(AgentTaskApprovalRepository.prototype, 'takeoverForCall').mockResolvedValue(row as unknown as ApprovalRow);
        const r = await getApprovalRegistry().request(
            { taskId: 't-lazy', userId: '3', toolName: 'crm::search', args: {}, server: { serverId: 'mcp-a', serverName: 'crm' } }, { timeoutMs: 1000 });
        expect(r.decision).toBe('approved');
        expect(spy).toHaveBeenCalledWith('t-lazy', 'crm::search', expect.any(String), 'mcp-a');
        spy.mockRestore();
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
