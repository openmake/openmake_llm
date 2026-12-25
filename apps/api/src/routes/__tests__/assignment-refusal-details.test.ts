/**
 * 옛 배정 API 넷(내 기능·내 역할·전역 기능·전역 역할)도 거절의 까닭을 자리 배정 API 와 같은 코드와 값으로 준다.
 * 글과 상태, error.code(BAD_REQUEST)는 전과 같고 error.details 만 더했다.
 */
const pass = (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { id: 'u1', role: 'admin' }; next(); };
jest.mock('../../auth', () => ({ requireAuth: pass, requireAdmin: (_q: unknown, _s: unknown, n: () => void) => n() }));
jest.mock('../../auth/middleware', () => ({ requireAuth: pass }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: async () => undefined }) }));
jest.mock('../../config/local-models', () => ({
    ...jest.requireActual('../../config/local-models'),
    findLocalModel: (id: string) => (id === 'bge-m3' ? { id, role: 'embedding' } : undefined),
}));
// 외부로 보는 제공자의 목록과 카탈로그가 어긋난 경우(gone) — 지금은 같은 목록이라 생기지 않는다
jest.mock('../../config/model-roles', () => {
    const actual = jest.requireActual('../../config/model-roles');
    return { ...actual, isExternalFullId: (v: string) => v.startsWith('gone:') || actual.isExternalFullId(v) };
});
// 등록된 키가 하나도 없다
jest.mock('../../data/repositories/external-keys-repo', () => ({ ExternalKeysRepository: class { getByUserAndProvider = async () => null; } }));
jest.mock('../../data/repositories/server-external-keys-repo', () => ({ ServerExternalKeysRepository: class { get = async () => null; } }));
const upsert = jest.fn();
jest.mock('../../data/repositories/capability-models-repo', () => ({ CapabilityModelsRepository: class { upsert = upsert; } }));
jest.mock('../../data/repositories/user-model-roles-repo', () => ({ UserModelRolesRepository: class { upsert = upsert; getRoleModel = async () => null; } }));
jest.mock('../../data/repositories/global-model-roles-repo', () => ({ GlobalModelRolesRepository: class { upsert = upsert; list = async () => []; } }));
jest.mock('../../config', () => ({ getConfig: () => ({ llmGatewayProviders: ['openrouter'], llmBaseUrl: 'http://127.0.0.1:13401', llmApiKey: 'k' }) }));
const toolContractReason = jest.fn(async (): Promise<unknown> => null);
jest.mock('../../services/model-assignment-validation', () => ({ ...jest.requireActual('../../services/model-assignment-validation'), toolContractReason: () => toolContractReason() }));

import express from 'express';
import request from 'supertest';
import { createCapabilityModelsController } from '../../controllers/capability-models.controller';
import { createUserModelRolesController } from '../../controllers/user-model-roles.controller';
import { adminCapabilityModelsRouter } from '../admin-capability-models.routes';
import { adminModelRolesRouter } from '../admin-model-roles.routes';

const app = express();
app.use(express.json());
app.use('/me/capability-models', createCapabilityModelsController());
app.use('/me/model-roles', createUserModelRolesController());
app.use('/admin', adminCapabilityModelsRouter, adminModelRolesRouter);

const put = async (path: string, model: string) => {
    const r = await request(app).put(path).send({ model });
    expect(upsert).not.toHaveBeenCalled();
    return { status: r.status, error: r.body.error };
};
beforeEach(() => { upsert.mockClear(); toolContractReason.mockReset().mockResolvedValue(null); });

const CAPABILITY = ['/me/capability-models/image.generate', '/admin/capability-models/image.generate'];
const ROLE = ['/me/model-roles/planner', '/admin/model-roles/planner'];

test.each([...CAPABILITY.map((p) => [p, 'capability']), ...ROLE.map((p) => [p, 'chat'])])('갈래가 다른 서버 모델 — %s', async (path, accepted) => {
    expect(await put(path, 'local-llm:bge-m3')).toEqual({ status: 400, error: expect.objectContaining({
        code: 'BAD_REQUEST', message: expect.stringContaining('임베딩 전용'), details: { reason: 'MODEL_KIND_MISMATCH', acceptedKinds: [accepted], modelKind: 'embedding' },
    }) });
});

test.each([...CAPABILITY, ...ROLE])('키가 없는 외부 모델 — %s', async (path) => {
    expect(await put(path, 'openrouter:m')).toEqual({ status: 400, error: expect.objectContaining({
        code: 'BAD_REQUEST', message: expect.stringContaining('openrouter'),
        details: { reason: 'CAPABILITY_KEY_MISSING', provider: 'openrouter', keyOwner: path.startsWith('/me') ? 'user' : 'server' },
    }) });
});

test.each(ROLE)('이름을 읽을 수 없는 모델 — %s', async (path) => {
    expect((await put(path, 'local-llm:')).error.details).toEqual({ reason: 'MODEL_ID_INVALID' });
});

test('전역 역할 — 카탈로그에 없는 제공자', async () => {
    expect((await put(ROLE[1], 'gone:m')).error.details).toEqual({ reason: 'CAPABILITY_PROVIDER_UNKNOWN', provider: 'gone' });
});

test('도구가 필요한 자리의 거절도 까닭을 싣는다 — 전역 역할', async () => {
    toolContractReason.mockResolvedValue({ message: '도구를 받지 않는다', details: { reason: 'TOOLS_UNSUPPORTED', provider: 'openrouter', keyOwner: 'server' } });
    expect(await put(ROLE[1], 'local-llm:any')).toEqual({ status: 400, error: expect.objectContaining({
        message: '도구를 받지 않는다', details: { reason: 'TOOLS_UNSUPPORTED', provider: 'openrouter', keyOwner: 'server' },
    }) });
});
