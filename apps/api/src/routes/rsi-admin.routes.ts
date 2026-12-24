/**
 * RSI 관리자 라우트 — kill-switch 와 증거 수집 상태. 후보·승격 라우트가 여기에 이어진다.
 *
 * mount: `/api/admin/rsi` (requireAuth + requireAdmin)
 *   GET  /kill-switch — 현재 상태
 *   POST /kill-switch — 전체 주입 중단·재개 { engaged, reason }. 사유 필수, 감사 기록
 *   GET  /evidence/coverage?hours= — 끝난 에이전트 작업 가운데 증거로 남은 비율(Phase 1 기준 95%)
 *
 * @module routes/rsi-admin.routes
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requireAdmin } from '../auth';
import { RSI_EVIDENCE, RSI_REASON_MAX_CHARS } from '../config/rsi';
import { getPool } from '../data/models/unified-database';
import { RsiEvidenceRepository } from '../data/repositories/rsi-evidence-repository';
import { validate, validateQuery } from '../middlewares/validation';
import { readKillSwitch, setKillSwitch } from '../rsi/kill-switch';
import { getAuditService } from '../services/AuditService';
import { success } from '../utils/api-response';
import { asyncHandler } from '../utils/error-handler';
import { createLogger } from '../utils/logger';

const logger = createLogger('RsiAdminRoutes');

const killSwitchSchema = z.strictObject({
    engaged: z.boolean(),
    reason: z.string().trim().min(1, '사유를 입력하세요').max(RSI_REASON_MAX_CHARS),
});

/** 수집기가 거슬러 읽는 시간보다 길게 물으면 수집을 켜기 전 작업까지 분모에 들어간다 */
const coverageQuerySchema = z.object({
    hours: z.coerce.number().int().min(1).max(RSI_EVIDENCE.SWEEP_LOOKBACK_HOURS).default(RSI_EVIDENCE.SWEEP_LOOKBACK_HOURS),
});

const router = Router();
router.use(requireAuth, requireAdmin);

router.get('/kill-switch', asyncHandler(async (_req: Request, res: Response) => {
    res.json(success({ killSwitch: await readKillSwitch() }));
}));

router.post('/kill-switch', validate(killSwitchSchema), asyncHandler(async (req: Request, res: Response) => {
    const { engaged, reason } = req.body as z.infer<typeof killSwitchSchema>;
    const actor = req.user?.id !== undefined ? String(req.user.id) : null;
    const killSwitch = await setKillSwitch(engaged, actor);
    logger.warn(`RSI kill-switch ${engaged ? '켬' : '끔'}`);
    try {
        await getAuditService().logAudit({
            action: 'rsi.kill_switch_changed',
            userId: actor ?? undefined,
            resourceType: 'rsi',
            resourceId: 'kill_switch',
            details: { engaged, reason },
        });
    } catch (err) {
        // 전환은 이미 반영됐다 — 감사 실패로 되돌리지 않고 로그에 남긴다.
        logger.error('kill-switch 감사 기록 실패 (전환은 반영됨):', err);
    }
    res.json(success({ killSwitch }));
}));

router.get('/evidence/coverage', validateQuery(coverageQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    const { hours } = coverageQuerySchema.parse(req.query);
    const { terminal, recorded } = await new RsiEvidenceRepository(getPool()).agentTaskCoverage(hours);
    res.json(success({ hours, terminal, recorded, ratio: terminal === 0 ? null : recorded / terminal }));
}));

export default router;
