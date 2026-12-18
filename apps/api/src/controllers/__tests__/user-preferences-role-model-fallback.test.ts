/**
 * 앱 설정의 역할 모델 전환 방식(role-model-switch 2단계) — 저장은 정해진 값만, 조회는 고르지 않았을 때 쓰일 방식을 함께 준다.
 */
jest.mock('../../auth/middleware', () => ({ requireAuth: (_req: unknown, _res: unknown, next: () => void) => next() }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
const mockGetPreferences = jest.fn();
const mockUpdatePreferences = jest.fn();
jest.mock('../../data/repositories/user-repository', () => ({
    UserRepository: jest.fn().mockImplementation(() => ({ getPreferences: mockGetPreferences, updatePreferences: mockUpdatePreferences })),
}));
const mockDescribe = jest.fn();
jest.mock('../../services/agent-task/model-switch', () => ({ describeRoleModelFallback: (id: string) => mockDescribe(id) }));
jest.mock('../../utils/logger', () => ({ createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }) }));

import { createUserPreferencesController } from '../user-preferences.controller';

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: unknown, res: unknown, next: unknown) => unknown }> } };
function handler(method: 'get' | 'put', path: string) {
    const router = createUserPreferencesController() as unknown as { stack: Layer[] };
    const layer = router.stack.find((l) => l.route?.path === path && l.route.methods[method]);
    const stack = layer!.route!.stack;
    return stack[stack.length - 1].handle;
}
function mockRes() {
    const res: { statusCode: number; body?: unknown; status: (c: number) => typeof res; json: (b: unknown) => typeof res } = {
        statusCode: 200,
        status: (c) => { res.statusCode = c; return res; },
        json: (b) => { res.body = b; return res; },
    };
    return res;
}
const user = { id: 'u1' };

beforeEach(() => jest.clearAllMocks());

describe('PUT /preferences — roleModelFallback', () => {
    it('ask·auto·never 는 저장한다', async () => {
        mockUpdatePreferences.mockResolvedValueOnce({ roleModelFallback: 'never' });
        const res = mockRes();
        await handler('put', '/preferences')({ user, body: { roleModelFallback: 'never' } }, res, jest.fn());
        expect(mockUpdatePreferences).toHaveBeenCalledWith('u1', { roleModelFallback: 'never' });
        expect(res.statusCode).toBe(200);
    });

    it('모르는 값은 무시하지 않고 400 — 아무것도 저장하지 않는다', async () => {
        const res = mockRes();
        await handler('put', '/preferences')({ user, body: { roleModelFallback: 'sometimes', theme: 'dark' } }, res, jest.fn());
        expect(res.statusCode).toBe(400);
        expect(mockUpdatePreferences).not.toHaveBeenCalled();
    });
});

describe('GET /preferences — roleModelFallback', () => {
    it('설정값과 함께 고르지 않았을 때 쓰일 방식·조직 하한을 준다', async () => {
        mockGetPreferences.mockResolvedValueOnce({ theme: 'dark' });
        mockDescribe.mockResolvedValueOnce({ default: 'ask', orgMin: null });
        const res = mockRes();
        await handler('get', '/preferences')({ user }, res, jest.fn());
        expect(res.body).toMatchObject({ data: { preferences: { theme: 'dark' }, roleModelFallback: { default: 'ask', orgMin: null } } });
        expect(mockDescribe).toHaveBeenCalledWith('u1');
    });
});
