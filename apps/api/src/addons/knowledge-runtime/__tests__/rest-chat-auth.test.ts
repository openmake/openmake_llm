/**
 * REST 채팅의 인증 미들웨어부터 이 add-on 의 채팅 통합까지 — 누구의 이름으로 문서를 찾는지는 미들웨어가 정한다.
 * rest-chat.test.ts 는 라우트의 처리기만 부르므로 API 키와 손님 길을 여기서 HTTP 로 태운다. 가짜는 DB·연결 조회·검색·모델 호출이다.
 */
const mockKeys: Record<string, { user: string; scopes: string[] }> = { mine: { user: 'u1', scopes: ['chat'] }, theirs: { user: 'u2', scopes: ['chat'] }, bridge: { user: 'u1', scopes: ['bridge'] } };
jest.mock('../../../data/models/unified-database', () => ({
    ...jest.requireActual('../../../data/models/unified-database'),
    getUnifiedDatabase: () => ({
        getApiKeyByHash: async (hash: string) => (mockKeys[hash] ? { id: `key-${hash}`, user_id: mockKeys[hash].user, is_active: true, scopes: mockKeys[hash].scopes } : undefined),
        getUserById: async (id: string) => ({ id, username: id, email: `${id}@example.com`, role: 'user', is_active: true }),
        recordApiKeyUsage: async () => undefined,
    }),
    getPool: () => ({ query: async () => ({ rows: [], rowCount: 0 }) }),
}));
jest.mock('../../../auth/api-key-utils', () => ({
    ...jest.requireActual('../../../auth/api-key-utils'),
    isValidApiKeyFormat: () => true,
    hashApiKey: (k: string) => k.replace('omk_live_', ''),
}));
jest.mock('../../../security/security-audit', () => ({ ...jest.requireActual('../../../security/security-audit'), auditHttpDenied: jest.fn() }));
jest.mock('../../../services/addon/integration-gate', () => ({ integrationGate: async () => ({ allowed: true }) }));
jest.mock('../../../data/conversation-db', () => ({
    ...jest.requireActual('../../../data/conversation-db'),
    getConversationDB: () => ({ getSession: async (id: string) => (id === 'bound-session' ? { id, userId: 'u1' } : undefined) }),
}));
jest.mock('../conversations/binding-service', () => ({
    resolveBoundSpace: jest.fn(async (userId: string, sessionId: string) => (userId === 'u1' && sessionId === 'bound-session'
        ? { spaceId: 'sA', name: 'A', icon: null, instructions: null, configProfileId: null } : null)),
    listBoundSessionIdsForUser: jest.fn(),
}));
jest.mock('../config/scope-policy', () => ({ actorFor: jest.fn(async (userId: string) => ({ userId, activeOrg: null, orgWriteRoles: [] })) }));
jest.mock('../spaces/repository', () => ({ touchSpace: jest.fn(async () => undefined) }));
jest.mock('../retrieval/service', () => ({ retrieve: jest.fn(async () => ({ contextBlock: '<근거>', sources: [], hadEvidence: true })) }));
jest.mock('../config/profiles', () => ({ resolveSpaceProfiles: jest.fn(async () => ({ limits: { maxInstructionTokens: 2000, maxMemoryTokens: 1500, maxMemoryItems: 100, maxMemoryCharsPerItem: 2000 } })) }));
jest.mock('../memories/repository', () => ({ listMemoryRows: jest.fn(async () => []) }));

import express from 'express';
import request from 'supertest';
import chatRouter from '../../../routes/chat.routes';
import { ChatRequestHandler } from '../../../chat/request-handler';
import type { ChatRequestParams } from '../../../chat/request-handler-types';
import { __setChatTurnIntegrationsForTest } from '../../../services/chat-service/turn-integrations';
import { knowledgeChatIntegration } from '../chat-integration';
import { retrieve } from '../retrieval/service';

const app = express().use(express.json()).use('/api/chat', chatRouter);
let given: ChatRequestParams | undefined;
const post = (path: string, body: Record<string, unknown>, key?: string) => {
    const r = request(app).post(path);
    if (key) r.set('X-API-Key', `omk_live_${key}`);
    return r.send({ message: '연차가 며칠이야?', sessionId: 'bound-session', ...body });
};

beforeEach(() => {
    given = undefined;
    (retrieve as jest.Mock).mockClear();
    jest.spyOn(ChatRequestHandler, 'processChat').mockImplementation(async (params) => {
        given = params;
        return { response: '답', sessionId: params.sessionId ?? 'new', model: 'm', executionPlan: {} } as never;
    });
    __setChatTurnIntegrationsForTest([knowledgeChatIntegration]);
});
afterEach(() => { __setChatTurnIntegrationsForTest(null); jest.restoreAllMocks(); });

describe.each(['/api/chat', '/api/chat/stream'])('POST %s', (path) => {
    it('chat 범위의 API 키는 키 주인의 이름으로 연결된 문서를 찾는다', async () => {
        expect((await post(path, {}, 'mine')).status).toBe(200);
        expect(retrieve).toHaveBeenCalledWith(expect.objectContaining({ actor: expect.objectContaining({ userId: 'u1' }), spaceIds: ['sA'] }));
        expect(given!.fileContext).toBe('<근거>');
    });

    it.each([['다른 사용자의 키', 'theirs'], ['chat 범위가 없는 키', 'bridge']])('%s는 403 이고 찾지 않는다', async (_name, key) => {
        expect((await post(path, {}, key)).status).toBe(403);
        expect(retrieve).not.toHaveBeenCalled();
        expect(given).toBeUndefined();
    });

    it('손님은 연결된 대화의 id 를 보내도 문서를 받지 못한다', async () => {
        expect((await post(path, { anonSessionId: 'anon-1' })).status).toBe(200);
        expect(retrieve).not.toHaveBeenCalled();
        expect(given).toMatchObject({ message: '연차가 며칠이야?' });
        expect(given!.fileContext).toBeUndefined();
    });
});
