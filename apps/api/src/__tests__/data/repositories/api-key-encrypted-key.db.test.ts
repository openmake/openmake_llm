/**
 * user_api_keys.encrypted_key(239) — 발급·재발급·비활성화·삭제에서 칸이 바뀌는 대로와, 확인용 조회의 조건을 실제 DB 로 본다.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';

let pool: Pool;
jest.mock('../../../data/models/unified-database', () => ({ ...jest.requireActual('../../../data/models/unified-database'), getPool: () => pool }));

import { ApiKeyRepository } from '../../../data/repositories/api-key-repository';
import { resetUnverifiedAccount } from '../../../data/user-email-verification';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;
const MIGRATIONS = resolve(__dirname, '../../../../../../db/migrations');
const FILE = '239_user_api_keys_encrypted_key.sql';

describeWithDb('user_api_keys.encrypted_key', () => {
    let repo: ApiKeyRepository;
    const userId = randomUUID();
    const otherUserId = randomUUID();

    const create = async (expiresAt?: string) => {
        const id = randomUUID();
        const key = await repo.createApiKey({ id, userId, keyHash: `hash-${id}`, encryptedKey: `v1:${id}`, keyPrefix: 'omk_live_', last4: '0000', name: 'test', scopes: ['*'], expiresAt });
        return { id, key };
    };
    const stored = async (id: string) => (await pool.query('SELECT encrypted_key FROM user_api_keys WHERE id = $1', [id])).rows[0]?.encrypted_key;

    beforeAll(async () => {
        pool = new Pool({ connectionString });
        repo = new ApiKeyRepository(pool);
        await pool.query("INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x'), ($2, $2, 'x')", [userId, otherUserId]);
    });

    afterAll(async () => {
        if (!pool) return;
        await pool.query('DELETE FROM users WHERE id = ANY($1)', [[userId, otherUserId]]);
        await pool.end();
    });

    test('엔티티에는 있는지만 싣고, 암호문은 확인용 조회로만 읽는다', async () => {
        const { id, key } = await create();
        for (const row of [key, await repo.getApiKeyById(id), await repo.getApiKeyByHash(`hash-${id}`), (await repo.listUserApiKeys(userId))[0]]) {
            expect(row).toMatchObject({ has_encrypted_key: true });
            expect(row).not.toHaveProperty('encrypted_key');
        }
        expect(await repo.getRevealableApiKeySecret(id, userId)).toEqual({ encrypted_key: `v1:${id}`, key_hash: `hash-${id}` });
        expect(await repo.getRevealableApiKeySecret(id, otherUserId)).toBeUndefined();
    });

    test('만료된 키는 확인용 조회에 걸리지 않는다', async () => {
        const { id } = await create(new Date(Date.now() - 1000).toISOString());
        expect(await repo.getRevealableApiKeySecret(id, userId)).toBeUndefined();
    });

    test('재발급은 새 암호문으로 바꾸고, 비활성화는 지우며, 다시 켜도 돌아오지 않는다', async () => {
        const { id } = await create();
        await repo.rotateApiKey(id, `new-${id}`, '1111', 'v1:new');
        expect(await stored(id)).toBe('v1:new');
        await repo.updateApiKey(id, { name: 'renamed' });
        expect(await stored(id)).toBe('v1:new');
        await repo.updateApiKey(id, { isActive: false });
        expect(await stored(id)).toBeNull();
        expect(await repo.updateApiKey(id, { isActive: true })).toMatchObject({ is_active: true, has_encrypted_key: false });
    });

    test('키를 지우거나 계정을 지우면 암호문도 함께 없어진다', async () => {
        const { id } = await create();
        await repo.deleteApiKey(id);
        expect(await stored(id)).toBeUndefined();

        const owner = randomUUID();
        const keyId = randomUUID();
        await pool.query("INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')", [owner]);
        await repo.createApiKey({ id: keyId, userId: owner, keyHash: keyId, encryptedKey: 'v1:x', keyPrefix: 'omk_live_', last4: '0000', name: 'test', scopes: ['*'] });
        await pool.query('DELETE FROM users WHERE id = $1', [owner]);
        expect(await stored(keyId)).toBeUndefined();
    });

    test('미확인 계정에 OAuth 가 붙어 자격증명이 폐기되면 키 값도 읽을 수 없다', async () => {
        const { id } = await create();
        expect(await repo.getRevealableApiKeySecret(id, userId)).toBeDefined();
        expect(await resetUnverifiedAccount(userId, 4, async () => undefined)).toMatchObject({ revokedApiKeys: expect.any(Number) });
        expect(await repo.getRevealableApiKeySecret(id, userId)).toBeUndefined();
        expect(await stored(id)).toBeUndefined();
    });

    test('마이그레이션은 두 번 돌려도 되고, 되돌리면 칸만 없어진다', async () => {
        const client = await pool.connect();
        const columns = async () => (await client.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'user_api_keys' AND column_name = 'encrypted_key'")).rowCount;
        const up = readFileSync(resolve(MIGRATIONS, FILE), 'utf8');
        try {
            await client.query('BEGIN');
            await client.query(up);
            await client.query(readFileSync(resolve(MIGRATIONS, 'rollbacks', FILE), 'utf8'));
            expect(await columns()).toBe(0);
            await client.query(up);
            expect(await columns()).toBe(1);
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });
});
