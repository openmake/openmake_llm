/**
 * GET /api/viewer-authz — 뷰어(nginx auth_request)가 문서를 내기 전에 묻는 자리.
 * 인가한 게시물과 실제로 나가는 게시물이 같아야 하므로, 뷰어가 다른 파일로 풀 수 있는 주소는 모두 거절한다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';

jest.mock('../../auth', () => {
    const pass = (_req: Request, _res: Response, next: NextFunction): void => next();
    return { requireAuth: pass, optionalAuth: pass };
});
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: async () => undefined }) }));

const MINE = '11111111-1111-4111-8111-111111111111';
const VICTIM = '22222222-2222-4222-8222-222222222222';
const MY_TOKEN = 'my-share-token';
const publications: Record<string, unknown> = {
    [MINE]: { publication_id: MINE, visibility: 'link', share_token: MY_TOKEN },
    [VICTIM]: { publication_id: VICTIM, visibility: 'link', share_token: 'victim-share-token' },
};
const getByPublicationId = jest.fn(async (id: string) => publications[id] ?? null);
jest.mock('../../data/repositories/artifact-publication-repository', () => ({
    ArtifactPublicationRepository: jest.fn().mockImplementation(() => ({ getByPublicationId })),
}));

process.env.ARTIFACT_VIEWER_SIGNING_KEY = 'test-viewer-signing-key';
import router from '../artifact-publication.routes';
import { mintAccessToken } from '../../services/artifact-viewer-service';

const app = express().use('/api', router);
const ask = async (originalUri: string | null, query = ''): Promise<number> => {
    const req = request(app).get(`/api/viewer-authz${query}`);
    return (await (originalUri === null ? req : req.set('X-Original-URI', originalUri))).status;
};

it('내 게시물 주소와 토큰이면 200, index.html 을 직접 불러도 200', async () => {
    expect(await ask(`/a/${MINE}/?k=${MY_TOKEN}`)).toBe(200);
    expect(await ask(`/a/${MINE}/index.html?k=${MY_TOKEN}`)).toBe(200);
    expect(await ask(`/a/${MINE}/?utm=1&k=${encodeURIComponent(MY_TOKEN)}`)).toBe(200);
});

it('토큰이 없거나 다르면 403', async () => {
    expect(await ask(`/a/${MINE}/`)).toBe(403);
    expect(await ask(`/a/${VICTIM}/?k=${MY_TOKEN}`)).toBe(403);
    expect(await ask(`/a/${MINE}/?k=%E0%A4%A`)).toBe(403); // 풀 수 없는 퍼센트 인코딩
});

it.each([
    ['상위 경로', `/a/${MINE}/../${VICTIM}/`],
    ['인코딩한 점', `/a/${MINE}/%2e%2e/${VICTIM}/`],
    ['대문자 인코딩', `/a/${MINE}/%2E%2E/${VICTIM}/`],
    ['점 하나만 인코딩', `/a/${MINE}/.%2e/${VICTIM}/`],
    ['인코딩한 슬래시', `/a/${MINE}%2f..%2f${VICTIM}/`],
    ['인코딩한 역슬래시', `/a/${MINE}/..%5c${VICTIM}/`],
    ['역슬래시', `/a/${MINE}/..\\${VICTIM}/`],
    ['이중 슬래시', `/a/${MINE}//../../${VICTIM}/`],
    ['현재 경로', `/a/${MINE}/./`],
    ['맨 앞이 아닌 /a/', `/x/a/${MINE}/`],
    ['맨 앞이 아닌 /a/ + 상위 경로', `/a/${VICTIM}/../a/${MINE}/`],
    ['앞의 이중 슬래시', `//a/${MINE}/`],
    ['절대 주소', `http://viewer.example.com/a/${MINE}/`],
    ['다른 파일', `/a/${MINE}/other.html`],
    ['끝 슬래시 없음', `/a/${MINE}`],
])('뷰어가 다른 파일로 풀 수 있는 주소는 내 토큰이 맞아도 403 — %s', async (_label, path) => {
    expect(await ask(`${path}?k=${MY_TOKEN}`)).toBe(403);
    expect(getByPublicationId).not.toHaveBeenCalledWith(VICTIM);
});

it('주소 헤더 없이 쿼리로만 준 게시 id 와 토큰은 받지 않는다', async () => {
    expect(await ask(null, `?pub=${MINE}&k=${MY_TOKEN}`)).toBe(403);
    expect(await ask(`/a/${VICTIM}/`, `?pub=${MINE}&k=${MY_TOKEN}`)).toBe(403);
});

it('작업 공유 산출물은 그 주소에 발급한 서명 토큰으로만 열린다', async () => {
    const shareId = `share-${MINE}-0`;
    const token = mintAccessToken(shareId);
    expect(token).not.toBe('');
    expect(await ask(`/a/${shareId}/?k=${token}`)).toBe(200);
    expect(await ask(`/a/share-${VICTIM}-0/?k=${token}`)).toBe(403);
    expect(await ask(`/a/${shareId}/../share-${VICTIM}-0/?k=${token}`)).toBe(403);
});

beforeEach(() => getByPublicationId.mockClear());
