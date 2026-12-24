/**
 * RSI 클라이언트 라우트 — 데스크톱 앱·CLI(openmake_code)가 증거를 올리고 승격된 지침을 받는다.
 *
 * mount: `/api/rsi` (로그인 토큰 또는 bridge 스코프 API 키, 전용 리미터는 middlewares/setup)
 *   POST /evidence — 증거 묶음(최대 100건) → 202 { accepted, dropped }
 *   GET  /guidance?client=&surface=&agent=&model= — { revision, kill_switch, items }. If-None-Match 가 같으면 304
 *   GET  /canary — 시험 중인 지침을 먼저 받아 볼지 → { opted_in, available }. 로그인한 본인만(API 키로는 못 바꾼다)
 *   PUT  /canary { opted_in } — 참여하거나 그만둔다. 지금 참여를 받지 않으면 켤 수 없고(409), 끄기는 언제나 된다
 *
 * @module routes/rsi.routes
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { API_KEY_ACCESS } from '../config/api-key-scopes';
import { getConfig } from '../config/env';
import { RSI_EVIDENCE } from '../config/rsi';
import { getPool } from '../data/models/unified-database';
import { RsiCanaryRepository } from '../data/repositories/rsi-canary-repository';
import { requireAuthOrApiKeyScope } from '../middlewares/api-key-auth';
import { validate, validateQuery } from '../middlewares/validation';
import { acceptClientEvidence, CLIENT_SURFACES, clientEvidenceSchema, clientName, type ClientEvidenceBatch } from '../rsi/client-evidence';
import { clearGuidanceCache, resolveGuidance } from '../rsi/guidance';
import { success } from '../utils/api-response';
import { AppError, asyncHandler } from '../utils/error-handler';

const guidanceQuerySchema = z.object({
    client: clientName,
    surface: z.enum(CLIENT_SURFACES),
    agent: z.string().trim().max(RSI_EVIDENCE.ID_MAX_CHARS).optional(),
    model: z.string().trim().max(RSI_EVIDENCE.ID_MAX_CHARS).optional(),
});

function requesterId(req: Request): string {
    const id = req.user?.id;
    if (id === undefined || id === null) throw new AppError('인증이 필요합니다', 401);
    return String(id);
}

const canarySchema = z.strictObject({ opted_in: z.boolean() });

/** 지금 참여를 받는가 — 주입이 켜져 있고 참여자 단계가 설정에 있을 때 */
function canaryAvailable(): boolean {
    const { enabled, injectionEnabled, canaryStages } = getConfig().rsi;
    return enabled && injectionEnabled && canaryStages.includes('opt_in');
}

const router = Router();

router.get('/canary', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    res.json(success({ opted_in: await new RsiCanaryRepository(getPool()).isOptedIn(requesterId(req)), available: canaryAvailable() }));
}));

router.put('/canary', requireAuth, validate(canarySchema), asyncHandler(async (req: Request, res: Response) => {
    const { opted_in: optedIn } = req.body as z.infer<typeof canarySchema>;
    const available = canaryAvailable();
    if (optedIn && !available) throw new AppError('지금은 참여를 받지 않습니다', 409);
    await new RsiCanaryRepository(getPool()).setOptIn(requesterId(req), optedIn);
    clearGuidanceCache();
    res.json(success({ opted_in: optedIn, available }));
}));

router.use(requireAuthOrApiKeyScope(API_KEY_ACCESS.rsi));

router.post('/evidence', validate(clientEvidenceSchema), asyncHandler(async (req: Request, res: Response) => {
    res.status(202).json(success(await acceptClientEvidence(requesterId(req), req.body as ClientEvidenceBatch)));
}));

router.get('/guidance', validateQuery(guidanceQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    const { client, surface, agent, model } = guidanceQuerySchema.parse(req.query);
    const guidance = await resolveGuidance({ userId: requesterId(req), client, surface, agentId: agent, modelId: model });
    // 봉투의 시각 때문에 본문으로 만든 ETag 는 매번 달라진다 — 내용의 revision 을 쓴다
    res.set({ ETag: `"${guidance.revision}"`, 'Cache-Control': 'private, no-cache' });
    // 따옴표로 싼 값은 Express 가 견준다. 따옴표 없이 보내는 클라이언트도 받아 준다
    if (req.get('If-None-Match')?.trim() === guidance.revision) { res.status(304).end(); return; }
    res.json(success(guidance));
}));

export default router;
