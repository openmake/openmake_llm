/**
 * GDPR export — user_memories 가 현행 034 스키마 컬럼으로 조회되는지 + 카테고리 조회 실패가
 * 빈 배열로 위장되지 않고 `_meta.failedCategories` 로 드러나는지.
 * 배경: 2026-05-26 ~ 2026-09-07 user_memories 쿼리가 DROP 된 옛 컬럼을 조회해 매번 실패했고
 * catch 가 `[]` 로 바꿔 counts 0 으로 나갔다(조용한 실패). requireAuth/pool/audit mock, supertest.
 *
 * 2026-12-05: 사용자가 쓴 Custom Agent(user_agents)·users 의 사용자 작성 컬럼(custom_instructions·preferences 등)이
 * 내보내기에 없었다(삭제는 지우는데 내보내기는 안 담음). 가짜 pool 은 SELECT 목록에 적힌 컬럼만 돌려줘서,
 * `SELECT *` 로 바뀌면 행에 섞어 둔 비밀값이 응답에 새어 시험이 실패한다.
 * 같은 날 후속: 대화 폴더·대화의 folder_id/tags·모델 배정(본인 scope)·작업 템플릿(본인 소유)을 더했다.
 * 가짜 pool 은 컬럼 이름 오타를 못 잡는다 — 실제 스키마에서 같은 SELECT 를 돌리는 시험은 export.controller.db.test.ts.
 */
import express from 'express';
import request from 'supertest';

jest.mock('../../auth/middleware', () => ({
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        (req as unknown as { user: unknown }).user = { userId: 'u1', role: 'user' }; next();
    },
}));
jest.mock('../../data/user-manager', () => ({ isAdminRole: () => false }));
const query = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query }) }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
// 시간당 한도(user 5회)는 이 시험의 대상이 아니다 — 한 사용자(u1)로 요청이 5건을 넘으므로 429 가 나지 않게 넉넉히 둔다.
jest.mock('../../config/rate-limits', () => ({
    ...jest.requireActual('../../config/rate-limits'),
    RL_GDPR_EXPORT: { windowMs: 60 * 60 * 1000, limits: { user: 1000, admin: 1000 } },
}));

import { createExportController } from '../export.controller';

const app = express();
app.use('/api/users/me/export', createExportController());

const MEMORY_ROWS = [
    { id: 'm1', user_id: 'u1', content: '사용자는 TypeScript 를 선호한다', source: 'candidate', is_active: true },
    { id: 'm2', user_id: 'u1', content: '삭제된 기억', source: 'explicit', is_active: false },
];

/** 표에 저장된 행 전체 — 비밀값·계정 보안 상태까지 들어 있다. 응답에는 SELECT 로 고른 컬럼만 나가야 한다. */
const SECRET = 'SECRET-DO-NOT-EXPORT';
const USER_ROW = {
    id: 'u1', username: 'alice', email: 'u1@x', role: 'user', created_at: '2026-01-01T00:00:00Z',
    birth_date: '2000-01-01', custom_instructions: '한국어로 짧게 답해 줘', preferences: { theme: 'dark', responseStyle: 'concise' },
    artifacts_enabled: true,
    password_hash: SECRET, failed_login_count: 3, locked_until: '2026-12-31T00:00:00Z', tokens_valid_after: '2026-12-01T00:00:00Z',
    minor_status: 'adult',
};
const AGENT_ROWS = [
    {
        id: 'a1', user_id: 'u1', name: '번역가', description: '영한 번역', system_prompt: '너는 번역가다', allowed_tools: [], allowed_skills: [],
        icon: null, model: null, visibility: 'organization', org_id: 'org1', is_active: true, approval_status: 'approved',
        extension_id: null, usage_count: 4, created_at: '2026-02-01T00:00:00Z', updated_at: '2026-02-02T00:00:00Z',
    },
    {
        id: 'a2', user_id: 'u1', name: '지운 에이전트', description: null, system_prompt: '옛 지시문', allowed_tools: [], allowed_skills: [],
        icon: null, model: null, visibility: 'private', org_id: null, is_active: false, approval_status: 'approved',
        extension_id: null, usage_count: 0, created_at: '2026-01-15T00:00:00Z', updated_at: '2026-01-16T00:00:00Z',
    },
];

const FOLDER_ROWS = [{ id: 'f1', user_id: 'u1', name: '업무', position: 0, created_at: '2026-03-01T00:00:00Z', updated_at: '2026-03-01T00:00:00Z' }];
const ASSIGNMENT_ROWS = [
    { scope: 'u1', slot: 'chat', full_id: 'local-llm:test-model', params: {}, created_at: '2026-03-02T00:00:00Z', updated_at: '2026-03-02T00:00:00Z' },
    { scope: 'u1', slot: 'image', full_id: 'openrouter:test-image', params: { size: '1024x1024' }, created_at: '2026-03-02T00:00:00Z', updated_at: '2026-03-02T00:00:00Z' },
];
const TEMPLATE_ROWS = [
    {
        id: 't1', user_id: 'u1', name: '주간 보고', goal_template: '{{team}} 주간 보고서를 써 줘', params: [{ name: 'team' }], max_turns: 10,
        org_id: 'org1', created_at: '2026-03-03T00:00:00Z', updated_at: '2026-03-03T00:00:00Z',
    },
];

const IDENTITY_ROWS = [{ provider: 'google', subject: 'g-123', user_id: 'u1', created_at: '2026-03-04T00:00:00Z', access_token: SECRET }];

/** `SELECT a, b, c FROM` 의 컬럼만 남긴다(`*` 면 전부) — 쿼리가 고른 컬럼만 응답에 나가는지 보려고. */
function pickSelected(sql: string, row: Record<string, unknown>): Record<string, unknown> {
    const list = /^\s*SELECT\s+([\s\S]+?)\s+FROM\s/i.exec(sql)?.[1] ?? '*';
    if (list.trim() === '*') return { ...row };
    const cols = list.split(',').map((c) => c.trim());
    return Object.fromEntries(cols.filter((c) => c in row).map((c) => [c, row[c]]));
}

/** 테이블별 응답 — failTable 에 해당하는 쿼리는 throw. */
function armPool(failTable?: string) {
    query.mockImplementation(async (sql: string) => {
        if (failTable && sql.includes(`FROM ${failTable}`)) throw new Error(`column does not exist (${failTable})`);
        if (sql.includes('FROM user_memories')) return { rows: MEMORY_ROWS };
        if (sql.includes('FROM user_agents')) return { rows: AGENT_ROWS.map((r) => pickSelected(sql, r)) };
        if (sql.includes('FROM conversation_folders')) return { rows: FOLDER_ROWS.map((r) => pickSelected(sql, r)) };
        if (sql.includes('FROM model_assignments')) return { rows: ASSIGNMENT_ROWS.map((r) => pickSelected(sql, r)) };
        if (sql.includes('FROM agent_task_templates')) return { rows: TEMPLATE_ROWS.map((r) => pickSelected(sql, r)) };
        if (sql.includes('FROM user_oauth_identities')) return { rows: IDENTITY_ROWS.map((r) => pickSelected(sql, r)) };
        if (sql.includes('FROM users ')) return { rows: [pickSelected(sql, USER_ROW)] };
        return { rows: [] };
    });
}

/** 표 이름이 FROM 에 오는 쿼리의 SQL·인자 */
function callFor(table: string): [string, unknown[]] {
    const call = query.mock.calls.find(([sql]) => new RegExp(`FROM ${table}\\b`).test(String(sql)));
    expect(call).toBeDefined();
    return call as [string, unknown[]];
}

/** 바깥 쿼리의 WHERE 절(ORDER 앞까지) — 소유자 조건 하나뿐인지 보려고 */
function whereOf(sql: string): string {
    return (/\bWHERE\b([\s\S]*?)(?:\bORDER\b|$)/i.exec(sql)?.[1] ?? '').trim();
}

beforeEach(() => query.mockReset());

describe('export controller — user_memories', () => {
    it('034 스키마 컬럼(content/source/is_active)으로 조회하고 옛 컬럼을 참조하지 않는다', async () => {
        armPool();
        const res = await request(app).get('/api/users/me/export').expect(200);
        const call = query.mock.calls.find(([sql]) => String(sql).includes('FROM user_memories'));
        expect(call).toBeDefined();
        const [sql, params] = call as [string, unknown[]];
        expect(sql).toMatch(/content/);
        expect(sql).toMatch(/source/);
        expect(sql).toMatch(/is_active/);
        expect(sql).not.toMatch(/\b(category|key|value|importance)\b/);
        expect(sql).toMatch(/user_id\s*=\s*\$1/);
        expect(params).toEqual(['u1']);

        const body = JSON.parse(res.text);
        expect(body.userMemories).toHaveLength(2);
        expect(body._meta.counts.userMemories).toBe(2);
        expect(body._meta.failedCategories).toEqual([]);
        expect(body._meta.partial).toBe(false);
    });

    it('스킬 데이터는 스킬 add-on 의 데이터 의무 모듈이 종전과 같은 키·SQL 로 싣는다(응답 호환)', async () => {
        armPool();
        const res = await request(app).get('/api/users/me/export').expect(200);
        const body = JSON.parse(res.text);
        expect(body.skillManifests).toEqual([]);
        expect(body.agentSkills).toEqual([]);
        expect(body._meta.counts).toMatchObject({ skillManifests: 0, agentSkills: 0 });
        const sqls = query.mock.calls.map(([sql]) => String(sql));
        expect(sqls.some((q) => q.includes('FROM skill_manifests WHERE created_by = $1'))).toBe(true);
        expect(sqls.some((q) => q.includes('FROM agent_skills WHERE created_by = $1'))).toBe(true);
    });

    it('한 카테고리 조회가 실패하면 빈 배열로 계속하되 _meta 에 실패를 드러낸다', async () => {
        armPool('conversation_sessions');
        const res = await request(app).get('/api/users/me/export').expect(200);
        const body = JSON.parse(res.text);
        expect(body.conversationSessions).toEqual([]);
        expect(body._meta.failedCategories).toEqual(['conversation_sessions']);
        expect(body._meta.partial).toBe(true);
        // 다른 카테고리는 영향 없음
        expect(body.userMemories).toHaveLength(2);
    });

    it('쓰는 곳이 없는 옛 custom_agents 표는 조회하지 않는다 — customAgents 는 user_agents 에서 온다', async () => {
        armPool();
        const res = await request(app).get('/api/users/me/export').expect(200);
        const body = JSON.parse(res.text);
        expect(query.mock.calls.some(([sql]) => String(sql).includes('custom_agents'))).toBe(false);
        expect(body.customAgents.map((a: { id: string }) => a.id)).toEqual(['a1', 'a2']);
    });

    it('user_memories 조회 실패도 조용히 0 으로 위장되지 않는다', async () => {
        armPool('user_memories');
        const res = await request(app).get('/api/users/me/export').expect(200);
        const body = JSON.parse(res.text);
        expect(body.userMemories).toEqual([]);
        expect(body._meta.counts.userMemories).toBe(0);
        expect(body._meta.failedCategories).toContain('user_memories');
        expect(body._meta.partial).toBe(true);
    });
});

describe('export controller — 연결된 로그인', () => {
    it('본인의 신원 행만(user_id = $1) 싣고, 이름으로 고르지 않은 열은 나가지 않는다', async () => {
        armPool();
        const res = await request(app).get('/api/users/me/export').expect(200);
        const [sql, params] = callFor('user_oauth_identities');
        expect(whereOf(sql)).toBe('user_id = $1');
        expect(params).toEqual(['u1']);
        const body = JSON.parse(res.text);
        expect(body.oauthIdentities).toEqual([{ provider: 'google', subject: 'g-123', created_at: '2026-03-04T00:00:00Z' }]);
        expect(body._meta.counts.oauthIdentities).toBe(1);
        expect(res.text).not.toContain(SECRET);
    });
});

describe('export controller — 사용자가 쓴 Custom Agent·설정', () => {
    it('Custom Agent 는 본인 소유 user_agents 행만(user_id = $1) customAgents 로 싣는다', async () => {
        armPool();
        const res = await request(app).get('/api/users/me/export').expect(200);
        const [sql, params] = callFor('user_agents');
        // WHERE 는 소유자 하나뿐 — 인스턴스·조직 공개라 본인이 쓸 수 있는 남의 에이전트(visibility OR 절)는 싣지 않는다.
        expect(whereOf(sql)).toBe('user_id = $1');
        expect(params).toEqual(['u1']);

        const body = JSON.parse(res.text);
        expect(body.customAgents).toHaveLength(2);
        expect(body.customAgents[0]).toMatchObject({
            name: '번역가', description: '영한 번역', system_prompt: '너는 번역가다', visibility: 'organization', is_active: true,
        });
        // soft-delete 행도 본인 데이터 — is_active 로 구분해 포함
        expect(body.customAgents[1]).toMatchObject({ name: '지운 에이전트', is_active: false });
        expect(body._meta.counts.customAgents).toBe(2);
        expect(body._meta.failedCategories).toEqual([]);
    });

    it('user_agents 조회가 실패하면 빈 배열로 계속하되 _meta 에 드러낸다', async () => {
        armPool('user_agents');
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        expect(body.customAgents).toEqual([]);
        expect(body._meta.counts.customAgents).toBe(0);
        expect(body._meta.failedCategories).toEqual(['user_agents']);
        expect(body._meta.partial).toBe(true);
        expect(body.userMemories).toHaveLength(2);
    });

    it('users 의 사용자 작성 값·설정(custom_instructions·preferences·birth_date·artifacts_enabled)을 싣는다', async () => {
        armPool();
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        expect(body.user).toEqual({
            id: 'u1', username: 'alice', email: 'u1@x', role: 'user', created_at: '2026-01-01T00:00:00Z',
            birth_date: '2000-01-01', custom_instructions: '한국어로 짧게 답해 줘',
            preferences: { theme: 'dark', responseStyle: 'concise' }, artifacts_enabled: true,
        });
        const [, params] = callFor('users');
        expect(params).toEqual(['u1']);
    });

    it('비밀값·계정 보안 상태는 싣지 않는다 — users 행에 있어도, 비밀값 표는 조회도 하지 않는다', async () => {
        armPool();
        const res = await request(app).get('/api/users/me/export').expect(200);
        const body = JSON.parse(res.text);
        for (const col of ['password_hash', 'failed_login_count', 'locked_until', 'tokens_valid_after', 'minor_status']) {
            expect(body.user).not.toHaveProperty(col);
        }
        expect(res.text).not.toContain(SECRET);
        const sqls = query.mock.calls.map(([sql]) => String(sql));
        // API 키 해시·암호화된 provider 키·OAuth 토큰·푸시 토큰이 든 표
        for (const table of ['user_api_keys', 'user_external_api_keys', 'external_connections', 'mobile_push_tokens', 'push_subscriptions']) {
            expect(sqls.some((q) => new RegExp(`\\b${table}\\b`).test(q))).toBe(false);
        }
        expect(sqls.some((q) => /\bpassword_hash\b|\bkey_hash\b|\bencrypted_|\baccess_token\b|\brefresh_token\b/.test(q))).toBe(false);
    });
});

describe('export controller — 대화 폴더·모델 배정·작업 템플릿', () => {
    it('대화의 folder_id·tags 와 본인 대화 폴더(conversationFolders)를 싣는다', async () => {
        armPool();
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        const [sessionSql] = callFor('conversation_sessions');
        expect(sessionSql).toMatch(/\bs\.folder_id\b/);
        expect(sessionSql).toMatch(/\bs\.tags\b/);

        const [sql, params] = callFor('conversation_folders');
        expect(whereOf(sql)).toBe('user_id = $1');
        expect(params).toEqual(['u1']);
        expect(body.conversationFolders).toEqual([
            { id: 'f1', name: '업무', position: 0, created_at: '2026-03-01T00:00:00Z', updated_at: '2026-03-01T00:00:00Z' },
        ]);
        expect(body._meta.counts.conversationFolders).toBe(1);
    });

    it('모델 배정은 scope 가 본인인 행만 — 전역(__global__) 배정은 조건과 인자로 빠진다', async () => {
        armPool();
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        const [sql, params] = callFor('model_assignments');
        expect(whereOf(sql)).toBe('scope = $1 AND scope <> $2');
        expect(params).toEqual(['u1', '__global__']);
        expect(body.modelAssignments).toEqual([
            { slot: 'chat', full_id: 'local-llm:test-model', params: {}, created_at: '2026-03-02T00:00:00Z', updated_at: '2026-03-02T00:00:00Z' },
            { slot: 'image', full_id: 'openrouter:test-image', params: { size: '1024x1024' }, created_at: '2026-03-02T00:00:00Z', updated_at: '2026-03-02T00:00:00Z' },
        ]);
        expect(body._meta.counts.modelAssignments).toBe(2);
    });

    it('작업 템플릿은 본인이 만든 행만(user_id = $1) — 조직 공유된 남의 템플릿 OR 절이 없다', async () => {
        armPool();
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        const [sql, params] = callFor('agent_task_templates');
        expect(whereOf(sql)).toBe('user_id = $1');
        expect(params).toEqual(['u1']);
        expect(body.agentTaskTemplates).toEqual([
            {
                id: 't1', name: '주간 보고', goal_template: '{{team}} 주간 보고서를 써 줘', params: [{ name: 'team' }], max_turns: 10,
                org_id: 'org1', created_at: '2026-03-03T00:00:00Z', updated_at: '2026-03-03T00:00:00Z',
            },
        ]);
        expect(body._meta.counts.agentTaskTemplates).toBe(1);
    });

    it.each([
        ['conversation_folders', 'conversationFolders'],
        ['model_assignments', 'modelAssignments'],
        ['agent_task_templates', 'agentTaskTemplates'],
    ])('%s 조회가 실패하면 빈 배열로 계속하되 _meta 에 드러낸다', async (table, key) => {
        armPool(table);
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        expect(body[key]).toEqual([]);
        expect(body._meta.counts[key]).toBe(0);
        expect(body._meta.failedCategories).toEqual([table]);
        expect(body._meta.partial).toBe(true);
        expect(body.customAgents).toHaveLength(2);
    });
});
