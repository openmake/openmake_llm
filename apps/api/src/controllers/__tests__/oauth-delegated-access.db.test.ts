/**
 * 미확인 계정에 이메일 주인이 처음 OAuth 로 들어올 때 로그인 없이 실행되는 통로를 닫는다(보안 점검 G-1·G-3)
 * — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 *  ① OAuth 로그인 기록이 없으면 트리거·예약·도구 서버·외부 키·푸시·공유·작업을 닫고, 내용물은 남긴다
 *  ② 기록이 있으면(주인이 쓰던 계정) 비밀번호·토큰·API 키만 폐기한다
 *  ③ 비밀번호 세션으로 받은 기록은 근거가 아니다
 *  ④ 기록 조회가 실패하면 닫는다 · add-on 을 불러오지 못하면 로그인을 거절한다
 *  ⑦ 폐기 순간에 돌고 있던 채팅·작업도 멈춘다(H-4)
 *  ⑥ 닫은 것은 주인이 확인할 때까지 서버에 남는 알림이 된다(H-2)
 *  ⑤ 폐기와 같은 초에 발급된 토큰, 폐기 도중에 끝난 요청이 만든 키도 살아남지 않는다
 */
import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

const CONN = process.env.TEST_DATABASE_URL;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);

let mockPool: Pool;
jest.mock('../../data/models/unified-database', () => ({
    ...jest.requireActual('../../data/models/unified-database'),
    getPool: () => mockPool,
}));
const mockLogAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: (...a: unknown[]) => mockLogAudit(...a) }) }));
// 발화는 작업 실행까지 이어진다 — 서명 검증을 통과했는지만 본다
jest.mock('../../services/agent-task/trigger-service', () => ({
    ...jest.requireActual('../../services/agent-task/trigger-service'),
    fireTrigger: jest.fn().mockResolvedValue({ taskId: 'task-fired', queued: true }),
}));
const mockStopTasks = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/agent-task/stop-cancelled-tasks', () => ({ stopCancelledTasks: (...a: unknown[]) => mockStopTasks(...a) }));
const mockAddonModules = jest.fn();
jest.mock('../../addon-host/addon-data', () => {
    const actual = jest.requireActual('../../addon-host/addon-data');
    return { ...actual, getAddonDataModules: () => mockAddonModules() ?? actual.getAddonDataModules() };
});

import { getAuthService } from '../../services/AuthService';
import { getUserManager } from '../../data/user-manager';
import { getConfig } from '../../config/env';
import { getToolRuntime } from '../../runtime-ports/tool-runtime';
import { encryptToken } from '../../utils/token-crypto';
import { signTriggerPayload } from '../../services/agent-task/trigger-service';
import { triggerReceiverRouter } from '../../routes/agent-task-trigger.routes';
import { withLiveChat } from '../../chat/live-chats';
import { getInFlightStreamRegistry } from '../../sockets/ws-stream-registry';
import { subscribeUserAuthRevoked } from '../../sockets/ws-user-eviction';
import type { ExtendedWebSocket } from '../../sockets/ws-types';
import { createAuthController } from '../auth.controller';
import { createUserPreferencesController } from '../user-preferences.controller';

/** 소셜 첫 가입 확인 화면에서 받은 것 */
const SIGNUP = { birthDate: '1990-01-01', consentLocale: 'ko' };

const describeOrSkip = CONN ? describe : describe.skip;
const PASSWORD = 'Secure@123';
const TRIGGER_SECRET = 'planted-secret-planted-secret-00';

describeOrSkip('이메일 주인의 첫 OAuth 로그인 — 실행 통로 닫기 (실제 Postgres)', () => {
    let app: express.Express;
    const created: string[] = [];
    const releaseServers = jest.spyOn(getToolRuntime(), 'releaseServers');

    const q = async (sql: string, params: unknown[] = []) => (await mockPool.query(sql, params)).rows;
    const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];
    const signUp = async (name: string) => {
        const email = `${name}-${TAG}@example.com`;
        const r = await getAuthService().register({ email, password: PASSWORD });
        created.push(r.user!.id);
        return { id: r.user!.id, email };
    };
    const oauth = (email: string) => getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP);
    const recordLogin = (userId: string, details: object, action = 'login.succeeded') =>
        q('INSERT INTO audit_logs (action, user_id, details) VALUES ($1, $2, $3)', [action, userId, JSON.stringify(details)]);
    const revokedDetails = () => mockLogAudit.mock.calls.map(([a]) => a).filter((a) => a.action === 'user.unverified_credentials_revoked').map((a) => a.details);

    /**
     * 스킬 — [주인, 상태, 본인 배정]. 배정한 활성 스킬 2개(하나는 남이 공개한 것)는 대화에 자동으로 들어가고, 배정하지 않은 것과
     * 승인 전 초안 2개는 골라야 쓰인다. 보관된 것·남의 것은 세지 않는다.
     */
    const plantSkills = async (id: string) => {
        const other = await signUp(`author-${randomUUID().slice(0, 6)}`);
        for (const [owner, status, assigned] of [
            [id, 'active', true], [other.id, 'active', true], [id, 'active', false], [id, 'draft', true], [id, 'archived', true], [other.id, 'active', false],
        ] as const) {
            const skillId = `skill-${randomUUID()}`;
            await q(`INSERT INTO agent_skills (id, name, content, created_by, status) VALUES ($1, $1, 'c', $2, $3)`, [skillId, owner, status]);
            if (assigned) await q('INSERT INTO agent_skill_assignments (agent_id, skill_id) VALUES ($1, $2)', [`user:${id}`, skillId]);
        }
    };
    /** 선점자가 걸어 둘 수 있는 것 전부 + 남겨야 하는 내용물 */
    const plant = async (id: string) => {
        const ids = { trigger: randomUUID(), offTrigger: randomUUID(), schedule: randomUUID(), session: randomUUID(), server: `srv-${randomUUID()}`, globalServer: `srv-${randomUUID()}` };
        const secret = encryptToken(TRIGGER_SECRET);
        await q(`INSERT INTO agent_task_triggers (id, user_id, template_id, name, secret_encrypted, enabled) VALUES ($1, $3, 'tpl', 'a', $4, TRUE), ($2, $3, 'tpl', 'b', $4, FALSE)`, [ids.trigger, ids.offTrigger, id, secret]);
        await q(`INSERT INTO agent_task_schedules (id, user_id, goal, interval_seconds, next_run_at) VALUES ($1, $2, 'g', 3600, NOW() + INTERVAL '1 hour')`, [ids.schedule, id]);
        for (const [server, visibility] of [[ids.server, 'user_private'], [ids.globalServer, 'global']]) {
            await q(`INSERT INTO mcp_servers (id, name, transport_type, url, enabled, user_id, visibility, manifest_meta) VALUES ($1, $1, 'streamable-http', 'https://example.com/mcp', TRUE, $2, $3, '{"serverKey":"k"}')`, [server, id, visibility]);
            await q(`INSERT INTO mcp_oauth_credentials (mcp_server_id, user_id) VALUES ($1, $2)`, [server, id]);
        }
        await q(`INSERT INTO user_external_api_keys (user_id, provider_id, sdk_type, display_name, base_url, encrypted_key, key_prefix) VALUES ($1, 'p', 'openai-compatible', 'p', 'https://example.com', 'x', 'x')`, [id]);
        await q(`INSERT INTO push_subscriptions_store (user_key, endpoint, p256dh, auth_key, user_id) VALUES ($1, 'https://example.com/push', 'a', 'b', $2)`, [`${id}:push`, id]);
        await q(`INSERT INTO mobile_push_tokens (device_token, user_id, environment, bundle_id) VALUES ($1, $2, 'production', 'b')`, [`dev-${id}-${TAG}`, id]);
        await q(`INSERT INTO conversation_sessions (id, user_id, title) VALUES ($1, $2, 't')`, [ids.session, id]);
        await q(`INSERT INTO chat_approval_grants (session_id, user_id, scope_key, scope_label) VALUES ($1, $2, 's', 's')`, [ids.session, id]);
        await q(`INSERT INTO conversation_shares (share_id, session_id, owner_user_id, visibility, share_token, snapshot, snapshot_captured_at) VALUES ($1, $1, $2, 'link', 'tok', '{}', NOW())`, [ids.session, id]);
        await q(`INSERT INTO artifact_publications (session_id, artifact_id, owner_user_id, visibility, share_token) VALUES ($1, 'art', $2, 'link', 'tok')`, [ids.session, id]);
        for (const status of ['running', 'queued', 'paused', 'completed']) {
            await q(`INSERT INTO agent_tasks (id, user_id, goal, status, auto_approve) VALUES ($1, $2, 'g', $3, TRUE)`, [`${id}-${status}`, id, status]);
        }
        await q(`INSERT INTO agent_task_shares (share_id, task_id, owner_user_id, visibility, share_token, snapshot) VALUES ($1, $2, $3, 'link', 'tok', '{}')`, [randomUUID(), `${id}-completed`, id]);
        await q(`INSERT INTO agent_task_approvals (approval_id, task_id, user_id, tool_name, args_hash, status, expires_at) VALUES ($1, $3, $4, 't', 'h', 'pending', NOW() + INTERVAL '1 hour'), ($2, $3, $4, 't', 'h', 'approved', NOW() + INTERVAL '1 hour')`, [randomUUID(), randomUUID(), `${id}-paused`, id]);
        await q(`INSERT INTO user_api_keys (id, user_id, key_hash, last_4, name) VALUES ($1, $2, $1, '0000', 'k')`, [`key-${randomUUID()}`, id]);
        // 내용물 — 지우지 않는다
        await q(`INSERT INTO user_memories (id, user_id, content) VALUES (gen_random_uuid(), $1, 'm')`, [id]);
        await q(`INSERT INTO user_agents (id, user_id, name, system_prompt) VALUES (gen_random_uuid(), $1, 'a', 'p')`, [id]);
        await q(`UPDATE users SET custom_instructions = 'hello' WHERE id = $1`, [id]);
        await q(`INSERT INTO user_extensions (id, user_id, name, version, source_url, source_ref, source_path, source_hash, manifest, status)
                 VALUES ($1, $3, 'a', '1', 'https://example.com', 'r', 'p', 'h', '{}', 'active'), ($2, $3, 'b', '1', 'https://example.com', 'r', 'p', 'h', '{}', 'removed')`, [`ext-${randomUUID()}`, `ext-${randomUUID()}`, id]);
        await q(`INSERT INTO agent_task_templates (id, user_id, name, goal_template) VALUES ($1, $2, 't', 'g')`, [randomUUID(), id]);
        await plantSkills(id);
        return ids;
    };
    const fire = (triggerId: string) => {
        const body = Buffer.from('{}');
        const ts = String(Math.floor(Date.now() / 1000));
        return request(app).post(`/api/triggers/${triggerId}`).set('Content-Type', 'application/json')
            .set('X-Openmake-Timestamp', ts).set('X-Openmake-Signature', signTriggerPayload(TRIGGER_SECRET, ts, body)).send('{}');
    };
    const openCounts = async (id: string) => one(
        `SELECT (SELECT COUNT(*)::int FROM agent_task_triggers WHERE user_id = $1 AND enabled) AS triggers,
                (SELECT COUNT(*)::int FROM agent_task_schedules WHERE user_id = $1 AND enabled) AS schedules,
                (SELECT COUNT(*)::int FROM mcp_servers WHERE user_id = $1 AND visibility <> 'global' AND enabled) AS servers,
                (SELECT COUNT(*)::int FROM mcp_oauth_credentials WHERE user_id = $1) AS server_logins,
                (SELECT COUNT(*)::int FROM user_external_api_keys WHERE user_id = $1 AND enabled) AS external_keys,
                (SELECT COUNT(*)::int FROM push_subscriptions_store WHERE user_id = $1) + (SELECT COUNT(*)::int FROM mobile_push_tokens WHERE user_id = $1) AS push,
                (SELECT COUNT(*)::int FROM chat_approval_grants WHERE user_id = $1) AS grants,
                (SELECT COUNT(*)::int FROM conversation_shares WHERE owner_user_id = $1) + (SELECT COUNT(*)::int FROM artifact_publications WHERE owner_user_id = $1)
                    + (SELECT COUNT(*)::int FROM agent_task_shares WHERE owner_user_id = $1) AS shares,
                (SELECT COUNT(*)::int FROM agent_tasks WHERE user_id = $1 AND status IN ('pending','queued','running','paused')) AS tasks,
                (SELECT COUNT(*)::int FROM agent_task_approvals WHERE user_id = $1 AND status IN ('pending','approved')) AS approvals`, [id]);
    const ALL_CLOSED = { triggers: 0, schedules: 0, servers: 0, server_logins: 0, external_keys: 0, push: 0, grants: 0, shares: 0, tasks: 0, approvals: 0 };
    const ALL_OPEN = { triggers: 1, schedules: 1, servers: 1, server_logins: 2, external_keys: 1, push: 2, grants: 1, shares: 3, tasks: 3, approvals: 2 };
    /** 주인이 아직 확인하지 않은 알림(users.preferences) */
    const notice = async (id: string) => (await one(`SELECT preferences -> 'accountProtectionNotice' AS n FROM users WHERE id = $1`, [id])).n;
    /** 첫 정리가 끝나고(무효화 시각이 적힌 뒤) 마지막 정리 전까지 기다린다 */
    const untilCut = async (id: string) => {
        for (let i = 0; i < 200; i++) {
            if ((await getUserManager().getUserById(id))!.tokens_valid_after) break;
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        await new Promise((resolve) => setTimeout(resolve, 60));
    };
    const apiKeys = async (id: string) => (await q('SELECT id FROM user_api_keys WHERE user_id = $1', [id])).length;

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 6 });
        await getUserManager().ensureReady().catch(() => undefined);
        app = express();
        app.use('/api/triggers', express.raw({ type: '*/*' }), triggerReceiverRouter);
        app.use((err: { statusCode?: number }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
            if (!err) { next(); return; }
            res.status(err.statusCode ?? 500).json({});
        });
        app.use(cookieParser());
        app.use(express.json());
        app.use('/api/auth', createAuthController(0));
        app.use('/api/users/me', createUserPreferencesController());
    });
    beforeEach(() => { mockLogAudit.mockClear(); mockStopTasks.mockClear(); releaseServers.mockClear(); });
    afterAll(async () => {
        await q('DELETE FROM artifact_publications WHERE owner_user_id = ANY($1::text[])', [created]);
        await q('DELETE FROM push_subscriptions_store WHERE user_id = ANY($1::text[])', [created]);
        await q('DELETE FROM audit_logs WHERE user_id = ANY($1::text[])', [created]);
        await q('DELETE FROM users WHERE id = ANY($1::text[])', [created]);
        await mockPool.end();
    });

    it('① OAuth 로그인 기록이 없으면 통로를 모두 닫고 내용물은 남긴다', async () => {
        const { id, email } = await signUp('planted');
        await recordLogin(id, { method: 'password' });
        const ids = await plant(id);
        expect(await openCounts(id)).toEqual(ALL_OPEN);
        expect((await fire(ids.trigger)).status).toBe(202); // 원래는 통한다

        const result = await oauth(email);

        expect(result.success).toBe(true);
        expect(await openCounts(id)).toEqual(ALL_CLOSED);
        expect((await fire(ids.trigger)).status).toBe(401);
        // 주인이 트리거를 다시 켜도 옛 비밀값은 통하지 않는다(꺼 두었던 것도)
        await q('UPDATE agent_task_triggers SET enabled = TRUE WHERE user_id = $1', [id]);
        expect((await fire(ids.trigger)).status).toBe(401);
        expect((await fire(ids.offTrigger)).status).toBe(401);
        expect((await one('SELECT disabled_reason FROM agent_task_schedules WHERE id = $1', [ids.schedule])).disabled_reason).toContain('이메일 주인');
        // 모두가 쓰는 전역 서버는 만든 사람이 누구든 끄지 않는다
        expect((await one('SELECT enabled FROM mcp_servers WHERE id = $1', [ids.globalServer])).enabled).toBe(true);

        // 돌고 있던 몫 — 실행 중·대기 중 작업과 도구 서버 연결
        expect(new Set(mockStopTasks.mock.calls[0][0])).toEqual(new Set(['running', 'queued', 'paused'].map((s) => `${id}-${s}`)));
        expect(releaseServers).toHaveBeenCalledWith(id, [ids.server]);
        expect((await one('SELECT status, auto_approve FROM agent_tasks WHERE id = $1', [`${id}-running`]))).toEqual({ status: 'cancelled', auto_approve: false });
        expect((await one('SELECT status FROM agent_tasks WHERE id = $1', [`${id}-completed`])).status).toBe('completed');

        const content = await one(
            `SELECT (SELECT COUNT(*)::int FROM user_memories WHERE user_id = $1) AS memories, (SELECT COUNT(*)::int FROM user_agents WHERE user_id = $1) AS agents,
                    (SELECT COUNT(*)::int FROM conversation_sessions WHERE user_id = $1) AS sessions, (SELECT custom_instructions FROM users WHERE id = $1) AS ci`, [id]);
        expect(content).toEqual({ memories: 1, agents: 1, sessions: 1, ci: 'hello' });
        expect(await one(
            `SELECT (SELECT COUNT(*)::int FROM agent_skills WHERE created_by = $1) AS skills, (SELECT COUNT(*)::int FROM agent_skill_assignments WHERE agent_id = $2) AS assigned,
                    (SELECT COUNT(*)::int FROM user_extensions WHERE user_id = $1) AS extensions, (SELECT COUNT(*)::int FROM agent_task_templates WHERE user_id = $1) AS templates`,
            [id, `user:${id}`])).toEqual({ skills: 4, assigned: 4, extensions: 2, templates: 1 });
        expect(revokedDetails()).toEqual([{
            provider: 'google', revokedApiKeys: 1,
            closed: {
                triggers: 1, schedules: 1, tasks: 3, approvals: 2, externalKeys: 1, approvalGrants: 1, webPushSubscriptions: 1, mobilePushTokens: 1,
                taskShares: 1, conversationShares: 1, artifactPublications: 1, toolServers: 1, toolServerLogins: 2,
            },
            review: { memories: 1, customInstructions: true, assignedSkills: 2, skills: 2, agents: 1, extensions: 1, taskTemplates: 1 },
        }]);
        // 주인에게 보일 알림은 감사 기록과 같은 수다
        const [{ provider: _provider, ...numbers }] = revokedDetails();
        expect(await notice(id)).toEqual({ at: expect.any(String), ...numbers });
    });

    describe('⑦ 폐기 순간에 돌고 있던 채팅·작업 (H-4)', () => {
        /** 중단될 때까지 백그라운드 작업을 위임하는 채팅 — delegate_agent_task 를 되풀이해 부르는 도구 루프와 같다 */
        const delegateUntilAborted = async (id: string, signal: AbortSignal) => {
            for (let i = 0; i < 400 && !signal.aborted; i++) {
                await q(`INSERT INTO agent_tasks (id, user_id, goal, status) VALUES ($1, $2, 'g', 'pending')`, [randomUUID(), id]);
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
        };
        const activeTasks = async (id: string) => (await q(`SELECT 1 FROM agent_tasks WHERE user_id = $1 AND status IN ('pending', 'queued', 'running', 'paused')`, [id])).length;
        let unsubscribe: () => void;
        beforeAll(() => { unsubscribe = subscribeUserAuthRevoked({ getUserConnections: () => new Set() }, () => undefined); });
        afterAll(() => unsubscribe());

        it('소켓이 끊긴 채 이어지던 WS 채팅은 멈추고, 그 채팅이 위임한 작업도 남지 않는다', async () => {
            const { id, email } = await signUp('detached-chat');
            const ws = { readyState: 1, OPEN: 1, send: () => undefined } as unknown as ExtendedWebSocket;
            const ctrl = new AbortController();
            getInFlightStreamRegistry().open(`u:${id}`, ws, ctrl);
            getInFlightStreamRegistry().detach(ws);
            const chat = delegateUntilAborted(id, ctrl.signal);
            try {
                await oauth(email);
                expect(ctrl.signal.aborted).toBe(true);
                expect(getInFlightStreamRegistry().attach(`u:${id}`, ws)).toBe(false); // 주인이 남의 생성을 이어받지 않는다
            } finally { ctrl.abort(); await chat; }
            expect(await activeTasks(id)).toBe(0);
        });

        it('API 키·REST 로 돌고 있던 채팅도 멈춘다', async () => {
            const { id, email } = await signUp('rest-chat');
            const client = new AbortController();
            const chat = withLiveChat(id, client.signal, (signal) => delegateUntilAborted(id, signal!));
            try {
                await oauth(email);
                await Promise.race([chat, new Promise((_, reject) => setTimeout(() => reject(new Error('채팅이 멈추지 않았다')), 300))]);
            } finally { client.abort(); await chat; }
            expect(await activeTasks(id)).toBe(0);
        });

        it('끊기 직전에 인증을 통과해 첫 정리 뒤에 시작된 채팅도 멈춘다', async () => {
            const { id, email } = await signUp('late-chat');
            const client = new AbortController();
            const pending = oauth(email);
            await untilCut(id);
            const chat = withLiveChat(id, client.signal, (signal) => delegateUntilAborted(id, signal!));
            try {
                await pending;
                await Promise.race([chat, new Promise((_, reject) => setTimeout(() => reject(new Error('채팅이 멈추지 않았다')), 300))]);
            } finally { client.abort(); await chat; }
            expect(await activeTasks(id)).toBe(0);
        });

        it('작업은 첫 정리 직후에 멈춘다 — 마지막 정리가 실패해도 멈춰 있다', async () => {
            const { id, email } = await signUp('stop-first');
            await plant(id);
            mockAddonModules.mockReturnValueOnce(undefined).mockReturnValueOnce([{ addonId: 'broken', data: null, error: 'boom' }]);
            await expect(oauth(email)).rejects.toThrow('boom');
            expect(new Set(mockStopTasks.mock.calls.flatMap(([ids]) => ids))).toEqual(new Set(['running', 'queued', 'paused'].map((s) => `${id}-${s}`)));
            expect(releaseServers).toHaveBeenCalledTimes(1);
        });
    });

    describe('⑥ 확인하지 않은 보안 알림 (H-2)', () => {
        const preferences = async (token: string) => (await request(app).get('/api/users/me/preferences').set('Authorization', `Bearer ${token}`)).body.data.preferences;

        it('로그인한 주인이 읽고, 설정 저장으로는 바꿀 수 없고, 닫으면 알림만 지워진다', async () => {
            const { id, email } = await signUp('notice');
            await plant(id);
            const auth = { Authorization: `Bearer ${(await oauth(email)).token}` };
            const stored = await notice(id);
            expect((await preferences(auth.Authorization.slice(7))).accountProtectionNotice).toEqual(stored);

            await request(app).put('/api/users/me/preferences').set(auth).send({ theme: 'dark', accountProtectionNotice: { at: 'x', closed: {}, review: {} } });
            expect(await notice(id)).toEqual(stored);
            expect((await request(app).delete('/api/users/me/account-protection-notice')).status).toBe(401);
            expect(await notice(id)).toEqual(stored);

            for (let i = 0; i < 2; i++) expect((await request(app).delete('/api/users/me/account-protection-notice').set(auth)).status).toBe(200);
            expect(await preferences(auth.Authorization.slice(7))).toEqual({ theme: 'dark' });
        });

        it('끈 것이 없어도 맞춤 지침이 심겨 있으면 알리고, 아무것도 없으면 알리지 않는다', async () => {
            const planted = await signUp('notice-ci');
            await q(`UPDATE users SET custom_instructions = 'hello' WHERE id = $1`, [planted.id]);
            await oauth(planted.email);
            expect(await notice(planted.id)).toMatchObject({ revokedApiKeys: 0, closed: {}, review: { customInstructions: true } });

            const clean = await signUp('notice-clean');
            await oauth(clean.email);
            expect(await notice(clean.id)).toBeNull();
        });

        it('개인 스킬만 심겨 있어도 알린다 — 스킬 add-on 이 센다', async () => {
            const { id, email } = await signUp('notice-skill');
            await plantSkills(id);
            await oauth(email);
            expect(await notice(id)).toMatchObject({ closed: {}, review: { assignedSkills: 2, skills: 2 } });
        });

        it('두 번째 정리에서 실패해도 첫 정리에서 닫은 것이 남아 다음 로그인의 알림에 합쳐진다', async () => {
            const { id, email } = await signUp('notice-retry');
            await plant(id);
            mockAddonModules.mockReturnValueOnce(undefined).mockReturnValueOnce([{ addonId: 'broken', data: null, error: 'boom' }]);
            await expect(oauth(email)).rejects.toThrow('boom');
            await q(`INSERT INTO agent_task_schedules (id, user_id, goal, interval_seconds, next_run_at) VALUES ($1, $2, 'g', 3600, NOW() + INTERVAL '1 hour')`, [randomUUID(), id]);

            await oauth(email);

            expect(await notice(id)).toMatchObject({ revokedApiKeys: 1, closed: { triggers: 1, schedules: 2, tasks: 3 } });
        });
    });

    it.each([
        ['웹 OAuth 로그인', { method: 'oauth', provider: 'google' }, 'login.succeeded'],
        ['모바일 교환 코드', { method: 'exchange', provider: 'github' }, 'login.succeeded'],
        ['OAuth 로 시작한 SSO', { method: 'exchange', provider: 'sso:bench:kakao' }, 'login.succeeded'],
        ['보존 기간이 지나지 않은 모바일 교환 기록', { detail: 'google' }, 'auth.mobile_exchange'],
    ])('② %s 기록이 있으면 비밀번호·토큰·API 키만 폐기한다', async (_name, details, action) => {
        const { id, email } = await signUp(`existing-${randomUUID().slice(0, 6)}`);
        await recordLogin(id, details, action);
        await plant(id);

        const result = await oauth(email);

        expect(result.success).toBe(true);
        expect(await notice(id)).toBeNull(); // 주인이 쓰던 계정 — 끈 것이 없다
        expect(await openCounts(id)).toEqual(ALL_OPEN);
        expect(await apiKeys(id)).toBe(0);
        expect((await getAuthService().login({ email, password: PASSWORD })).success).toBe(false);
        expect(revokedDetails()).toEqual([{ provider: 'google', revokedApiKeys: 1 }]);
        expect(mockStopTasks).not.toHaveBeenCalled();
    });

    it('③ 비밀번호 세션으로 받은 SSO 교환 기록은 이메일 소유의 근거가 아니다', async () => {
        const { id, email } = await signUp('sso-session');
        await recordLogin(id, { method: 'exchange', provider: 'sso:bench:session' });
        await recordLogin(id, { detail: 'sso:bench:session' }, 'auth.mobile_exchange');
        await recordLogin(id, { method: 'password' });
        await plant(id);
        expect((await oauth(email)).success).toBe(true);
        expect(await openCounts(id)).toEqual(ALL_CLOSED);
    });

    it('④ 기록 조회가 실패하면 닫는 쪽으로 간다', async () => {
        const { id, email } = await signUp('audit-down');
        await recordLogin(id, { method: 'oauth', provider: 'google' });
        await plant(id);
        const realQuery = mockPool.query.bind(mockPool) as (...a: unknown[]) => Promise<unknown>;
        const spy = jest.spyOn(mockPool, 'query').mockImplementation(((...args: unknown[]) =>
            (String(args[0]).includes('FROM audit_logs') ? Promise.reject(new Error('audit down')) : realQuery(...args))) as never);
        try {
            expect((await oauth(email)).success).toBe(true);
        } finally { spy.mockRestore(); }
        expect(await openCounts(id)).toEqual(ALL_CLOSED);
    });

    it('④ add-on 데이터 모듈을 불러오지 못하면 로그인을 거절하고, 다음 로그인이 처음부터 다시 한다', async () => {
        const { id, email } = await signUp('addon-down');
        await plant(id);
        mockAddonModules.mockReturnValue([{ addonId: 'broken', data: null, error: 'boom' }]);
        try {
            await expect(oauth(email)).rejects.toThrow('boom');
        } finally { mockAddonModules.mockReset(); }
        expect((await one('SELECT email_verified_at FROM users WHERE id = $1', [id])).email_verified_at).toBeNull();
        expect((await getAuthService().login({ email, password: PASSWORD })).success).toBe(false); // 비밀번호는 이미 죽었다

        expect((await oauth(email)).success).toBe(true);
        expect(await openCounts(id)).toEqual(ALL_CLOSED);
    });

    it('장기 실행 체인의 구간을 취소하면 루트에 취소 표식을 남겨 다음 구간이 만들어지지 않게 한다', async () => {
        const { id, email } = await signUp('chain');
        await q(`INSERT INTO agent_tasks (id, user_id, goal, status, long_running) VALUES ($1, $2, 'g', 'completed', '{"maxSegments":3}')`, [`${id}-root`, id]);
        await q(`INSERT INTO agent_tasks (id, user_id, goal, status, chain_root_task_id) VALUES ($1, $2, 'g', 'running', $3)`, [`${id}-seg`, id, `${id}-root`]);
        await oauth(email);
        expect((await one('SELECT long_running FROM agent_tasks WHERE id = $1', [`${id}-root`])).long_running).toEqual({ maxSegments: 3, cancelled: true });
    });

    it('⑤ 폐기와 같은 초에 발급된 토큰은 거부하고, 주인의 새 토큰은 통한다', async () => {
        const { id, email } = await signUp('same-second');
        await new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000) + 5)); // 초의 처음에 맞춘다
        const planted = jwt.sign({ userId: id, email, role: 'user', type: 'refresh' }, getConfig().jwtSecret, { expiresIn: '7d', jwtid: randomUUID() });
        const iat = (jwt.decode(planted) as { iat: number }).iat;

        const result = await oauth(email);

        expect((await request(app).post('/api/auth/refresh').send({ refreshToken: planted })).status).toBe(401);
        const validAfter = new Date((await getUserManager().getUserById(id))!.tokens_valid_after!).getTime() / 1000;
        expect(validAfter).toBeGreaterThan(iat);
        expect((jwt.decode(result.token!) as { iat: number }).iat).toBeGreaterThanOrEqual(validAfter);
        expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${result.token}`)).body.data.user.id).toBe(id);
    });

    it('⑤ 폐기 전에 인증을 통과한 요청이 도중에 만든 키·트리거도 닫는다', async () => {
        const { id, email } = await signUp('in-flight');
        await q(`INSERT INTO agent_tasks (id, user_id, goal, status) VALUES ($1, $2, 'g', 'running')`, [`${id}-before`, id]);
        // 첫 정리가 취소한 작업을 멈추는 자리에서 만든다 — 마지막 정리는 그 뒤에 온다. 시간으로 맞추면 두 정리 사이가
        // 최소 200ms 라, 느린 CI 에서는 다 만들기 전에 마지막 정리가 끝난다.
        const planted = jest.fn(() => plant(id));
        mockStopTasks.mockImplementationOnce(planted);
        await oauth(email);
        await planted.mock.results[0].value; // 만들다 실패하면 서비스가 삼킨다 — 여기서 드러낸다
        expect(revokedDetails()).toEqual([expect.objectContaining({ revokedApiKeys: 1 })]);
        expect(await apiKeys(id)).toBe(0);
        expect(await openCounts(id)).toEqual(ALL_CLOSED);
    });

    it('⑤ 콜백 둘이 겹쳐도 두 토큰이 모두 통한다', async () => {
        const { email } = await signUp('race');
        const results = await Promise.all([oauth(email), oauth(email)]);
        for (const r of results) {
            expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${r.token}`)).status).toBe(200);
        }
    });
});
