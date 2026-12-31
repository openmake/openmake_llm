/**
 * 승인 기록의 대상 서버(259) — **실제 Postgres**. 저장된 결정은 같은 호출이라도 서버 id 가
 * 같을 때만 이어받는다. 모든 행은 트랜잭션 ROLLBACK 으로 사라진다.
 * TEST_DATABASE_URL(격리 시험 DB) 이 없으면 skip.
 */
import { randomUUID } from 'crypto';
import { Pool, type PoolClient } from 'pg';
import { AgentTaskApprovalRepository, hashApprovalArgs } from '../agent-task-approval-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('AgentTaskApprovalRepository — 대상 서버로 이어받기 (실제 Postgres)', () => {
    let pool: Pool;
    const tag = `srv-${randomUUID().slice(0, 8)}`;
    const userId = `${tag}-user`;
    const args = { server: 'crm', tool: 'search', args: { q: 'x' } };
    const argsHash = hashApprovalArgs(args);

    async function inTx(fn: (repo: AgentTaskApprovalRepository, task: (key: string) => Promise<string>) => Promise<void>): Promise<void> {
        const c: PoolClient = await pool.connect();
        try {
            await c.query('BEGIN');
            await c.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')`, [userId]);
            const task = async (key: string): Promise<string> => {
                const id = `${tag}-${key}`;
                await c.query(`INSERT INTO agent_tasks (id, user_id, goal, status) VALUES ($1, $2, 'server fixture', 'paused')`, [id, userId]);
                return id;
            };
            await fn(new AgentTaskApprovalRepository(c as unknown as Pool), task);
        } finally {
            await c.query('ROLLBACK').catch(() => undefined);
            c.release();
        }
    }

    /** 결정까지 끝난 미소비 승인 행 하나를 만든다. */
    async function decided(repo: AgentTaskApprovalRepository, taskId: string, key: string, serverId: string | null): Promise<string> {
        const approvalId = `${taskId}-${key}`;
        await repo.insertPending({
            approvalId, taskId, userId, toolName: 'mcp_call', args, argsHash, timeoutMs: 60_000,
            serverId, serverName: 'crm',
        });
        await repo.markDecided(approvalId, 'approved', undefined, userId, false);
        return approvalId;
    }

    beforeAll(() => { pool = new Pool({ connectionString: CONN, max: 2 }); });
    afterAll(async () => {
        await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => undefined);
        await pool.end();
    });

    it('서버가 같으면 이어받는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('same');
            const id = await decided(repo, t, 'a', 'mcp-a');
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-a'))
                .resolves.toMatchObject({ approval_id: id, server_id: 'mcp-a', server_name: 'crm' });
        });
    });

    it('서버가 다르면 이어받지 않고 옛 결정은 남는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('diff');
            const id = await decided(repo, t, 'a', 'mcp-a');
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-b')).resolves.toBeUndefined();
            expect(await repo.getById(id)).toMatchObject({ status: 'approved', consumed_at: null });
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-a'))
                .resolves.toMatchObject({ approval_id: id });
        });
    });

    it('한쪽만 NULL 이면 이어받지 않는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('one-null');
            await decided(repo, t, 'a', 'mcp-a');
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, null)).resolves.toBeUndefined();
            const t2 = await task('one-null-2');
            await decided(repo, t2, 'a', null);
            await expect(repo.takeoverForCall(t2, 'mcp_call', argsHash, 'mcp-a')).resolves.toBeUndefined();
        });
    });

    it('둘 다 NULL 이면 이어받는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('both-null');
            const id = await decided(repo, t, 'a', null);
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, null))
                .resolves.toMatchObject({ approval_id: id, server_id: null, server_name: 'crm' });
        });
    });

    it('대기 중인 행도 서버가 다르면 이어받지 않는다', async () => {
        await inTx(async (repo, task) => {
            const t = await task('pending');
            await repo.insertPending({
                approvalId: `${t}-p`, taskId: t, userId, toolName: 'mcp_call', args, argsHash,
                timeoutMs: 60_000, serverId: 'mcp-a', serverName: 'crm',
            });
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-b')).resolves.toBeUndefined();
            await expect(repo.takeoverForCall(t, 'mcp_call', argsHash, 'mcp-a'))
                .resolves.toMatchObject({ approval_id: `${t}-p`, status: 'pending' });
        });
    });
});
