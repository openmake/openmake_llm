/**
 * 스킬 배정의 소유 검사(보안 점검 A1-3).
 *  - GET /:agentId/skills — `user:<id>` 는 본인·관리자만(남의 개인 배정과 비공개 본문이 내려가던 갭)
 *  - POST /:skillId/user-assign — 볼 수 있는 스킬만(남의 비공개 스킬을 배정해 본문을 읽던 갭)
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';

const manager = { getSkillsForAgent: jest.fn(), getSkillById: jest.fn(), assignSkillToUser: jest.fn() };
jest.mock('../skill-manager', () => ({ getSkillManager: () => manager }));
jest.mock('../../../auth', () => ({
    requireAuth: (req: Request, _res: Response, next: NextFunction) => {
        const [id, role] = String(req.headers['x-user']).split('/');
        (req as unknown as { user: unknown }).user = { id, role };
        next();
    },
    requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

import agentSkillRouter from '../routes/agent-skill-assign.routes';
import userAssignRouter from '../routes/skills-user-assign.routes';
import { errorHandler } from '../../../utils/error-handler';

const app = express();
app.use(express.json());
app.use('/api/agents/skills', userAssignRouter);
app.use('/api/agents', agentSkillRouter);
app.use(errorHandler);

beforeEach(() => {
    jest.clearAllMocks();
    manager.getSkillsForAgent.mockResolvedValue([{ id: 's1', content: 'BODY' }]);
});

describe('GET /api/agents/:agentId/skills', () => {
    const get = (agentId: string, user: string) => request(app).get(`/api/agents/${agentId}/skills`).set('x-user', user);

    test.each(['user:7', 'user%3A7'])('남의 개인 배정(%s) → 403, 조회하지 않는다', async (agentId) => {
        const r = await get(agentId, '3/user');
        expect(r.status).toBe(403);
        expect(manager.getSkillsForAgent).not.toHaveBeenCalled();
    });

    test('본인·관리자는 본다', async () => {
        expect((await get('user:3', '3/user')).status).toBe(200);
        expect((await get('user:7', '1/admin')).status).toBe(200);
    });

    test('그 밖의 에이전트는 종전대로 누구나 본다', async () => {
        const r = await get('software-engineer', '3/user');
        expect(r.status).toBe(200);
        expect(manager.getSkillsForAgent).toHaveBeenCalledWith('software-engineer');
    });
});

describe('POST /api/agents/skills/:skillId/user-assign', () => {
    const assign = (skill: Record<string, unknown> | null, user = '3/user') => {
        manager.getSkillById.mockResolvedValue(skill);
        return request(app).post('/api/agents/skills/s1/user-assign').set('x-user', user).send({});
    };
    const base = { id: 's1', name: 'n', content: 'BODY', status: 'active' };

    test('남의 비공개 스킬 → 없는 스킬과 똑같은 404, 배정하지 않는다', async () => {
        const hidden = await assign({ ...base, createdBy: '7', isPublic: false });
        const missing = await assign(null);
        expect(hidden.status).toBe(404);
        expect(hidden.body.error).toEqual(missing.body.error);
        expect(manager.assignSkillToUser).not.toHaveBeenCalled();
    });

    test('남의 비공개 초안은 상태(409)도 알려 주지 않는다', async () => {
        expect((await assign({ ...base, status: 'draft', createdBy: '7', isPublic: false })).status).toBe(404);
    });

    test('관리자도 남의 비공개 스킬은 자기에게 배정하지 않는다 — 배정해도 실리지 않는다', async () => {
        expect((await assign({ ...base, createdBy: '7', isPublic: false }, '1/admin')).status).toBe(409);
        expect(manager.assignSkillToUser).not.toHaveBeenCalled();
    });

    test.each([
        ['공개', { createdBy: '7', isPublic: true }, '3/user'],
        ['본인 소유(본인이 설치한 확장 포함)', { createdBy: '3', isPublic: false }, '3/user'],
        ['시스템(createdBy 없음)', { createdBy: null, isPublic: false }, '3/user'],
        ['공개(관리자)', { createdBy: '7', isPublic: true }, '1/admin'],
    ])('%s 스킬은 배정한다', async (_name, own, user) => {
        expect((await assign({ ...base, ...own }, user)).status).toBe(200);
        expect(manager.assignSkillToUser).toHaveBeenCalledWith(user.split('/')[0], 's1', 0);
    });
});
