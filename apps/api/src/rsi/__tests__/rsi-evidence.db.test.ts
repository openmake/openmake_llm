/**
 * 증거 원장(242) — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip).
 *  ① 끝난 작업은 끝난 길과 관계없이 모두 증거로 남고(커버리지 100%), 두 번 돌려도 늘지 않는다
 *  ② 다시 실행해 다시 끝나면 새 증거가 되고, 앞 실행의 도구 오류를 다시 세지 않는다
 *  ③ 계정을 지우면 그 사용자의 증거만 사라진다 ④ 보존 정리는 기록한 때를 본다 ⑤ 마이그레이션은 다시 돌려도 안전하고 롤백은 표만 걷는다
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { applySettingsOverlay } from '../../config/env';
import { evalTaskKey } from '../../config/evaluation-run';
import { RsiEvidenceRepository } from '../../data/repositories/rsi-evidence-repository';
import { sweepAgentTaskEvidence } from '../agent-task-evidence';
import { appendEvidence } from '../evidence-ledger';
import { EVERYONE_SAW_NOTICE } from './helpers/notice-seen';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db/migrations');
const migration = readFileSync(resolve(DB_DIR, '242_rsi_evidence.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'rollbacks/242_rsi_evidence.sql'), 'utf8');
/** 루브릭의 인용에서 승격까지 이어지는 표 */
const CITING = ['243_rsi_rubrics', '244_rsi_holdout_ledger', '245_rsi_evaluations', '246_rsi_candidates', '247_rsi_rejections', '248_rsi_gate', '249_rsi_promotions'];

describeOrSkip('증거 원장 (실제 Postgres)', () => {
    /** 일회용 스키마 — 다른 시험의 작업이 섞이면 커버리지를 셀 수 없다 */
    const SCHEMA = `t_rsi_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    let admin: Pool;
    let pool: Pool;
    let repo: RsiEvidenceRepository;

    const addTask = (id: string, userId: string | null, status: string, over: { error?: string; failureClass?: string } = {}) => pool.query(
        `INSERT INTO agent_tasks (id, user_id, goal, status, error, failure_class, completed_at)
         VALUES ($1, $2, '비밀 목표', $3, $4, $5, CASE WHEN $3 IN ('completed','failed','cancelled') THEN NOW() - interval '1 minute' END)`,
        [id, userId, status, over.error ?? null, over.failureClass ?? null]);
    const addError = (taskId: string, tool: string, minutesAgo: number) => pool.query(
        `INSERT INTO agent_task_steps (task_id, step_number, step_type, tool_name, content, created_at)
         VALUES ($1, 1, 'tool_result', $2, 'Error: timed out — 비밀 내용', NOW() - make_interval(mins => $3))`, [taskId, tool, minutesAgo]);
    const evidence = async (where = 'TRUE') => (await pool.query(`SELECT * FROM rsi_evidence WHERE ${where} ORDER BY id`)).rows;

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 2, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY);
            CREATE TABLE agent_tasks (LIKE public.agent_tasks INCLUDING DEFAULTS);
            CREATE TABLE agent_task_steps (LIKE public.agent_task_steps INCLUDING DEFAULTS);
            CREATE TABLE system_settings (LIKE public.system_settings INCLUDING ALL);
            INSERT INTO system_settings (key, value, updated_at) VALUES ('RSI_ENABLED', 'true', NOW() - INTERVAL '30 days');
            INSERT INTO users VALUES ('u1'), ('u2');`);
        await pool.query(migration);
        // 보존 정리가 승인된 지침의 인용을 보므로 249 까지 있어야 한다
        for (const name of CITING) await pool.query(readFileSync(resolve(DB_DIR, `${name}.sql`), 'utf8'));
        // 증거를 넣는 문장이 수집을 끈 사용자를 본다
        for (const name of ['254_rsi_collection_prefs', '258_rsi_manual_rubrics']) await pool.query(readFileSync(resolve(DB_DIR, `${name}.sql`), 'utf8'));
        await pool.query(EVERYONE_SAW_NOTICE);
        repo = new RsiEvidenceRepository(pool);
        applySettingsOverlay({ RSI_ENABLED: 'true' });
    });
    afterAll(async () => {
        applySettingsOverlay({});
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });

    it('꺼져 있으면 끝난 작업이 있어도 쓰지 않는다', async () => {
        await addTask('done', 'u1', 'completed');
        applySettingsOverlay({});
        expect(await sweepAgentTaskEvidence(pool)).toBe(0);
        expect(await evidence()).toEqual([]);
        applySettingsOverlay({ RSI_ENABLED: 'true' });
    });

    it('끝난 작업은 모두 남고, 두 번 돌려도 늘지 않고, 진행 중·오래된 작업과 주인을 모르는 작업은 읽지 않는다', async () => {
        await addTask('gate', 'u1', 'failed', { error: 'goal_incomplete', failureClass: 'goal_incomplete' });
        await addTask('boot', 'u1', 'failed', { error: 'server restarted', failureClass: 'interrupted' });
        await addTask('stop', 'u2', 'cancelled');
        await addTask('other', 'u2', 'completed');
        await addTask('orphan', null, 'completed');
        await addTask('running', 'u1', 'running');
        await addTask('old', 'u1', 'completed');
        await pool.query(`UPDATE agent_tasks SET completed_at = NOW() - interval '3 days' WHERE id = 'old'`);
        await addError('gate', 'bash', 5);
        await addError('gate', 'bash', 4);
        expect(await repo.agentTaskCoverage(24)).toEqual({ terminal: 5, recorded: 0 });

        expect(await sweepAgentTaskEvidence(pool)).toBe(6);
        expect(await sweepAgentTaskEvidence(pool)).toBe(0);
        expect(await repo.agentTaskCoverage(24)).toEqual({ terminal: 5, recorded: 5 });

        const rows = await evidence();
        expect(rows.filter((r) => r.signal_type === 'task_outcome').map((r) => [r.task_ref, r.outcome]).sort()).toEqual([
            ['boot', 'unknown'], ['done', 'success'], ['gate', 'failure'], ['other', 'success'], ['stop', 'cancelled'],
        ]);
        expect(rows.find((r) => r.signal_type === 'tool_error')).toMatchObject({ task_ref: 'gate', masked_payload: { tool: 'bash', error_kind: 'timeout', count: 2 } });
        expect(JSON.stringify(rows)).not.toContain('비밀');
    });

    it('평가가 만든 작업은 증거가 되지 않고 커버리지에도 세지 않는다', async () => {
        const before = await repo.agentTaskCoverage(24);
        await addTask('eval-run', 'u1', 'failed', { failureClass: 'goal_incomplete' });
        await addError('eval-run', 'bash', 2);
        await pool.query('UPDATE agent_tasks SET create_idempotency_key = $2 WHERE id = $1', ['eval-run', evalTaskKey('eval-run')]);
        expect(await sweepAgentTaskEvidence(pool)).toBe(0);
        expect(await repo.agentTaskCoverage(24)).toEqual(before);
        // 클라이언트가 보낸 키가 붙은 사용자 작업은 그대로 센다
        await addTask('keyed', 'u2', 'completed');
        await pool.query(`UPDATE agent_tasks SET create_idempotency_key = 'eval-0123456789' WHERE id = 'keyed'`);
        expect(await sweepAgentTaskEvidence(pool)).toBe(1);
        await pool.query(`DELETE FROM agent_tasks WHERE id IN ('eval-run', 'keyed')`);
        await pool.query(`DELETE FROM rsi_evidence WHERE task_ref = 'keyed'`);
    });

    it('다시 실행해 끝나면 새 증거가 되고, 앞 실행의 도구 오류는 다시 세지 않는다', async () => {
        await addError('gate', 'web_search', 0);
        await pool.query(`UPDATE agent_tasks SET status = 'completed', error = NULL, failure_class = NULL, completed_at = NOW() WHERE id = 'gate'`);
        expect(await sweepAgentTaskEvidence(pool)).toBe(2);
        const rows = await evidence(`task_ref = 'gate'`);
        expect(rows.map((r) => [r.signal_type, r.outcome, r.masked_payload.tool])).toEqual([
            ['task_outcome', 'failure', undefined], ['tool_error', 'timeout', 'bash'],
            ['task_outcome', 'success', undefined], ['tool_error', 'timeout', 'web_search'],
        ]);
    });

    it('계정을 지우면 그 사용자의 증거만 사라진다', async () => {
        await pool.query(`DELETE FROM users WHERE id = 'u1'`);
        expect((await evidence()).map((r) => r.user_id).sort()).toEqual(['u2', 'u2']);
    });

    it('보존 정리는 기록한 때를 기준으로 지운다', async () => {
        await appendEvidence([{ surface: 'code_agent', source: 'client', signalType: 'tool_error', outcome: 'failure', scope: { type: 'repo', id: 'x' }, userId: 'u2', ts: new Date('2020-01-01') }], repo);
        await pool.query(`UPDATE rsi_evidence SET recorded_at = NOW() - interval '91 days' WHERE task_ref = 'stop'`);
        expect(await repo.purge(90)).toBe(1);
        expect((await evidence()).map((r) => r.surface)).toEqual(['agent_task', 'code_agent']);
    });

    it('답에 실린 지침을 찾는 조회는 256 의 색인을 쓴다. 다시 돌려도 되고, 되돌리면 색인만 사라진다', async () => {
        const index = async () => (await pool.query('SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = $2', [SCHEMA, 'idx_rsi_evidence_answer'])).rowCount;
        const [up, down] = ['256_rsi_evidence_answer_index', 'rollbacks/256_rsi_evidence_answer_index'].map((name) => readFileSync(resolve(DB_DIR, `${name}.sql`), 'utf8'));
        const answered = { surface: 'chat' as const, signalType: 'task_outcome' as const, outcome: 'success' as const, scope: { type: 'task_type' as const, id: 'chat' }, userId: 'u2', payload: { message_id: 'm-1', guidance_ids: ['7'] } };
        await appendEvidence([answered], repo);
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(up);
            await client.query(up);
            expect(await new RsiEvidenceRepository(client as unknown as Pool).guidanceOfAnswer('m-1', 'u2')).toEqual(['7']);
            // 저장소가 실제로 보낸 문장을 그대로 설명시킨다
            const sent = jest.spyOn(client, 'query');
            await new RsiEvidenceRepository(client as unknown as Pool).guidanceOfAnswer('m-1', 'u2');
            const [text, values] = sent.mock.calls[0] as unknown as [string, unknown[]];
            sent.mockRestore();
            await client.query('SET LOCAL enable_seqscan = off');
            expect(JSON.stringify((await client.query(`EXPLAIN ${text}`, values)).rows)).toContain('idx_rsi_evidence_answer');
            await client.query('COMMIT');
            expect(await index()).toBe(1);
            await client.query(down);
            await client.query(down);
            expect(await index()).toBe(0);
        } finally { client.release(); }
        expect(await repo.guidanceOfAnswer('m-1', 'u2')).toEqual(['7']);
        await pool.query(`DELETE FROM rsi_evidence WHERE surface = 'chat'`);
    });

    it('마이그레이션은 다시 돌려도 행을 지우지 않고, 롤백은 증거 표만 걷는다', async () => {
        await pool.query(migration);
        expect(await evidence()).toHaveLength(2);
        for (const name of ['258_rsi_manual_rubrics', ...[...CITING].reverse()]) await pool.query(readFileSync(resolve(DB_DIR, `rollbacks/${name}.sql`), 'utf8'));
        await pool.query(rollback);
        await pool.query(rollback);
        const { rows } = await pool.query('SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1', [SCHEMA]);
        expect(rows.map((r) => r.table_name)).toEqual(['agent_task_steps', 'agent_tasks', 'rsi_collection_prefs', 'system_settings', 'users']);
    });
});
