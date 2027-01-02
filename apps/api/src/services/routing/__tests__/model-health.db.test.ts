/** 모델 상태 집계 — 중단된 호출은 표본·오류율·지연 어디에도 들지 않는다. */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const connectionString = process.env.TEST_DATABASE_URL;
let pool: Pool;
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => pool }));

import { judgeHealth } from '../../../config/model-health-routing';
import { getModelHealth, refreshModelHealth } from '../model-health';

(connectionString ? describe : describe.skip)('모델 상태 집계', () => {
    const [mixed, cutOnly] = [randomUUID(), randomUUID()];
    const add = (model: string, times: number, row: { ttft?: number; total?: number; finish?: string; error?: string }) => pool.query(
        `INSERT INTO llm_request_metrics (model, provider_id, request_class, ttft_ms, total_ms, finish_reason, error_code)
         SELECT $1, 'local-llm', 'interactive', $2, $3, $4, $5 FROM generate_series(1, $6::int)`,
        [model, row.ttft ?? null, row.total ?? 2000, row.finish ?? null, row.error ?? null, times],
    );

    beforeAll(() => { pool = new Pool({ connectionString }); });
    afterAll(async () => {
        await pool.query('DELETE FROM llm_request_metrics WHERE model = ANY($1)', [[mixed, cutOnly]]);
        await pool.end();
    });

    test('끊은 호출이 아무리 늦거나 많아도 판정을 바꾸지 않는다', async () => {
        const limits = { minSamples: 10, errorRate: 0.5, ttftP90Ms: 30_000 };
        await add(mixed, 4, { ttft: 1000, finish: 'stop' });
        await add(mixed, 1, { ttft: 1000 });
        await add(mixed, 5, { error: 'http_503' });
        await add(mixed, 20, { ttft: 100_000, total: 200_000, finish: 'aborted' });
        await add(mixed, 20, { ttft: 100_000, total: 200_000, error: 'aborted' });
        await add(cutOnly, 20, { ttft: 100_000, finish: 'aborted' });
        await refreshModelHealth();
        const stats = getModelHealth(mixed);
        expect(stats).toEqual({ samples: 10, errors: 5, ttftP90Ms: 1000, totalP50Ms: 2000 });
        expect(judgeHealth(stats, limits)).toMatchObject({ verdict: 'unhealthy' });
        expect(judgeHealth(getModelHealth(cutOnly), limits).verdict).toBe('unknown');
    });
});
