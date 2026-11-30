/**
 * 확장 설치 Custom Agent 승인(206) — 사용자 확인 없이 들어온 설치(조직 배포)의 시스템 프롬프트는 승인 전까지 쓰이지 않는다.
 *
 * 계약:
 *  - 실행·목록·공유 경로는 approval_status='approved' 만 본다(pending 은 채팅에 쓰일 수 없다).
 *  - 승인·거절은 소유자 본인의 pending 행만 바꾼다. 거절은 soft-delete + 이름 비키기.
 */
import type { Pool } from 'pg';
import { UserAgentRepository } from '../user-agent-repository';

function fakePool(rows: (sql: string, params: unknown[]) => unknown[] = () => []): { pool: Pool; calls: Array<{ sql: string; params: unknown[] }> } {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
        query: async (sql: string, params: unknown[] = []) => {
            const norm = sql.replace(/\s+/g, ' ').trim();
            calls.push({ sql: norm, params });
            const r = rows(norm, params);
            return { rows: r, rowCount: r.length };
        },
    } as unknown as Pool;
    return { pool, calls };
}

describe('UserAgentRepository — 승인 상태 필터', () => {
    it('실행 경로(getByIdVisibleToUser)·목록·공유 전환은 승인된 에이전트만 본다', async () => {
        const { pool, calls } = fakePool();
        const repo = new UserAgentRepository(pool);
        await repo.getByIdVisibleToUser('a1', 'u1');
        await repo.listVisibleToUser('u1', 'org1');
        await repo.setVisibility('a1', 'u1', 'shared');
        for (const c of calls) expect(c.sql).toContain("approval_status = 'approved'");
    });

    it('생성은 기본 approved, 확장 설치분은 pending 으로 넣는다', async () => {
        const { pool, calls } = fakePool(() => [{ id: 'x' }]);
        const repo = new UserAgentRepository(pool);
        await repo.create({ id: 'a1', userId: 'u1', name: 'n', systemPrompt: 'p' });
        await repo.create({ id: 'a2', userId: 'u1', name: 'm', systemPrompt: 'p', approvalStatus: 'pending' });
        expect(calls[0].params.at(-1)).toBe('approved');
        expect(calls[1].params.at(-1)).toBe('pending');
    });

    it('승인·거절은 소유자의 pending 행만 대상으로 하고, 거절은 이름을 비킨다', async () => {
        const { pool, calls } = fakePool(() => []);
        const repo = new UserAgentRepository(pool);
        expect(await repo.approve('a1', 'u1')).toBeUndefined();
        expect(await repo.reject('a1', 'u1')).toBe(false);
        for (const c of calls) {
            expect(c.sql).toContain('user_id = $2');
            expect(c.sql).toContain("approval_status = 'pending'");
            expect(c.params).toEqual(['a1', 'u1']);
        }
        expect(calls[1].sql).toContain('is_active = FALSE');
        expect(calls[1].sql).toContain("'-rejected-'");
    });

    it('승인 대기 목록·개수는 본인 것만', async () => {
        const { pool, calls } = fakePool((sql) => (sql.includes('COUNT') ? [{ count: '2' }] : []));
        const repo = new UserAgentRepository(pool);
        await repo.listPendingForUser('u1');
        expect(await repo.countPendingForUser('u1')).toBe(2);
        for (const c of calls) {
            expect(c.sql).toContain('user_id = $1');
            expect(c.sql).toContain("approval_status = 'pending'");
        }
    });
});
