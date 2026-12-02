/**
 * ============================================================
 * Usage Routes - API 사용량 통계 라우트
 * ============================================================
 *
 * 인증된 사용자를 대상으로 API 사용량 요약 및 일간 통계를 제공합니다.
 * 본인 원장과 요청 계측을 기반으로 응답합니다.
 *
 * @module routes/usage.routes
 * @description
 * - GET /api/usage       - API 사용량 통계 요약 (인증)
 * - GET /api/usage/daily - 일간 사용량 조회 (인증, 쿼리: ?days=7)
 * - GET /api/usage/quota - 본인 토큰 쿼터 잔여 (인증)
 *
 * @requires requireAuth - JWT 인증 미들웨어
 */

import { Router, Request, Response } from 'express';
import { CostLedgerRepository } from '../data/repositories/cost-ledger-repository';
import { LlmRequestMetricRepository } from '../data/repositories/llm-request-metric-repository';
import { currentMonth, monthRange } from '../services/cost/statement-service';
import { currentBucket, getUserQuotaStatus } from '../llm/user-quota';
import { success, unauthorized } from '../utils/api-response';
import { requireAuth } from '../auth';
import { asyncHandler } from '../utils/error-handler';
import { getPool } from '../data/models/unified-database';
import { ConversationRepository } from '../data/repositories/conversation-repository';
import { REFERENCE_COST } from '../config/pricing';

const router = Router();

// API 사용량 조회에 인증 필수
router.use(requireAuth);

/** req.user 에서 user id 추출 (requireAuth 통과 이후). */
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

/** days 쿼리 파라미터 정수 파싱 + clamp(1~365). interval 인젝션 방지. */
function parseDays(raw: unknown, fallback = 7): number {
    const n = parseInt(String(raw ?? ''), 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(365, Math.max(1, n));
}

const DAILY_CHART_DAYS = 14;
const DAY_MS = 86_400_000;

/** 본인 월간 토큰(UTC, 비용 원장)과 14일 추이, 본인 요청 계측. */
router.get('/', asyncHandler(async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) { res.status(401).json(unauthorized()); return; }

    const now = new Date();
    const period = monthRange(currentMonth(now.getTime()))!;
    const today = new Date(now.toISOString().slice(0, 10));
    const chartStart = new Date(today.getTime() - (DAILY_CHART_DAYS - 1) * DAY_MS);
    const from = chartStart < period.from ? chartStart : period.from;
    const chartStartDay = chartStart.toISOString().slice(0, 10);
    const pool = getPool();
    const [rows, requestMetrics] = await Promise.all([
        new CostLedgerRepository(pool).llmTokensByDay(userId, from, period.to),
        new LlmRequestMetricRepository(pool).summarizeByUser(userId, period.from, period.to),
    ]);
    const models = new Map<string, number>();
    const daily = new Map<string, number>();
    let totalTokens = 0;
    for (const { date, model, tokens: rawTokens } of rows) {
        const tokens = Number(rawTokens);
        if (date >= period.periodStart) {
            totalTokens += tokens;
            models.set(model, (models.get(model) ?? 0) + tokens);
        }
        if (date >= chartStartDay) {
            daily.set(date, (daily.get(date) ?? 0) + tokens);
        }
    }
    res.json(success({
        periodStart: period.periodStart,
        periodEnd: period.periodEnd,
        totalTokens,
        modelUsage: Object.fromEntries(models),
        daily: [...daily].map(([date, tokens]) => ({ date, tokens })),
        requestMetrics,
    }));
}));

/**
 * 본인 일별 토큰/메시지 통계 조회 — conversation_messages 를 본인 세션으로 JOIN 집계
 * GET /api/usage/daily?days=7
 *
 * (구 usage-tracker.getDailyStats() stub 은 vLLM 마이그레이션 후 빈 배열만 반환했으므로
 *  conversation_messages 기반 raw SQL 집계로 교체.)
 */
router.get('/daily', asyncHandler(async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) {
        res.json(success({ daily: [] }));
        return;
    }
    const days = parseDays(req.query.days);
    const rows = await new ConversationRepository(getPool()).getUserDailyUsage(userId, days);
    const daily = rows.map((row) => ({
        date: row.date,
        tokens: Number(row.tokens),
        messages: Number(row.messages),
    }));
    res.json(success({ daily }));
}));

/**
 * 본인 토큰 쿼터 잔여 조회 — LLMClient 가 실제로 검사하는 per-user 버킷(llm/user-quota)을 그대로 읽는다.
 * GET /api/usage/quota
 *
 * (전역 tracker 기반 GET /api/monitoring/quota 는 admin 전용 관측치로 별개.)
 * 비인증/KVStore 장애 시 quota=null — 프론트는 표시를 생략한다(fail-open).
 */
router.get('/quota', asyncHandler(async (req: Request, res: Response) => {
    const userId = getUserId(req);
    const now = Date.now();
    const quota = await getUserQuotaStatus(userId ?? undefined, now);
    res.json(success({ quota, weeklyBucket: currentBucket('weekly', now) }));
}));

/**
 * 가상 비용 환산 — "상용 API 였다면 얼마" (실제 과금 아님)
 * GET /api/usage/cost
 *
 * 대화 + 에이전트 작업 토큰 합산을 일(최근 30일)/월(최근 12개월)/년(전체) 버킷으로
 * 집계하고, config/pricing REFERENCE_COST 혼합 단가로 USD/KRW 를 환산해 반환한다.
 */
router.get('/cost', asyncHandler(async (req: Request, res: Response) => {
    const userId = getUserId(req);
    const empty = { day: [], month: [], year: [], total: { tokens: 0, costUsd: 0, costKrw: 0 } };
    if (!userId) {
        res.json(success({ rates: REFERENCE_COST, ...empty }));
        return;
    }

    const r = REFERENCE_COST;
    // 혼합 단가(USD per token): 입출력 미구분 총 토큰에 출력 비중 가정 적용
    const blendedPerToken = ((1 - r.OUTPUT_RATIO) * r.INPUT_USD_PER_1M + r.OUTPUT_RATIO * r.OUTPUT_USD_PER_1M) / 1_000_000;
    const toCost = (row: { period: string; tokens: string }) => {
        const tokens = Number(row.tokens);
        const costUsd = tokens * blendedPerToken;
        return { period: row.period, tokens, costUsd, costKrw: costUsd * r.USD_KRW };
    };

    const repo = new ConversationRepository(getPool());
    const [day, month, year, since] = await Promise.all([
        repo.getUserTokenBuckets(userId, 'day'),
        repo.getUserTokenBuckets(userId, 'month'),
        repo.getUserTokenBuckets(userId, 'year'),
        repo.getUserTokenSince(userId),
    ]);
    const yearRows = year.map(toCost);
    const totalTokens = yearRows.reduce((n, x) => n + x.tokens, 0);
    const totalUsd = totalTokens * blendedPerToken;

    res.json(success({
        rates: r,
        day: day.map(toCost),
        month: month.map(toCost),
        year: yearRows,
        total: { tokens: totalTokens, costUsd: totalUsd, costKrw: totalUsd * r.USD_KRW },
        // 집계 시작일 — 토큰 기록이 존재하는 최초 일자(전체 사용 이력 아님을 명시)
        coverage: { since },
    }));
}));

export default router;
