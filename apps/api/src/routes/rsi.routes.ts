/**
 * RSI 클라이언트 라우트 — 데스크톱 앱·CLI(openmake_code)가 증거를 올리고 승격된 지침을 받는다.
 *
 * mount: `/api/rsi` (로그인 토큰 또는 bridge 스코프 API 키, 전용 리미터는 middlewares/setup)
 *   POST /evidence — 증거 묶음(최대 100건) → 202 { accepted, dropped }
 *   GET  /guidance?client=&surface=&agent=&model= — { revision, kill_switch, items }. If-None-Match 가 같으면 304
 *
 * @module routes/rsi.routes
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { API_KEY_ACCESS } from '../config/api-key-scopes';
import { RSI_EVIDENCE } from '../config/rsi';
import { requireAuthOrApiKeyScope } from '../middlewares/api-key-auth';
import { validate, validateQuery } from '../middlewares/validation';
import { acceptClientEvidence, CLIENT_SURFACES, clientEvidenceSchema, clientName, type ClientEvidenceBatch } from '../rsi/client-evidence';
import { resolveGuidance } from '../rsi/guidance';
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

const router = Router();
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
