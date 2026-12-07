/**
 * DELETE /api/users/me/extensions/:id — 소유자의 확장을 제거하고 공개 모양만 돌려준다(무DB).
 * 구성요소 보관·연결 종료는 install/remove 가 하고 install-apply.db.test 가 고정한다.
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
const mockRemove = jest.fn();
jest.mock('../install/remove', () => ({ removeExtension: (...a: unknown[]) => mockRemove(...a) }));
// 조직 배포 모드 — 배포로 설치된 행이 아니다(제거 판정은 허용, required 거절은 user-extensions-org-deployment.controller.test)
jest.mock('../data/repositories/extension-org-deployment-repository', () => ({
    ExtensionOrgDeploymentRepository: jest.fn().mockImplementation(() => ({ listInstallsForUser: async () => [], listMemberInputs: async () => [] })),
}));

import { createUserExtensionsController } from '../controllers/user-extensions.controller';

function app(): express.Express {
    const a = express();
    a.use(express.json());
    a.use('/api/users/me/extensions', createUserExtensionsController());
    return a;
}

beforeEach(() => {
    jest.clearAllMocks();
    mockRemove.mockResolvedValue({ id: 'ext-1', user_id: 'u-1', name: 'pack', status: 'removed', source_hash: 'h' });
});

describe('DELETE /api/users/me/extensions/:id', () => {
    it('본인 확장을 제거한다 — 소유자 id 는 응답에 싣지 않는다', async () => {
        const res = await request(app()).delete('/api/users/me/extensions/ext-1');
        expect(res.status).toBe(200);
        expect(mockRemove).toHaveBeenCalledWith({}, 'ext-1', 'u-1');
        expect(res.body.data.extension).toMatchObject({ id: 'ext-1', name: 'pack' });
        expect(res.body.data.extension.user_id).toBeUndefined();
    });

    it('없거나 남의 것이거나 이미 제거된 확장은 404', async () => {
        mockRemove.mockResolvedValueOnce(null);
        expect((await request(app()).delete('/api/users/me/extensions/ext-x')).status).toBe(404);
    });
});
