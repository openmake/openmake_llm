/**
 * 계정 삭제 — users 로 가는 FK 가 없어 저절로 지워지지 않는 표(실제 Postgres, TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 *  ① 질문·답변 원문이 든 디버그 큐, 요청 기록, 푸시 구독은 그 사용자의 행이 지워진다
 *  ② 비용 원장은 행과 금액이 남고 사용자 참조만 사라진다 — user_id 뿐 아니라 사용자 id 가 든 idempotency_key 도
 *  ③ 다른 사용자의 행은 그대로다
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';

const CONN = process.env.TEST_DATABASE_URL;
let mockPool: Pool;
jest.mock('../models/unified-database', () => ({
    getPool: () => mockPool,
    getUnifiedDatabase: () => ({ getPool: () => mockPool }),
}));
jest.mock('../../services/local-bridge/registry', () => ({ getLocalBridgeRegistry: () => ({ disconnectByUser: jest.fn() }) }));

import { getUserManager } from '../user-manager';
import { snapshotIdempotencyKey } from '../../services/cost/storage-snapshot';

const describeOrSkip = CONN ? describe : describe.skip;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);
const TARGET = `fkless-target-${TAG}`;
const OTHER = `fkless-other-${TAG}`;
/** 비용 원장 행을 삭제 뒤에도 찾는 표식(user_id 가 사라지므로) */
const FEATURE = `fkless-${TAG}`;

describeOrSkip('UserManager.deleteUser — FK 없는 표 (실제 Postgres)', () => {
    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 4 });
        for (const id of [TARGET, OTHER]) {
            await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [id]);
        }
        await getUserManager().ensureReady().catch(() => undefined);
        for (const id of [TARGET, OTHER]) {
            await mockPool.query(
                `INSERT INTO conversation_debug_queue (session_id, user_id, expires_at, reason, user_message)
                 VALUES ($1, $2, NOW() + INTERVAL '1 day', 'auto-error', '질문 원문')`, [randomUUID(), id]);
            await mockPool.query(
                `INSERT INTO chat_requests (request_id, user_id, started_at, status) VALUES ($1, $2, NOW(), 'ok')`, [`req-${id}`, id]);
            await mockPool.query(
                `INSERT INTO push_subscriptions_store (user_key, endpoint, p256dh, auth_key, user_id)
                 VALUES ($1, 'https://push.example.com/x', 'p', 'a', $2)`, [`${id}:https://push.example.com/x`, id]);
            const ledger = (key: string, cost: number): Promise<unknown> => mockPool.query(
                `INSERT INTO cost_ledger (user_id, kind, rate_key, unit, quantity, usd_micros_per_unit, cost_usd_micros, cost_owner, feature, idempotency_key)
                 VALUES ($1, 'storage', '*', 'gb_day', 1, 1, $2, 'server', $3, $4)`, [id, cost, FEATURE, key]);
            await ledger(snapshotIdempotencyKey(id, '2026-12-23'), 100);
            await ledger(`llm:${id === TARGET ? 't' : 'o'}-${TAG}:input_tokens`, 200);
        }
    });

    afterAll(async () => {
        await mockPool.query('DELETE FROM cost_ledger WHERE feature = $1', [FEATURE]);
        for (const table of ['conversation_debug_queue', 'chat_requests', 'push_subscriptions_store']) {
            await mockPool.query(`DELETE FROM ${table} WHERE user_id = ANY($1::text[])`, [[TARGET, OTHER]]);
        }
        await mockPool.query('DELETE FROM users WHERE id = ANY($1::text[])', [[TARGET, OTHER]]);
        await mockPool.end();
    });

    it('그 사용자의 행만 지우고, 비용 원장은 금액을 남긴 채 사용자 참조를 뗀다', async () => {
        expect(await getUserManager().deleteUser(TARGET)).toBe(true);

        for (const table of ['conversation_debug_queue', 'chat_requests', 'push_subscriptions_store']) {
            const r = await mockPool.query(`SELECT user_id FROM ${table} WHERE user_id = ANY($1::text[])`, [[TARGET, OTHER]]);
            expect({ table, owners: r.rows.map((x) => x.user_id) }).toEqual({ table, owners: [OTHER] });
        }

        const ledger = (await mockPool.query<{ user_id: string | null; cost: number; idempotency_key: string }>(
            `SELECT user_id, cost_usd_micros::int AS cost, idempotency_key FROM cost_ledger WHERE feature = $1 ORDER BY user_id NULLS FIRST, cost_usd_micros`,
            [FEATURE])).rows;
        expect(ledger).toEqual([
            { user_id: null, cost: 100, idempotency_key: expect.stringMatching(/^anonymized:\d+$/) },
            { user_id: null, cost: 200, idempotency_key: `llm:t-${TAG}:input_tokens` },
            { user_id: OTHER, cost: 100, idempotency_key: snapshotIdempotencyKey(OTHER, '2026-12-23') },
            { user_id: OTHER, cost: 200, idempotency_key: `llm:o-${TAG}:input_tokens` },
        ]);
        expect(JSON.stringify(ledger)).not.toContain(TARGET);
    });
});
