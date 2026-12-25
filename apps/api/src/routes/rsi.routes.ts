/**
 * RSI 클라이언트 라우트 — 데스크톱 앱·CLI(openmake_code)가 증거를 올리고 승격된 지침을 받는다.
 *
 * mount: `/api/rsi` (로그인 토큰 또는 bridge 스코프 API 키, 전용 리미터는 middlewares/setup)
 *   POST /evidence — 증거 묶음(최대 100건) → 202 { accepted, dropped, collecting? }
 *   GET  /guidance?client=&surface=&agent=&model= — { revision, kill_switch, items }. If-None-Match 가 같으면 304
 *   GET  /canary — 시험 중인 지침을 먼저 받아 볼지 → { opted_in, available, blocked_by }. 로그인한 본인만(API 키로는 못 바꾼다)
 *   PUT  /canary { opted_in } — 참여하거나 그만둔다. 지금 참여를 받지 않거나 신호 수집을 껐으면 켤 수 없고(409), 끄기는 언제나 된다
 *   GET  /collection — 개선용 신호를 모으는가 → { collecting, active }. 로그인한 본인만
 *   PUT  /collection { collecting } — 끄면 새 신호를 저장하지 않고 이미 모은 것도 지운다 → { collecting, active, deleted }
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
import { RsiCollectionRepository } from '../data/repositories/rsi-collection-repository';
import { requireAuthOrApiKeyScope } from '../middlewares/api-key-auth';
import { validate, validateQuery } from '../middlewares/validation';
import { acceptClientEvidence, clientEvidenceSchema, clientName, type ClientEvidenceBatch } from '../rsi/client-evidence';
import { rsiConflict } from '../rsi/conflict';
import { CLIENT_SURFACES } from '../rsi/client-limits';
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

const collectionSchema = z.strictObject({ collecting: z.boolean() });

const CANARY_BLOCKED = {
    not_open: '지금은 참여를 받지 않습니다',
    collection_off: '개선용 신호 수집을 꺼 두어 참여할 수 없습니다 — 시험 중인 지침은 결과를 지켜봐야 합니다',
} as const;

/** 참여할 수 없는 까닭 — 주입이 꺼져 있거나 참여자 단계가 설정에 없는가, 이 사용자가 신호 수집을 껐는가. 참여할 수 있으면 null */
async function canaryBlockedBy(userId: string): Promise<keyof typeof CANARY_BLOCKED | null> {
    const { enabled, injectionEnabled, canaryStages } = getConfig().rsi;
    if (!enabled || !injectionEnabled || !canaryStages.includes('opt_in')) return 'not_open';
    return (await new RsiCollectionRepository(getPool()).get(userId)).collecting ? null : 'collection_off';
}

const router = Router();

router.get('/canary', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const userId = requesterId(req);
    const blockedBy = await canaryBlockedBy(userId);
    res.json(success({ opted_in: await new RsiCanaryRepository(getPool()).isOptedIn(userId), available: blockedBy === null, blocked_by: blockedBy }));
}));

router.put('/canary', requireAuth, validate(canarySchema), asyncHandler(async (req: Request, res: Response) => {
    const { opted_in: optedIn } = req.body as z.infer<typeof canarySchema>;
    const userId = requesterId(req);
    const blockedBy = await canaryBlockedBy(userId);
    if (optedIn && blockedBy) throw rsiConflict(`canary_${blockedBy}`, CANARY_BLOCKED[blockedBy]);
    await new RsiCanaryRepository(getPool()).setOptIn(userId, optedIn);
    clearGuidanceCache();
    res.json(success({ opted_in: optedIn, available: blockedBy === null, blocked_by: blockedBy }));
}));

router.get('/collection', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const { collecting } = await new RsiCollectionRepository(getPool()).get(requesterId(req));
    res.json(success({ collecting, active: getConfig().rsi.enabled, retention_days: getConfig().rsi.evidenceRetentionDays }));
}));

// 기능이 꺼져 있어도 바꿀 수 있다 — 켜기 전에 미리 끌 수 있어야 한다
router.put('/collection', requireAuth, validate(collectionSchema), asyncHandler(async (req: Request, res: Response) => {
    const { collecting } = req.body as z.infer<typeof collectionSchema>;
    const preferences = new RsiCollectionRepository(getPool());
    const deleted = collecting ? 0 : await preferences.turnOff(requesterId(req));
    if (collecting) await preferences.turnOn(requesterId(req));
    // 수집을 끄면 카나리의 지침도 받지 않는다
    clearGuidanceCache();
    res.json(success({ collecting, active: getConfig().rsi.enabled, retention_days: getConfig().rsi.evidenceRetentionDays, deleted }));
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
