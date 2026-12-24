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
