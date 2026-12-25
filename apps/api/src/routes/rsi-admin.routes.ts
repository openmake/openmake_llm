/**
 * RSI 관리자 라우트 — 설정 보기, kill-switch, 증거 수집 상태, 루브릭 검토, 사이클 실행, 후보 승인과 카나리, 지표.
 *
 * mount: `/api/admin/rsi` (requireAuth + requireAdmin)
 *   GET  /kill-switch — 현재 상태
 *   POST /kill-switch — 전체 주입 중단·재개 { engaged, reason }. 사유 필수, 감사 기록
 *   GET  /evidence/coverage?hours= — 끝난 에이전트 작업 가운데 증거로 남은 비율(Phase 1 기준 95%)
 *   GET  /rubrics?status=&limit= — 루브릭 목록(근거는 건수·사용자 수와 종류별 요약)
 *   POST /rubrics/:id/review — 고르거나 물린다 { decision, reason, from? }. 화면이 본 상태(from)와 다르거나 후보가 된 뒤에는 409. 감사 기록
 *   POST /cycles/run — 진단·제안 한 바퀴 { budget_tokens }. 꺼져 있거나 도는 중이면 409, 시작하면 202. 감사 기록
 *   GET  /cycles?limit= — 최근 사이클 목록
 *   GET  /cycles/:id — 사이클의 상태와 결과
 *   GET  /rejections?limit= — 물린 후보의 이유(글은 싣지 않는다)
 *   GET  /config — 지금 적용 중인 플래그·예산·만료·카나리 단계(읽기 전용)
 *   GET  /candidates?status=&scope=&surface=&limit= — 후보 큐. status 는 쉼표 목록, scope 는 `<종류>` 나 `<종류>:<id>`
 *   POST /candidates { surface, kind, scope, target?, text, boundary, rationale } — 관리자가 직접 쓴 글을 초안으로 올린다. 사이클이 낸 후보와 같은 검사를 지나고, 걸리면 409(까닭은 error.details). 감사 기록을 남기지 못하면 만들지 않는다
 *   POST /candidates/:id/critique { reason } — 직접 쓴 후보를 아직 비평하지 않았으면 비평한다. 예산이 없으면 429, 모델이 답하지 못하면 503. 감사 기록
 *   GET  /candidates/:id — 승인에 필요한 것 한 묶음(루브릭·근거 요약·바뀌는 글·평가·판정·승격 기록·할 수 있는 일)
 *   POST /candidates/:id/judge|approve|reject|resume|demote { reason } — 게이트 판정, 승인, 물리기, 멈춘 것 재개, 강등. 할 수 없으면 409. 감사 기록
 *   POST /candidates/:id/advance|rollback { reason, to } — 한 단계 넓히기·좁히기. to 는 화면이 보여 준 다음 단계. 감사 기록
 *        kill-switch 가 켜져 있으면 approve·advance·resume 은 409
 *   GET  /suggestions?status=&kind=&limit= — 쌓인 지침의 정리 제안(합치기·충돌·은퇴)과 코드 결함으로 보이는 것의 이슈 초안
 *   POST /suggestions/:id/accept { reason, retire? } — 합치기는 새 초안 후보를 만들고, 은퇴·충돌은 지침 하나를 강등한다. 이슈는 옮겨 적었다는 기록뿐이다. 감사 기록
 *   POST /suggestions/:id/dismiss { reason } — 물린다. 감사 기록
 *   GET  /metrics?days= — 승격률·거부 이유·평가 비용·사람이 들인 시간·카나리 상태
 *   GET  /canary/participants?limit= — 카나리에 참여한 사용자
 *
 * @module routes/rsi-admin.routes
 */
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requireAdmin } from '../auth';
import { RSI_ADMIN_LIST_MAX, RSI_EVIDENCE, RSI_PROPOSAL, RSI_REASON_MAX_CHARS, RSI_REVIEW, RSI_SLEEP } from '../config/rsi';
import { RSI_CANARY_LIMITS } from '../config/rsi-gate';
import type { AuditAction } from '../config/audit-actions';
import { getConfig } from '../config/env';
import { getPool } from '../data/models/unified-database';
import { RsiCanaryRepository } from '../data/repositories/rsi-canary-repository';
import { RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import { RsiCycleRepository } from '../data/repositories/rsi-cycle-repository';
import { RsiEvidenceRepository } from '../data/repositories/rsi-evidence-repository';
import { RsiPromotionRepository } from '../data/repositories/rsi-promotion-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { RsiReviewRepository } from '../data/repositories/rsi-review-repository';
import { RsiRubricRepository } from '../data/repositories/rsi-rubric-repository';
import { rsiCritiqueLimiter } from '../middlewares/rsi-limiter';
import { validate, validateQuery } from '../middlewares/validation';
import { CANDIDATE_STATUSES } from '../rsi/candidate-types';
import { cycleBlockedBy, sameModelBlocks, startRsiCycle } from '../rsi/cycle';
import { unseenRsiEvents } from '../rsi/events';
import { EVIDENCE_SCOPE_TYPES, EVIDENCE_SURFACES } from '../rsi/evidence-types';
import { judgeCandidate } from '../rsi/gate-runner';
import { critiqueMissing, MANUAL_KINDS, MANUAL_SCOPE_TYPES, manualCandidateOptions, submitManualCandidate } from '../rsi/manual';
import { critiqueCandidate } from '../rsi/manual-critique';
import { collectingSince } from '../rsi/collecting-since';
import { refused, rsiConflict } from '../rsi/conflict';
import { isInjectionOff, readKillSwitch, setKillSwitch } from '../rsi/kill-switch';
import { rsiMetrics } from '../rsi/metrics';
import { advancePromotion, approveCandidate, demotePromotion, remeasureCandidate, resumePromotion, rollbackPromotion } from '../rsi/promotion';
import { explainConflict, listCandidates, listRubrics, reviewCandidate, type CandidateAction } from '../rsi/review';
import { roleModel } from '../rsi/role-model';
import { SUGGESTION_KINDS, SUGGESTION_STATUSES } from '../rsi/sleep-rules';
import { acceptSuggestion, dismissSuggestion, listSuggestions } from '../rsi/suggestion';
import { getAuditService } from '../services/AuditService';
import { withPilotFindings } from '../services/rsi-pilot-findings';
import { success } from '../utils/api-response';
import { AppError, asyncHandler, ValidationError } from '../utils/error-handler';
import { createLogger } from '../utils/logger';

const logger = createLogger('RsiAdminRoutes');

const reason = z.string().trim().min(1, '사유를 입력하세요').max(RSI_REASON_MAX_CHARS);
const killSwitchSchema = z.strictObject({ engaged: z.boolean(), reason });
/** from — 관리자가 화면에서 본 상태. 그사이 바뀌었으면 결정을 받지 않는다(보내지 않는 옛 화면의 결정은 그대로 받는다) */
const reviewSchema = z.strictObject({ decision: z.enum(['accept', 'reject']), reason, from: z.enum(['draft', 'accepted', 'rejected', 'retired']).optional() });
const runCycleSchema = z.strictObject({ budget_tokens: z.int().positive() });
const listQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(RSI_ADMIN_LIST_MAX).default(RSI_ADMIN_LIST_MAX) });
const rubricsQuerySchema = listQuerySchema.extend({ status: z.enum(['draft', 'accepted', 'rejected', 'retired']).optional() });
const decisionSchema = z.strictObject({ reason });
/** 승인은 승인자가 본 내용에 묶인다 — 상세가 준 review_hash 를 그대로 보낸다 */
const approveSchema = z.strictObject({ reason, review_hash: z.string().regex(/^[0-9a-f]{64}$/) });
/** 옮길 단계를 함께 받는다 — 두 번 눌렀거나 그사이 바뀌었으면 옮기지 않는다 */
const stepSchema = decisionSchema.extend({ to: z.string().min(1).max(RSI_REVIEW.STEP_MAX_CHARS) });
const candidatesQuerySchema = listQuerySchema.extend({
    status: z.string().transform((s) => s.split(',')).pipe(z.array(z.enum(CANDIDATE_STATUSES)).min(1)).optional(),
    surface: z.enum(EVIDENCE_SURFACES).optional(),
    /** 첫 쌍점 뒤가 모두 id 다 — 작업 유형 id 에 쌍점이 들어 있다 */
    scope: z.string().transform((s) => (s.includes(':') ? [s.slice(0, s.indexOf(':')), s.slice(s.indexOf(':') + 1)] : [s, null]))
        .pipe(z.tuple([z.enum(EVIDENCE_SCOPE_TYPES), z.string().min(1).max(RSI_EVIDENCE.ID_MAX_CHARS).nullable()])).optional(),
});
/** 길이의 상한은 종류와 표면마다 달라 rsi/manual 이 본다. 여기서는 어느 종류로도 받을 수 없는 것만 거른다 */
const written = (max: number) => z.string().trim().min(RSI_PROPOSAL.FIELD_MIN_CHARS).max(max);
const SCOPE_ID_RE = /^[\w.:/@-]+$/;
const TOOL_NAME_RE = /^[\w.:-]{1,64}$/;
const writeCandidateSchema = z.strictObject({
    surface: z.enum(EVIDENCE_SURFACES), kind: z.enum(MANUAL_KINDS),
    scope: z.strictObject({ type: z.enum(MANUAL_SCOPE_TYPES), id: z.string().trim().min(1).max(RSI_EVIDENCE.ID_MAX_CHARS).regex(SCOPE_ID_RE) }),
    target: z.string().trim().regex(TOOL_NAME_RE).optional(),
    text: written(RSI_PROPOSAL.CONTENT_MAX_CHARS.procedural),
    /** 글의 마지막 줄이 된다 — 줄을 바꾸면 게이트가 경계를 찾지 못한다 */
    boundary: written(RSI_PROPOSAL.CONTENT_MAX_CHARS.procedural).regex(/^[^\r\n]*$/),
    rationale: written(RSI_PROPOSAL.HYPOTHESIS_MAX_CHARS),
}).refine((b) => (b.kind === 'tool_guide') === (b.target !== undefined), { path: ['target'], error: '도구 가이드에는 도구 이름이 필요하고, 다른 종류에는 적지 않습니다' });
const suggestionsQuerySchema = listQuerySchema.extend({ status: z.enum(SUGGESTION_STATUSES).optional(), kind: z.enum(SUGGESTION_KINDS).optional() });
/** retire 는 충돌에서 내릴 쪽의 후보 id */
const acceptSuggestionSchema = decisionSchema.extend({ retire: z.string().regex(/^[1-9]\d{0,17}$/).optional() });
/** 화면이 돌려보내는 값 — 앞선 응답의 `seen_through` */
const eventsQuerySchema = z.object({ since: z.iso.datetime().optional() });
const metricsQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(RSI_REVIEW.METRICS_MAX_DAYS).default(RSI_REVIEW.METRICS_DEFAULT_DAYS) });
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
    switched_off: '사이클이 꺼져 있어 돌릴 수 없습니다 — 신호만 모으는 상태입니다. RSI_CYCLE_ENABLED 를 켜세요',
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
    const { terminal, recorded } = await new RsiEvidenceRepository(getPool()).agentTaskCoverage(hours, getConfig().rsi.enabled ? await collectingSince(getPool()) : null);
    res.json(success({ hours, terminal, recorded, ratio: terminal === 0 ? null : recorded / terminal }));
}));

router.get('/rubrics', validateQuery(rubricsQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    const { status, limit } = rubricsQuerySchema.parse(req.query);
    res.json(success({ rubrics: await listRubrics(getPool(), { status: status ?? null, limit }) }));
}));

router.post('/rubrics/:id/review', validate(reviewSchema), asyncHandler(async (req: Request, res: Response) => {
    const id = rowId(req, '루브릭');
    const { decision, reason: why, from } = req.body as z.infer<typeof reviewSchema>;
    const status = decision === 'accept' ? 'accepted' : 'rejected';
    const outcome = await new RsiRubricRepository(getPool()).review(id, status, from);
    if (outcome === 'not_found') throw notFound('루브릭');
    if (outcome === 'changed') throw rsiConflict('already_decided', '그사이 결정이 바뀐 루브릭입니다. 목록을 다시 불러와 확인하세요');
    if (outcome === 'has_candidate') throw rsiConflict('rubric_has_candidate', '이미 후보로 옮겨진 루브릭입니다. 후보에서 결정하세요');
    // 이미 그 결정이면 바뀐 것이 없다 — 지금 상태만 준다(다시 보낸 요청)
    if (outcome === 'updated') await audit(req, { action: 'rsi.rubric_reviewed', resourceId: id, details: { decision, reason: why } });
    res.json(success({ id, status }));
}));

router.post('/cycles/run', validate(runCycleSchema), asyncHandler(async (req: Request, res: Response) => {
    const { budget_tokens: budgetTokens } = req.body as z.infer<typeof runCycleSchema>;
    const { cycleBudgetTokens } = getConfig().rsi;
    const blocked = await cycleBlockedBy(getPool());
    if (blocked) throw rsiConflict(`cycle_${blocked}`, CYCLE_BLOCKED[blocked]);
    if (budgetTokens > cycleBudgetTokens) throw new ValidationError(`예산은 ${cycleBudgetTokens} 토큰을 넘을 수 없습니다`);
    const cycle = await startRsiCycle(getPool(), { trigger: 'admin', budgetTokens });
    if (!cycle) throw rsiConflict('cycle_running', '이미 돌고 있는 사이클이 있습니다');
    await audit(req, { action: 'rsi.cycle_started', resourceId: cycle.id, details: { budgetTokens } });
    res.status(202).json(success({ id: cycle.id }));
}));

router.get('/cycles', validateQuery(listQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    const { limit } = listQuerySchema.parse(req.query);
    res.json(success({ cycles: await new RsiCycleRepository(getPool()).list(limit) }));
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

router.get('/config', asyncHandler(async (_req: Request, res: Response) => {
    const c = getConfig().rsi;
    const [proposer, critic] = await Promise.all([roleModel(getPool(), 'agent'), roleModel(getPool(), 'judge')]);
    res.json(success({
        notice_enabled: c.noticeEnabled, enabled: c.enabled, cycle_enabled: c.cycleEnabled, injection_enabled: c.injectionEnabled, replaces_f2: c.replacesF2, proposes_skill_revisions: c.proposesSkillRevisions, code_agent_surface: c.codeAgentSurface, auto_promote: c.autoPromote, kill_switch: (await readKillSwitch()).engaged,
        cycle_budget_tokens: c.cycleBudgetTokens, eval_budget_tokens: c.evalBudgetTokens, candidate_ttl_days: c.candidateTtlDays,
        evidence_retention_days: c.evidenceRetentionDays, rubric_draft_retention_days: c.rubricDraftRetentionDays, canary_stages: c.canaryStages,
        canary_limits: { success_drop: RSI_CANARY_LIMITS.SUCCESS_DROP, denial_rise: RSI_CANARY_LIMITS.DENIAL_RISE, tokens_rise: RSI_CANARY_LIMITS.TOKENS_RISE, min_samples: RSI_CANARY_LIMITS.MIN_SAMPLES,
            min_standard_errors: RSI_CANARY_LIMITS.MIN_STANDARD_ERRORS, safety_demote_users: RSI_CANARY_LIMITS.SAFETY_DEMOTE_USERS },
        proposal_limits: { max_per_cycle: RSI_PROPOSAL.MAX_PER_CYCLE, max_pending: RSI_PROPOSAL.MAX_PENDING }, allows_single_org_evidence: c.allowSingleOrgEvidence,
        same_model_critic: await sameModelBlocks(getPool()), proposer_model: proposer || null, critic_model: critic || null, manual_candidate: await manualCandidateOptions(getPool()), manual_second_approver: c.manualSecondApprover, manual_critique_daily_tokens: c.manualCritiqueDailyTokens,
    }));
}));

router.get('/events', validateQuery(eventsQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    res.json(success(await unseenRsiEvents(getPool(), eventsQuerySchema.parse(req.query).since ?? null)));
}));

router.get('/candidates', validateQuery(candidatesQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    // validateQuery 가 req.query 를 변환한 값으로 바꿔 둔다 — 목록과 범위로 바뀐 값은 다시 파싱할 수 없다
    const { status, surface, scope, limit } = req.query as unknown as z.output<typeof candidatesQuerySchema>;
    res.json(success(await listCandidates(getPool(), { statuses: status ?? null, surface: surface ?? null, scopeType: scope?.[0] ?? null, scopeId: scope?.[1] ?? null, limit })));
}));

router.post('/candidates', validate(writeCandidateSchema), rsiCritiqueLimiter, asyncHandler(async (req: Request, res: Response) => {
    const saved = await submitManualCandidate(getPool(), { ...(req.body as z.infer<typeof writeCandidateSchema>), by: actorOf(req) ?? '' });
    res.status(201).json(success({ ...saved, status: 'draft' }));
}));

router.get('/candidates/:id', asyncHandler(async (req: Request, res: Response) => {
    const review = await reviewCandidate(getPool(), rowId(req, '후보'), actorOf(req));
    if (!review) throw notFound('후보');
    res.json(success({ ...review, evaluations: await withPilotFindings(getPool(), review.candidate.id, review.evaluations) }));
}));

interface Decision { candidateId: string; by: string; reason: string; to?: string; reviewHash?: string }
/** 응답에 더할 것. null 이면 바꾼 것이 없어 감사 기록을 남기지 않는다 */
type DecisionResult = Record<string, unknown> | null | void;
const promotionOf = async (candidateId: string): Promise<string> => {
    const id = await new RsiReviewRepository(getPool()).promotionIdOf(candidateId);
    if (!id) throw rsiConflict('not_approved', '아직 승인하지 않은 후보입니다');
    return id;
};

/** 결정 하나 — 후보가 있는지 보고, 실행하고, 감사 기록을 남기고, 바뀐 상태를 돌려준다 */
function decision(path: CandidateAction, schema: typeof decisionSchema | typeof stepSchema | typeof approveSchema, action: AuditAction, run: (d: Decision) => Promise<DecisionResult>, limiters: RequestHandler[] = []): void {
    router.post(`/candidates/:id/${path}`, validate(schema), ...limiters, asyncHandler(async (req: Request, res: Response) => {
        const candidateId = rowId(req, '후보');
        const candidates = new RsiCandidateRepository(getPool());
        if (!(await candidates.getForGate(candidateId))) throw notFound('후보');
        const { reason: why, to, review_hash: reviewHash } = req.body as { reason: string; to?: string; review_hash?: string };
        const result = await run({ candidateId, by: actorOf(req) ?? '', reason: why, to, reviewHash })
            .catch(async (e: unknown) => { throw await explainConflict(getPool(), candidateId, path, e, actorOf(req)); });
        const extra = result ?? {};
        const now = await candidates.currentStep(candidateId);
        if (result !== null) await audit(req, { action, resourceId: candidateId, details: { reason: why, ...(reviewHash ? { review_hash: reviewHash } : {}), ...extra, ...now } });
        res.json(success({ id: candidateId, ...now, ...extra }));
    }));
}

/** 판정은 직접 쓴 후보를 아직 비평하지 않았을 때만 비평 모델을 부른다 — 그 밖의 판정은 세지 않는다 */
const limitJudgeThatCritiques = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const candidate = await new RsiCandidateRepository(getPool()).getForGate(rowId(req, '후보'));
    if (candidate?.manual && candidate.manual.critique === null) return rsiCritiqueLimiter(req, res, next);
    next();
});

decision('critique', decisionSchema, 'rsi.candidate_critiqued', async (d) => {
    const { critique, reasons, missing, ran } = await critiqueCandidate(getPool(), d.candidateId, { by: d.by });
    if (missing) throw critiqueMissing(missing);
    if (!ran) throw refused('비평할 것이 없는 후보입니다');
    return { critique, critique_reasons: reasons };
}, [rsiCritiqueLimiter]);
decision('judge', decisionSchema, 'rsi.candidate_judged', async (d) => ({ verdict: (await judgeCandidate(getPool(), d.candidateId, { by: d.by })).verdict }), [limitJudgeThatCritiques]);
decision('approve', approveSchema, 'rsi.candidate_approved', async (d) => {
    const id = await approveCandidate(getPool(), { candidateId: d.candidateId, approver: d.by, reviewHash: d.reviewHash ?? '', reason: d.reason });
    const p = await new RsiPromotionRepository(getPool()).get(id);
    // 혼자 승인했으면 응답과 감사 기록에 드러낸다
    return { injection_off: isInjectionOff(p?.surface), self_approved: p?.self_approved ?? false };
});
decision('reject', decisionSchema, 'rsi.candidate_rejected', async (d) => {
    if (!(await new RsiCandidateRepository(getPool()).reject(d.candidateId, d.reason))) throw rsiConflict('already_decided', '이미 결정된 후보입니다 — 승인한 뒤에는 강등하세요');
});
decision('remeasure', decisionSchema, 'rsi.candidate_remeasured', async (d) => ({ result_candidate_id: await remeasureCandidate(getPool(), d) }));
decision('advance', stepSchema, 'rsi.candidate_advanced', async (d) => { await advancePromotion(getPool(), { ...d, id: await promotionOf(d.candidateId) }); });
decision('rollback', stepSchema, 'rsi.candidate_rolled_back', async (d) => { await rollbackPromotion(getPool(), { ...d, id: await promotionOf(d.candidateId) }); });
decision('resume', decisionSchema, 'rsi.candidate_resumed', async (d) => { await resumePromotion(getPool(), { ...d, id: await promotionOf(d.candidateId) }); });
decision('demote', decisionSchema, 'rsi.candidate_demoted', async (d) => ((await demotePromotion(getPool(), { ...d, id: await promotionOf(d.candidateId) })) ? {} : null));

router.get('/suggestions', validateQuery(suggestionsQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    const { status, kind, limit } = suggestionsQuerySchema.parse(req.query);
    res.json(success({ idle_days: RSI_SLEEP.IDLE_DAYS, suggestions: await listSuggestions(getPool(), { status: status ?? null, kind: kind ?? null, limit }) }));
}));

router.post('/suggestions/:id/accept', validate(acceptSuggestionSchema), asyncHandler(async (req: Request, res: Response) => {
    const { reason: why, retire } = req.body as z.infer<typeof acceptSuggestionSchema>;
    const id = rowId(req, '제안');
    const outcome = await acceptSuggestion(getPool(), { id, by: actorOf(req) ?? '', reason: why, retire });
    await audit(req, { action: 'rsi.suggestion_accepted', resourceId: id, details: { reason: why, ...outcome } });
    res.json(success({ id, ...outcome }));
}));

router.post('/suggestions/:id/dismiss', validate(decisionSchema), asyncHandler(async (req: Request, res: Response) => {
    const { reason: why } = req.body as z.infer<typeof decisionSchema>;
    const id = rowId(req, '제안');
    const outcome = await dismissSuggestion(getPool(), { id, by: actorOf(req) ?? '', reason: why });
    await audit(req, { action: 'rsi.suggestion_dismissed', resourceId: id, details: { reason: why, kind: outcome.kind } });
    res.json(success({ id, ...outcome }));
}));

router.get('/metrics', validateQuery(metricsQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    res.json(success(await rsiMetrics(getPool(), metricsQuerySchema.parse(req.query).days)));
}));

router.get('/canary/participants', validateQuery(listQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    res.json(success(await new RsiCanaryRepository(getPool()).list(listQuerySchema.parse(req.query).limit)));
}));

export default router;
