/**
 * GDPR export — 실제 스키마(baseline + 코어·add-on 마이그레이션 전부)에서 내보내기 SELECT 를 그대로 돌린다.
 * 가짜 pool 시험(export.controller.test.ts)은 컬럼 이름 오타·없는 표를 못 잡는다. 여기서는 조회가 하나라도
 * 실패하면 그 라벨이 `_meta.failedCategories` 에 실리므로 빈 배열인지 본다(2026-09-07 user_memories 가 DROP 된
 * 옛 컬럼을 넉 달간 조회한 것과 같은 부류를 막는다).
 *
 * 본인 소유 행만 나가는지도 실제 행으로 본다 — 남의 행(같은 조직에 공개된 에이전트·템플릿 포함)과 전역 모델 배정을
 * 함께 넣어 두고 응답에 없는지 확인한다.
 *
 * TEST_DATABASE_URL 이 없으면 skip 한다(일회용 DB 전용 — scripts/setup-test-db.sh). 행 id 에 무작위 꼬리를 붙이고
 * 끝나면 지운다.
 */
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';

const mockUser: { userId: string } = { userId: '' };
jest.mock('../../auth/middleware', () => ({
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        (req as unknown as { user: unknown }).user = { userId: mockUser.userId, role: 'user' }; next();
    },
}));
jest.mock('../../data/user-manager', () => ({ isAdminRole: () => false }));
jest.mock('../../data/models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
// add-on 데이터는 각 add-on 의 시험이 맡는다 — 여기서는 Base 조회만 본다.
jest.mock('../../addon-host/addon-data', () => ({ getAddonDataModules: () => [] }));

import { getPool } from '../../data/models/unified-database';
import { DATA_EXPORT_LIMITS } from '../../config/http-data-limits';
import { createExportController } from '../export.controller';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

const TAG = randomUUID().replace(/-/g, '').slice(0, 10);
const OWNER = `t-exp-own-${TAG}`;
const OTHER = `t-exp-oth-${TAG}`;
const ORG = `t-exp-org-${TAG}`;
const GLOBAL_SLOT = `t_export_${TAG}`;
/** users 행에 넣어 두는 비밀값 표식 — 응답 어디에도 나오면 안 된다 */
const SECRET = `secret-${TAG}`;
const id = (name: string): string => `${name}-${TAG}`;

describeOrSkip('export controller — 실제 스키마에서 Base 조회 (일회용 DB)', () => {
    let pool: Pool;
    const app = express();
    app.use('/api/users/me/export', createExportController());

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 2 });
        (getPool as jest.Mock).mockReturnValue(pool);

        await pool.query(
            `INSERT INTO users (id, username, password_hash, email, role, birth_date, custom_instructions, preferences, failed_login_count)
             VALUES ($1, $1, $2, NULL, 'user', '2000-01-01', '한국어로 짧게', '{"theme":"dark"}'::jsonb, 2),
                    ($3, $3, $2, NULL, 'user', NULL, '남의 지시문', '{}'::jsonb, 0)`,
            [OWNER, SECRET, OTHER]);
        await pool.query(`INSERT INTO organizations (id, name, slug, created_by) VALUES ($1, $1, $1, $2)`, [ORG, OWNER]);

        // 대화 폴더·대화(folder_id·tags)·메시지
        await pool.query(
            `INSERT INTO conversation_folders (id, user_id, name, position) VALUES ($1, $2, '업무', 0), ($3, $4, '남의 폴더', 0)`,
            [id('f-own'), OWNER, id('f-oth'), OTHER]);
        await pool.query(
            `INSERT INTO conversation_sessions (id, user_id, title, folder_id, tags)
             VALUES ($1, $2, '내 대화', $3, ARRAY['gdpr','export']), ($4, $5, '남의 대화', $6, '{}')`,
            [id('s-own'), OWNER, id('f-own'), id('s-oth'), OTHER, id('f-oth')]);
        // 답이 시작되기 전에 중단된 턴 — 질문과 같은 시각이면 저장 순서와 무관하게 중단된 답이 먼저다(새 질문이 앞 답을 중단시킨다)
        await pool.query(`INSERT INTO conversation_messages (session_id, role, content, created_at, interrupted)
            VALUES ($1, 'user', '안녕', '2026-12-24T00:00:00Z', FALSE), ($1, 'assistant', '', '2026-12-24T00:00:00Z', TRUE)`, [id('s-own')]);

        // Custom Agent — 남의 것은 인스턴스 공개·같은 조직 공개 둘 다
        await pool.query(
            `INSERT INTO user_agents (id, user_id, name, system_prompt, visibility, org_id) VALUES
                ($1, $2, '내 번역가', '너는 번역가다', 'organization', $3),
                ($4, $5, '남의 공개 에이전트', '공개', 'shared', NULL),
                ($6, $5, '남의 조직 에이전트', '조직', 'organization', $3)`,
            [id('a-own'), OWNER, ORG, id('a-shared'), OTHER, id('a-org')]);

        // 모델 배정 — 본인·남·전역
        await pool.query(
            `INSERT INTO model_assignments (scope, slot, full_id, params) VALUES
                ($1, 'image', 'openrouter:test-image', '{"size":"1024x1024"}'::jsonb),
                ($2, 'image', 'openrouter:other-image', '{}'::jsonb),
                ('__global__', $3, 'local-llm:global-model', '{}'::jsonb)`,
            [OWNER, OTHER, GLOBAL_SLOT]);

        // 작업 템플릿 — 본인(개인·조직 공유)과 같은 조직에 공유된 남의 템플릿
        await pool.query(
            `INSERT INTO agent_task_templates (id, user_id, name, goal_template, params, org_id) VALUES
                ($1, $2, '주간 보고', '{{team}} 보고서', '[{"name":"team"}]'::jsonb, NULL),
                ($3, $2, '조직 보고', '조직 보고서', NULL, $4),
                ($5, $6, '남의 조직 템플릿', '남의 목표', NULL, $4)`,
            [id('t-own'), OWNER, id('t-own-org'), ORG, id('t-oth'), OTHER]);

        await pool.query(`INSERT INTO user_memories (id, user_id, content) VALUES ($1, $2, '고양이를 키운다')`, [id('m-own'), OWNER]);

        // 에이전트 작업 — 본인 둘(끝난 것은 결과가 요약 한도보다 길다)과 남의 것
        await pool.query(
            `INSERT INTO agent_tasks (id, user_id, goal, status, result, created_at) VALUES
                ($1, $2, '긴 보고서', 'completed', repeat('가', $3::int), NOW() - INTERVAL '1 hour'),
                ($4, $2, '아직 도는 작업', 'running', NULL, NOW()),
                ($5, $6, '남의 작업', 'completed', '남의 결과', NOW())`,
            [id('k-long'), OWNER, DATA_EXPORT_LIMITS.TASK_RESULT_SUMMARY_CHARS + 1, id('k-run'), id('k-oth'), OTHER]);

        await pool.query(
            `INSERT INTO user_oauth_identities (provider, subject, user_id) VALUES ('google', $1, $2), ('google', $3, $4)`,
            [id('g-own'), OWNER, id('g-oth'), OTHER]);
    });

    afterAll(async () => {
        if (!pool) return;
        await pool.query(`DELETE FROM model_assignments WHERE scope = ANY($1::text[]) OR (scope = '__global__' AND slot = $2)`,
            [[OWNER, OTHER], GLOBAL_SLOT]);
        await pool.query(`DELETE FROM organizations WHERE id = $1`, [ORG]);
        // 대화·메시지·폴더·에이전트·템플릿·메모리는 users FK ON DELETE CASCADE 로 함께 지워진다
        await pool.query(`DELETE FROM users WHERE id = ANY($1::text[])`, [[OWNER, OTHER]]);
        await pool.end();
    });

    it('모든 Base 조회가 실제 스키마에서 성공하고 본인 행만 싣는다', async () => {
        mockUser.userId = OWNER;
        const res = await request(app).get('/api/users/me/export').expect(200);
        const body = JSON.parse(res.text);

        // 조회가 하나라도 실패(컬럼 오타·없는 표)하면 여기에 라벨이 실린다
        expect(body._meta.failedCategories).toEqual([]);
        expect(body._meta.partial).toBe(false);

        expect(body.user).toMatchObject({
            id: OWNER, birth_date: expect.any(String), custom_instructions: '한국어로 짧게', preferences: { theme: 'dark' },
        });
        for (const col of ['password_hash', 'failed_login_count', 'locked_until', 'tokens_valid_after', 'minor_status']) {
            expect(body.user).not.toHaveProperty(col);
        }
        expect(res.text).not.toContain(SECRET);

        expect(body.conversationSessions).toHaveLength(1);
        expect(body.conversationSessions[0]).toMatchObject({ id: id('s-own'), folder_id: id('f-own'), tags: ['gdpr', 'export'] });
        // 본인 데이터라 글 없이 중단된 답도 싣되, 중단됐음이 함께 나간다
        expect(body.conversationSessions[0].messages).toEqual([
            expect.objectContaining({ role: 'assistant', content: '', interrupted: true }),
            expect.objectContaining({ role: 'user', content: '안녕', interrupted: false }),
        ]);

        expect(body.conversationFolders).toEqual([
            { id: id('f-own'), name: '업무', position: 0, created_at: expect.any(String), updated_at: expect.any(String) },
        ]);

        expect(body.customAgents.map((a: { id: string }) => a.id)).toEqual([id('a-own')]);
        expect(body.customAgents[0]).toMatchObject({ name: '내 번역가', system_prompt: '너는 번역가다', visibility: 'organization', org_id: ORG });

        expect(body.modelAssignments).toEqual([
            { slot: 'image', full_id: 'openrouter:test-image', params: { size: '1024x1024' }, created_at: expect.any(String), updated_at: expect.any(String) },
        ]);

        expect(body.agentTaskTemplates.map((t: { id: string }) => t.id).sort()).toEqual([id('t-own'), id('t-own-org')].sort());
        expect(body.agentTaskTemplates.find((t: { id: string }) => t.id === id('t-own'))).toMatchObject({
            name: '주간 보고', goal_template: '{{team}} 보고서', params: [{ name: 'team' }], max_turns: 10, org_id: null,
        });

        expect(body.userMemories.map((m: { id: string }) => m.id)).toEqual([id('m-own')]);

        // 작업 — 목표·상태·결과 요약. 요약 한도를 넘는 결과는 잘리고 잘렸음을 알린다
        expect(body.agentTasks).toEqual([
            expect.objectContaining({ id: id('k-run'), goal: '아직 도는 작업', status: 'running', result_summary: null, result_truncated: false }),
            expect.objectContaining({
                id: id('k-long'), goal: '긴 보고서', status: 'completed',
                result_summary: '가'.repeat(DATA_EXPORT_LIMITS.TASK_RESULT_SUMMARY_CHARS), result_truncated: true,
            }),
        ]);

        expect(body.oauthIdentities).toEqual([{ provider: 'google', subject: id('g-own'), created_at: expect.any(String) }]);

        expect(body._meta.counts).toEqual({
            conversationSessions: 1, conversationFolders: 1, customAgents: 1, modelAssignments: 1, agentTaskTemplates: 2, userMemories: 1,
            agentTasks: 2, oauthIdentities: 1,
        });
    });

    it('남의 계정으로 내보내면 그 사람 행만 — 조직 공유 템플릿·조직 에이전트도 소유자에게만 실린다', async () => {
        mockUser.userId = OTHER;
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        expect(body._meta.failedCategories).toEqual([]);
        expect(body.customAgents.map((a: { id: string }) => a.id).sort()).toEqual([id('a-org'), id('a-shared')].sort());
        expect(body.agentTaskTemplates.map((t: { id: string }) => t.id)).toEqual([id('t-oth')]);
        expect(body.modelAssignments.map((m: { full_id: string }) => m.full_id)).toEqual(['openrouter:other-image']);
        expect(body.conversationFolders.map((f: { id: string }) => f.id)).toEqual([id('f-oth')]);
        expect(body.userMemories).toEqual([]);
        expect(body.agentTasks.map((t: { id: string }) => t.id)).toEqual([id('k-oth')]);
    });
});
