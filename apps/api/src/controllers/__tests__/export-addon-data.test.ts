/**
 * GDPR export 의 add-on 소유 데이터 — 각 add-on 의 데이터 모듈(꺼진 add-on 도 호스트가 불러온다)이 싣는다.
 * 모듈을 불러오지 못했거나 조회가 실패하면 `addon:<id>` 를 실패 카테고리로 드러내고 나머지는 계속한다.
 * add-on 키가 Base 키(user·conversationSessions·customAgents·_meta 등)와 겹치면 Base 가 이기고 경고 로그를 남긴다.
 */
import express from 'express';
import request from 'supertest';

jest.mock('../../auth/middleware', () => ({
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        (req as unknown as { user: unknown }).user = { userId: 'u1', role: 'user' }; next();
    },
}));
jest.mock('../../data/user-manager', () => ({ isAdminRole: () => false }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: async () => ({ rows: [] }) }) }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
const dataModules = jest.fn();
jest.mock('../../addon-host/addon-data', () => ({ getAddonDataModules: () => dataModules() }));
// 한 사용자(u1)로 요청이 시간당 한도(user 5회)를 넘는다 — 한도는 이 시험의 대상이 아니다.
jest.mock('../../config/rate-limits', () => ({
    ...jest.requireActual('../../config/rate-limits'),
    RL_GDPR_EXPORT: { windowMs: 60 * 60 * 1000, limits: { user: 1000, admin: 1000 } },
}));
// 키 충돌 경고를 보려고 로거만 바꾼다(나머지 export 는 그대로).
const mockWarn = jest.fn();
jest.mock('../../utils/logger', () => {
    const actual = jest.requireActual('../../utils/logger');
    return { ...actual, createLogger: (name: string) => ({ ...actual.createLogger(name), warn: mockWarn }) };
});

import { createExportController } from '../export.controller';

const app = express();
app.use('/api/users/me/export', createExportController());

describe('export controller — add-on 소유 데이터', () => {
    it('add-on 들이 준 키를 최상위에 싣고 개수를 counts 에 싣는다', async () => {
        dataModules.mockReturnValue([
            { addonId: 'a', data: { exportUserData: async (uid: string) => ({ alphaRows: [{ uid }], betaRows: [] }) }, error: null },
            { addonId: 'b', data: { exportUserData: async () => ({ gammaRows: [1, 2, 3] }) }, error: null },
            { addonId: 'c', data: {}, error: null }, // 내보낼 데이터가 없는 add-on
        ]);
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        expect(body.alphaRows).toEqual([{ uid: 'u1' }]);
        expect(body.gammaRows).toEqual([1, 2, 3]);
        expect(body._meta.counts).toMatchObject({ alphaRows: 1, betaRows: 0, gammaRows: 3 });
        expect(body._meta.failedCategories).toEqual([]);
    });

    it('add-on 데이터 모듈이 하나도 없어도 Base 카테고리(customAgents·userMemories 등)는 실린다', async () => {
        dataModules.mockReturnValue([]);
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        expect(body.conversationSessions).toEqual([]);
        expect(body.customAgents).toEqual([]);
        expect(body.userMemories).toEqual([]);
        expect(body._meta.counts).toEqual({ conversationSessions: 0, conversationFolders: 0, customAgents: 0, modelAssignments: 0, agentTaskTemplates: 0, userMemories: 0, agentTasks: 0, oauthIdentities: 0 });
        expect(body._meta.failedCategories).toEqual([]);
    });

    it('add-on 키와 Base 의 customAgents 는 counts 에 함께 실린다', async () => {
        dataModules.mockReturnValue([
            { addonId: 'a', data: { exportUserData: async () => ({ alphaRows: [1] }) }, error: null },
        ]);
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        expect(body._meta.counts).toEqual({ conversationSessions: 0, conversationFolders: 0, customAgents: 0, modelAssignments: 0, agentTaskTemplates: 0, userMemories: 0, agentTasks: 0, oauthIdentities: 0, alphaRows: 1 });
    });

    it('add-on 키가 Base 키와 겹치면 Base 가 이기고 경고한다 — 응답의 Base 키 전부', async () => {
        // Base 키 목록은 add-on 이 없을 때의 응답에서 얻는다 — Base 에 새 키가 생겨도 이 시험이 그 키까지 지킨다.
        dataModules.mockReturnValue([]);
        const plain = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        const baseKeys = Object.keys(plain);
        expect(baseKeys).toEqual(expect.arrayContaining([
            'timestamp', 'version', 'user', 'conversationSessions', 'conversationFolders', 'customAgents',
            'modelAssignments', 'agentTaskTemplates', 'userMemories', '_meta',
        ]));

        mockWarn.mockClear();
        dataModules.mockReturnValue([
            {
                addonId: 'greedy',
                data: { exportUserData: async () => ({ ...Object.fromEntries(baseKeys.map((k) => [k, ['FROM-ADDON']])), greedyRows: [1, 2] }) },
                error: null,
            },
        ]);
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        for (const key of baseKeys) expect(body[key]).not.toEqual(['FROM-ADDON']);
        expect(body.user).toBeNull();
        expect(body.conversationSessions).toEqual([]);
        expect(body.version).toBe(plain.version);
        // 겹치지 않는 add-on 키는 그대로 싣는다
        expect(body.greedyRows).toEqual([1, 2]);
        expect(body._meta.counts).toEqual({ ...plain._meta.counts, greedyRows: 2 });
        expect(body._meta.failedCategories).toEqual([]);
        expect(body._meta.partial).toBe(false);
        // 겹친 키마다 add-on id 와 키를 담아 경고한다
        const warned = mockWarn.mock.calls.map(([msg]) => String(msg));
        for (const key of baseKeys) expect(warned.some((m) => m.includes("'greedy'") && m.includes(`'${key}'`))).toBe(true);
        expect(warned.some((m) => m.includes("'greedyRows'"))).toBe(false);
    });

    it('모듈을 불러오지 못했거나 조회가 실패한 add-on 은 addon:<id> 로 드러내고 나머지는 계속한다', async () => {
        dataModules.mockReturnValue([
            { addonId: 'broken', data: null, error: 'Cannot find module' },
            { addonId: 'flaky', data: { exportUserData: async () => { throw new Error('db down'); } }, error: null },
            { addonId: 'fine', data: { exportUserData: async () => ({ fineRows: ['x'] }) }, error: null },
        ]);
        const body = JSON.parse((await request(app).get('/api/users/me/export').expect(200)).text);
        expect(body._meta.failedCategories).toEqual(['addon:broken', 'addon:flaky']);
        expect(body._meta.partial).toBe(true);
        expect(body.fineRows).toEqual(['x']);
    });
});
