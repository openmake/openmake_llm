/**
 * 조직 확장 배포 모드(§8-1)는 늘 켜져 있다 — 응답 모양을 지키려고 `extensionDeploymentsEnabled: true` 를 그대로 싣는다(무DB).
 *  - GET /api/admin/organizations · GET /api/users/me/organizations · PUT /api/users/me/active-organization
 *  - 활성 조직을 바꾸면 그 멤버의 조정을 바로 건다(fire-and-forget)
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';

jest.mock('../auth/middleware', () => ({
    requireAuth: (req: Request & { user?: object }, _res: Response, next: NextFunction) => {
        req.user = { id: 'u-1', userId: 'u-1', role: 'admin' };
        next();
    },
    requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
    optionalAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../data/repositories/organization-repository', () => ({
    OrganizationRepository: jest.fn().mockImplementation(() => ({ list: async () => [{ id: 'o1', name: 'Org' }] })),
}));
jest.mock('../data/repositories/user-repository', () => ({
    UserRepository: jest.fn().mockImplementation(() => ({ updatePreferences: async () => undefined })),
}));
jest.mock('../services/org/membership-cache', () => ({
    membershipsFor: async () => [{ orgId: 'o1', role: 'member', name: 'Org' }],
    activeOrgFor: async () => ({ orgId: 'o1', orgRole: 'member' }),
    clearOrgMembershipCache: () => undefined,
}));
const mockTrigger = jest.fn();
jest.mock('../services/extensions/org-deployment', () => ({ triggerMemberReconcile: (...a: unknown[]) => mockTrigger(...a) }));

import { adminOrganizationsRouter } from '../routes/admin-organizations.routes';
import { createUserPreferencesController } from '../controllers/user-preferences.controller';

function app(): express.Express {
    const a = express();
    a.use(express.json());
    a.use('/api/admin', adminOrganizationsRouter);
    a.use('/api/users/me', createUserPreferencesController());
    return a;
}

beforeEach(() => jest.clearAllMocks());

describe('extensionDeploymentsEnabled — 늘 true', () => {
    it('관리자 조직 목록', async () => {
        const res = await request(app()).get('/api/admin/organizations');
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ organizations: [{ id: 'o1', name: 'Org' }], extensionDeploymentsEnabled: true });
    });

    it('내 조직 목록', async () => {
        const res = await request(app()).get('/api/users/me/organizations');
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ activeOrgId: 'o1', activeOrgRole: 'member', extensionDeploymentsEnabled: true });
    });

    it('활성 조직 전환 — 응답에 싣고, 그 멤버의 조정을 건다', async () => {
        const res = await request(app()).put('/api/users/me/active-organization').send({ orgId: 'o1' });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ activeOrgId: 'o1', activeOrgRole: 'member', extensionDeploymentsEnabled: true });
        expect(mockTrigger).toHaveBeenCalledWith('u-1');
    });
});
