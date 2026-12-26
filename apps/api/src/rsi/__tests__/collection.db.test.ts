/**
 * 신호 수집 끄기(254)와 고지(257), 근거를 잃은 지침의 감사 기록 — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip).
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';

const mockAudit = jest.fn();
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: mockAudit }) }));

import { applySettingsOverlay } from '../../config/env';
import { collectedSince, RsiCollectionRepository } from '../../data/repositories/rsi-collection-repository';
import { RsiEvidenceRepository } from '../../data/repositories/rsi-evidence-repository';
import { RsiPromotionRepository } from '../../data/repositories/rsi-promotion-repository';
import { SystemSettingsRepository } from '../../data/repositories/system-settings-repo';
import { sweepAgentTaskEvidence } from '../agent-task-evidence';
import { collectingSince } from '../collecting-since';
import { appendEvidence } from '../evidence-ledger';
import { createEvidenceTick } from '../evidence-scheduler';
import { purgeStored } from '../retention';
import { EVERYONE_SAW_NOTICE } from './helpers/notice-seen';

const CONN = process.env.TEST_DATABASE_URL;
const SCHEMA = `rsi_collection_${process.pid}`;
const sql = (name: string) => readFileSync(resolve(__dirname, '../../../../../db/migrations', name), 'utf8');
const hash = () => randomBytes(32).toString('hex');

(CONN ? describe : describe.skip)('신호 수집 끄기(254)', () => {
    let admin: Pool;
    let pool: Pool;
    let evidence: RsiEvidenceRepository;
    let collection: RsiCollectionRepository;

    const signal = (userId: string | null, ts?: Date) => appendEvidence([{
        surface: 'chat', signalType: 'tool_error', outcome: 'failure', scope: { type: 'task_type', id: 'chat' }, userId, ts, payload: { tool: 'web' },
    }], evidence);
    /** 고지를 본 적이 없는 사용자로 되돌린다 */
    const unseen = (userId: string) => pool.query('DELETE FROM rsi_collection_prefs WHERE user_id = $1', [userId]);
    const owners = async () => (await pool.query<{ user_id: string | null }>('SELECT user_id FROM rsi_evidence ORDER BY id')).rows.map((r) => r.user_id);
    const task = (id: string, userId: string | null, minutesAgo: number, startedMinutesAgo = minutesAgo) => pool.query(
        `INSERT INTO agent_tasks (id, user_id, goal, status, created_at, completed_at)
         VALUES ($1, $2, 'g', 'failed', NOW() - make_interval(mins => $4), NOW() - make_interval(mins => $3))`, [id, userId, minutesAgo, startedMinutesAgo]);
    const toolError = (taskId: string, tool: string, minutesAgo: number) => pool.query(
        `INSERT INTO agent_task_steps (task_id, step_number, step_type, tool_name, content, created_at) VALUES ($1, 1, 'tool_result', $2, 'Error: x', NOW() - make_interval(mins => $3))`, [taskId, tool, minutesAgo]);
    /** 이 사용자들의 증거에서 나온 지침 하나. 승격과 후보의 id 를 돌려준다 */
    const guidance = async (users: string[], stage: 'approved' | 'canary' | 'active' | 'demoted', canaryStage: string | null = null) => {
        const rubric = (await pool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash)
            VALUES ('chat', 'task_type', 'chat', 'b', 'c', 'd', '{e}', $1) RETURNING id`, [hash()])).rows[0].id;
        for (const user of users) await pool.query(`WITH e AS (INSERT INTO rsi_evidence (ts, user_id, surface, signal_type, outcome, scope_type, scope_id, hash)
            VALUES (NOW(), $2, 'chat', 'tool_error', 'failure', 'task_type', 'chat', $3) RETURNING id) INSERT INTO rsi_rubric_evidence SELECT $1, id FROM e`, [rubric, user, hash()]);
        const c = (await pool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, status, expires_at)
            VALUES ($1, 'prompt', 'chat', 'task_type', 'chat', '글', 'h', 'e', $2, $3, NOW() + INTERVAL '9 days') RETURNING id::text, candidate_hash`, [rubric, hash(), stage])).rows[0];
        const report = (await pool.query(`INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report) VALUES ($1, $2, 'pass', 2, 'r', '{}') RETURNING id`, [c.id, c.candidate_hash])).rows[0].id;
        const id = (await pool.query(`INSERT INTO rsi_promotions (candidate_id, gate_report_id, stage, canary_stage, approved_by) VALUES ($1, $2, $3, $4, 'root') RETURNING id::text`, [c.id, report, stage, canaryStage])).rows[0].id;
        return { id: id as string, candidate: c.id as string, hash: c.candidate_hash as string };
    };
    const applicable = async (userId: string) => (await new RsiPromotionRepository(pool).listApplicable({ surface: 'chat', userId, canaryStages: ['admin', 'opt_in', 'all'], limit: 50 })).map((g) => g.id);

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'user');
            CREATE TABLE agent_tasks (LIKE public.agent_tasks INCLUDING DEFAULTS); CREATE TABLE agent_task_steps (LIKE public.agent_task_steps INCLUDING DEFAULTS);
            CREATE TABLE system_settings (LIKE public.system_settings INCLUDING ALL);
            CREATE TABLE agent_feedback (LIKE public.agent_feedback INCLUDING DEFAULTS); CREATE TABLE message_feedback (LIKE public.message_feedback INCLUDING DEFAULTS);
            INSERT INTO system_settings (key, value, updated_at) VALUES ('RSI_ENABLED', 'true', NOW() - INTERVAL '30 days')`);
        for (const name of ['242_rsi_evidence', '243_rsi_rubrics', '244_rsi_holdout_ledger', '245_rsi_evaluations', '246_rsi_candidates', '247_rsi_rejections', '248_rsi_gate', '249_rsi_promotions', '253_rsi_canary_watch',
            // 두 번 적용해도 같고, 되돌린 뒤 다시 적용할 수 있다
            '254_rsi_collection_prefs', '254_rsi_collection_prefs', 'rollbacks/254_rsi_collection_prefs', '254_rsi_collection_prefs', '255_rsi_suggestions',
            '257_rsi_notice_seen', '257_rsi_notice_seen', 'rollbacks/257_rsi_notice_seen', '258_rsi_manual_rubrics', '258_rsi_manual_rubrics']) await pool.query(`BEGIN; ${sql(`${name}.sql`)}; COMMIT`);
        await pool.query(EVERYONE_SAW_NOTICE);
        evidence = new RsiEvidenceRepository(pool);
        collection = new RsiCollectionRepository(pool);
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(async () => {
        mockAudit.mockReset().mockResolvedValue(undefined);
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        await pool.query('TRUNCATE users, agent_feedback, message_feedback, agent_tasks, agent_task_steps, rsi_evidence, rsi_rubrics, rsi_candidates, rsi_promotions, rsi_gate_reports RESTART IDENTITY CASCADE');
        await pool.query(`INSERT INTO users VALUES ('root', 'admin'), ('off', 'user'), ('on', 'user')`);
    });
    afterEach(() => applySettingsOverlay({}));

    it('끄면 이미 모은 것을 지우고 새 것을 넣지 않는다 — 다른 사용자의 것은 그대로고, 사용자를 모르는 것은 처음부터 넣지 않는다', async () => {
        for (const user of ['off', 'on', 'off', null]) await signal(user);
        expect(await collection.turnOff('off')).toBe(2);
        expect(await signal('off')).toBe(0);
        expect(await signal('on')).toBe(1);
        expect(await owners()).toEqual(['on', 'on']);
        expect(await collection.get('off')).toMatchObject({ collecting: false });
        expect(await collection.get('on')).toMatchObject({ collecting: true });
    });

    describe('답변 반응의 학습 기록과 처리 정보', () => {
        const learned = (id: string, userId: string | null, daysAgo = 0) => pool.query(
            `INSERT INTO agent_feedback (id, agent_id, user_id, rating, query, response, created_at) VALUES ($1, 'a', $2, 1, '질문', '답', NOW() - make_interval(days => $3))`, [id, userId, daysAgo]);
        const reacted = (userId: string) => pool.query(
            `INSERT INTO message_feedback (message_id, session_id, user_id, signal, routing_metadata) VALUES ('m', 's', $1, 'thumbs_down', '{"model":"m"}')`, [userId]);
        const learnedIds = async () => (await pool.query<{ id: string }>('SELECT id FROM agent_feedback ORDER BY id')).rows.map((r) => r.id);
        const reactions = async () => (await pool.query('SELECT user_id, signal, routing_metadata FROM message_feedback ORDER BY user_id')).rows;

        it('끄면 그 사용자의 학습 기록과 처리 정보를 지운다 — 누른 반응과 다른 사용자의 것은 남는다', async () => {
            await learned('f-off', 'off'); await learned('f-on', 'on'); await reacted('off'); await reacted('on');
            await signal('off');
            expect(await collection.turnOff('off')).toBe(2);
            expect(await learnedIds()).toEqual(['f-on']);
            expect(await reactions()).toEqual([
                { user_id: 'off', signal: 'thumbs_down', routing_metadata: null }, { user_id: 'on', signal: 'thumbs_down', routing_metadata: { model: 'm' } }]);
        });

        it('이미 꺼 둔 사용자에게 남아 있던 것을 보존 정리가 지운다', async () => {
            await collection.turnOff('off');
            await learned('f-off', 'off'); await learned('f-on', 'on'); await reacted('off');
            expect(await purgeStored(pool)).toEqual([]);
            expect(await learnedIds()).toEqual(['f-on']);
            expect(await reactions()).toEqual([{ user_id: 'off', signal: 'thumbs_down', routing_metadata: null }]);
        });

        it('보존 기간이 지난 학습 기록은 신호 수집을 켠 적 없는 서버에서도 지운다', async () => {
            applySettingsOverlay({ RSI_ENABLED: 'false', RSI_EVIDENCE_RETENTION_DAYS: '30' });
            await learned('old', 'on', 31); await learned('old-unknown', null, 31); await learned('new', 'on', 29);
            await createEvidenceTick(() => pool)();
            expect(await learnedIds()).toEqual(['new']);
        });

        it('신호 수집을 켠 적 없는 서버에서도 이미 꺼 둔 사용자의 처리 정보를 지운다 — 학습 기록이 하나도 없어도', async () => {
            applySettingsOverlay({ RSI_ENABLED: 'false' });
            await collection.turnOff('off');
            await reacted('off'); await reacted('on');
            await createEvidenceTick(() => pool)();
            expect(await reactions()).toEqual([
                { user_id: 'off', signal: 'thumbs_down', routing_metadata: null }, { user_id: 'on', signal: 'thumbs_down', routing_metadata: { model: 'm' } }]);
        });
    });

    it('다시 켜면 그 뒤의 것만 모은다. 켜져 있는 것을 또 켜도 기준이 되는 때는 바뀌지 않는다', async () => {
        const before = await collection.get('on');
        await collection.turnOn('on');
        expect(await collection.get('on')).toEqual(before);
        await collection.turnOff('off');
        await collection.turnOn('off');
        const { changedAt } = await collection.get('off');
        await collection.turnOn('off');
        expect(await collection.get('off')).toMatchObject({ collecting: true, changedAt });
        expect(await signal('off', new Date(Date.now() - 60_000))).toBe(0);
        // 신호의 시각은 이 프로세스가, 켠 때는 DB 가 적는다 — 두 시계의 차이만큼 물려 둔다
        await pool.query(`UPDATE rsi_collection_prefs SET changed_at = changed_at - INTERVAL '5 seconds'`);
        expect(await signal('off')).toBe(1);
    });

    it('끈 사용자의 작업은 읽지도 세지도 않고, 꺼 둔 동안 시작한 작업은 다시 켠 뒤에 끝나도 옮기지 않는다', async () => {
        await task('t-on', 'on', 30);
        await task('t-off', 'off', 30);
        await collection.turnOff('off');
        expect((await evidence.listUnrecordedTerminalTasks({ since: new Date(0), lookbackHours: 24, limit: 10 })).map((t) => t.id)).toEqual(['t-on']);
        expect(await evidence.agentTaskCoverage(24)).toEqual({ terminal: 1, recorded: 0 });
        expect(await sweepAgentTaskEvidence(pool)).toBe(1);
        await collection.turnOn('off');
        await pool.query(`UPDATE rsi_collection_prefs SET changed_at = NOW() - INTERVAL '10 minutes' WHERE user_id = 'off'`);
        await task('t-across', 'off', 1, 20);
        await toolError('t-across', 'web', 5);
        await task('t-later', 'off', 1, 9);
        await toolError('t-later', 'after', 5);
        expect(await sweepAgentTaskEvidence(pool)).toBe(2);
        expect((await pool.query(`SELECT task_ref, masked_payload->>'tool' AS tool FROM rsi_evidence WHERE user_id = 'off' ORDER BY id`)).rows)
            .toEqual([{ task_ref: 't-later', tool: null }, { task_ref: 't-later', tool: 'after' }]);
        // 넣지 않을 작업은 읽지도 않는다 — 두면 회차마다 다시 읽는다
        expect(await evidence.listUnrecordedTerminalTasks({ since: new Date(0), lookbackHours: 24, limit: 10 })).toEqual([]);
        expect(await evidence.agentTaskCoverage(24)).toEqual({ terminal: 2, recorded: 2 });
    });

    it('끈 사용자는 시험 중인 지침을 받지 않는다 — 전체에 적용된 것은 받는다', async () => {
        const [active, everyone, opted, admins] = [await guidance(['on'], 'active'), await guidance(['on'], 'canary', 'all'), await guidance(['on'], 'canary', 'opt_in'), await guidance(['on'], 'canary', 'admin')];
        await pool.query(`INSERT INTO rsi_canary_opt_ins VALUES ('off')`);
        expect(await applicable('off')).toEqual([active.id, everyone.id, opted.id]);
        expect(await applicable('root')).toEqual([active.id, everyone.id, opted.id, admins.id]);
        for (const user of ['off', 'root']) {
            await collection.turnOff(user);
            expect(await applicable(user)).toEqual([active.id]);
            await collection.turnOn(user);
            expect((await applicable(user)).length).toBeGreaterThan(1);
        }
    });

    it('고지를 보지 않은 사용자의 신호는 채팅·작업·클라이언트 어느 길로도 넣지 않고, 본 뒤에 난 것부터 넣는다', async () => {
        await unseen('off');
        const upload = (minutesAgo: number) => appendEvidence([{
            surface: 'code_agent', signalType: 'tool_error', outcome: 'failure', source: 'client', scope: { type: 'agent', id: 'build' }, userId: 'off', ts: new Date(Date.now() - minutesAgo * 60_000), payload: {},
        }], evidence);
        await task('t-before', 'off', 30);
        expect([await signal('off'), await sweepAgentTaskEvidence(pool), await upload(0)]).toEqual([0, 0, 0]);
        // 주인을 모르는 작업은 읽지도 세지도 않는다
        await task('t-nobody', null, 1);
        expect([await signal(null), await sweepAgentTaskEvidence(pool)]).toEqual([0, 0]);
        expect(await evidence.agentTaskCoverage(24)).toEqual({ terminal: 0, recorded: 0 });

        await collection.markNoticeSeen('off');
        await pool.query(`UPDATE rsi_collection_prefs SET changed_at = NOW() - INTERVAL '10 minutes', notice_seen_at = NOW() - INTERVAL '10 minutes' WHERE user_id = 'off'`);
        await task('t-across', 'off', 1, 20);
        await task('t-after', 'off', 1, 5);
        expect([await signal('off', new Date(Date.now() - 20 * 60_000)), await signal('off')]).toEqual([0, 1]);
        expect([await upload(20), await upload(0)]).toEqual([0, 1]);
        expect(await sweepAgentTaskEvidence(pool)).toBe(1);
        expect((await pool.query(`SELECT DISTINCT task_ref FROM rsi_evidence WHERE surface = 'agent_task'`)).rows).toEqual([{ task_ref: 't-after' }]);
    });

    it('고지의 판이 오르면 다시 볼 때까지 멈춘다. 같은 판을 또 보아도 처음 본 때가 그대로이고, 꺼 둔 수집은 켜지지 않는다', async () => {
        const seen = await collection.get('on');
        await collection.markNoticeSeen('on');
        expect(await collection.get('on')).toEqual(seen);

        await pool.query(`UPDATE rsi_collection_prefs SET notice_version = notice_version - 1`);
        expect(collectedSince(await collection.get('on'))).toBeNull();
        expect(await signal('on')).toBe(0);
        await collection.markNoticeSeen('on');
        const again = await collection.get('on');
        expect(collectedSince(again)).toEqual(again.noticeSeenAt);
        expect(again.noticeSeenAt!.getTime()).toBeGreaterThan(seen.noticeSeenAt!.getTime());
        // 신호의 시각은 이 프로세스가, 본 때는 DB 가 적는다 — 두 시계의 차이만큼 물려 둔다
        await pool.query(`UPDATE rsi_collection_prefs SET notice_seen_at = notice_seen_at - INTERVAL '5 seconds'`);
        expect([await signal('on', new Date(Date.now() - 60_000)), await signal('on')]).toEqual([0, 1]);

        await collection.turnOff('off');
        await collection.markNoticeSeen('off');
        expect(collectedSince(await collection.get('off'))).toBeNull();
        expect(await signal('off')).toBe(0);
    });

    it('고지를 보지 않은 사용자는 관리자와 참여자라도 시험 중인 지침을 받지 않고, 전체에 적용된 것은 받는다', async () => {
        const [active] = [await guidance(['on'], 'active'), await guidance(['on'], 'canary', 'all'), await guidance(['on'], 'canary', 'opt_in'), await guidance(['on'], 'canary', 'admin')];
        await pool.query(`INSERT INTO rsi_canary_opt_ins VALUES ('off')`);
        for (const user of ['off', 'root']) {
            await unseen(user);
            expect(await applicable(user)).toEqual([active.id]);
            await collection.markNoticeSeen(user);
            expect((await applicable(user)).length).toBeGreaterThan(1);
        }
    });

    it('끄는 순간에 들어간 신호는 보존 정리가 지운다', async () => {
        await collection.turnOff('off');
        await pool.query(`INSERT INTO rsi_evidence (ts, user_id, surface, signal_type, outcome, scope_type, scope_id, hash) VALUES (NOW(), 'off', 'chat', 'tool_error', 'failure', 'task_type', 'chat', $1)`, [hash()]);
        await signal('on');
        await purgeStored(pool);
        expect(await owners()).toEqual(['on']);
    });

    it.each<[string, (user: string) => Promise<unknown>]>([
        ['수집을 끄면', (user) => collection.turnOff(user)],
        ['계정이 지워지면', (user) => pool.query('DELETE FROM users WHERE id = $1', [user])],
    ])('%s 그 사람의 신호만으로 만든 지침은 내려가고 알림이 간다. 승인·판정·이력은 남고, 누구의 것이었는지는 어디에도 적지 않는다', async (_name, leave) => {
        const [lost, approved, ended] = [await guidance(['off'], 'canary', 'admin'), await guidance(['off'], 'approved'), await guidance(['off'], 'demoted')];
        const kept = await guidance(['off', 'on'], 'active');
        const never = (await pool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, status, expires_at)
            SELECT rubric_id, kind, surface, scope_type, scope_id, '다른 글', hypothesis, editor_id, $2, 'draft', expires_at FROM rsi_candidates WHERE id = $1 RETURNING id::text`, [ended.candidate, hash()])).rows[0].id;
        await leave('off');
        await purgeStored(pool);

        const { rows } = await pool.query(`SELECT p.id::text, p.stage, c.status, r.status AS rubric, p.history -> -1 AS last FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id
            JOIN rsi_rubrics r ON r.id = c.rubric_id JOIN rsi_gate_reports g ON g.id = p.gate_report_id ORDER BY p.id`);
        const withdrawn = { stage: 'demoted', status: 'expired', rubric: 'retired', last: expect.objectContaining({ stage: 'demoted', by: 'system:retention', reasons: ['evidence_withdrawn'] }) };
        expect(rows).toEqual([
            { id: lost.id, ...withdrawn }, { id: approved.id, ...withdrawn },
            expect.objectContaining({ id: ended.id, stage: 'demoted', status: 'demoted', rubric: 'retired' }), expect.objectContaining({ id: kept.id, stage: 'active', status: 'active', rubric: 'draft' }),
        ]);
        expect((await pool.query('SELECT 1 FROM rsi_candidates WHERE id = $1', [never])).rows).toEqual([]);
        expect((await pool.query('SELECT 1 FROM rsi_rejections')).rows).toEqual([]);
        expect(await applicable('root')).toEqual([kept.id]);
        expect(mockAudit.mock.calls.map(([e]) => [e.action, e.resourceId, e.details.from])).toEqual([
            ['rsi.candidate_demoted', lost.candidate, 'canary:admin'], ['rsi.candidate_demoted', approved.candidate, 'approved'],
        ]);
        expect(mockAudit.mock.calls[0][0].details).toMatchObject({ by: 'system:retention', reasons: ['evidence_withdrawn'], step: 'demoted' });
        expect(JSON.stringify([rows, mockAudit.mock.calls])).not.toContain('"off"');
        // 다음 회차에는 남길 것이 없다
        await purgeStored(pool);
        expect(mockAudit).toHaveBeenCalledTimes(2);
    });

    it('근거를 잃은 지침의 글은 다시 제안될 수 있다 — 같은 루브릭과 같은 후보가 새로 들어간다', async () => {
        const lost = await guidance(['off'], 'active');
        const rubric = (await pool.query('SELECT content_hash FROM rsi_rubrics')).rows[0].content_hash;
        await collection.turnOff('off');
        await purgeStored(pool);
        const hashes = (await pool.query(`SELECT r.content_hash, c.candidate_hash FROM rsi_rubrics r JOIN rsi_candidates c ON c.rubric_id = r.id`)).rows[0];
        expect([hashes.content_hash === rubric, hashes.candidate_hash === lost.hash]).toEqual([false, false]);
    });

    it('보존 일수가 지난 신호는 승인됐거나 적용 중인 지침의 근거만 남는다. 끝난 지침은 기록만 남고, 승인되지 않은 루브릭과 후보는 함께 지워진다', async () => {
        const [ended, live, approved] = [await guidance(['on'], 'demoted'), await guidance(['on'], 'active'), await guidance(['on'], 'approved')];
        // 신호를 인용한 초안과, 그 초안에서 나와 결정을 기다리는 후보
        const draft = await guidance(['on'], 'demoted');
        await pool.query(`DELETE FROM rsi_promotions WHERE id = $1`, [draft.id]);
        await pool.query(`UPDATE rsi_candidates SET status = 'gated' WHERE id = $1`, [draft.candidate]);
        await pool.query(`UPDATE rsi_evidence SET recorded_at = NOW() - INTERVAL '91 days'`);
        await signal('on');
        expect(await purgeStored(pool)).toEqual([]);
        expect((await pool.query(`SELECT p.id::text, (SELECT COUNT(*)::int FROM rsi_rubric_evidence l WHERE l.rubric_id = c.rubric_id) AS cited, r.status
            FROM rsi_candidates c LEFT JOIN rsi_promotions p ON p.candidate_id = c.id JOIN rsi_rubrics r ON r.id = c.rubric_id ORDER BY c.id`)).rows)
            .toEqual([{ id: ended.id, cited: 0, status: 'retired' }, { id: live.id, cited: 1, status: 'draft' }, { id: approved.id, cited: 1, status: 'draft' }]);
        expect(await owners()).toEqual(['on', 'on', 'on']);
        expect((await pool.query('SELECT 1 FROM rsi_rubrics')).rows).toHaveLength(3);
        expect(mockAudit).not.toHaveBeenCalled();
    });

    it('근거를 잃은 지침은 내렸다고 적기 전에도 아무에게도 실리지 않는다 — 기록은 다음으로 미룰 수 있다', async () => {
        const [lost, kept] = [await guidance(['off'], 'active'), await guidance(['off', 'on'], 'active')];
        expect(await applicable('root')).toEqual([lost.id, kept.id]);
        await collection.turnOff('off');
        expect(await applicable('root')).toEqual([kept.id]);
        const stage = async () => (await pool.query('SELECT stage FROM rsi_promotions WHERE id = $1', [lost.id])).rows[0].stage;
        expect(await purgeStored(pool, { withdraw: false })).toEqual([]);
        expect([await stage(), mockAudit.mock.calls.length, await applicable('root')]).toEqual(['active', 0, [kept.id]]);
        expect(await purgeStored(pool)).toEqual([]);
        expect([await stage(), mockAudit.mock.calls.length]).toEqual(['demoted', 1]);
    });

    it('여러 단계가 실패해도 나머지는 하고, 실패한 단계를 돌려준다', async () => {
        const lost = [await guidance(['off'], 'active'), await guidance(['off'], 'active')];
        await collection.turnOff('off');
        await signal('on');
        await pool.query(`UPDATE rsi_evidence SET recorded_at = NOW() - INTERVAL '91 days'`);
        const run = (refuse: RegExp): Promise<string[]> => {
            const broken = Object.create(pool) as Pool;
            broken.query = ((sql: string, params?: unknown[]) => (refuse.test(sql) ? Promise.reject(new Error('db')) : pool.query(sql, params))) as Pool['query'];
            return purgeStored(broken);
        };
        expect(await run(/WITH turned_off AS|expires_at <= NOW\(\)|DELETE FROM rsi_suggestions/)).toEqual(['수집을 끈 사용자의 신호 삭제', '후보 만료·삭제', '정리 제안 삭제']);
        expect(await owners()).toEqual([]);
        expect((await pool.query('SELECT stage FROM rsi_promotions')).rows).toEqual(lost.map(() => ({ stage: 'demoted' })));
        expect(await purgeStored(pool)).toEqual([]);
    });

    it('수집 설정을 같은 값으로 다시 저장해도 모으기 시작한 때는 그대로다. 껐다 켜면 그때부터다', async () => {
        const settings = new SystemSettingsRepository(pool);
        const read = async () => (await pool.query(`SELECT updated_at, updated_by FROM system_settings WHERE key = 'RSI_ENABLED'`)).rows[0];
        await settings.upsert('RSI_ENABLED', 'false', false, 'root');
        await settings.upsert('RSI_ENABLED', 'true', false, 'root');
        const [since, row] = [await collectingSince(pool), await read()];
        await settings.upsert('RSI_ENABLED', 'true', false, 'on');
        expect([await collectingSince(pool), await read()]).toEqual([since, row]);
        await settings.upsert('RSI_ENABLED', 'false', false, 'on');
        await settings.upsert('RSI_ENABLED', 'true', false, 'on');
        expect((await collectingSince(pool)).getTime()).toBeGreaterThan(since.getTime());
        expect((await read()).updated_by).toBe('on');
    });

    it('지워진 관리자 계정의 id 는 승인·이력·정리 결정·다시 재기에서 비운다. 주기 작업의 이름과 남아 있는 관리자는 그대로다', async () => {
        const { id } = await guidance(['on'], 'active');
        await pool.query(`INSERT INTO users VALUES ('gone', 'admin')`);
        const step = (by: string) => ({ stage: 'canary', by, at: '2026-12-01T00:00:00Z', reason: '넓힘' });
        await pool.query('UPDATE rsi_promotions SET approved_by = $2, history = $3 WHERE id = $1', [id, 'gone', JSON.stringify(['gone', 'root', 'system:canary'].map(step))]);
        await pool.query(`UPDATE rsi_gate_reports SET report = '{"remeasured":{"candidate_id":"9","by":"gone","reason":"판이 바뀜"}}'`);
        await purgeStored(pool);
        const read = async () => (await pool.query('SELECT approved_by, history FROM rsi_promotions')).rows[0];
        const remeasured = async () => (await pool.query('SELECT report FROM rsi_gate_reports')).rows[0].report.remeasured;
        expect(await remeasured()).toMatchObject({ by: 'gone' });
        expect((await read()).approved_by).toBe('gone');
        await pool.query(`DELETE FROM users WHERE id = 'gone'`);
        for (let i = 0; i < 2; i++) await purgeStored(pool);
        expect(await read()).toEqual({ approved_by: 'deleted-account', history: ['deleted-account', 'root', 'system:canary'].map(step) });
        expect(await remeasured()).toEqual({ candidate_id: '9', by: 'deleted-account', reason: '판이 바뀜' });
    });

    it('감사 기록에 실패해도 정리는 끝까지 한다', async () => {
        mockAudit.mockRejectedValue(new Error('db'));
        for (let i = 0; i < 2; i++) await guidance(['off'], 'active');
        await collection.turnOff('off');
        await signal('on');
        await pool.query(`UPDATE rsi_evidence SET recorded_at = NOW() - INTERVAL '91 days'`);
        expect(await purgeStored(pool)).toEqual([]);
        expect(mockAudit).toHaveBeenCalledTimes(2);
        expect(await owners()).toEqual([]);
    });
});
