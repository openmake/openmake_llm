/**
 * skills.routes — 재작성 제안. 응답에 원문이 실리고 운영자 모델을 부르므로, 결과를 적용할 수 있는 사람(소유자·관리자,
 * 시스템 스킬은 관리자)만 부를 수 있다. 막힌 요청은 본문도 모델 호출도 없다.
 */
import express from 'express';
import request from 'supertest';

type TestReq = { headers: Record<string, string | undefined>; user?: unknown };
type TestRes = { status: (n: number) => { json: (b: unknown) => void } };

jest.mock('../../../auth', () => ({
    optionalAuth: (_req: TestReq, _res: TestRes, next: () => void) => next(),
    requireAuth: (req: TestReq, _res: TestRes, next: () => void) => {
        req.user = { userId: req.headers['x-test-user'], role: req.headers['x-test-role'] ?? 'user' };
        next();
    },
    requireAdmin: (_req: TestReq, res: TestRes) => { res.status(403).json({}); },
}));
const skills: Record<string, { id: string; name: string; content: string; createdBy?: string }> = {
    mine: { id: 'mine', name: 'Mine', content: 'BODY-mine', createdBy: '42' },
    sys: { id: 'sys', name: 'Sys', content: 'BODY-sys' },
};
jest.mock('../skill-manager', () => ({ getSkillManager: () => ({ getSkillById: async (id: string) => skills[id] ?? null }) }));
const propose = jest.fn();
jest.mock('../../../agents/git-ingest/skill-rewriter', () => ({ proposeSkillRewrite: (...a: unknown[]) => propose(...a) }));
jest.mock('../data/skill-revision-repository', () => ({ SkillRevisionRepository: jest.fn() }));
jest.mock('../../../runtime-ports/db-access', () => ({ getPool: () => ({}) }));
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool: () => ({}) }) }));

import skillsRouter from '../routes/skills.routes';
import { errorHandler } from '../../../utils/error-handler';

const app = express();
app.use(express.json());
app.use('/api/agents/skills', skillsRouter);
app.use(errorHandler);

const call = (id: string, user: string, role = 'user') =>
    request(app).post(`/api/agents/skills/${id}/rewrite-proposal`).set({ 'x-test-user': user, 'x-test-role': role }).send({});

beforeEach(() => propose.mockReset().mockResolvedValue({ content: 'NEW', summary: ['s'], model: 'm', tokensUsed: 1 }));

it.each([['소유자', 'mine', '42', 'user'], ['관리자 — 남의 스킬', 'mine', '1', 'admin'], ['관리자 — 시스템 스킬', 'sys', '1', 'admin']])('%s 는 원문과 제안을 받는다', async (_n, id, user, role) => {
    const res = await call(id, user, role);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ skillId: id, original: `BODY-${id}`, proposal: { content: 'NEW' } });
});

it.each([['남의 스킬', 'mine', '7', 403], ['시스템 스킬', 'sys', '42', 403], ['없는 스킬', 'nope', '42', 404]])('일반 사용자는 %s 에 낼 수 없다', async (_n, id, user, status) => {
    const res = await call(id, user);
    expect(res.status).toBe(status);
    expect(JSON.stringify(res.body)).not.toContain('BODY-');
    expect(propose).not.toHaveBeenCalled();
});
