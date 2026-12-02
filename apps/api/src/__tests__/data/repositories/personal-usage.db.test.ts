import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { ApiKeyRepository } from '../../../data/repositories/api-key-repository';
import { CostLedgerRepository, type CostLedgerInsert } from '../../../data/repositories/cost-ledger-repository';
import { LlmRequestMetricRepository } from '../../../data/repositories/llm-request-metric-repository';
import { monthRange } from '../../../services/cost/statement-service';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;

describeWithDb('personal usage sources', () => {
    let pool: Pool;
    const userId = randomUUID();
    const otherUserId = randomUUID();
    const key = randomUUID();
    const otherKey = randomUUID();

    beforeAll(async () => {
        pool = new Pool({ connectionString, options: '-c TimeZone=Asia/Seoul' });
        await pool.query("INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')", [userId]);
        await pool.query(
            "INSERT INTO user_api_keys (id, user_id, key_hash, last_4, name) VALUES ($1, $3, $1, '0000', 'test'), ($2, $3, $2, '0000', 'test')",
            [key, otherKey, userId],
        );
    });

    afterAll(async () => {
        if (!pool) return;
        await pool.query('DELETE FROM api_usage WHERE api_key_id = ANY($1)', [[key, otherKey]]);
        await pool.query('DELETE FROM llm_request_metrics WHERE user_id = ANY($1)', [[userId, otherUserId]]);
        await pool.query('DELETE FROM cost_ledger WHERE user_id = ANY($1)', [[userId, otherUserId]]);
        await pool.query('DELETE FROM user_api_keys WHERE user_id = $1', [userId]);
        await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        await pool.end();
    });

    test('ledger usage selects only the caller’s model tokens in the UTC statement period', async () => {
        const repo = new CostLedgerRepository(pool);
        const from = monthRange('2026-12')!;
        const entry: CostLedgerInsert = {
            userId, orgId: null, kind: 'llm.local', rateKey: 'local:model', unit: 'token_in',
            quantity: 9, usdMicrosPerUnit: 0, costUsdMicros: 0, costOwner: 'user',
            occurredAt: from.from, idempotencyKey: `llm:${userId}:token_in`,
        };
        expect(await repo.insert(entry)).toBe(true);
        expect(await repo.insert(entry)).toBe(false);
        await repo.insert({ ...entry, quantity: 21, unit: 'token_out', idempotencyKey: null });
        await repo.insert({ ...entry, unit: 'token_out', quantity: 1000, kind: 'storage.generated', idempotencyKey: null });
        await repo.insert({ ...entry, userId: otherUserId, idempotencyKey: null });
        await repo.insert({ ...entry, occurredAt: new Date(from.from.getTime() - 1), idempotencyKey: null });
        await repo.insert({ ...entry, occurredAt: from.to, idempotencyKey: null });

        expect(await repo.llmTokensByDay(userId, from.from, from.to)).toEqual([
            { date: '2026-12-01', model: 'local:model', tokens: '30.000000' },
        ]);
        expect(await repo.llmTokensByDay(otherUserId, from.from, from.to)).toEqual([
            { date: '2026-12-01', model: 'local:model', tokens: '9.000000' },
        ]);
    });

    test('request counts, errors and latency use observed requests for that account only', async () => {
        const { from, to } = monthRange('2026-12')!;
        const repo = new LlmRequestMetricRepository(pool);
        await pool.query(
            `INSERT INTO llm_request_metrics (user_id, model, provider_id, request_class, total_ms, error_code, created_at)
             VALUES ($1, 'model', 'local', 'interactive', 30, NULL, $3),
                    ($1, 'model', 'local', 'interactive', 90, 'timeout', $3),
                    ($2, 'model', 'local', 'interactive', 500, NULL, $3),
                    ($1, 'model', 'local', 'interactive', 500, NULL, $4)`,
            [userId, otherUserId, from, to],
        );
        expect(await repo.summarizeByUser(userId, from, to)).toEqual({ requests: 2, errors: 1, avgResponseTime: 60 });
        expect(await repo.summarizeByUser('missing-user', from, to)).toBeNull();
    });

    test('public key activity is recorded once in the lifetime and daily counters', async () => {
        const repo = new ApiKeyRepository(pool);
        await Promise.all([repo.recordApiKeyUsage(key, 10), repo.recordApiKeyUsage(key, 20), repo.recordApiKeyUsage(otherKey, 99)]);
        const today = new Date().toISOString().slice(0, 10);
        await repo.recordApiUsage('2000-01-01', key, 10, 100, 0, 0, {});
        expect(await repo.getApiKeyDailyUsage(key, 1)).toEqual([{ date: today, requests: 2, tokens: 30 }]);
        expect(await repo.getApiKeyDailyUsage(otherKey, 7)).toEqual([{ date: today, requests: 1, tokens: 99 }]);
        expect(await repo.getApiKeyUsageStats(key)).toMatchObject({ totalRequests: 2, totalTokens: 30 });
    });
});
