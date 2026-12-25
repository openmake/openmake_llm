/** 레이트 리미터가 읽어 두는 살아 있는 키의 목록 — 끈 키·기한이 지난 키는 빼고 최근에 쓴 것부터 준다. */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { ApiKeyRepository } from '../../../data/repositories/api-key-repository';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;

describeWithDb('listLiveApiKeyHashes', () => {
    let pool: Pool;
    const userId = randomUUID();
    beforeAll(async () => {
        pool = new Pool({ connectionString });
        await pool.query("INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')", [userId]);
    });
    afterAll(async () => {
        await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        await pool.end();
    });

    test('끈 키와 기한이 지난 키는 없고, 최근에 쓴 것이 앞이다', async () => {
        const hash = (name: string) => `${name}-${userId}`;
        await pool.query(
            `INSERT INTO user_api_keys (id, user_id, key_hash, last_4, name, is_active, expires_at, last_used_at, created_at)
             SELECT v.name || $1::text, $1, v.name || '-' || $1::text, '0000', v.name, v.active, NOW() + v.expires::interval, NOW() + v.used::interval, NOW() + v.created::interval
             FROM (VALUES
                ('used-before', TRUE, NULL, '3 days', '1 day'),
                ('never-used', TRUE, '1 day', NULL, '4 days'),
                ('used-last', TRUE, NULL, '5 days', '1 day'),
                ('off', FALSE, NULL, '6 days', '1 day'),
                ('expired', TRUE, '-1 minute', '6 days', '1 day')
             ) AS v(name, active, expires, used, created)`, [userId]);
        const repo = new ApiKeyRepository(pool);
        const mine = (await repo.listLiveApiKeyHashes(5_000)).filter((h) => h.endsWith(userId));
        expect(mine).toEqual([hash('used-last'), hash('never-used'), hash('used-before')]);
        // 위의 시각은 모두 앞날이라 다른 시험이 남긴 키보다 앞이다
        expect(await repo.listLiveApiKeyHashes(2)).toEqual([hash('used-last'), hash('never-used')]);
    });
});
