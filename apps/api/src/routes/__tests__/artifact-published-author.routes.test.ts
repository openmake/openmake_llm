/**
 * 게시한 사람의 표시(보안 점검 후속) — username 은 로그인 이름이고 가입 때 이메일로 채워진다. 링크로 여는 비로그인 열람자에게는
 * 게시 페이지와 조회 API 어느 쪽으로도 나가지 않고, 로그인한 사람에게도 이메일 주소는 보이지 않는다.
 */
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';

let viewer: string | null = null;
jest.mock('../../auth', () => {
    const attach = (req: Request, _res: Response, next: NextFunction): void => {
        if (viewer) Object.assign(req, { user: { id: viewer, role: 'user' } });
        next();
    };
    return { requireAuth: attach, optionalAuth: attach };
});
const OWNER_EMAIL = 'publisher@example.com';
const query = jest.fn(async () => ({ rows: [{ username: OWNER_EMAIL, email: OWNER_EMAIL }] }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query }) }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: async () => undefined }) }));
const PUB = { publication_id: 'pub-1', session_id: 's1', artifact_id: 'a1', owner_user_id: 'owner', visibility: 'link', share_token: 'tok', shared_version: null, title: '제목', icon: null };
jest.mock('../../data/repositories/artifact-publication-repository', () => ({
    ArtifactPublicationRepository: jest.fn().mockImplementation(() => ({ getByPublicationId: async () => PUB })),
}));
const VERSIONS = [{ version: 1, kind: 'html', language: null, content: '<p>본문</p>', title: '제목', user_id: 'owner' }];
jest.mock('../../data/repositories/artifact-repository', () => ({
    ArtifactRepository: jest.fn().mockImplementation(() => ({ listVersionsByArtifactId: async () => VERSIONS })),
}));

const dataDir = mkdtempSync(join(tmpdir(), 'published-author-'));
process.env.ARTIFACT_VIEWER_ENABLED = 'true';
process.env.ARTIFACT_VIEWER_DATA_DIR = dataDir;
import router from '../artifact-publication.routes';
import { exportPublicationViewer } from '../../services/artifact-viewer-service';

afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

const app = express().use('/api', router);
const author = async (as: string | null): Promise<unknown> => {
    viewer = as;
    const res = await request(app).get('/api/published/pub-1?token=tok');
    expect(res.status).toBe(200);
    return res.body.data.author;
};

it('조회 API 는 비로그인 열람자에게 게시한 사람을 알리지 않고, 로그인한 사람에게는 주소의 앞부분만 준다', async () => {
    expect(await author(null)).toBeNull();
    expect(await author('someone')).toBe('publisher');
});

it('게시 페이지에는 게시한 사람이 없다', async () => {
    await exportPublicationViewer(PUB as never, VERSIONS as never);
    const html = readFileSync(join(dataDir, 'a', 'pub-1', 'index.html'), 'utf8');
    expect(html).toContain('· html · v1</span>');
    expect(html).not.toContain('publisher');
});
