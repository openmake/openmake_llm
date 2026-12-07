/**
 * 조직 소유 확장 라우트(P8, 212) — 활성 조직 관리자 설치 201 · 멤버 403 · 다른 조직 행 404.
 * 응답에 설치자 id·내부 해시가 없다.
 * 사람 소유 행의 응답 모양은 212 열(owner_org_id·installed_by_user_id)이 붙어도 종전과 같다(toPublic).
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';

jest.mock('../auth/middleware', () => ({
    requireAuth: (req: Request & { user?: object }, _res: Response, next: NextFunction) => {
        req.user = { id: 'u-1', userId: 'u-1', role: 'user' };
        next();
    },
    requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
const mockQuery = jest.fn();
const mockPool = { query: mockQuery, connect: async () => ({ query: mockQuery, release: () => undefined }) };
jest.mock('../data/models/unified-database', () => ({ getPool: () => mockPool, getUnifiedDatabase: () => ({ getPool: () => mockPool }) }));
const mockActiveOrg = jest.fn();
jest.mock('../services/org/membership-cache', () => ({
    activeOrgFor: (...a: unknown[]) => mockActiveOrg(...a),
    membershipsFor: async () => [],
}));
const mockLogAudit = jest.fn(async () => undefined);
jest.mock('../services/AuditService', () => ({ getAuditService: () => ({ logAudit: mockLogAudit }) }));
const mockResolve = jest.fn();
jest.mock('../install/service', () => ({ InstallService: jest.fn().mockImplementation(() => ({ resolve: mockResolve })) }));

import { createUserExtensionsController } from '../controllers/user-extensions.controller';
import { errorHandler } from '../utils/error-handler';

function app(): express.Express {
    const a = express();
    a.use(express.json());
    a.use('/api/users/me/extensions', createUserExtensionsController());
    a.use(errorHandler);
    return a;
}

const ORG_ROW = {
    id: 'ext-org-1', user_id: null, owner_org_id: 'org-a', installed_by_user_id: 'u-9', visibility: 'organization', org_id: 'org-a',
    name: 'acme-pack', version: '1.0.0', description: null, source_url: 'https://github.com/acme/pack', source_ref: 'a'.repeat(40),
    source_path: '.claude-plugin/plugin.json', source_hash: 'sha256:x', tracking_ref: 'main', manifest: {}, status: 'active',
    permissions_reviewed_by: null,
};

beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('개인 행', () => {
    it('개인 행 응답에 212 열이 붙어도 모양이 같다(owner_org_id·installed_by_user_id·orgOwned 없음)', async () => {
        const personal = { ...ORG_ROW, id: 'ext-p', user_id: 'u-1', owner_org_id: null, installed_by_user_id: null, visibility: 'private', org_id: null };
        mockQuery.mockImplementation(async (sql: string) => (/FROM user_extensions/.test(sql) && /WHERE id/.test(sql) ? { rows: [personal] } : { rows: [] }));
        const res = await request(app()).get('/api/users/me/extensions/ext-p');
        expect(res.status).toBe(200);
        const ext = res.body.data.extension;
        expect(ext).not.toHaveProperty('owner_org_id');
        expect(ext).not.toHaveProperty('installed_by_user_id');
        expect(ext).not.toHaveProperty('orgOwned');
        expect(ext).not.toHaveProperty('user_id');
        expect(ext).not.toHaveProperty('source_hash');
    });
});

describe('조직 소유 라우트', () => {

    it('조직 admin 설치 → 201, 행은 조직 소유·설치자 id 비노출, 감사 1건', async () => {
        mockActiveOrg.mockResolvedValue({ orgId: 'org-a', orgRole: 'admin' });
        mockResolve.mockResolvedValue({
            kind: 'git', address: 'https://github.com/acme/pack', url: 'https://github.com/acme/pack', commit: 'a'.repeat(40), trackingRef: 'main',
            path: '.claude-plugin/plugin.json', manifest: { name: 'acme-pack', version: '1.0.0', raw: {} }, warnings: [],
            request: { url: 'https://github.com/acme/pack', ref: 'main', path: null, choice: null, catalogSubpath: null, pinEntrySha: false },
        });
        mockQuery.mockImplementation(async (sql: string) => (/INSERT INTO user_extensions/.test(sql) ? { rows: [ORG_ROW] } : { rows: [] }));
        const res = await request(app()).post('/api/users/me/extensions/org-owned').send({ address: 'https://github.com/acme/pack' });
        expect(res.status).toBe(201);
        expect(res.body.data.extension).toMatchObject({ id: 'ext-org-1', orgOwned: true, owner_org_id: 'org-a' });
        expect(res.body.data.extension).not.toHaveProperty('installed_by_user_id');
        expect(res.body.data.extension).not.toHaveProperty('source_hash');
        const insert = mockQuery.mock.calls.find((c) => /INSERT INTO user_extensions/.test(String(c[0])));
        expect((insert?.[1] as unknown[]).slice(1, 3)).toEqual(['org-a', 'u-1']);
        expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'extension.org_owned_installed', userId: 'u-1', resourceId: 'ext-org-1' }));
        // 관리자 전용 원본(local://)은 조직 공개에서 열지 않는다
        expect(mockResolve).toHaveBeenCalledWith({ address: 'https://github.com/acme/pack' }, { userId: 'u-1', isAdmin: false });
    });

    it('후보가 여럿이면 저장하지 않고 후보를 돌려준다', async () => {
        mockActiveOrg.mockResolvedValue({ orgId: 'org-a', orgRole: 'admin' });
        mockResolve.mockResolvedValue({ name: 'market', choices: [{ name: 'a' }, { name: 'b' }] });
        const res = await request(app()).post('/api/users/me/extensions/org-owned').send({ address: 'https://github.com/acme/pack' });
        expect(res.status).toBe(200);
        expect(res.body.data.choices).toMatchObject({ name: 'market', choices: [{ name: 'a' }, { name: 'b' }] });
        expect(mockQuery.mock.calls.some((c) => /INSERT INTO user_extensions/.test(String(c[0])))).toBe(false);
        expect(mockLogAudit).not.toHaveBeenCalled();
    });

    it('조직 member 설치 → 403, 원본 해석 없음', async () => {
        mockActiveOrg.mockResolvedValue({ orgId: 'org-a', orgRole: 'member' });
        const res = await request(app()).post('/api/users/me/extensions/org-owned').send({ address: 'https://github.com/acme/pack' });
        expect(res.status).toBe(403);
        expect(mockResolve).not.toHaveBeenCalled();
    });

    it('다른 조직의 행 제거 → 404(존재 숨김), 쓰기 SQL 없음', async () => {
        mockActiveOrg.mockResolvedValue({ orgId: 'org-b', orgRole: 'owner' });
        mockQuery.mockImplementation(async (sql: string) => (/SELECT \* FROM user_extensions WHERE id/.test(sql) ? { rows: [ORG_ROW] } : { rows: [] }));
        const res = await request(app()).delete('/api/users/me/extensions/org-owned/ext-org-1');
        expect(res.status).toBe(404);
        expect(mockQuery.mock.calls.some((c) => /^\s*UPDATE/i.test(String(c[0])))).toBe(false);
    });

    it('알 수 없는 본문 필드 → 400', async () => {
        mockActiveOrg.mockResolvedValue({ orgId: 'org-a', orgRole: 'admin' });
        const res = await request(app()).post('/api/users/me/extensions/org-owned').send({ address: 'https://github.com/acme/pack', orgId: 'org-z' });
        expect(res.status).toBe(400);
    });
});
