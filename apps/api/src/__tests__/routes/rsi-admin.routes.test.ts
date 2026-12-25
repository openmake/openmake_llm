/**
 * rsi-admin.routes — 관리자만, 사유 필수, 감사 기록. 응답의 내용은 rsi/__tests__/rsi-admin.db.test.ts 가 실제 Postgres 로 본다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';

let role: 'admin' | 'user' = 'admin';
jest.mock('../../auth', () => ({
    requireAuth: (req: Request & { user?: object }, _res: Response, next: NextFunction) => {
        req.user = { id: 'test-admin', role } as never;
        next();
    },
    requireAdmin: (req: Request & { user?: { role?: string } }, res: Response, next: NextFunction) => {
        if (req.user?.role === 'admin') next();
        else res.status(403).json({ success: false });
    },
}));
const readKillSwitch = jest.fn();
const setKillSwitch = jest.fn();
const SINCE = new Date('2026-12-25T00:00:00Z');
jest.mock('../../rsi/collecting-since', () => ({ collectingSince: async () => SINCE }));
jest.mock('../../rsi/kill-switch', () => ({ readKillSwitch, setKillSwitch, isInjectionOff: () => true }));
const logAudit = jest.fn();
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));

const agentTaskCoverage = jest.fn();
const rubrics = { review: jest.fn() };
const getCycle = jest.fn();
const listCycles = jest.fn();
const listRejections = jest.fn();
jest.mock('../../data/repositories/rsi-promotion-repository', () => ({ RsiPromotionRepository: jest.fn().mockImplementation(() => ({ get: async () => ({ surface: 'chat' }) })) }));
jest.mock('../../data/repositories/rsi-rejection-repository', () => ({ RsiRejectionRepository: jest.fn().mockImplementation(() => ({ list: listRejections })) }));
const startRsiCycle = jest.fn();
const cycleBlockedBy = jest.fn();
jest.mock('../../rsi/cycle', () => ({ startRsiCycle, cycleBlockedBy }));
jest.mock('../../data/repositories/rsi-rubric-repository', () => ({ RsiRubricRepository: jest.fn().mockImplementation(() => rubrics) }));
jest.mock('../../data/repositories/rsi-cycle-repository', () => ({ RsiCycleRepository: jest.fn().mockImplementation(() => ({ get: getCycle, list: listCycles })) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
const candidates = { getForGate: jest.fn(), currentStep: jest.fn(), reject: jest.fn() };
jest.mock('../../data/repositories/rsi-candidate-repository', () => ({ RsiCandidateRepository: jest.fn().mockImplementation(() => candidates), WITHIN_ONE_ORG: () => '' }));
const promotionIdOf = jest.fn();
jest.mock('../../data/repositories/rsi-review-repository', () => ({ RsiReviewRepository: jest.fn().mockImplementation(() => ({ promotionIdOf })) }));
const promotion = { approveCandidate: jest.fn(), advancePromotion: jest.fn(), rollbackPromotion: jest.fn(), resumePromotion: jest.fn(), demotePromotion: jest.fn() };
jest.mock('../../rsi/promotion', () => promotion);
const judgeCandidate = jest.fn();
jest.mock('../../rsi/gate-runner', () => ({ judgeCandidate }));
const listCandidates = jest.fn();
const reviewCandidate = jest.fn();
const listRubrics = jest.fn();
const explainConflict = jest.fn(async (_pool: unknown, _id: string, _action: string, e: unknown) => e);
jest.mock('../../rsi/review', () => ({ listCandidates, reviewCandidate, listRubrics, explainConflict }));
const rsiMetrics = jest.fn();
jest.mock('../../rsi/metrics', () => ({ rsiMetrics }));
jest.mock('../../data/repositories/rsi-evidence-repository', () => ({
    RsiEvidenceRepository: jest.fn().mockImplementation(() => ({ agentTaskCoverage })),
}));

import { applySettingsOverlay } from '../../config/env';
import { AppError, errorHandler } from '../../utils/error-handler';
import rsiAdminRouter from '../../routes/rsi-admin.routes';

const app = express();
app.use(express.json());
app.use('/api/admin/rsi', rsiAdminRouter);
app.use(errorHandler);
const url = '/api/admin/rsi/kill-switch';

describe('RSI kill-switch 라우트', () => {
    beforeEach(() => {
        role = 'admin';
        jest.clearAllMocks();
        logAudit.mockResolvedValue(undefined);
        readKillSwitch.mockResolvedValue({ engaged: false, source: 'default', updatedAt: null });
        setKillSwitch.mockResolvedValue({ engaged: true, source: 'db', updatedAt: '2026-12-25T00:00:00.000Z' });
    });

    it('현재 상태를 돌려준다', async () => {
        const res = await request(app).get(url);
        expect(res.status).toBe(200);
        expect(res.body.data.killSwitch).toEqual({ engaged: false, source: 'default', updatedAt: null });
    });

    it('일반 사용자는 조회도 전환도 못 한다', async () => {
        role = 'user';
        expect((await request(app).get(url)).status).toBe(403);
        expect((await request(app).post(url).send({ engaged: true, reason: '점검' })).status).toBe(403);
        expect(setKillSwitch).not.toHaveBeenCalled();
    });

    it('전환하고 사유와 함께 감사 기록을 남긴다', async () => {
        const res = await request(app).post(url).send({ engaged: true, reason: ' 회귀 의심 ' });
        expect(res.status).toBe(200);
        expect(res.body.data.killSwitch.engaged).toBe(true);
        expect(setKillSwitch).toHaveBeenCalledWith(true, 'test-admin');
        expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'rsi.kill_switch_changed', userId: 'test-admin', details: { engaged: true, reason: '회귀 의심' },
        }));
    });

    it.each([{ engaged: true }, { engaged: true, reason: '  ' }, { engaged: 'true', reason: '점검' }, { reason: '점검' }])('형식이 틀리면 400 이고 바꾸지 않는다: %j', async (body) => {
        expect((await request(app).post(url).send(body)).status).toBe(400);
        expect(setKillSwitch).not.toHaveBeenCalled();
    });

    it('감사 기록이 실패해도 전환 결과는 돌려준다', async () => {
        logAudit.mockRejectedValue(new Error('audit down'));
        expect((await request(app).post(url).send({ engaged: true, reason: '점검' })).status).toBe(200);
    });

    it('환경변수로 고정돼 있으면 409 이고 감사 기록을 남기지 않는다', async () => {
        setKillSwitch.mockRejectedValue(new AppError('환경변수로 켜져 있어 여기서 풀 수 없습니다', 409));
        expect((await request(app).post(url).send({ engaged: false, reason: '재개' })).status).toBe(409);
        expect(logAudit).not.toHaveBeenCalled();
    });
});

describe('증거 커버리지', () => {
    const coverage = '/api/admin/rsi/evidence/coverage';
    beforeEach(() => { role = 'admin'; jest.clearAllMocks(); agentTaskCoverage.mockResolvedValue({ terminal: 40, recorded: 38 }); });

    it('끝난 작업 가운데 기록된 비율을 돌려준다', async () => {
        const res = await request(app).get(`${coverage}?hours=6`);
        expect(res.body.data).toEqual({ hours: 6, terminal: 40, recorded: 38, ratio: 0.95 });
        expect(agentTaskCoverage).toHaveBeenCalledWith(6, null);
    });

    it('켜져 있으면 모으기 시작한 뒤에 끝난 작업만 센다 — 그 앞의 것은 기록하지 않는 것이 맞다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true' });
        try { await request(app).get(coverage); } finally { applySettingsOverlay({}); }
        expect(agentTaskCoverage).toHaveBeenCalledWith(24, SINCE);
    });

    it('끝난 작업이 없으면 비율은 비운다 — 0% 도 100% 도 아니다', async () => {
        agentTaskCoverage.mockResolvedValue({ terminal: 0, recorded: 0 });
        expect((await request(app).get(coverage)).body.data).toEqual({ hours: 24, terminal: 0, recorded: 0, ratio: null });
    });

    it('범위 밖 시간은 400, 일반 사용자는 403', async () => {
        expect((await request(app).get(`${coverage}?hours=25`)).status).toBe(400);
        role = 'user';
        expect((await request(app).get(coverage)).status).toBe(403);
        expect(agentTaskCoverage).not.toHaveBeenCalled();
    });
});

describe('루브릭 검토', () => {
    const base = '/api/admin/rsi/rubrics';
    beforeEach(() => { role = 'admin'; jest.clearAllMocks(); logAudit.mockResolvedValue(undefined); listRubrics.mockResolvedValue([{ id: '3' }]); rubrics.review.mockResolvedValue('updated'); });

    it('상태로 걸러 목록을 준다 — 모르는 상태는 400', async () => {
        expect((await request(app).get(`${base}?status=draft&limit=10`)).body.data).toEqual({ rubrics: [{ id: '3' }] });
        expect(listRubrics).toHaveBeenCalledWith({}, { status: 'draft', limit: 10 });
        await request(app).get(base);
        expect(listRubrics).toHaveBeenLastCalledWith({}, { status: null, limit: 200 });
        expect((await request(app).get(`${base}?status=any`)).status).toBe(400);
    });

    it('고르거나 물리고, 사유와 함께 감사 기록을 남긴다', async () => {
        const res = await request(app).post(`${base}/3/review`).send({ decision: 'accept', reason: '자주 난다' });
        expect(res.body.data).toEqual({ id: '3', status: 'accepted' });
        expect(rubrics.review).toHaveBeenCalledWith('3', 'accepted', undefined);
        expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'rsi.rubric_reviewed', resourceId: '3', details: { decision: 'accept', reason: '자주 난다' } }));
        await request(app).post(`${base}/3/review`).send({ decision: 'reject', reason: '근거 부족', from: 'accepted' });
        expect(rubrics.review).toHaveBeenLastCalledWith('3', 'rejected', 'accepted');
    });

    it('이미 그 결정이면 지금 상태만 주고, 감사 기록을 또 남기지 않는다(다시 보낸 요청)', async () => {
        rubrics.review.mockResolvedValueOnce('unchanged');
        const res = await request(app).post(`${base}/3/review`).send({ decision: 'accept', reason: '자주 난다', from: 'draft' });
        expect([res.status, res.body.data]).toEqual([200, { id: '3', status: 'accepted' }]);
        expect(logAudit).not.toHaveBeenCalled();
    });

    it('사유가 없거나, 숫자가 아닌 id, 모르는 상태, 없는 루브릭, 그사이 바뀌었거나 후보가 된 루브릭은 바꾸지 않고 감사에도 남기지 않는다', async () => {
        expect((await request(app).post(`${base}/3/review`).send({ decision: 'accept' })).status).toBe(400);
        expect((await request(app).post(`${base}/3/review`).send({ decision: 'accept', reason: '확인', from: 'any' })).status).toBe(400);
        expect((await request(app).post(`${base}/abc/review`).send({ decision: 'accept', reason: '확인' })).status).toBe(404);
        expect(rubrics.review).not.toHaveBeenCalled();
        rubrics.review.mockResolvedValueOnce('not_found').mockResolvedValueOnce('changed').mockResolvedValueOnce('has_candidate');
        expect((await request(app).post(`${base}/9/review`).send({ decision: 'accept', reason: '확인' })).status).toBe(404);
        for (const code of ['RSI_ALREADY_DECIDED', 'RSI_RUBRIC_HAS_CANDIDATE']) {
            const refused = await request(app).post(`${base}/3/review`).send({ decision: 'reject', reason: '확인' });
            expect([refused.status, refused.body.error.code]).toEqual([409, code]);
        }
        expect(logAudit).not.toHaveBeenCalled();
    });
});

describe('사이클 실행', () => {
    const base = '/api/admin/rsi/cycles';
    const run = (body: object) => request(app).post(`${base}/run`).send(body);
    beforeEach(() => { role = 'admin'; jest.clearAllMocks(); logAudit.mockResolvedValue(undefined); cycleBlockedBy.mockReturnValue(null); startRsiCycle.mockResolvedValue({ id: '7', done: new Promise(() => undefined) }); });

    it('예산과 함께 시작하면 끝을 기다리지 않고 202 로 id 를 준다', async () => {
        const res = await run({ budget_tokens: 50_000 });
        expect([res.status, res.body.data]).toEqual([202, { id: '7' }]);
        expect(startRsiCycle).toHaveBeenCalledWith(expect.anything(), { trigger: 'admin', budgetTokens: 50_000 });
        expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'rsi.cycle_started', resourceId: '7', details: { budgetTokens: 50_000 } }));
    });

    it('예산이 없거나 상한을 넘으면 400, 꺼져 있거나 이미 돌고 있으면 409', async () => {
        for (const body of [{}, { budget_tokens: 0 }, { budget_tokens: '100' }, { budget_tokens: 200_001 }]) expect((await run(body)).status).toBe(400);
        for (const [why, message, code] of [['disabled', '꺼져 있어', 'RSI_CYCLE_DISABLED'], ['switched_off', 'RSI_CYCLE_ENABLED', 'RSI_CYCLE_SWITCHED_OFF'], ['same_model_critic', '같은 모델', 'RSI_CYCLE_SAME_MODEL_CRITIC']]) {
            cycleBlockedBy.mockReturnValue(why);
            const res = await run({ budget_tokens: 1000 });
            expect([res.status, res.body.error]).toEqual([409, expect.objectContaining({ code, message: expect.stringContaining(message) })]);
        }
        expect(startRsiCycle).not.toHaveBeenCalled();
        cycleBlockedBy.mockReturnValue(null);
        startRsiCycle.mockResolvedValue(null);
        const busy = await run({ budget_tokens: 1000 });
        expect([busy.status, busy.body.error.code]).toEqual([409, 'RSI_CYCLE_RUNNING']);
        expect(logAudit).not.toHaveBeenCalled();
    });

    it('물린 후보의 이유를 준다', async () => {
        listRejections.mockResolvedValue([{ id: '1', reasons: ['overfit'] }]);
        expect((await request(app).get('/api/admin/rsi/rejections?limit=5')).body.data).toEqual({ rejections: [{ id: '1', reasons: ['overfit'] }] });
        expect(listRejections).toHaveBeenCalledWith(5);
        role = 'user';
        expect((await request(app).get('/api/admin/rsi/rejections')).status).toBe(403);
    });

    it('최근 사이클을 준다 — 관리자만, 수의 상한을 지킨다', async () => {
        listCycles.mockResolvedValue([{ id: '7' }]);
        expect((await request(app).get(`${base}?limit=5`)).body.data).toEqual({ cycles: [{ id: '7' }] });
        expect(listCycles).toHaveBeenCalledWith(5);
        expect((await request(app).get(`${base}?limit=201`)).status).toBe(400);
        role = 'user';
        expect((await request(app).get(base)).status).toBe(403);
    });

    it('일반 사용자는 돌리지 못하고, 결과는 id 로 읽는다', async () => {
        getCycle.mockResolvedValueOnce({ id: '7', status: 'completed' }).mockResolvedValueOnce(null);
        expect((await request(app).get(`${base}/7`)).body.data).toEqual({ cycle: { id: '7', status: 'completed' } });
        expect((await request(app).get(`${base}/8`)).status).toBe(404);
        role = 'user';
        expect((await run({ budget_tokens: 1000 })).status).toBe(403);
        expect((await request(app).get('/api/admin/rsi/rubrics')).status).toBe(403);
    });
});

describe('후보의 결정', () => {
    const base = '/api/admin/rsi/candidates';
    const ACTIONS = ['judge', 'approve', 'reject', 'advance', 'rollback', 'resume', 'demote'] as const;
    const HASH = 'a'.repeat(64);
    const bodyOf = (what: string, reason: unknown = '확인함') => ({ reason, ...(what === 'approve' ? { review_hash: HASH } : {}), ...(what === 'advance' || what === 'rollback' ? { to: 'canary:admin' } : {}) });
    const calls: Record<(typeof ACTIONS)[number], jest.Mock> = {
        judge: judgeCandidate, approve: promotion.approveCandidate, reject: candidates.reject, advance: promotion.advancePromotion, rollback: promotion.rollbackPromotion, resume: promotion.resumePromotion, demote: promotion.demotePromotion,
    };
    beforeEach(() => {
        role = 'admin';
        jest.clearAllMocks();
        logAudit.mockResolvedValue(undefined);
        candidates.getForGate.mockResolvedValue({ id: '12' });
        candidates.currentStep.mockResolvedValue({ status: 'canary', step: 'canary:admin' });
        candidates.reject.mockResolvedValue(true);
        promotionIdOf.mockResolvedValue('3');
        judgeCandidate.mockResolvedValue({ verdict: 'pass' });
        for (const f of Object.values(promotion)) f.mockReset().mockResolvedValue(undefined);
        promotion.demotePromotion.mockResolvedValue(true);
    });

    it.each(ACTIONS)('%s: 사유와 함께 실행하고 감사 기록을 남긴 뒤 바뀐 상태를 준다', async (what) => {
        const res = await request(app).post(`${base}/12/${what}`).send(bodyOf(what, ' 확인함 '));
        expect([res.status, res.body.data]).toEqual([200, { id: '12', status: 'canary', step: 'canary:admin', ...(what === 'judge' ? { verdict: 'pass' } : {}), ...(what === 'approve' ? { injection_off: true, self_approved: false } : {}) }]);
        expect(calls[what]).toHaveBeenCalledTimes(1);
        expect(logAudit).toHaveBeenCalledTimes(1);
        expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ userId: 'test-admin', resourceId: '12', resourceType: 'rsi', details: expect.objectContaining({ reason: '확인함', step: 'canary:admin' }) }));
    });

    it('누가·왜·어디로를 그대로 넘긴다', async () => {
        for (const what of ACTIONS) await request(app).post(`${base}/12/${what}`).send(bodyOf(what));
        expect(promotion.approveCandidate).toHaveBeenCalledWith(expect.anything(), { candidateId: '12', approver: 'test-admin', reviewHash: HASH, reason: '확인함' });
        expect(logAudit.mock.calls.find(([e]) => e.action === 'rsi.candidate_approved')?.[0].details.review_hash).toBe(HASH);
        expect(candidates.reject).toHaveBeenCalledWith('12', '확인함');
        for (const f of [promotion.advancePromotion, promotion.rollbackPromotion]) expect(f).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: '3', by: 'test-admin', reason: '확인함', to: 'canary:admin' }));
        expect(promotion.demotePromotion).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: '3', by: 'test-admin', reason: '확인함' }));
    });

    it.each(ACTIONS)('%s: 사유가 없거나 관리자가 아니거나 없는 후보면 바꾸지 않고 기록도 남기지 않는다', async (what) => {
        const post = async (body: object, id = '12') => (await request(app).post(`${base}/${id}/${what}`).send(body)).status;
        expect([await post({ ...bodyOf(what), reason: undefined }), await post(bodyOf(what, '  ')), await post({ ...bodyOf(what), extra: 1 })]).toEqual([400, 400, 400]);
        expect(await post(bodyOf(what), 'abc')).toBe(404);
        role = 'user';
        expect(await post(bodyOf(what))).toBe(403);
        role = 'admin';
        candidates.getForGate.mockResolvedValue(null);
        expect(await post(bodyOf(what))).toBe(404);
        expect([calls[what].mock.calls, logAudit.mock.calls]).toEqual([[], []]);
    });

    it('넓히기와 좁히기는 화면이 본 단계(to)가 있어야 한다. 승인 전이거나 할 수 없으면 409 이고 기록하지 않는다', async () => {
        for (const what of ['advance', 'rollback']) expect((await request(app).post(`${base}/12/${what}`).send({ reason: '확인' })).status).toBe(400);
        promotion.advancePromotion.mockRejectedValue(new AppError('그사이 단계가 바뀌었습니다', 409));
        expect((await request(app).post(`${base}/12/advance`).send(bodyOf('advance'))).body.error.message).toBe('그사이 단계가 바뀌었습니다');
        expect(explainConflict).toHaveBeenLastCalledWith(expect.anything(), '12', 'advance', expect.any(AppError), 'test-admin');
        promotionIdOf.mockResolvedValue(null);
        const codeOf = async (what: string) => { const { status, body } = await request(app).post(`${base}/12/${what}`).send(bodyOf(what)); return [status, body.error.code]; };
        for (const what of ['advance', 'rollback', 'resume', 'demote']) expect(await codeOf(what)).toEqual([409, 'RSI_NOT_APPROVED']);
        candidates.reject.mockResolvedValue(false);
        expect(await codeOf('reject')).toEqual([409, 'RSI_ALREADY_DECIDED']);
        expect(logAudit).not.toHaveBeenCalled();
    });

    it('이미 내려간 것을 다시 강등하면 지금 상태만 주고, 감사 기록도 알림도 내지 않는다', async () => {
        promotion.demotePromotion.mockResolvedValue(false);
        candidates.currentStep.mockResolvedValue({ status: 'demoted', step: 'demoted' });
        const res = await request(app).post(`${base}/12/demote`).send(bodyOf('demote'));
        expect([res.status, res.body.data]).toEqual([200, { id: '12', status: 'demoted', step: 'demoted' }]);
        expect(logAudit).not.toHaveBeenCalled();
    });

    it('승인은 본 내용의 지문이 있어야 한다', async () => {
        for (const review_hash of [undefined, '', 'x'.repeat(64)]) expect((await request(app).post(`${base}/12/approve`).send({ reason: '확인', review_hash })).status).toBe(400);
        expect(promotion.approveCandidate).not.toHaveBeenCalled();
    });

    it('감사 기록이 실패해도 결정한 결과는 돌려준다', async () => {
        logAudit.mockRejectedValue(new Error('audit down'));
        expect((await request(app).post(`${base}/12/approve`).send(bodyOf('approve'))).status).toBe(200);
    });

    it('큐의 질의를 풀어 넘기고, 상세와 지표를 준다', async () => {
        listCandidates.mockResolvedValue({ counts: {}, candidates: [] });
        await request(app).get(`${base}?status=gated,canary&surface=chat&scope=task_type:sandbox:interactive&limit=5`);
        expect(listCandidates).toHaveBeenCalledWith(expect.anything(), { statuses: ['gated', 'canary'], surface: 'chat', scopeType: 'task_type', scopeId: 'sandbox:interactive', limit: 5 });
        await request(app).get(base);
        expect(listCandidates).toHaveBeenLastCalledWith(expect.anything(), { statuses: null, surface: null, scopeType: null, scopeId: null, limit: 200 });
        reviewCandidate.mockResolvedValueOnce({ candidate: { id: '12' }, evaluations: [] }).mockResolvedValueOnce(null);
        expect((await request(app).get(`${base}/12`)).body.data).toEqual({ candidate: { id: '12' }, evaluations: [] });
        expect((await request(app).get(`${base}/13`)).status).toBe(404);
        rsiMetrics.mockResolvedValue({ days: 7 });
        expect((await request(app).get('/api/admin/rsi/metrics?days=7')).body.data).toEqual({ days: 7 });
        expect(rsiMetrics).toHaveBeenCalledWith(expect.anything(), 7);
    });
});
