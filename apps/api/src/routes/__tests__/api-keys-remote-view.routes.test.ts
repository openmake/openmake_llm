/** GET /api/api-keys 의 remote_view — 중계가 켜진 서버에서 로그인한 화면에만 싣고, 그 밖에는 응답이 그대로다. */
import express from 'express';
import request from 'supertest';

jest.mock('../../auth', () => ({
    ...jest.requireActual('../../auth'),
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        (req as unknown as { user: object }).user = { id: 'u1', role: 'user' };
        next();
    },
}));
jest.mock('../../services/ApiKeyService', () => ({
    ...jest.requireActual('../../services/ApiKeyService'),
    getApiKeyService: () => ({ listKeys: async () => [{ id: 'k1' }] }),
}));

import { REMOTE_RELAY } from '../../config/remote-relay';
import apiKeysRouter from '../api-keys.routes';

const app = express();
app.use('/v1/api-keys', (req, _res, next) => { req.authMethod = 'api-key'; next(); }, apiKeysRouter);
app.use('/api/api-keys', apiKeysRouter);

const list = async (enabled: boolean, path: string) => {
    const flag = jest.replaceProperty(REMOTE_RELAY as { ENABLED: boolean }, 'ENABLED', enabled);
    try { return (await request(app).get(path).expect(200)).body.data; } finally { flag.restore(); }
};

test.each([
    ['켜진 서버의 화면', true, '/api/api-keys', { remote_view: true }],
    ['꺼진 서버의 화면', false, '/api/api-keys', {}],
    ['켜진 서버의 공개 API', true, '/v1/api-keys', {}],
])('%s', async (_name, enabled, path, added) => {
    expect(await list(enabled, path)).toStrictEqual({ api_keys: [{ id: 'k1' }], count: 1, ...added });
});
