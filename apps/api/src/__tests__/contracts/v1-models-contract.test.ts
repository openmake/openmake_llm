/** GET /api/v1/models — 컨텍스트 크기(context_length)는 서버가 아는 것만 싣고, 모르면 칸 자체를 뺀다. */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { expectContract } from './contract-validator';

const mockContext = jest.fn<number | undefined, [string]>();
jest.mock('../../config/model-pool', () => ({ ...jest.requireActual('../../config/model-pool'), knownContext: (id: string) => mockContext(id) }));
jest.mock('../../middlewares/api-key-auth', () => ({
    ...jest.requireActual('../../middlewares/api-key-auth'),
    requireApiKey: (req: Request, _res: Response, next: NextFunction) => { req.apiKeyRecord = { id: 'k1', user_id: 'u1', scopes: ['*'] } as never; next(); },
}));
jest.mock('../../data/repositories/external-keys-repo', () => ({
    ...jest.requireActual('../../data/repositories/external-keys-repo'),
    ExternalKeysRepository: class { listByUser = async () => [{ providerId: 'openrouter' }]; listUnusableModels = async () => new Set<string>(); },
}));
jest.mock('../../services/external-models-catalog', () => ({
    ...jest.requireActual('../../services/external-models-catalog'),
    resolveExternalModels: async () => [{ id: 'known', fullId: 'openrouter:known', contextWindow: 131_072 }, { id: 'unknown', fullId: 'openrouter:unknown' }],
}));

import v1Router from '../../routes/v1';

const app = express();
app.use('/api/v1', v1Router);

async function list(): Promise<Array<{ id: string; owned_by: string; context_length?: number }>> {
    const r = await request(app).get('/api/v1/models').set('X-API-Key', 'omk_live_test');
    expect(r.status).toBe(200);
    expectContract('/api/v1/models', 'get', '200', r.body);
    return r.body.data;
}

describe('GET /api/v1/models 의 context_length', () => {
    it('자체 모델과 외부 모델 모두 아는 값을 싣는다', async () => {
        mockContext.mockReturnValue(262_144);
        const [own, known] = await list();
        expect(mockContext).toHaveBeenCalledWith(own.id);
        expect([own.owned_by, own.context_length]).toEqual(['openmake', 262_144]);
        expect([known.id, known.context_length]).toEqual(['openrouter:known', 131_072]);
    });

    it('모르면 칸이 없다', async () => {
        mockContext.mockReturnValue(undefined);
        const models = await list();
        expect(models.map((m) => 'context_length' in m)).toEqual([false, true, false]);
    });
});
