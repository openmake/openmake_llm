/**
 * 임베딩 상태가 누구의 응답에 실리는지 — 개인 응답에는 요청한 사용자의 것만, 관리자 응답에는 아무의 것도 없다.
 * 라우터부터 실제 서비스·해석기까지 태우고 저장소와 로그인만 바꾼다(라우트 계약 시험은 서비스를 mock 해 이 경계를 보지 못한다).
 */
import type { Request, Response, NextFunction } from 'express';

let mockUserId = '';
const mockLogin = (req: Request, _res: Response, next: NextFunction): void => {
    (req as unknown as { user: object }).user = { id: mockUserId, userId: mockUserId, role: 'admin' };
    next();
};
jest.mock('../../auth/middleware', () => ({ requireAuth: mockLogin }));
jest.mock('../../auth', () => ({ requireAuth: mockLogin, requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next() }));
jest.mock('../../config', () => ({
    ...jest.requireActual('../../config'),
    getConfig: () => ({ llmBaseUrl: 'http://127.0.0.1:13401/', llmApiKey: 'master', llmGatewayProviders: [] }),
}));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../services/capability-catalog', () => ({ buildCapabilityCatalog: async () => ({ entries: [] }) }));
jest.mock('../../services/model-role-resolver', () => ({
    resolveRoleClientForUser: async () => ({ fullId: 'local-llm:fixture-chat', source: 'default' }),
    clearGlobalRolesCache: () => undefined,
}));
/** 모두가 함께 쓰는 전역 배정 하나 */
const mockRow = { scope: '__global__', slot: 'text.embed', fullId: 'local-llm:shared-embed', params: {}, updatedAt: new Date('2026-12-25T00:00:00.000Z') };
jest.mock('../../data/repositories/model-assignments-repo', () => ({
    ModelAssignmentsRepository: class {
        async listByScope(scope: string) { return scope === mockRow.scope ? [mockRow] : []; }
        async get(scope: string, slot: string) { return scope === mockRow.scope && slot === mockRow.slot ? mockRow : null; }
    },
}));

import express from 'express';
import request from 'supertest';
import type { ModelSlotEffective } from '@openmake/shared-types';
import { createModelAssignmentsController } from '../../controllers/model-assignments.controller';
import { clearGlobalCapabilityCache } from '../../services/orchestrator/capability-resolver';
import { clearEmbedHealth, noteEmbedOk, noteEmbedProblem } from '../../services/orchestrator/embed-health';
import { resolveTextEmbed } from '../../services/orchestrator/text-embed';
import { adminModelAssignmentsRouter } from '../admin-model-assignments.routes';

const app = express();
app.use('/api/users/me/model-assignments', createModelAssignmentsController());
app.use('/api/admin', adminModelAssignmentsRouter);

const MINE = '/api/users/me/model-assignments';
const ADMIN = '/api/admin/model-assignments';
/** 이 사용자로 부른 응답에서 임베딩 항목과, 상태가 실린 슬롯들 */
async function get(path: string, userId: string): Promise<{ embed: ModelSlotEffective; withStatus: string[] }> {
    mockUserId = userId;
    const r = await request(app).get(path);
    expect(r.status).toBe(200);
    const effective = r.body.data.effective as ModelSlotEffective[];
    return { embed: effective.find((e) => e.slot === 'text.embed')!, withStatus: effective.filter((e) => 'status' in e).map((e) => e.slot) };
}

beforeEach(async () => {
    clearEmbedHealth();
    clearGlobalCapabilityCache();
    noteEmbedProblem(await resolveTextEmbed('blocked-user'), { reason: 'forbidden' });
    noteEmbedOk(await resolveTextEmbed('fine-user'));
});

it('같은 모델을 함께 써도 개인 응답에는 요청한 사용자의 상태만 실린다', async () => {
    const [blocked, fine, fresh] = [await get(MINE, 'blocked-user'), await get(MINE, 'fine-user'), await get(MINE, 'new-user')];
    for (const r of [blocked, fine, fresh]) {
        expect(r.withStatus).toEqual(['text.embed']);
        expect(r.embed).toMatchObject({ fullId: 'local-llm:shared-embed', source: 'global' });
    }
    expect(blocked.embed.status).toMatchObject({ state: 'blocked', reason: 'forbidden' });
    expect(fine.embed.status).toMatchObject({ state: 'ok', reason: null, since: null });
    expect(fresh.embed.status).toMatchObject({ state: 'unknown', reason: null, since: null });
});

it('관리자 응답에는 누구의 상태도 없다 — 관리자 자신이 막혀 있어도', async () => {
    const r = await get(ADMIN, 'blocked-user');
    expect(r.embed).toMatchObject({ fullId: 'local-llm:shared-embed', source: 'global' });
    expect(r.withStatus).toEqual([]);
});
