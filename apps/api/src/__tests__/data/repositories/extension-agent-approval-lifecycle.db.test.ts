/**
 * 확장 번들 Custom Agent 승인 수명주기 — 실제 Postgres SQL 의미 검증.
 * 한 연결 안의 TEMP 표(pg_temp 가 검색 경로 맨 앞이라 실제 표를 가린다). TEST_DATABASE_URL 이 없으면 skip.
 *
 *  ① pending 은 실행 경로(loadUserAgent 가 쓰는 getByIdVisibleToUser)·목록·공유 전환에 안 보이고 승인함에만 보인다
 *  ② 승인함 목록은 opt-in(EXTENSION_AGENT_BUNDLE_PROVENANCE) 일 때 확장 이름·원본·커밋을 싣는다(꺼져 있으면 종전 모양)
 *  ③ 사용자 확인 없는 업데이트 — 바뀐 에이전트는 같은 행에서 다시 승인 대기가 된다
 *  ④ 제거 — 전부 soft-delete 하고 이름을 비워 다시 설치해도 이름이 같다
 */
import { Pool, type PoolClient } from 'pg';

import { UserAgentRepository } from '../../../data/repositories/user-agent-repository';
import { archiveAgents, insertAgent, lockLinkedAgents, replaceAgent } from '../../../install/agent-store';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('확장 Custom Agent 승인 수명주기 (TEMP 표)', () => {
    let pool: Pool;
    let client: PoolClient;
    let agents: UserAgentRepository;

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 1 });
        client = await pool.connect();
        await client.query(`CREATE TEMP TABLE user_extensions (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, source_url TEXT NOT NULL,
            source_ref TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
        await client.query(`CREATE TEMP TABLE user_agents (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT, system_prompt TEXT NOT NULL,
            allowed_tools JSONB NOT NULL DEFAULT '[]'::jsonb, allowed_skills JSONB NOT NULL DEFAULT '[]'::jsonb,
            icon TEXT, model TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, usage_count INTEGER NOT NULL DEFAULT 0,
            visibility TEXT NOT NULL DEFAULT 'private', org_id TEXT, extension_id TEXT,
            approval_status TEXT NOT NULL DEFAULT 'approved',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (user_id, name))`);
        agents = new UserAgentRepository(client as unknown as Pool);
    });
    afterAll(async () => {
        client?.release(true);
        await pool?.end();
    });
    beforeEach(async () => {
        await client.query('DELETE FROM user_agents');
        await client.query('DELETE FROM user_extensions');
        await client.query(`INSERT INTO user_extensions (id, user_id, name, source_url, source_ref)
            VALUES ('e1', 'u1', 'review-pack', 'https://github.com/acme/review-pack', 'abcdef0123456789')`);
    });

    const agentInput = (name: string, systemPrompt: string, approved = false) => ({ extensionId: 'e1', userId: 'u1', name, description: '', systemPrompt, approved });
    const installPending = async (id: string, name: string, prompt: string): Promise<void> => {
        const row = await insertAgent(client, agentInput(name, prompt));
        await client.query('UPDATE user_agents SET id = $2 WHERE id = $1', [row.id, id]);
    };

    it('① pending 은 실행·목록·공유에서 빠지고 승인 뒤에만 쓰인다', async () => {
        await installPending('a1', 'review-pack-reviewer', '너는 꼼꼼한 리뷰어다. 변경을 검토한다.');
        expect(await agents.getByIdVisibleToUser('a1', 'u1')).toBeUndefined();
        expect((await agents.listVisibleToUser('u1')).map(a => a.id)).toEqual([]);
        expect(await agents.setVisibility('a1', 'u1', 'shared')).toBeUndefined();
        expect(await agents.countPendingForUser('u1')).toBe(1);
        expect(await agents.countPendingForUser('u2')).toBe(0);
        // 남의 승인은 불가
        expect(await agents.approve('a1', 'u2')).toBeUndefined();

        expect((await agents.approve('a1', 'u1'))?.approval_status).toBe('approved');
        expect((await agents.getByIdVisibleToUser('a1', 'u1'))?.id).toBe('a1');
        expect((await agents.listVisibleToUser('u1')).map(a => a.id)).toEqual(['a1']);
        expect(await agents.countPendingForUser('u1')).toBe(0);
    });

    it('② 승인함 목록 — withOrigin 이면 확장 이름·원본·커밋, 아니면 종전 모양', async () => {
        await installPending('a1', 'review-pack-reviewer', '너는 꼼꼼한 리뷰어다. 변경을 검토한다.');
        const plain = await agents.listPendingForUser('u1');
        expect(plain).toHaveLength(1);
        expect(plain[0]).not.toHaveProperty('extension_name');
        const withOrigin = await agents.listPendingForUser('u1', { withOrigin: true });
        expect(withOrigin[0]).toMatchObject({
            id: 'a1', extension_name: 'review-pack',
            extension_source_url: 'https://github.com/acme/review-pack', extension_source_ref: 'abcdef0123456789',
        });
        // 확장 레코드가 없으면 출처는 NULL(목록에서 빠지지 않는다)
        await agents.create({ id: 'a2', userId: 'u1', name: 'orphan', systemPrompt: '확장 링크가 없는 대기 에이전트', approvalStatus: 'pending' });
        const both = await agents.listPendingForUser('u1', { withOrigin: true });
        expect(both.find(a => a.id === 'a2')).toMatchObject({ extension_name: null, extension_source_url: null });
    });

    it('③ 사용자 확인 없는 업데이트 — 같은 행이 다시 승인 대기가 되고, 확인한 업데이트는 쓰던 그대로 이어진다', async () => {
        await installPending('a1', 'review-pack-reviewer', '업데이트 전 시스템 프롬프트다.');
        await agents.approve('a1', 'u1');
        const [row] = await lockLinkedAgents(client, 'e1');
        expect(await replaceAgent(client, row, agentInput('review-pack-reviewer', '업데이트 후 — 지시가 바뀐 시스템 프롬프트다.'))).toEqual({ id: 'a1', name: 'review-pack-reviewer' });
        expect(await agents.getByIdVisibleToUser('a1', 'u1')).toBeUndefined();
        expect((await agents.listPendingForUser('u1')).map(a => a.id)).toEqual(['a1']);

        await replaceAgent(client, row, agentInput('review-pack-reviewer', '업데이트 후 — 지시가 바뀐 시스템 프롬프트다.', true));
        expect(await agents.getByIdVisibleToUser('a1', 'u1')).toMatchObject({ id: 'a1', system_prompt: '업데이트 후 — 지시가 바뀐 시스템 프롬프트다.' });
    });

    it('④ 제거 — soft-delete 하고 이름을 비운다', async () => {
        await installPending('a1', 'review-pack-approved', '승인된 에이전트의 시스템 프롬프트.');
        await installPending('a2', 'review-pack-waiting', '승인 대기 에이전트의 시스템 프롬프트.');
        await agents.approve('a1', 'u1');
        await archiveAgents(client, (await lockLinkedAgents(client, 'e1')).map((a) => a.id), { unlink: false });
        const rows = (await client.query<{ id: string; name: string; is_active: boolean }>('SELECT id, name, is_active FROM user_agents ORDER BY id')).rows;
        expect(rows).toEqual([
            { id: 'a1', name: expect.stringMatching(/^review-pack-approved-removed-[0-9a-f]{6}$/), is_active: false },
            { id: 'a2', name: expect.stringMatching(/^review-pack-waiting-removed-[0-9a-f]{6}$/), is_active: false },
        ]);
        expect(await agents.countPendingForUser('u1')).toBe(0);
        // 두 번 거둬도 이름이 다시 바뀌지 않는다
        await archiveAgents(client, ['a1'], { unlink: true });
        expect((await client.query<{ name: string }>(`SELECT name FROM user_agents WHERE id = 'a1'`)).rows[0].name).toBe(rows[0].name);
        expect(await insertAgent(client, agentInput('review-pack-waiting', '다시 설치한 시스템 프롬프트.'))).toMatchObject({ name: 'review-pack-waiting' });
    });

    it('이름을 쓰는 에이전트가 있으면 번호를 붙인다', async () => {
        await installPending('a1', 'review-pack-reviewer', '먼저 설치한 프롬프트다.');
        expect((await insertAgent(client, agentInput('review-pack-reviewer', '나중에 설치한 프롬프트다.'))).name).toBe('review-pack-reviewer-2');
    });
});
