/** 모델 상태 집계 — 답을 받은 호출과 모델 서버의 탓인 오류만 표본으로 세고, 공급자가 다르면 따로 센다. */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const connectionString = process.env.TEST_DATABASE_URL;
let pool: Pool;
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => pool }));

import { getModelHealth, refreshModelHealth } from '../model-health';

(connectionString ? describe : describe.skip)('모델 상태 집계', () => {
    const [one, other, model] = [randomUUID(), randomUUID(), randomUUID()];
    const add = (provider: string, times: number, errorCode: string | null, finishReason: string | null = null) => pool.query(
        `INSERT INTO llm_request_metrics (model, provider_id, request_class, total_ms, finish_reason, error_code)
         SELECT $1, $2, 'interactive', 100, $3, $4 FROM generate_series(1, $5::int)`,
        [model, provider, finishReason, errorCode, times],
    );

    beforeAll(() => { pool = new Pool({ connectionString }); });
    afterAll(async () => {
        await pool.query('DELETE FROM llm_request_metrics WHERE model = $1', [model]);
        await pool.end();
    });

    test('키·요청 꼴의 거절과 중단은 표본에도 오류에도 들지 않는다', async () => {
        await add(one, 3, 'http_503');
        await add(one, 2, null, 'stop');
        await add(one, 1, null);
        for (const code of ['http_401', 'http_403', 'http_400', 'http_429', 'aborted', 'unknown']) await add(one, 4, code);
        await add(one, 2, null, 'aborted');
        await add(other, 5, null, 'stop');
        await refreshModelHealth();
        expect(getModelHealth(one, model)).toMatchObject({ samples: 6, errors: 3 });
        expect(getModelHealth(other, model)).toMatchObject({ samples: 5, errors: 0 });
        expect(getModelHealth('external', model)).toBeUndefined();
    });
});
