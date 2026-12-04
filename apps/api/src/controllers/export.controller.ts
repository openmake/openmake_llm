/**
 * ============================================================
 * Export Controller — GDPR Phase B Fix 6 (B6)
 * ============================================================
 *
 * GDPR Article 20 (right to data portability) — 사용자가 본인의 모든 데이터를
 * 단일 JSON 으로 export.
 *
 * 카테고리 병렬 조회:
 *   1. users — 계정 정보 + 사용자가 쓴 값·설정(custom_instructions·preferences 등). 비밀값·계정 보안 상태는 제외
 *   2. conversation_sessions + 그 안의 messages — 메시지 첨부 이미지(225)는 원본 대신 같은 출처 경로·형식·크기·sha256
 *   3. user_agents (Custom Agent — user_id 본인 소유 행만, 응답 키 customAgents)
 *   4. user_memories (user_id 본인)
 *   5. add-on 소유 데이터 — 각 add-on 의 데이터 모듈(예: 스킬 add-on 의 skillManifests·agentSkills, 응답 키 동일)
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
import { requireAuth } from '../auth/middleware';
import { getAddonDataModules } from '../addon-host/addon-data';
import { getPool } from '../data/models/unified-database';
import { RL_GDPR_EXPORT } from '../config/rate-limits';
import { createLogger } from '../utils/logger';
import { internalError, badRequest } from '../utils/api-response';
import type { QueryResultRow } from 'pg';
import { isAdminRole } from '../data/user-manager';
import { exportMessageImageRefs } from '../data/message-image-refs';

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
            error: { code: 'RATE_LIMITED', message: '데이터 export 시간당 한도를 초과했습니다. 잠시 후 다시 시도하세요.' },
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
/**
 * add-on 이 소유한 사용자 데이터(예: 스킬) — 각 add-on 의 데이터 모듈이 돌려준다(꺼진 add-on 도 호스트가 불러온다).
 * 모듈을 불러오지 못했거나 조회가 실패하면 `addon:<id>` 를 실패 카테고리로 싣고 계속한다(부분 export 임을 알린다).
 */
async function collectAddonUserData(userId: string, failed: string[]): Promise<Record<string, unknown[]>> {
    const merged: Record<string, unknown[]> = {};
    for (const { addonId, data, error } of getAddonDataModules()) {
        if (!data?.exportUserData) {
            if (error) { failed.push(`addon:${addonId}`); log.error(`[Export] add-on '${addonId}' 데이터 모듈 없음 — 부분 export: ${error}`); }
            continue;
        }
        try {
            Object.assign(merged, await data.exportUserData(userId));
        } catch (err) {
            failed.push(`addon:${addonId}`);
            log.error(`[Export] add-on '${addonId}' 데이터 조회 실패 — 부분 export 로 계속:`, err);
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

    const [user, sessions, customAgents, memories, addonData] = await Promise.all([
        safeQuery<Record<string, unknown>>('user',
            // 사용자가 쓴 값·설정만 더한다. password_hash 와 계정 보안 상태(failed_login_count·locked_until·
            // tokens_valid_after), 시스템이 정하는 minor_status 는 싣지 않는다.
            `SELECT id, username, email, role, created_at,
                    birth_date, custom_instructions, preferences, artifacts_enabled
             FROM users WHERE id = $1`,
            [userId]),
        safeQuery<Record<string, unknown>>('conversation_sessions',
            `SELECT s.id, s.title, s.created_at, s.updated_at,
                COALESCE(
                    (SELECT json_agg(m ORDER BY m.created_at)
                     FROM conversation_messages m WHERE m.session_id = s.id),
                    '[]'::json
                ) AS messages
             FROM conversation_sessions s WHERE s.user_id = $1 ORDER BY s.created_at DESC LIMIT 500`,
            [userId]),
        safeQuery<Record<string, unknown>>('user_agents',
            // Custom Agent — 본인 소유 행만(user_id). 인스턴스·조직 공개라 본인이 쓸 수 있는 남의 에이전트는 싣지 않는다.
            // 삭제(soft-delete, is_active=FALSE)·승인 대기(approval_status) 행도 본인 데이터라 그 컬럼으로 구분해 포함.
            `SELECT id, name, description, system_prompt, allowed_tools, allowed_skills, icon, model,
                    visibility, org_id, is_active, approval_status, extension_id, usage_count, created_at, updated_at
             FROM user_agents WHERE user_id = $1 ORDER BY created_at DESC`,
            [userId]),
        safeQuery<Record<string, unknown>>('user_memories',
            // 034 스키마(content/source/is_active). 삭제(tombstone) 행도 본인 데이터라 is_active 로 구분해 포함.
            `SELECT id, user_id, content, source, is_active, accessed_at, created_at, updated_at
             FROM user_memories WHERE user_id = $1 ORDER BY created_at DESC`,
            [userId]),
        collectAddonUserData(userId, failed),
    ]);

    return {
        timestamp: new Date().toISOString(),
        version: '1.0',
        user: user[0] || null,
        conversationSessions: sessions.map(withExportedImages),
        ...addonData,
        customAgents,
        userMemories: memories,
        _meta: {
            counts: {
                conversationSessions: sessions.length,
                ...Object.fromEntries(Object.entries(addonData).map(([k, rows]) => [k, rows.length])),
                customAgents: customAgents.length,
                userMemories: memories.length,
            },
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
