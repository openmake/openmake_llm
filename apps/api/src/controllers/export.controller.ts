/**
 * ============================================================
 * Export Controller — GDPR Phase B Fix 6 (B6)
 * ============================================================
 *
 * GDPR Article 20 (right to data portability) — 사용자가 본인의 모든 데이터를
 * 단일 JSON 으로 export.
 *
 * 카테고리 병렬 조회(전부 본인 소유 행만):
 *   1. users — 계정 정보 + 사용자가 쓴 값·설정(custom_instructions·preferences 등). 비밀값·계정 보안 상태는 제외
 *   2. conversation_sessions(+ folder_id·tags) + 그 안의 messages — 메시지 첨부 이미지(225)는 원본 대신 같은 출처 경로·형식·크기·sha256
 *   3. conversation_folders (대화 폴더, 응답 키 conversationFolders)
 *   4. user_agents (Custom Agent, 응답 키 customAgents)
 *   5. model_assignments (scope = 본인 — 전역 배정 제외, 응답 키 modelAssignments)
 *   6. agent_task_templates (작업 템플릿 — 조직 공유여도 본인이 만든 것만, 응답 키 agentTaskTemplates)
 *   7. user_memories (user_id 본인)
 *   8. agent_tasks (에이전트 작업의 목표·상태·결과 요약, 응답 키 agentTasks)
 *   9. user_oauth_identities (연결된 로그인 — 제공자·제공자의 사용자 번호·연결 시각, 응답 키 oauthIdentities)
 *  10. add-on 소유 데이터 — 각 add-on 의 데이터 모듈(예: 스킬 add-on 의 skillManifests·agentSkills, 응답 키 동일).
 *      add-on 키가 Base 키(위 응답 키·user·timestamp·version·_meta)와 겹치면 Base 가 이기고 경고 로그를 남긴다.
 *
 * ⚠️ 비밀값은 싣지 않는다 — 비밀번호 해시·API 키 해시(user_api_keys)·암호화된 provider 키(user_external_api_keys)·
 * OAuth 토큰(external_connections)·푸시 토큰. 컬럼은 `SELECT *` 대신 이름으로 고른다(나중에 붙는 컬럼이 새지 않게).
 *
 * Rate limit: RL_GDPR_EXPORT (시간당 사용자별 N회).
 *
 * @module controllers/export
 */
import { Router, Request, Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { retryAfterOf } from '../middlewares/retry-after';
import { requireAuth } from '../auth/middleware';
import { getAddonDataModules } from '../addon-host/addon-data';
import { getPool } from '../data/models/unified-database';
import { RL_GDPR_EXPORT } from '../config/rate-limits';
import { DATA_EXPORT_LIMITS } from '../config/http-data-limits';
import { createLogger } from '../utils/logger';
import { because, internalError, badRequest } from '../utils/api-response';
import type { QueryResultRow } from 'pg';
import { isAdminRole } from '../data/user-manager';
import { exportMessageImageRefs } from '../data/message-image-refs';
import { MESSAGE_ORDER } from '../data/interrupted-rows';
import { GLOBAL_CAPABILITY_SCOPE } from '../config/capabilities';

const log = createLogger('ExportController');

type ExportRole = 'user' | 'admin';

function getUserId(req: Request): string | null {
    if (!req.user) return null;
    if ('userId' in req.user && typeof (req.user as { userId?: unknown }).userId === 'string') {
        return (req.user as { userId: string }).userId;
    }
    if ('id' in req.user) {
        return String(req.user.id);
    }
    return null;
}

function resolveExportRole(req: Request): ExportRole {
    if (!req.user) return 'user';
    const role = ('role' in req.user ? (req.user as { role?: string }).role : undefined);
    return isAdminRole(role) ? 'admin' : 'user';
}

function exportKeyGen(req: Request): string {
    const uid = getUserId(req);
    return uid ? `export:user:${uid}` : `export:ip:${ipKeyGenerator(req.ip || 'unknown')}`;
}

const exportLimiter = rateLimit({
    windowMs: RL_GDPR_EXPORT.windowMs,
    limit: (req: Request): number => RL_GDPR_EXPORT.limits[resolveExportRole(req)],
    keyGenerator: exportKeyGen,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req: Request, res: Response): void => {
        res.status(429).json({
            success: false,
            error: { code: 'RATE_LIMITED', message: '데이터 export 시간당 한도를 초과했습니다. 잠시 후 다시 시도하세요.', details: because('TOO_MANY_REQUESTS', retryAfterOf(res)) },
        });
    },
});

/**
 * 카테고리 병렬 조회. 각 query 실패는 개별 catch 로 빈 배열 반환 (export 자체는
 * 계속 — 사용자가 부분 데이터라도 받을 수 있게).
 *
 * ⚠️ 실패는 조용히 삼키지 않는다 — `_meta.failedCategories` 에 라벨을 싣고 error 로그를 남긴다.
 * 배경(2026-09-07): user_memories 쿼리가 034 마이그레이션(2026-05-26)에서 DROP 된 옛 컬럼
 * (category/key/value/importance)을 조회해 넉 달간 매번 실패했는데, 이 catch 가 `[]` 로
 * 바꿔 `counts.userMemories: 0` 으로 나가 "메모리 없음" 처럼 보였다(Agent Memory Atlas 지적).
 * 사용자가 부분 export 인지 알 수 있어야 GDPR 20조 취지에 맞는다.
 */
/** add-on 데이터 모듈 하나가 돌려준 카테고리 — 키 충돌 경고에 add-on id 를 싣으려고 모듈별로 둔다. */
interface AddonExportPart {
    addonId: string;
    categories: Record<string, unknown[]>;
}

/**
 * add-on 이 소유한 사용자 데이터(예: 스킬) — 각 add-on 의 데이터 모듈이 돌려준다(꺼진 add-on 도 호스트가 불러온다).
 * 모듈을 불러오지 못했거나 조회가 실패하면 `addon:<id>` 를 실패 카테고리로 싣고 계속한다(부분 export 임을 알린다).
 */
async function collectAddonUserData(userId: string, failed: string[]): Promise<AddonExportPart[]> {
    const parts: AddonExportPart[] = [];
    for (const { addonId, data, error } of getAddonDataModules()) {
        if (!data?.exportUserData) {
            if (error) { failed.push(`addon:${addonId}`); log.error(`[Export] add-on '${addonId}' 데이터 모듈 없음 — 부분 export: ${error}`); }
            continue;
        }
        try {
            parts.push({ addonId, categories: await data.exportUserData(userId) });
        } catch (err) {
            failed.push(`addon:${addonId}`);
            log.error(`[Export] add-on '${addonId}' 데이터 조회 실패 — 부분 export 로 계속:`, err);
        }
    }
    return parts;
}

/**
 * add-on 카테고리를 합친다 — Base 키(`reserved`)와 겹치는 add-on 키는 버리고 경고한다(Base 가 이긴다).
 * add-on 이 `conversationSessions`·`_meta` 같은 키를 돌려주면 사용자의 대화나 부분 export 표시가 덮여 사라지기 때문이다.
 */
function mergeAddonCategories(parts: AddonExportPart[], reserved: ReadonlySet<string>): Record<string, unknown[]> {
    const merged: Record<string, unknown[]> = {};
    for (const { addonId, categories } of parts) {
        for (const [key, rows] of Object.entries(categories)) {
            if (reserved.has(key)) {
                log.warn(`[Export] add-on '${addonId}' 의 키 '${key}' 가 Base 키와 겹쳐 싣지 않는다 — Base 값을 쓴다`);
                continue;
            }
            merged[key] = rows;
        }
    }
    return merged;
}

/**
 * 메시지 행의 images(225 — 내부 파일명이 든 메타)를 내보내기 형식으로 바꾼다. 원본 바이트는 싣지 않는다 —
 * 메시지당 최대 FILE_ATTACH_LIMITS.MAX_IMAGES 장이라 한 JSON 에 담으면 응답이 수 GB 가 될 수 있다.
 */
function withExportedImages(session: Record<string, unknown>): Record<string, unknown> {
    if (!Array.isArray(session.messages)) return session;
    const sessionId = String(session.id);
    return {
        ...session,
        messages: (session.messages as Array<Record<string, unknown>>).map((m) => (m && m.images != null
            ? { ...m, images: exportMessageImageRefs(sessionId, String(m.id), m.images) }
            : m)),
    };
}

async function collectUserData(userId: string): Promise<Record<string, unknown>> {
    const pool = getPool();
    const failed: string[] = [];

    const safeQuery = async <T extends QueryResultRow>(label: string, sql: string, params: unknown[]): Promise<T[]> => {
        try {
            const r = await pool.query<T>(sql, params);
            return r.rows;
        } catch (err) {
            failed.push(label);
            log.error(`[Export] ${label} 조회 실패 — 부분 export 로 계속:`, err);
            return [];
        }
    };

    const [user, sessions, folders, customAgents, modelAssignments, taskTemplates, memories, agentTasks, oauthIdentities, addonParts] = await Promise.all([
        safeQuery<Record<string, unknown>>('user',
            // 사용자가 쓴 값·설정만 더한다. password_hash 와 계정 보안 상태(failed_login_count·locked_until·
            // tokens_valid_after), 시스템이 정하는 minor_status 는 싣지 않는다.
            `SELECT id, username, email, role, created_at,
                    birth_date, custom_instructions, preferences, artifacts_enabled
             FROM users WHERE id = $1`,
            [userId]),
        safeQuery<Record<string, unknown>>('conversation_sessions',
            `SELECT s.id, s.title, s.folder_id, s.tags, s.created_at, s.updated_at,
                COALESCE(
                    (SELECT json_agg(m ORDER BY ${MESSAGE_ORDER})
                     FROM conversation_messages m WHERE m.session_id = s.id),
                    '[]'::json
                ) AS messages
             FROM conversation_sessions s WHERE s.user_id = $1 ORDER BY s.created_at DESC LIMIT 500`,
            [userId]),
        safeQuery<Record<string, unknown>>('conversation_folders',
            // 대화의 folder_id 가 가리키는 폴더(이름·순서) — 본인 소유 행만
            `SELECT id, name, position, created_at, updated_at
             FROM conversation_folders WHERE user_id = $1 ORDER BY position, created_at`,
            [userId]),
        safeQuery<Record<string, unknown>>('user_agents',
            // Custom Agent — 본인 소유 행만(user_id). 인스턴스·조직 공개라 본인이 쓸 수 있는 남의 에이전트는 싣지 않는다.
            // 삭제(soft-delete, is_active=FALSE)·승인 대기(approval_status) 행도 본인 데이터라 그 컬럼으로 구분해 포함.
            `SELECT id, name, description, system_prompt, allowed_tools, allowed_skills, icon, model,
                    visibility, org_id, is_active, approval_status, extension_id, usage_count, created_at, updated_at
             FROM user_agents WHERE user_id = $1 ORDER BY created_at DESC`,
            [userId]),
        safeQuery<Record<string, unknown>>('model_assignments',
            // 사용자의 모델 배정 — scope 가 본인 id 인 행만(전역 '__global__' 배정·남의 배정 제외).
            // params 는 저장 때 화이트리스트(temperature·size 등)로 정제된 값이라 비밀값이 없다.
            `SELECT slot, full_id, params, created_at, updated_at
             FROM model_assignments WHERE scope = $1 AND scope <> $2 ORDER BY slot`,
            [userId, GLOBAL_CAPABILITY_SCOPE]),
        safeQuery<Record<string, unknown>>('agent_task_templates',
            // 작업 템플릿 — 본인이 만든 행만(user_id). 조직 공유(org_id)라 본인이 쓸 수 있는 남의 템플릿은 싣지 않는다.
            `SELECT id, name, goal_template, params, max_turns, org_id, created_at, updated_at
             FROM agent_task_templates WHERE user_id = $1 ORDER BY created_at DESC`,
            [userId]),
        safeQuery<Record<string, unknown>>('user_memories',
            // 034 스키마(content/source/is_active). 삭제(tombstone) 행도 본인 데이터라 is_active 로 구분해 포함.
            `SELECT id, user_id, content, source, is_active, accessed_at, created_at, updated_at
             FROM user_memories WHERE user_id = $1 ORDER BY created_at DESC`,
            [userId]),
        safeQuery<Record<string, unknown>>('agent_tasks',
            // 에이전트 작업 — 목표·상태·결과 요약. 결과는 앞부분만(긴 보고서가 그대로 들어 있다), 실행 단계·체크포인트는 싣지 않는다.
            `SELECT id, goal, status, model, created_at, updated_at, completed_at,
                    LEFT(result, $2::int) AS result_summary, COALESCE(length(result) > $2::int, FALSE) AS result_truncated
             FROM agent_tasks WHERE user_id = $1 ORDER BY created_at DESC`,
            [userId, DATA_EXPORT_LIMITS.TASK_RESULT_SUMMARY_CHARS]),
        safeQuery<Record<string, unknown>>('user_oauth_identities',
            // 연결된 로그인 — 제공자가 준 토큰은 이 표에 없다(로그인할 때 쓰고 저장하지 않는다)
            `SELECT provider, subject, created_at
             FROM user_oauth_identities WHERE user_id = $1 ORDER BY created_at, provider`,
            [userId]),
        collectAddonUserData(userId, failed),
    ]);

    const envelope = { timestamp: new Date().toISOString(), version: '1.0', user: user[0] || null };
    const baseCategories: Record<string, unknown[]> = {
        conversationSessions: sessions.map(withExportedImages),
        conversationFolders: folders,
        customAgents,
        modelAssignments,
        agentTaskTemplates: taskTemplates,
        userMemories: memories,
        agentTasks,
        oauthIdentities,
    };
    // Base 가 이긴다 — 응답의 모든 Base 키(봉투·카테고리·_meta)를 예약해 add-on 이 덮어쓰지 못하게 한다.
    const addonCategories = mergeAddonCategories(addonParts, new Set([...Object.keys(envelope), ...Object.keys(baseCategories), '_meta']));
    const categories = { ...baseCategories, ...addonCategories };

    return {
        ...envelope,
        ...categories,
        _meta: {
            counts: Object.fromEntries(Object.entries(categories).map(([k, rows]) => [k, rows.length])),
            /** 조회에 실패해 빈 배열로 대체된 카테고리 — 비어 있지 않으면 부분 export. */
            failedCategories: failed,
            partial: failed.length > 0,
            note: 'GDPR Article 20 right to data portability. consent_logs, 비밀번호 해시·API 키·provider 키·OAuth 토큰은 보안상 미포함. '
                + '메시지 첨부 이미지는 원본 대신 url·형식·크기·sha256 만 싣는다 — 원본은 로그인한 채 url 로 받는다.',
        },
    };
}

export function createExportController(): Router {
    const router = Router();

    /**
     * GET /api/users/me/export — 사용자 전체 데이터 JSON export.
     */
    router.get('/', requireAuth, exportLimiter, async (req: Request, res: Response): Promise<void> => {
        try {
            const userId = getUserId(req);
            if (!userId) {
                res.status(400).json(badRequest('user id 추출 실패'));
                return;
            }
            const data = await collectUserData(userId);
            log.info(`[Export] user=${userId} sessions=${(data._meta as { counts: { conversationSessions: number } }).counts.conversationSessions}`);
            // GDPR Article 20 — export.requested audit (warning, AlertSystem 자동)
            void (async () => {
                try {
                    const { getAuditService } = await import('../services/AuditService');
                    await getAuditService().logAudit({
                        action: 'export.requested',
                        userId,
                        resourceType: 'user_data_export',
                        resourceId: userId,
                        details: (data._meta as { counts?: unknown })?.counts as Record<string, unknown> | undefined,
                        ipAddress: req.ip,
                        userAgent: req.headers['user-agent'],
                        actor: {
                            email: req.user && 'email' in req.user ? (req.user as { email?: string }).email : undefined,
                            role: req.user && 'role' in req.user ? (req.user as { role?: string }).role : undefined,
                        },
                    });
                } catch (e) { log.warn('[audit] export.requested 기록 실패:', e); }
            })();

            // Content-Disposition 으로 즉시 download. JSON response 가 아닌 attachment 로 처리.
            const date = new Date().toISOString().slice(0, 10);
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="openmake_full_export_${date}.json"`);
            res.send(JSON.stringify(data, null, 2));
        } catch (err) {
            log.error('[Export] error:', err);
            res.status(500).json(internalError('데이터 export 실패'));
        }
    });

    return router;
}
