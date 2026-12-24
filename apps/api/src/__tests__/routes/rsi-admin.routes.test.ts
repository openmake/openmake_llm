/**
 * rsi-admin.routes — kill-switch 조회·전환. 관리자만, 사유 필수, 감사 기록.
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
jest.mock('../../rsi/kill-switch', () => ({ readKillSwitch, setKillSwitch }));
const logAudit = jest.fn();
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));

const agentTaskCoverage = jest.fn();
const rubrics = { list: jest.fn(), review: jest.fn() };
const getCycle = jest.fn();
const listRejections = jest.fn();
jest.mock('../../data/repositories/rsi-rejection-repository', () => ({ RsiRejectionRepository: jest.fn().mockImplementation(() => ({ list: listRejections })) }));
const startRsiCycle = jest.fn();
const cycleBlockedBy = jest.fn();
jest.mock('../../rsi/cycle', () => ({ startRsiCycle, cycleBlockedBy }));
jest.mock('../../data/repositories/rsi-rubric-repository', () => ({ RsiRubricRepository: jest.fn().mockImplementation(() => rubrics) }));
jest.mock('../../data/repositories/rsi-cycle-repository', () => ({ RsiCycleRepository: jest.fn().mockImplementation(() => ({ get: getCycle })) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../data/repositories/rsi-evidence-repository', () => ({
    RsiEvidenceRepository: jest.fn().mockImplementation(() => ({ agentTaskCoverage })),
}));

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
        expect(agentTaskCoverage).toHaveBeenCalledWith(6);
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
    beforeEach(() => { role = 'admin'; jest.clearAllMocks(); logAudit.mockResolvedValue(undefined); rubrics.list.mockResolvedValue([{ id: '3' }]); rubrics.review.mockResolvedValue('updated'); });

    it('상태로 걸러 목록을 준다 — 모르는 상태는 400', async () => {
        expect((await request(app).get(`${base}?status=draft&limit=10`)).body.data).toEqual({ rubrics: [{ id: '3' }] });
        expect(rubrics.list).toHaveBeenCalledWith({ status: 'draft', limit: 10 });
        await request(app).get(base);
        expect(rubrics.list).toHaveBeenLastCalledWith({ status: null, limit: 200 });
        expect((await request(app).get(`${base}?status=any`)).status).toBe(400);
    });

    it('고르거나 물리고, 사유와 함께 감사 기록을 남긴다', async () => {
        const res = await request(app).post(`${base}/3/review`).send({ decision: 'accept', reason: '자주 난다' });
        expect(res.body.data).toEqual({ id: '3', status: 'accepted' });
        expect(rubrics.review).toHaveBeenCalledWith('3', 'accepted');
        expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'rsi.rubric_reviewed', resourceId: '3', details: { decision: 'accept', reason: '자주 난다' } }));
        await request(app).post(`${base}/3/review`).send({ decision: 'reject', reason: '근거 부족' });
        expect(rubrics.review).toHaveBeenLastCalledWith('3', 'rejected');
    });

    it('사유가 없거나, 숫자가 아닌 id, 없는 루브릭, 이미 후보가 된 루브릭은 바꾸지 않는다', async () => {
        expect((await request(app).post(`${base}/3/review`).send({ decision: 'accept' })).status).toBe(400);
        expect((await request(app).post(`${base}/abc/review`).send({ decision: 'accept', reason: '확인' })).status).toBe(404);
        expect(rubrics.review).not.toHaveBeenCalled();
        rubrics.review.mockResolvedValueOnce('not_found').mockResolvedValueOnce('conflict');
        expect((await request(app).post(`${base}/9/review`).send({ decision: 'accept', reason: '확인' })).status).toBe(404);
        expect((await request(app).post(`${base}/3/review`).send({ decision: 'accept', reason: '확인' })).status).toBe(409);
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
        for (const [why, message] of [['disabled', '꺼져 있어'], ['same_model_critic', '같은 모델']]) {
            cycleBlockedBy.mockReturnValue(why);
            const res = await run({ budget_tokens: 1000 });
            expect([res.status, res.body.error.message]).toEqual([409, expect.stringContaining(message)]);
        }
        expect(startRsiCycle).not.toHaveBeenCalled();
        cycleBlockedBy.mockReturnValue(null);
        startRsiCycle.mockResolvedValue(null);
        expect((await run({ budget_tokens: 1000 })).status).toBe(409);
        expect(logAudit).not.toHaveBeenCalled();
    });

    it('물린 후보의 이유를 준다', async () => {
        listRejections.mockResolvedValue([{ id: '1', reasons: ['overfit'] }]);
        expect((await request(app).get('/api/admin/rsi/rejections?limit=5')).body.data).toEqual({ rejections: [{ id: '1', reasons: ['overfit'] }] });
        expect(listRejections).toHaveBeenCalledWith(5);
        role = 'user';
        expect((await request(app).get('/api/admin/rsi/rejections')).status).toBe(403);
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
