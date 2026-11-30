/**
 * 오케스트레이션 셰도우 실 DB 검증 — TEST_DATABASE_URL 없으면 skip.
 *
 * recorder 와 지표 저장소는 실제로 로드하고, Base 풀 제공자(unified-database 의 getPool)만 TEST_DATABASE_URL 풀로 대체한다.
 * 풀은 연결 1개·유휴 종료 없음이라 TEMP 표(구 열을 DROP 한 뒤의 열 구조)가 같은 연결에서 실제 표를 가린다 — 실제 표는 건드리지 않는다.
 * 전제: TEMP 표는 세션(연결) 범위라 풀을 `max:1`·`idleTimeoutMillis:0`(pg-pool 에서 0 = 유휴 종료 없음)으로 한 연결에 고정해야 보인다.
 * 구 열 discussion_intent(086)가 없는 표에서 적재(fire-and-forget 이라 폴링 대기)와 지표 집계가 모두 동작해야 한다 —
 * 마이그레이션 216 의 DROP COLUMN 뒤에도 동작한다는 근거.
 */
import type { Pool } from 'pg';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

jest.mock('../../../data/models/unified-database', () => {
    const { Pool: PgPool } = require('pg');
    const pool = process.env.TEST_DATABASE_URL
        ? new PgPool({ connectionString: process.env.TEST_DATABASE_URL, max: 1, idleTimeoutMillis: 0 })
        : null;
    return { __esModule: true, __pool: pool, getPool: () => pool };
});
// BaseRepository.query(지표 저장소 경유)가 쓰는 재시도 래퍼 — 재시도 없이 한 번만 실행
jest.mock('../../../data/retry-wrapper', () => ({ withRetry: (fn: () => unknown) => fn() }));

import { recordOrchestrationDispatch } from '../orchestration-shadow-recorder';
import { RoutingMetricsRepository } from '../../../data/repositories/routing-metrics-repository';

const testPool = (): Pool => (jest.requireMock('../../../data/models/unified-database') as { __pool: Pool }).__pool;
const MODE = 'mode-db-test';

async function waitForRows(requestId: string, n: number): Promise<Array<{ neutral: boolean }>> {
    for (let i = 0; i < 50; i++) {
        const r = await testPool().query(
            `SELECT addon_tool_intent AS neutral FROM orchestration_dispatch_decisions WHERE request_id = $1`,
            [requestId],
        );
        if ((r.rowCount ?? 0) >= n) return r.rows;
        await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error(`적재 대기 시간 초과: ${requestId}`);
}

describeOrSkip('orchestration-shadow-recorder — 실 DB (TEMP 표)', () => {
    beforeAll(async () => {
        await testPool().query(`CREATE TEMP TABLE orchestration_dispatch_decisions (
            id BIGSERIAL PRIMARY KEY,
            request_id TEXT,
            user_id TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            query_length INTEGER NOT NULL DEFAULT 0,
            task_delegate_intent BOOLEAN NOT NULL DEFAULT false,
            tools_exposed TEXT[] NOT NULL DEFAULT '{}',
            tool_called TEXT,
            tool_success BOOLEAN,
            user_mode TEXT NOT NULL DEFAULT 'none',
            query_preview TEXT,
            spawn_intent BOOLEAN NOT NULL DEFAULT false,
            addon_tool_intent BOOLEAN NOT NULL DEFAULT false
        )`);
    });

    afterAll(async () => {
        await testPool().end();
    });

    it('구 열 없이 중립 열에 쓰고 지표가 집계한다', async () => {
        recordOrchestrationDispatch({
            requestId: 'h1-db-1', userId: 'guest', queryLength: 5, userMode: MODE, message: '질문',
            telemetry: { addonToolIntent: true, taskDelegateIntent: false, exposed: ['tool_a'] },
        });
        recordOrchestrationDispatch({
            requestId: 'h1-db-2', userId: 'guest', queryLength: 5, userMode: MODE,
            telemetry: { addonToolIntent: false, taskDelegateIntent: true, exposed: [] },
        });
        expect(await waitForRows('h1-db-1', 1)).toEqual([{ neutral: true }]);
        expect(await waitForRows('h1-db-2', 1)).toEqual([{ neutral: false }]);

        const repo = new RoutingMetricsRepository(testPool());
        const rows = await repo.getOrchestrationToggleRecall(1);
        const row = rows.find((r) => r.user_mode === MODE);
        expect(row).toMatchObject({ turns: '2', addon_tool_intent_turns: '1', task_delegate_intent_turns: '1' });
        expect((await repo.getOrchestrationDispatchSummary(1)).intent_turns).toBe('2');
    });
});
