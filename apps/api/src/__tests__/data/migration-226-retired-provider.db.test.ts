/**
 * 마이그레이션 226 — 종료되는 외부 provider(2026-12-17 서비스 종료) 행 정리, 실제 Postgres 의미 검증.
 * TEST_DATABASE_URL 이 없으면 skip 한다(로컬 본 DB·운영에 붙지 않는다).
 * 한 연결 안의 TEMP 표(provider_id 열을 가진 코어 표 9개 + model_assignments)에 226 을 적용한다. TEMP 표는 검색 경로 맨 앞(pg_temp)이라
 * 같은 이름의 실제 표를 가린다 — 실제 표의 데이터는 건드리지 않는다.
 *  ① 키·캐시 표에서 제거된 provider_id 행만 지운다(다른 provider 행은 그대로)
 *  ② 기록 표(사용량·요청·계측·job)는 제거된 provider 행도 남긴다(감사·계측·비용 기록 보존 — 보존 스윕이 정리)
 *  ③ 멱등: 다시 적용해도 오류 없이 0건
 *  ④ 건수는 NOTICE 로 남는다(MigrationRunner 가 서버 로그로 옮긴다)
 *  ⑤ 모델 배정(model_assignments)은 'provider:' 접두사가 정확히 맞는 행만 지운다(다른 provider 의 모델 id 에 이름이
 *     들어 있거나 이름으로 시작하는 다른 접두사는 그대로)
 */
import { Pool, type PoolClient } from 'pg';
import * as fs from 'fs';
import * as path from 'path';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const MIGRATION = fs.readFileSync(
    path.resolve(__dirname, '../../../../../db/migrations/226_remove_shutdown_external_provider.sql'),
    'utf8',
);
/** 마이그레이션과 같은 방식으로 나눠 적은 제거 대상 provider id */
const RETIRED = ['log', 'fare'].join('');
/** 226 이 지우는 표 — 키·캐시 */
const CLEARED = [
    'external_model_availability', 'external_provider_models_cache',
    'user_external_api_keys', 'server_external_api_keys',
];
/** 226 이 남기는 표 — 기록 */
const KEPT = [
    'external_provider_usage', 'server_external_key_usage', 'chat_requests', 'llm_request_metrics', 'orchestrator_jobs',
];

describeOrSkip('마이그레이션 226 — 제거된 provider 행 정리 (TEMP 표)', () => {
    let pool: Pool;
    let client: PoolClient;
    const notices: string[] = [];

    async function count(table: string, providerId: string): Promise<number> {
        const r = await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE provider_id = $1`, [providerId]);
        return r.rows[0].n;
    }

    async function assignments(): Promise<string[]> {
        const r = await client.query('SELECT scope || \'/\' || slot AS k FROM model_assignments ORDER BY 1');
        return r.rows.map((row: { k: string }) => row.k);
    }

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 1 });
        client = await pool.connect();
        client.on('notice', (m) => notices.push(m.message ?? ''));
        for (const t of [...CLEARED, ...KEPT]) {
            // provider_id 열만 — 실제 표의 다른 열·제약은 이 판정과 무관하다. 남기는 표도 만들어 두어야
            // 226 이 그 표를 지우게 바뀌면 이 시험이 잡는다(TEMP 표가 실제 표를 가린다).
            await client.query(`CREATE TEMP TABLE ${t} (id SERIAL PRIMARY KEY, provider_id TEXT)`);
            await client.query(`INSERT INTO ${t} (provider_id) VALUES ($1), ($1), ('openrouter')`, [RETIRED]);
        }
        // 226 이 쓰는 열(full_id)과 기본 키만 — 사용자·전역 배정 각 1건 + 남아야 하는 3건
        await client.query('CREATE TEMP TABLE model_assignments (scope TEXT NOT NULL, slot TEXT NOT NULL, full_id TEXT NOT NULL, PRIMARY KEY (scope, slot))');
        await client.query(
            `INSERT INTO model_assignments (scope, slot, full_id) VALUES
                ('u1', 'code', $1 || ':kimi-k2.7-code'),
                ('__global__', 'planner', $1 || ':gemma-4-26b'),
                ('u1', 'reasoning', 'openrouter:' || $1 || '/auto'),
                ('u2', 'code', $1 || 'x:model'),
                ('u2', 'planner', 'local-llm:qwen-test')`,
            [RETIRED],
        );
    });

    afterAll(async () => {
        client?.release();
        await pool?.end();
    });

    it('키·캐시·배정의 제거된 provider 행만 지우고 기록은 남기며, 다시 돌아도 오류 없이 0건이다', async () => {
        for (const t of [...CLEARED, ...KEPT]) expect(await count(t, RETIRED)).toBe(2);
        expect(await assignments()).toHaveLength(5);

        await client.query(MIGRATION);
        for (const t of CLEARED) expect(await count(t, RETIRED)).toBe(0);
        for (const t of KEPT) expect(await count(t, RETIRED)).toBe(2);
        for (const t of [...CLEARED, ...KEPT]) expect(await count(t, 'openrouter')).toBe(1);
        expect(await assignments()).toEqual(['u1/reasoning', 'u2/code', 'u2/planner']);
        expect(notices.at(-1)).toBe(
            '[226] retired provider rows removed: availability=2 models_cache=2 assignments=2 user_keys=2 server_keys=2 '
            + '(usage·metrics·requests·jobs kept)',
        );

        await client.query(MIGRATION);
        expect(notices.at(-1)).toBe(
            '[226] retired provider rows removed: availability=0 models_cache=0 assignments=0 user_keys=0 server_keys=0 '
            + '(usage·metrics·requests·jobs kept)',
        );
        for (const t of KEPT) expect(await count(t, RETIRED)).toBe(2);
        for (const t of [...CLEARED, ...KEPT]) expect(await count(t, 'openrouter')).toBe(1);
        expect(await assignments()).toEqual(['u1/reasoning', 'u2/code', 'u2/planner']);
    });
});
