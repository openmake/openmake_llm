/**
 * ============================================================
 * Admin Conversations Controller
 * ============================================================
 * admin.controller.ts 에서 분리 (파일 크기 가드 — 대화 조회/통계/내보내기 핸들러 책임 분리).
 * 모든 핸들러는 this 상태 비의존 → AdminController.setupRoutes() 가 라우트에 직접 바인딩한다.
 *
 * @module controllers/admin-conversations.controller
 */
import { Request, Response } from 'express';
import { csvCell } from '../utils/csv';
import { getPool } from '../data/models/unified-database';
import { createLogger } from '../utils/logger';
import { containsPattern, LIKE_ESCAPE } from '../utils/sql-like';
import { success, internalError } from '../utils/api-response';
import { CAPACITY } from '../config/runtime-limits';
import { PAGINATION } from '../config/http-data-limits';
import { notBlankInterrupted } from '../data/interrupted-rows';

const log = createLogger('AdminController');

/**
 * GET /api/admin/conversations - 전체 대화 목록 (관리자용)
 */
export async function getConversations(req: Request, res: Response): Promise<void> {
    try {
        const pool = getPool();
        const page = Math.max(1, parseInt(req.query.page as string) || 1);
        const limit = Math.min(parseInt(req.query.limit as string) || PAGINATION.USERS_DEFAULT_LIMIT, PAGINATION.USERS_MAX_LIMIT);
        const offset = (page - 1) * limit;
        const startDate = req.query.startDate as string | undefined;
        const endDate = req.query.endDate as string | undefined;
        const date = req.query.date as string | undefined; // Legacy single date support
        const role = req.query.role as string | undefined;
        const search = typeof req.query.search === 'string' ? req.query.search : undefined;

        const conditions: string[] = [notBlankInterrupted('cm')];
        const params: unknown[] = [];
        let paramIdx = 1;
        // Date range filter (startDate/endDate takes precedence)
        if (startDate) {
            conditions.push(`cm.created_at::date >= $${paramIdx++}`);
            params.push(startDate);
        }
        if (endDate) {
            conditions.push(`cm.created_at::date <= $${paramIdx++}`);
            params.push(endDate);
        }
        // Legacy single date filter (fallback if no range provided)
        if (!startDate && !endDate && date) {
            conditions.push(`cm.created_at::date = $${paramIdx++}`);
            params.push(date);
        }
        if (role && ['user', 'assistant', 'system'].includes(role)) {
            conditions.push(`cm.role = $${paramIdx++}`);
            params.push(role);
        }
        if (search) {
            conditions.push(`cm.content ILIKE $${paramIdx++} ${LIKE_ESCAPE}`);
            params.push(containsPattern(search));
        }

        const where = `WHERE ${conditions.join(' AND ')}`;

        const countResult = await pool.query(
            `SELECT COUNT(*) as total FROM conversation_messages cm ${where}`,
            params
        );
        const total = parseInt(countResult.rows[0].total, 10);

        const dataResult = await pool.query(
            `SELECT
                cm.id,
                cm.session_id,
                cm.role,
                cm.content,
                cm.model,
                cm.created_at,
                cm.interrupted,
                cs.title AS session_title,
                u.email AS user_email
             FROM conversation_messages cm
             LEFT JOIN conversation_sessions cs ON cs.id = cm.session_id
             LEFT JOIN users u ON u.id = cs.user_id
             ${where}
             ORDER BY cm.created_at DESC
             LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`,
            [...params, limit, offset]
        );

        const conversations = dataResult.rows.map((row: Record<string, unknown>) => ({
            id: String(row['id']),
            session_id: row['session_id'] as string,
            role: row['role'] as string,
            content: row['content'] as string,
            model: (row['model'] as string | null) ?? null,
            created_at: row['created_at'] as string,
            interrupted: row['interrupted'] === true, // 끝까지 받지 못한 답(241) — 본문은 그때까지 받은 글
            session_title: (row['session_title'] as string | null) ?? null,
            user_email: (row['user_email'] as string | null) ?? null
        }));

        res.json(success({ conversations, total, page, limit }));
    } catch (error) {
        log.error('[Admin Conversations] 오류:', error);
        res.status(500).json(internalError('대화 목록 조회 실패'));
    }
}

/** 비교 창의 길이(일) — "지난주 같은 요일" */
const WEEK_DAYS = 7;

/**
 * PURE: 통계 창 — 오늘 0시(서버 시각), 지난주 같은 요일 0시, 지난주 같은 시각.
 * 날짜 이동은 달력 기준(setDate)이라 서머타임이 낀 주에도 0시가 0시로 맞는다.
 */
export function statsWindows(now: Date): { todayStart: Date; prevWeekStart: Date; prevWeekNow: Date } {
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    const prevWeekStart = new Date(todayStart);
    prevWeekStart.setDate(prevWeekStart.getDate() - WEEK_DAYS);
    const prevWeekNow = new Date(now);
    prevWeekNow.setDate(prevWeekNow.getDate() - WEEK_DAYS);
    return { todayStart, prevWeekStart, prevWeekNow };
}

/**
 * GET /api/admin/stats - 관리자 대시보드 통계
 */
export async function getStats(req: Request, res: Response): Promise<void> {
    try {
        const pool = getPool();
        const { todayStart, prevWeekStart, prevWeekNow } = statsWindows(new Date());

        // today_queries_prev_week — 지난주 같은 요일 0시부터 같은 시각까지(시안 v2 AD2 "지난주 대비"). 오늘 값이 하루 중간이라
        // 지난주 하루 전체와 견주면 아침마다 크게 줄어 보이므로 같은 시각까지만 센다.
        const result = await pool.query(
            `SELECT
                (SELECT COUNT(*) FROM conversation_messages
                 WHERE role = 'user' AND created_at >= $1) AS today_queries,
                (SELECT COUNT(*) FROM conversation_messages
                 WHERE role = 'user' AND created_at >= $2 AND created_at < $3) AS today_queries_prev_week,
                (SELECT COUNT(*) FROM conversation_messages WHERE ${notBlankInterrupted()}) AS total_messages,
                (SELECT COUNT(*) FROM conversation_sessions) AS total_sessions`,
            [todayStart.toISOString(), prevWeekStart.toISOString(), prevWeekNow.toISOString()]
        );

        res.json(success({
            today_queries: parseInt(result.rows[0].today_queries, 10),
            today_queries_prev_week: parseInt(result.rows[0].today_queries_prev_week, 10),
            total_messages: parseInt(result.rows[0].total_messages, 10),
            total_sessions: parseInt(result.rows[0].total_sessions, 10)
        }));
    } catch (error) {
        log.error('[Admin Stats] 오류:', error);
        res.status(500).json(internalError('통계 조회 실패'));
    }
}

/**
 * GET /api/admin/conversations/export - 대화 기록 CSV 내보내기
 */
export async function exportConversations(req: Request, res: Response): Promise<void> {
    try {
        const pool = getPool();
        const format = (req.query.format as string) || 'csv';

        const result = await pool.query(
            `SELECT
                cm.created_at,
                cm.role,
                cm.content,
                cm.model,
                cs.title AS session_title,
                u.email AS user_email,
                cm.interrupted
             FROM conversation_messages cm
             LEFT JOIN conversation_sessions cs ON cs.id = cm.session_id
             LEFT JOIN users u ON u.id = cs.user_id
             WHERE ${notBlankInterrupted('cm')}
             ORDER BY cm.created_at DESC
             LIMIT $1`,
            [CAPACITY.ADMIN_EXPORT_LIMIT]
        );

        if (format === 'csv') {
            const headers = ['created_at', 'role', 'content', 'model', 'session_title', 'user_email', 'interrupted'];
            const csvLines = [
                headers.join(','),
                ...result.rows.map((row: Record<string, unknown>) =>
                    headers.map(h => csvCell(row[h] instanceof Date ? row[h] : (row[h] === null || row[h] === undefined ? '' : String(row[h])))).join(',')
                )
            ];
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', 'attachment; filename="conversations.csv"');
            res.send(csvLines.join('\n'));
        } else {
            res.json(success({ conversations: result.rows }));
        }
    } catch (error) {
        log.error('[Admin Export] 오류:', error);
        res.status(500).json(internalError('내보내기 실패'));
    }
}
