/**
 * RSI 관리자 라우트 — kill-switch, 증거 수집 상태, 루브릭 검토, 사이클 실행.
 *
 * mount: `/api/admin/rsi` (requireAuth + requireAdmin)
 *   GET  /kill-switch — 현재 상태
 *   POST /kill-switch — 전체 주입 중단·재개 { engaged, reason }. 사유 필수, 감사 기록
 *   GET  /evidence/coverage?hours= — 끝난 에이전트 작업 가운데 증거로 남은 비율(Phase 1 기준 95%)
 *   GET  /rubrics?status=&limit= — 루브릭 목록(근거는 건수와 사용자 수만)
 *   POST /rubrics/:id/review — 초안을 고르거나 물린다 { decision, reason }. 후보가 된 뒤에는 409. 감사 기록
 *   POST /cycles/run — 진단·제안 한 바퀴 { budget_tokens }. 꺼져 있거나 도는 중이면 409, 시작하면 202. 감사 기록
 *   GET  /cycles/:id — 사이클의 상태와 결과
 *   GET  /rejections?limit= — 물린 후보의 이유(글은 싣지 않는다)
 *
 * @module routes/rsi-admin.routes
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requireAdmin } from '../auth';
import { RSI_ADMIN_LIST_MAX, RSI_EVIDENCE, RSI_REASON_MAX_CHARS } from '../config/rsi';
import type { AuditAction } from '../config/audit-actions';
import { getConfig } from '../config/env';
import { getPool } from '../data/models/unified-database';
import { RsiCycleRepository } from '../data/repositories/rsi-cycle-repository';
import { RsiEvidenceRepository } from '../data/repositories/rsi-evidence-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { RsiRubricRepository } from '../data/repositories/rsi-rubric-repository';
import { validate, validateQuery } from '../middlewares/validation';
import { cycleBlockedBy, startRsiCycle } from '../rsi/cycle';
import { readKillSwitch, setKillSwitch } from '../rsi/kill-switch';
import { getAuditService } from '../services/AuditService';
import { success } from '../utils/api-response';
import { AppError, asyncHandler, ValidationError } from '../utils/error-handler';
import { createLogger } from '../utils/logger';

const logger = createLogger('RsiAdminRoutes');

const reason = z.string().trim().min(1, '사유를 입력하세요').max(RSI_REASON_MAX_CHARS);
const killSwitchSchema = z.strictObject({ engaged: z.boolean(), reason });
const reviewSchema = z.strictObject({ decision: z.enum(['accept', 'reject']), reason });
const runCycleSchema = z.strictObject({ budget_tokens: z.int().positive() });
const listQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(RSI_ADMIN_LIST_MAX).default(RSI_ADMIN_LIST_MAX) });
const rubricsQuerySchema = listQuerySchema.extend({ status: z.enum(['draft', 'accepted', 'rejected', 'retired']).optional() });
/** BIGSERIAL id — 숫자가 아니면 DB 오류 대신 404 로 답한다 */
const ID_RE = /^[1-9]\d{0,17}$/;
const notFound = (what: string): AppError => new AppError(`${what} 을(를) 찾을 수 없습니다`, 404);
function rowId(req: Request, what: string): string {
    const id = String(req.params.id);
    if (!ID_RE.test(id)) throw notFound(what);
    return id;
}

const CYCLE_BLOCKED = {
    disabled: 'RSI 가 꺼져 있어 사이클을 돌릴 수 없습니다',
    same_model_critic: "제안('agent')과 비평('judge') 역할이 같은 모델이라 사이클을 돌릴 수 없습니다 — 역할에 다른 모델을 배정하세요",
} as const;

/** 수집기가 거슬러 읽는 시간보다 길게 물으면 수집을 켜기 전 작업까지 분모에 들어간다 */
const coverageQuerySchema = z.object({
    hours: z.coerce.number().int().min(1).max(RSI_EVIDENCE.SWEEP_LOOKBACK_HOURS).default(RSI_EVIDENCE.SWEEP_LOOKBACK_HOURS),
});

const actorOf = (req: Request): string | null => (req.user?.id !== undefined ? String(req.user.id) : null);

/** 감사 기록 — 바꾼 일은 이미 끝났으므로 기록에 실패해도 되돌리지 않고 로그에 남긴다. */
async function audit(req: Request, entry: { action: AuditAction; resourceId: string; details: Record<string, unknown> }): Promise<void> {
    try {
        await getAuditService().logAudit({ ...entry, userId: actorOf(req) ?? undefined, resourceType: 'rsi' });
    } catch (err) {
        logger.error(`${entry.action} 감사 기록 실패 (변경은 반영됨):`, err);
    }
}

const router = Router();
router.use(requireAuth, requireAdmin);

router.get('/kill-switch', asyncHandler(async (_req: Request, res: Response) => {
    res.json(success({ killSwitch: await readKillSwitch() }));
}));

router.post('/kill-switch', validate(killSwitchSchema), asyncHandler(async (req: Request, res: Response) => {
    const { engaged, reason: why } = req.body as z.infer<typeof killSwitchSchema>;
    const killSwitch = await setKillSwitch(engaged, actorOf(req));
    logger.warn(`RSI kill-switch ${engaged ? '켬' : '끔'}`);
    await audit(req, { action: 'rsi.kill_switch_changed', resourceId: 'kill_switch', details: { engaged, reason: why } });
    res.json(success({ killSwitch }));
}));

router.get('/evidence/coverage', validateQuery(coverageQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    const { hours } = coverageQuerySchema.parse(req.query);
    const { terminal, recorded } = await new RsiEvidenceRepository(getPool()).agentTaskCoverage(hours);
    res.json(success({ hours, terminal, recorded, ratio: terminal === 0 ? null : recorded / terminal }));
}));

router.get('/rubrics', validateQuery(rubricsQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    const { status, limit } = rubricsQuerySchema.parse(req.query);
    res.json(success({ rubrics: await new RsiRubricRepository(getPool()).list({ status: status ?? null, limit }) }));
}));

router.post('/rubrics/:id/review', validate(reviewSchema), asyncHandler(async (req: Request, res: Response) => {
    const id = rowId(req, '루브릭');
    const { decision, reason: why } = req.body as z.infer<typeof reviewSchema>;
    const status = decision === 'accept' ? 'accepted' : 'rejected';
    const outcome = await new RsiRubricRepository(getPool()).review(id, status);
    if (outcome === 'not_found') throw notFound('루브릭');
    if (outcome === 'conflict') throw new AppError('이미 후보로 옮겨진 루브릭입니다. 후보에서 결정하세요', 409);
    await audit(req, { action: 'rsi.rubric_reviewed', resourceId: id, details: { decision, reason: why } });
    res.json(success({ id, status }));
}));

router.post('/cycles/run', validate(runCycleSchema), asyncHandler(async (req: Request, res: Response) => {
    const { budget_tokens: budgetTokens } = req.body as z.infer<typeof runCycleSchema>;
    const { cycleBudgetTokens } = getConfig().rsi;
    const blocked = cycleBlockedBy();
    if (blocked) throw new AppError(CYCLE_BLOCKED[blocked], 409);
    if (budgetTokens > cycleBudgetTokens) throw new ValidationError(`예산은 ${cycleBudgetTokens} 토큰을 넘을 수 없습니다`);
    const cycle = await startRsiCycle(getPool(), { trigger: 'admin', budgetTokens });
    if (!cycle) throw new AppError('이미 돌고 있는 사이클이 있습니다', 409);
    await audit(req, { action: 'rsi.cycle_started', resourceId: cycle.id, details: { budgetTokens } });
    res.status(202).json(success({ id: cycle.id }));
}));

router.get('/cycles/:id', asyncHandler(async (req: Request, res: Response) => {
    const cycle = await new RsiCycleRepository(getPool()).get(rowId(req, '사이클'));
    if (!cycle) throw notFound('사이클');
    res.json(success({ cycle }));
}));

router.get('/rejections', validateQuery(listQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    const { limit } = listQuerySchema.parse(req.query);
    res.json(success({ rejections: await new RsiRejectionRepository(getPool()).list(limit) }));
}));

export default router;
