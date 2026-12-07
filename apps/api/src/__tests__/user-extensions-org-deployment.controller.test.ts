/**
 * 확장 라우트 × 조직 배포 모드(§8-1) — 무DB.
 *  (갤러리 응답의 deployment_mode 는 큐레이션 add-on 테스트 addons/extension-curation/__tests__/gallery-routes.test.ts)
 *  - required 설치본 제거는 403 EXTENSION_REQUIRED(제거 미실행), default_on 은 제거로 위임,
 *    목록 행엔 org_deployment(배포 설치본이 아니면 필드 없음)
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';

jest.mock('../auth/middleware', () => ({
    requireAuth: (req: Request & { user?: object }, _res: Response, next: NextFunction) => {
        req.user = { id: 'u-1', userId: 'u-1', role: 'user' };
        next();
    },
    requireAdmin: (_req: Request, res: Response) => { res.status(403).json({}); },
}));
jest.mock('../data/models/unified-database', () => ({ getPool: () => ({}) }));

const ROW = { id: 'inst-1', user_id: 'u-1', name: 'pack', version: '1.0.0', status: 'active', visibility: 'private', org_id: null, source_hash: 'h', permissions_reviewed_by: null };
const ORG_ROW = { ...ROW, id: 'src-1', user_id: 'u-pub', visibility: 'organization', org_id: 'o1' };
const mockRemove = jest.fn();
jest.mock('../data/repositories/user-extension-repository', () => ({
    UserExtensionRepository: jest.fn().mockImplementation(() => ({
        listActiveForUser: jest.fn(async () => [ROW]),
        listShared: jest.fn(async () => [ORG_ROW]),
    })),
}));
jest.mock('../data/repositories/extension-catalog-repository', () => ({
    ExtensionCatalogRepository: jest.fn().mockImplementation(() => ({ listEnabled: async () => [] })),
    toPublicCatalogSource: (x: unknown) => x,
}));
jest.mock('../services/org/membership-cache', () => ({
    membershipsFor: jest.fn(async () => [{ orgId: 'o1', role: 'member', name: 'Org' }]),
    activeOrgFor: jest.fn(async () => ({ orgId: 'o1', orgRole: 'member' })),
}));
jest.mock('../install/remove', () => ({ removeExtension: (...a: unknown[]) => mockRemove(...a) }));

// 배포 저장소
const depRepo = {
    listMemberInputs: jest.fn(async () => [{ ...ORG_ROW, item_mode: 'required', group_modes: [] }]),
    listInstallsForUser: jest.fn(async () => [{ source_extension_id: 'src-1', user_id: 'u-1', org_id: 'o1', installed_extension_id: 'inst-1', state: 'installed' }]),
};
jest.mock('../data/repositories/extension-org-deployment-repository', () => ({
    ExtensionOrgDeploymentRepository: jest.fn().mockImplementation(() => depRepo),
}));

import { createUserExtensionsController } from '../controllers/user-extensions.controller';

function app() {
    const a = express();
    a.use(express.json());
    a.use('/api/users/me/extensions', createUserExtensionsController());
    return a;
}

/** 배포 필드가 없는 공개 모양 */
const { source_hash: _h, user_id: _u, permissions_reviewed_by: _p, ...PUBLIC_ROW } = ROW;

beforeEach(() => {
    jest.clearAllMocks();
    mockRemove.mockResolvedValue({ ...ROW, status: 'removed' });
});

describe('조직 배포 모드', () => {
    test('required 설치본 제거는 403 EXTENSION_REQUIRED — 제거를 실행하지 않는다', async () => {
        const res = await request(app()).delete('/api/users/me/extensions/inst-1');
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('EXTENSION_REQUIRED');
        expect(mockRemove).not.toHaveBeenCalled();
    });
    test('default_on 설치본 제거를 설치 서비스에 위임한다', async () => {
        depRepo.listMemberInputs.mockResolvedValueOnce([{ ...ORG_ROW, item_mode: 'default_on', group_modes: [] }]);
        const res = await request(app()).delete('/api/users/me/extensions/inst-1');
        expect(res.status).toBe(200);
        expect(mockRemove).toHaveBeenCalled();
    });
    test('배포 설치본이 아니면 종전대로 제거(기록 없음)', async () => {
        depRepo.listInstallsForUser.mockResolvedValueOnce([]);
        const res = await request(app()).delete('/api/users/me/extensions/inst-1');
        expect(res.status).toBe(200);
        expect(mockRemove).toHaveBeenCalledWith({}, 'inst-1', 'u-1');
    });
    test('배포 설치본이 아니면 목록 행에 배포 필드가 없다', async () => {
        depRepo.listInstallsForUser.mockResolvedValueOnce([]);
        const list = await request(app()).get('/api/users/me/extensions');
        expect(list.body.data).toEqual({ extensions: [PUBLIC_ROW] });
    });
    test('목록 행에 org_deployment', async () => {
        const list = await request(app()).get('/api/users/me/extensions');
        expect(list.body.data.extensions[0].org_deployment).toEqual({ mode: 'required', removable: false, organizations: [{ id: 'o1', name: 'Org', mode: 'required' }] });
    });
});
