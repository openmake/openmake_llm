/**
 * 계정 삭제 — users 로 가는 FK 가 없어 저절로 지워지지 않는 표(실제 Postgres, TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 *  ① 질문·답변 원문이 든 디버그 큐, 요청 기록, 푸시 구독은 그 사용자의 행이 지워진다
 *  ② 비용 원장은 행과 금액이 남고 사용자 참조만 사라진다 — user_id 뿐 아니라 사용자 id 가 든 idempotency_key 도
 *  ③ 코드 실행 출력·답변의 주장·예약 실행 이력·추가 한도는 지워지고, 지표만 담은 표는 행이 남은 채 사용자 참조(와 질문 앞부분)만 사라진다
 *  ④ 다른 사용자의 행은 그대로다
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
import { DELETED_USER_ID } from '../user-manager-row-cleanup';
import { snapshotIdempotencyKey } from '../../services/cost/storage-snapshot';

const describeOrSkip = CONN ? describe : describe.skip;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);
const TARGET = `fkless-target-${TAG}`;
const OTHER = `fkless-other-${TAG}`;
/** 비용 원장 행을 삭제 뒤에도 찾는 표식(user_id 가 사라지므로) */
const FEATURE = `fkless-${TAG}`;

/** 행이 지워지는 표 — [표, 사용자 열, 넣는 문장(매개변수는 사용자 id)] */
const ERASED: ReadonlyArray<readonly [table: string, column: string, insert: string]> = [
    ['artifact_executions', 'user_id', `INSERT INTO artifact_executions (session_id, artifact_id, version, user_id, runtime, stdout, stderr, duration_ms, timed_out, truncated) VALUES ('s', 'a', 1, $1, 'python', '실행 출력', '', 1, FALSE, FALSE)`],
    ['chat_grounding_gate_log', 'user_id', `INSERT INTO chat_grounding_gate_log (user_id, session_id, gate_ms, source_count, answer_chars, method, claims) VALUES ($1, 's', 1, 1, 1, 'judge', '["답변에서 뽑은 주장"]')`],
    ['agent_task_schedule_runs', 'user_id', `INSERT INTO agent_task_schedule_runs (schedule_id, user_id, outcome, error) VALUES ('s', $1, 'error', '오류 글')`],
    ['quota_grants', 'subject_id', `INSERT INTO quota_grants (subject_type, subject_id, dimension, "window", bucket, amount, kind, source_id) VALUES ('user', $1, 'tokens', 'weekly', 'b', 1, 'manual', 'x')`],
];
/** 행은 남고 사용자 참조만 사라지는 표 — 끝 값은 참조 자리에 남는 것 */
const DETACHED: ReadonlyArray<readonly [table: string, column: string, insert: string, left: RegExp | null]> = [
    ['llm_request_metrics', 'user_id', `INSERT INTO llm_request_metrics (model, provider_id, request_class, user_id, total_ms) VALUES ('${FEATURE}', 'p', 'interactive', $1, 1)`, null],
    ['server_external_key_usage', 'caller_user_id', `INSERT INTO server_external_key_usage (provider_id, model_id, caller_user_id, input_tokens, output_tokens) VALUES ('p', '${FEATURE}', $1, 1, 1)`, null],
    ['orchestration_dispatch_decisions', 'user_id', `INSERT INTO orchestration_dispatch_decisions (request_id, user_id, query_length, task_delegate_intent, tools_exposed, user_mode, query_preview, spawn_intent, addon_tool_intent) VALUES ('${FEATURE}', $1, 1, FALSE, '{}', 'none', '질문 앞부분', FALSE, FALSE)`, null],
    ['chat_task_gate_log', 'user_id', `INSERT INTO chat_task_gate_log (user_id, session_id, channel, mode, source, gate_ms, suggested, query_chars) VALUES ($1, '${FEATURE}', 'ws', 'm', 's', 1, FALSE, 1)`, new RegExp(`^${DELETED_USER_ID}$`)],
    ['browser_action_metrics', 'user_id', `INSERT INTO browser_action_metrics (task_id, user_id, total_actions, selector_actions, selector_fail, a11y_attempt, a11y_fail, overall_ok) VALUES ('${FEATURE}', $1, 1, 1, 0, 0, 0, TRUE)`, new RegExp(`^${DELETED_USER_ID}$`)],
    ['conversation_audit_log', 'user_id', `INSERT INTO conversation_audit_log (session_id, user_id, message_role, model, content_skipped, content_length) VALUES (gen_random_uuid(), $1, 'user', '${FEATURE}', FALSE, 1)`, new RegExp(`^${DELETED_USER_ID}$`)],
    ['billing_statements', 'subject_id', `INSERT INTO billing_statements (subject_type, subject_id, period_start, period_end, total_usd_micros) VALUES ('user', $1, '2026-11-01', '2026-11-30', 777)`, /^anonymized:\d+$/],
];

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
            for (const [, , insert] of [...ERASED, ...DETACHED]) await mockPool.query(insert, [id]);
        }
    });

    afterAll(async () => {
        await mockPool.query('DELETE FROM cost_ledger WHERE feature = $1', [FEATURE]);
        for (const table of ['conversation_debug_queue', 'chat_requests', 'push_subscriptions_store']) {
            await mockPool.query(`DELETE FROM ${table} WHERE user_id = ANY($1::text[])`, [[TARGET, OTHER]]);
        }
        for (const [table, column] of [...ERASED, ...DETACHED]) {
            await mockPool.query(`DELETE FROM ${table} WHERE ${column} = ANY($1::text[]) OR ${column} IS NULL`, [[TARGET, OTHER, DELETED_USER_ID]]);
        }
        await mockPool.query(`DELETE FROM billing_statements WHERE subject_id LIKE 'anonymized:%' AND total_usd_micros = 777`);
        await mockPool.query('DELETE FROM users WHERE id = ANY($1::text[])', [[TARGET, OTHER]]);
        await mockPool.end();
    });

    it('그 사용자의 행만 지우고, 비용 원장은 금액을 남긴 채 사용자 참조를 뗀다', async () => {
        expect(await getUserManager().deleteUser(TARGET)).toBe(true);

        for (const table of ['conversation_debug_queue', 'chat_requests', 'push_subscriptions_store']) {
            const r = await mockPool.query(`SELECT user_id FROM ${table} WHERE user_id = ANY($1::text[])`, [[TARGET, OTHER]]);
            expect({ table, owners: r.rows.map((x) => x.user_id) }).toEqual({ table, owners: [OTHER] });
        }

        for (const [table, column] of [...ERASED, ...DETACHED]) {
            const r = await mockPool.query(`SELECT ${column} AS owner FROM ${table} WHERE ${column} = ANY($1::text[])`, [[TARGET, OTHER]]);
            expect({ table, owners: r.rows.map((x) => x.owner) }).toEqual({ table, owners: [OTHER] });
        }
        for (const [table, column, , left] of DETACHED) {
            const owners = (await mockPool.query(`SELECT ${column} AS owner FROM ${table}`)).rows.map((x) => x.owner as string | null);
            expect({ table, kept: owners.some((o) => (left ? o !== null && left.test(o) : o === null)) }).toEqual({ table, kept: true });
        }
        expect((await mockPool.query('SELECT query_preview FROM orchestration_dispatch_decisions WHERE request_id = $1 ORDER BY user_id NULLS FIRST', [FEATURE])).rows)
            .toEqual([{ query_preview: null }, { query_preview: '질문 앞부분' }]);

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
