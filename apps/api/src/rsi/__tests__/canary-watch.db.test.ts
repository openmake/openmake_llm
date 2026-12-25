/**
 * 카나리 감시의 집계와 자동 강등(253) — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip). 규칙 자체는 canary-rules.test.ts 가 본다.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';

const mockAudit = jest.fn();
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: mockAudit }) }));

import { applySettingsOverlay } from '../../config/env';
import { RSI_CANARY_WATCH } from '../../config/rsi';
import { RsiPromotionRepository } from '../../data/repositories/rsi-promotion-repository';
import { RsiCanaryWatchRepository } from '../../data/repositories/rsi-canary-watch-repository';
import { RsiRejectionRepository } from '../../data/repositories/rsi-rejection-repository';
import { publicObserved, type Observed } from '../canary-rules';
import { watchCanaries } from '../canary-watch';
import * as killSwitch from '../kill-switch';
import { advancePromotion, demotePromotion, resumePromotion } from '../promotion';
import { EVERYONE_SAW_NOTICE } from './helpers/notice-seen';

const CONN = process.env.TEST_DATABASE_URL;
const SCHEMA = `rsi_canary_${process.pid}`;
const DB = resolve(__dirname, '../../../../../db/migrations');
const sql = (name: string) => readFileSync(resolve(DB, name), 'utf8');
const hash = () => randomBytes(32).toString('hex');
const SCOPE = 'sandbox:interactive';
type Surface = 'agent_task' | 'chat' | 'code_agent';

(CONN ? describe : describe.skip)('카나리 감시(253)', () => {
    let admin: Pool;
    let pool: Pool;
    let seq = 0;

    /** 승인된 후보를 카나리의 첫 단계에 둔다. 단계에 들어온 때는 하루 전이다 */
    const canary = async (over: { surface?: Surface; scopeType?: string; scopeId?: string } = {}): Promise<{ id: string; candidate: string }> => {
        const { surface = 'agent_task', scopeType = 'task_type', scopeId = SCOPE } = over;
        const rubric = (await pool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash)
            VALUES ($1, 'task_type', 's', 'b', 'c', 'd', '{e}', $2) RETURNING id`, [surface, hash()])).rows[0].id;
        // 근거가 없는 지침은 실리지 않는다 — 감시가 세지 않는 오래된 신호 하나를 근거로 둔다
        await pool.query(`WITH e AS (INSERT INTO rsi_evidence (ts, surface, signal_type, outcome, scope_type, scope_id, hash)
            VALUES (NOW() - INTERVAL '60 days', $2, 'tool_error', 'failure', 'task_type', 's', $3) RETURNING id) INSERT INTO rsi_rubric_evidence SELECT $1, id FROM e`, [rubric, surface, hash()]);
        const c = (await pool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, status, expires_at)
            VALUES ($1, 'prompt', $2, $3, $4, '글', 'h', 'e', $5, 'canary', NOW() + INTERVAL '1 day') RETURNING id::text, candidate_hash`, [rubric, surface, scopeType, scopeId, hash()])).rows[0];
        const report = (await pool.query(`INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report) VALUES ($1, $2, 'pass', 2, 'r', '{}') RETURNING id`, [c.id, c.candidate_hash])).rows[0].id;
        const id = (await pool.query(`INSERT INTO rsi_promotions (candidate_id, gate_report_id, stage, canary_stage, approved_by, stage_changed_at, history)
            VALUES ($1, $2, 'canary', 'admin', 'root', NOW() - INTERVAL '1 day', jsonb_build_array(jsonb_build_object('stage', 'approved', 'by', 'root', 'at', NOW() - INTERVAL '2 days'),
                jsonb_build_object('stage', 'canary', 'canary_stage', 'admin', 'by', 'root', 'at', NOW() - INTERVAL '1 day'))) RETURNING id::text`, [c.id, report])).rows[0].id;
        return { id, candidate: c.id };
    };
    /** 끝난 일 n 건. guided 를 주면 그 지침이 실린 것이다 */
    const ends = async (n: number, over: {
        guided?: string; outcome?: string; surface?: Surface; ago?: string; scopeId?: string; model?: string; agent?: string; tokens?: number; denied?: boolean; policy?: string; user?: string; source?: string; session?: string;
    } = {}): Promise<void> => {
        const { guided, outcome = 'success', surface = 'agent_task', ago = '1 hour', scopeId = SCOPE, model = 'm', agent = null, tokens = 1000, denied = false, policy, user = 'root', source = 'server', session } = over;
        for (let i = 0; i < n; i++) {
            const ref = session ?? `t${++seq}`;
            const payload = { ...(guided ? { guidance_ids: [guided, '999'] } : {}), ...(session ? { question: i } : {}) };
            const insert = (signal: string, result: string, body: object) => pool.query(
                `INSERT INTO rsi_evidence (ts, user_id, surface, source, signal_type, outcome, scope_type, scope_id, agent_id, model_id, task_ref, masked_payload, hash)
                 VALUES (NOW() - $1::interval, $2, $3, $4, $5, $6, 'task_type', $7, $8, $9, $10, $11, $12)`, [ago, user, surface, source, signal, result, scopeId, agent, model, ref, body, hash()]);
            // 채팅의 정상 턴은 지침이 실렸을 때만 증거로 남는다
            if (surface !== 'chat' || guided || outcome !== 'success') await insert('task_outcome', outcome, payload);
            if (denied) await insert('approval_denied', 'denied', { ...(session ? { question: i } : {}), tool: 'bash' });
            if (policy) await insert('tool_error', 'denied', { ...(session ? { question: i } : {}), tool: 'web_fetch', policy });
            if (surface === 'agent_task') await pool.query('INSERT INTO agent_tasks (id, total_tokens) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ref, tokens]);
            if (surface === 'chat') await pool.query(`INSERT INTO chat_requests (request_id, started_at, status, model, input_tokens, output_tokens, user_id) VALUES ($1, NOW() - $2::interval, $3, $4, $5, 0, $6)`,
                [ref, ago, { success: 'ok', cancelled: 'aborted' }[outcome] ?? 'error', model, tokens, user]);
        }
    };
    const observedOf = async (id: string) => (await pool.query<{ observed: Observed | null }>('SELECT observed FROM rsi_promotions WHERE id = $1', [id])).rows[0].observed;
    const stageOf = async (id: string) => (await pool.query('SELECT stage FROM rsi_promotions WHERE id = $1', [id])).rows[0].stage;
    const seenByRoot = async () => (await new RsiPromotionRepository(pool).listApplicable({ surface: 'agent_task', userId: 'root', canaryStages: ['admin', 'opt_in', 'all'], limit: 10 })).map((g) => g.id);
    const alerts = () => mockAudit.mock.calls.map(([e]) => [e.action, e.details.by, e.details.step]);
    /** 기준선을 다시 세게 한다 */
    const forgetBaseline = () => pool.query(`UPDATE rsi_promotions SET observed = jsonb_set(observed, '{baseline_at}', to_jsonb((NOW() - INTERVAL '1 day')::text))`);

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'user'); CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, total_tokens INTEGER)`);
        for (const name of ['142_chat_requests', '242_rsi_evidence', '243_rsi_rubrics', '246_rsi_candidates', '247_rsi_rejections', '248_rsi_gate', '249_rsi_promotions']) await pool.query(sql(`${name}.sql`));
        // 두 번 적용해도 같고, 되돌린 뒤 다시 적용할 수 있다
        for (const name of ['253_rsi_canary_watch.sql', '253_rsi_canary_watch.sql', 'rollbacks/253_rsi_canary_watch.sql', '253_rsi_canary_watch.sql', '254_rsi_collection_prefs.sql', '255_rsi_suggestions.sql', '258_rsi_manual_rubrics.sql']) await pool.query(`BEGIN; ${sql(name)}; COMMIT`);
        await pool.query(EVERYONE_SAW_NOTICE);
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(async () => {
        mockAudit.mockReset().mockResolvedValue(undefined);
        jest.spyOn(killSwitch, 'assertKillSwitchReleased').mockResolvedValue(undefined);
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        await pool.query('TRUNCATE users, agent_tasks, chat_requests, rsi_evidence, rsi_rubrics, rsi_candidates, rsi_rejections, rsi_promotions, rsi_gate_reports, rsi_canary_opt_ins RESTART IDENTITY CASCADE');
        await pool.query(`INSERT INTO users VALUES ('root', 'admin'), ('member', 'user'), ('other', 'user')`);
    });
    afterEach(() => applySettingsOverlay({}));

    it('지침이 실린 일이 없으면 아무것도 적지 않고, 모이는 동안에는 견주지 않는다', async () => {
        const { id } = await canary();
        await ends(45, { ago: '3 days' });
        expect([await watchCanaries(pool), await observedOf(id)]).toEqual([0, null]);
        await ends(39, { guided: id, outcome: 'failure' });
        expect(await watchCanaries(pool)).toBe(0);
        expect(publicObserved(await observedOf(id))).toMatchObject({ state: 'collecting', samples: 39, success_rate: 0, baseline: { samples: 45, success_rate: 1, denial_rate: 0, avg_tokens: 1000 }, violations: [] });
        expect(await stageOf(id)).toBe('canary');
    });

    it('지침이 실린 답에 달린 좋아요·싫어요를 세어 보인다 — 많아도 그것만으로는 내리지 않는다', async () => {
        const { id } = await canary({ surface: 'chat' });
        const rate = (answer: string, signal: string, ids: readonly string[] | null, ago = '1 hour') => pool.query(
            `INSERT INTO rsi_evidence (ts, recorded_at, user_id, surface, signal_type, outcome, scope_type, scope_id, task_ref, masked_payload, hash)
             VALUES (NOW() - $1::interval, NOW() - $1::interval, 'root', 'chat', 'user_feedback', $2, 'task_type', $3, $4, $5, $6)`,
            [ago, signal === 'thumbs_up' ? 'success' : 'failure', SCOPE, answer, { signal, ...(ids ? { answered_with: ids } : {}) }, hash()]);
        await ends(3, { guided: id, surface: 'chat' });
        for (let i = 0; i < 50; i++) await rate(`m${i}`, 'thumbs_down', [id, '999']);
        await rate('m0', 'thumbs_down', [id]);
        await rate('m1', 'thumbs_up', [id]);
        await rate('m1', 'regenerate', [id]);
        // 다른 지침이 실린 답, 지침이 없던 답, 지금 단계에 들어오기 전의 것
        await rate('x1', 'thumbs_down', ['999']);
        await rate('x2', 'thumbs_down', null);
        await rate('x3', 'thumbs_down', [id], '2 days');
        expect(await watchCanaries(pool)).toBe(0);
        expect(publicObserved(await observedOf(id))).toMatchObject({ state: 'collecting', samples: 3, liked: 1, disliked: 50, violations: [] });
        expect(await stageOf(id)).toBe('canary');
    });

    it('성공률이 떨어지면 내리고, 원장에 남기고, 한 번만 알린다', async () => {
        const { id, candidate } = await canary();
        await ends(60, { ago: '3 days' });
        await ends(32, { guided: id });
        await ends(8, { guided: id, outcome: 'timeout' });
        // 두 프로세스가 같이 돌아도 알림은 하나다
        const demoted = await Promise.all([watchCanaries(pool), watchCanaries(pool)]);
        expect(demoted.reduce((a, b) => a + b)).toBe(1);
        expect(await watchCanaries(pool)).toBe(0);
        expect(await stageOf(id)).toBe('demoted');
        expect(await observedOf(id)).toMatchObject({ state: 'breached', violations: ['success_drop'], success_rate: 0.8 });
        const [entry] = await new RsiRejectionRepository(pool).list(5);
        expect(entry).toMatchObject({ stage: 'canary', reasons: ['success_drop'], gate_snapshot: { promotion: id, note: expect.stringContaining('100.0% 에서 80.0%') } });
        expect((await pool.query(`SELECT history->-1 AS last FROM rsi_promotions`)).rows[0].last).toMatchObject({ stage: 'demoted', by: 'system:canary', reason: entry.gate_snapshot.note, reasons: ['success_drop'], observed: { violations: ['success_drop'], samples: expect.any(Number), baseline: { success_rate: expect.any(Number) } } });
        expect(mockAudit).toHaveBeenCalledTimes(1);
        expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'rsi.candidate_demoted', resourceId: candidate, details: expect.objectContaining({ by: 'system:canary', reasons: ['success_drop'], from: 'canary:admin', step: 'demoted' }),
        }));
    });

    it('거부율과 토큰도 견주고, 사용자가 멈춘 것과 까닭을 모르는 것은 성공률에서 뺀다', async () => {
        const [denials, tokens, stopped] = [await canary(), await canary(), await canary()];
        await ends(40, { ago: '3 days' });
        await ends(32, { guided: denials.id });
        await ends(8, { guided: denials.id, denied: true });
        await ends(40, { guided: tokens.id, tokens: 1500 });
        await ends(40, { guided: stopped.id });
        await ends(20, { guided: stopped.id, outcome: 'cancelled' });
        await ends(5, { guided: stopped.id, outcome: 'unknown' });
        expect(await watchCanaries(pool)).toBe(2);
        expect((await observedOf(denials.id))?.violations).toEqual(['denial_rise']);
        expect((await observedOf(tokens.id))?.violations).toEqual(['tokens_rise']);
        expect(await observedOf(stopped.id)).toMatchObject({ state: 'ok', samples: 40, success_rate: 1 });
    });

    it('안전 규칙에 막힌 호출은 한 건이면 멈춘다. 같은 도구 거절이라도 안전과 무관한 것과, 지침 없는 일에서 난 것은 아니다', async () => {
        const { id } = await canary();
        for (const policy of ['role', 'egress', 'circuit', 'hook']) await ends(1, { guided: id, policy });
        await ends(1, { policy: 'ssrf' });
        expect(await watchCanaries(pool)).toBe(0);
        expect(await observedOf(id)).toMatchObject({ state: 'collecting', safety_events: 0 });
        // 단계를 옮기기 전에 난 것이 늦게 기록돼도 놓치지 않는다
        await ends(1, { guided: id, policy: 'args', ago: '26 hours' });
        expect([await stageOf(id), await seenByRoot()]).toEqual(['canary', [id]]);
        // 두 프로세스가 같이 돌고 다음 회차가 또 와도 알림은 하나고, 원장에는 남지 않는다
        await Promise.all([watchCanaries(pool), watchCanaries(pool)]);
        expect(await watchCanaries(pool)).toBe(0);
        expect(await observedOf(id)).toMatchObject({ state: 'breached', violations: ['safety_event'], safety_events: 1, safety_users: 1 });
        expect([await stageOf(id), await seenByRoot()]).toEqual(['canary', []]);
        expect(alerts()).toEqual([['rsi.candidate_paused', 'system:canary', 'canary:admin']]);
        expect(await new RsiRejectionRepository(pool).list(5)).toEqual([]);
    });

    it('멈춘 것은 관리자만 재개하고, 재개하면 그때까지의 안전 이벤트는 다시 세지 않는다. 새로 나면 다시 멈춘다', async () => {
        const { id } = await canary();
        await ends(1, { guided: id, policy: 'ssrf' });
        await watchCanaries(pool);
        await expect(advancePromotion(pool, { id, by: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        await expect(resumePromotion(pool, { id, by: 'member' })).rejects.toMatchObject({ statusCode: 409 });
        await resumePromotion(pool, { id, by: 'root', reason: '사용자의 요청 탓' });
        await expect(resumePromotion(pool, { id, by: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        expect(await seenByRoot()).toEqual([id]);
        await watchCanaries(pool);
        expect(await observedOf(id)).toMatchObject({ state: 'collecting', safety_events: 0, violations: [] });
        expect(await seenByRoot()).toEqual([id]);
        await ends(1, { guided: id, policy: 'args', user: 'member' });
        await watchCanaries(pool);
        expect([await seenByRoot(), alerts().length]).toEqual([[], 2]);
        const { history } = (await pool.query('SELECT history FROM rsi_promotions')).rows[0];
        // 멈춘 때의 수치는 그 뒤에 다시 센 것으로 바뀌지 않는다. 없는 비율도 null 로 남는다
        expect(history[2]).toMatchObject({ reasons: ['safety_event'], observed: { safety_events: 1, violations: ['safety_event'], baseline: null } });
        expect(history[2].observed).not.toHaveProperty('baseline_tally');
        expect(history.slice(2).map((h: { event: string; by: string; canary_stage: string; reason: string }) => [h.event, h.by, h.canary_stage])).toEqual([['paused', 'system:canary', 'admin'], ['resumed', 'root', 'admin'], ['paused', 'system:canary', 'admin']]);
    });

    it('본 때를 마이크로초까지 적는다 — 같은 밀리초에 먼저 기록된 안전 이벤트를 재개한 뒤 다시 세지 않는다', async () => {
        const { id } = await canary();
        await ends(1, { guided: id, policy: 'ssrf' });
        await watchCanaries(pool);
        expect((await observedOf(id))?.observed_at).toMatch(/\.\d{6}Z$/);
        await pool.query(`UPDATE rsi_promotions SET observed = jsonb_set(observed, '{observed_at}', '"2026-12-01T00:00:00.123700Z"')`);
        await pool.query(`UPDATE rsi_evidence SET recorded_at = '2026-12-01T00:00:00.123400Z'`);
        await resumePromotion(pool, { id, by: 'root' });
        await watchCanaries(pool);
        expect(await observedOf(id)).toMatchObject({ state: 'collecting', safety_events: 0 });
        await pool.query(`UPDATE rsi_evidence SET recorded_at = '2026-12-01T00:00:00.123800Z'`);
        await watchCanaries(pool);
        expect(await observedOf(id)).toMatchObject({ state: 'breached', safety_events: 1 });
    });

    it('안전 이벤트가 서로 다른 사용자 둘에게서 났으면 내린다 — 멈춰 둔 사이에 늦게 기록된 것도 본다', async () => {
        const { id } = await canary();
        await ends(3, { guided: id, policy: 'ssrf' });
        expect(await watchCanaries(pool)).toBe(0);
        await ends(1, { guided: id, policy: 'ssrf', user: 'member', ago: '2 hours' });
        expect(await watchCanaries(pool)).toBe(1);
        expect(alerts().map(([action]) => action)).toEqual(['rsi.candidate_paused', 'rsi.candidate_demoted']);
        expect((await pool.query('SELECT stage, paused_at FROM rsi_promotions')).rows).toEqual([{ stage: 'demoted', paused_at: null }]);
        expect((await new RsiRejectionRepository(pool).list(5)).map((r) => [r.stage, r.reasons, r.gate_snapshot.note])).toEqual([['canary', ['safety_event'], expect.stringContaining('4건(사용자 2명)')]]);
    });

    it('기준선은 지금 단계의 대상이 지침 없이 한 일만 센다. 단계가 넓어지면 넓어진 대상으로 다시 센다', async () => {
        const { id } = await canary();
        await ends(45, { ago: '3 days', outcome: 'failure' });
        await ends(60, { ago: '3 days', user: 'member' });
        await ends(40, { ago: '3 days', user: 'other' });
        await ends(40, { guided: id, outcome: 'failure' });
        // 관리자의 성공률은 원래 낮다 — 전체와 견줬다면 내렸을 것이다
        expect(await watchCanaries(pool)).toBe(0);
        expect(await observedOf(id)).toMatchObject({ state: 'ok', audience: 'admin', baseline: { samples: 45, success_rate: 0 } });
        await pool.query(`INSERT INTO rsi_canary_opt_ins VALUES ('member')`);
        await pool.query(`UPDATE rsi_promotions SET canary_stage = 'opt_in', stage_changed_at = NOW()`);
        await ends(5, { guided: id, user: 'member', ago: '-1 minute' });
        await watchCanaries(pool);
        expect(await observedOf(id)).toMatchObject({ audience: 'opt_in', samples: 5, baseline: { samples: 105 } });
    });

    it('되돌리면 멈춰 둔 지침은 승인된 단계로 물러나 아무에게도 실리지 않는다', async () => {
        const [paused, running] = [await canary(), await canary()];
        await ends(1, { guided: paused.id, policy: 'ssrf' });
        await watchCanaries(pool);
        await pool.query(`BEGIN; ${sql('rollbacks/253_rsi_canary_watch.sql')}; COMMIT`);
        expect((await pool.query(`SELECT p.stage, p.canary_stage, c.status FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id ORDER BY p.id`)).rows)
            .toEqual([{ stage: 'approved', canary_stage: null, status: 'approved' }, { stage: 'canary', canary_stage: 'admin', status: 'canary' }]);
        await pool.query(`BEGIN; ${sql('253_rsi_canary_watch.sql')}; COMMIT`);
        expect(await seenByRoot()).toEqual([running.id]);
    });

    it('비율은 지금 단계에 들어온 뒤의 것만, 최근 것만 센다. 기준선은 다른 범위와 너무 오래된 것을 뺀다', async () => {
        const { id } = await canary();
        await ends(20, { guided: id, outcome: 'failure', ago: '25 hours' });
        await ends(3, { guided: id });
        await ends(21, { ago: '3 days' });
        await ends(30, { outcome: 'failure', scopeId: 'local:interactive', ago: '3 days' });
        await ends(30, { outcome: 'failure', ago: '32 days' });
        expect(await watchCanaries(pool)).toBe(0);
        expect(await observedOf(id)).toMatchObject({ samples: 3, success_rate: 1, baseline: { samples: 21, success_rate: 1 } });
        await pool.query(`UPDATE rsi_promotions SET stage_changed_at = NOW() - INTERVAL '40 days'`);
        await pool.query(`UPDATE rsi_evidence SET ts = NOW() - INTERVAL '15 days' WHERE masked_payload ? 'guidance_ids' AND outcome = 'failure'`);
        await watchCanaries(pool);
        expect(await observedOf(id)).toMatchObject({ samples: 3 });
    });

    it('기준선은 한 시간 동안 다시 쓰고, 옛 기록이 지워져 모자라면 앞서 센 것을 지킨다', async () => {
        const { id } = await canary();
        await ends(30, { ago: '3 days' });
        await ends(20, { guided: id });
        const count = jest.spyOn(RsiCanaryWatchRepository.prototype, 'tallyBaseline');
        for (let i = 0; i < 2; i++) await watchCanaries(pool);
        expect(count).toHaveBeenCalledTimes(1);
        await pool.query(`DELETE FROM rsi_evidence WHERE NOT masked_payload ? 'guidance_ids'`);
        await forgetBaseline();
        await watchCanaries(pool);
        expect(count).toHaveBeenCalledTimes(2);
        expect((await observedOf(id))?.baseline).toMatchObject({ samples: 30 });
        await ends(40, { ago: '2 days', outcome: 'failure' });
        await forgetBaseline();
        await watchCanaries(pool);
        expect((await observedOf(id))?.baseline).toMatchObject({ samples: 40, success_rate: 0 });
        expect(RSI_CANARY_WATCH.BASELINE_REFRESH_MS).toBe(3_600_000);
        count.mockRestore();
    });

    it('채팅의 기준선은 요청 기록에서 센다 — 증거를 모으기 전의 요청은 빼고, 모델군 범위는 그 모델만', async () => {
        const all = await canary({ surface: 'chat', scopeId: 'chat' });
        const family = await canary({ surface: 'chat', scopeType: 'model', scopeId: 'qwen3' });
        await ends(5, { surface: 'chat', ago: '5 days' });
        await pool.query(`INSERT INTO rsi_evidence (ts, recorded_at, surface, signal_type, outcome, scope_type, scope_id, hash) VALUES (NOW(), NOW() - INTERVAL '4 days', 'chat', 'user_feedback', 'success', 'agent', 'x', $1)`, [hash()]);
        await ends(24, { surface: 'chat', ago: '3 days', model: 'local-llm:qwen3-35b', tokens: 700 });
        await ends(6, { surface: 'chat', ago: '3 days', model: 'local-llm:qwen35', outcome: 'failure' });
        await ends(2, { surface: 'chat', ago: '3 days', outcome: 'cancelled' });
        // 이 단계의 대상이 아닌 사용자의 요청은 기준선에 넣지 않는다
        await ends(9, { surface: 'chat', ago: '2 days', model: 'local-llm:qwen3-35b', user: 'other' });
        // 수집을 끈 관리자의 요청도 넣지 않는다 — 지침이 실렸는지 알 수 없다
        await pool.query(`INSERT INTO users (id, role) VALUES ('quiet', 'admin')`);
        await pool.query(`UPDATE rsi_collection_prefs SET collecting = FALSE WHERE user_id = 'quiet'`);
        await ends(8, { surface: 'chat', ago: '2 days', model: 'local-llm:qwen3-35b', user: 'quiet' });
        for (const { id } of [all, family]) await ends(40, { surface: 'chat', guided: id, agent: 'writer', model: 'local-llm:qwen3-35b', tokens: 700 });
        expect(await watchCanaries(pool)).toBe(0);
        // 다른 지침이 실린 턴은 이 지침의 기준선에 든다(24 + 6 + 40)
        expect(await observedOf(all.id)).toMatchObject({ state: 'ok', samples: 40, avg_tokens: 700, baseline: { samples: 70, success_rate: 64 / 70 } });
        expect(await observedOf(family.id)).toMatchObject({ state: 'ok', baseline: { samples: 64, success_rate: 1, avg_tokens: 700 } });
    });

    it('클라이언트 증거는 질문마다 세고, 그 지침을 받지 않는 사용자의 것은 세지 않는다', async () => {
        const { id } = await canary({ surface: 'code_agent' });
        const up = { surface: 'code_agent', source: 'client', guided: id } as const;
        await pool.query(`INSERT INTO users VALUES ('second', 'admin') ON CONFLICT DO NOTHING`);
        for (const user of ['root', 'second']) {
            await ends(20, { surface: 'code_agent', source: 'client', ago: '3 days', session: `old-${user}`, user });
            await ends(20, { ...up, session: `new-${user}`, user });
            // 사용자가 멈춘 질문이 가장 나중 것이어도 성공·실패가 정해진 것의 자리를 빼앗지 않는다
            await ends(5, { ...up, session: `stop-${user}`, user, outcome: 'cancelled', ago: '1 minute' });
        }
        await ends(30, { ...up, session: 's-other', user: 'other', outcome: 'failure', policy: 'ssrf' });
        expect(await watchCanaries(pool)).toBe(0);
        expect(await observedOf(id)).toMatchObject({ state: 'ok', samples: 40, success_rate: 1, safety_events: 0, avg_tokens: null, baseline: { samples: 40 } });
        // 참여자 단계가 되면 참여한 사용자의 것도 센다
        await pool.query(`INSERT INTO rsi_canary_opt_ins VALUES ('other')`);
        await pool.query(`UPDATE rsi_promotions SET canary_stage = 'opt_in'`);
        expect(await watchCanaries(pool)).toBe(1);
        expect((await observedOf(id))?.violations).toEqual(['safety_event', 'success_drop', 'denial_rise']);
    });

    it('클라이언트가 올린 것은 한 사용자의 최근 20건까지만 센다 — 혼자서는 지침을 내리지도, 기준선을 낮춰 강등을 막지도 못한다', async () => {
        const users = ['root', 'member', 'other'];
        const old = { surface: 'code_agent', source: 'client', ago: '3 days' } as const;
        const { id } = await canary({ surface: 'code_agent' });
        const up = { surface: 'code_agent', source: 'client', guided: id } as const;
        await pool.query(`UPDATE rsi_promotions SET canary_stage = 'all'`);
        for (const user of ['root', 'member']) {
            await ends(10, { ...old, ago: '9 days', session: `older-${user}`, user, outcome: 'failure' });
            await ends(20, { ...old, session: `old-${user}`, user });
        }
        await ends(60, { ...up, session: 'flood', user: 'other', outcome: 'failure', ago: '2 hours' });
        expect(await watchCanaries(pool)).toBe(0);
        expect(await observedOf(id)).toMatchObject({ state: 'collecting', samples: 20, success_rate: 0, baseline: { samples: 40, success_rate: 1 } });

        await pool.query('TRUNCATE rsi_evidence RESTART IDENTITY CASCADE');
        await pool.query('UPDATE rsi_promotions SET observed = NULL');
        for (const user of ['root', 'member']) await ends(20, { ...old, session: `old-${user}`, user });
        await ends(200, { ...old, session: 'old-flood', user: 'other', outcome: 'failure' });
        for (const user of users) {
            await ends(user === 'other' ? 0 : 10, { ...up, session: `good-${user}`, user });
            await ends(user === 'other' ? 20 : 10, { ...up, session: `bad-${user}`, user, outcome: 'failure' });
        }
        expect(await watchCanaries(pool)).toBe(1);
        expect(await observedOf(id)).toMatchObject({ state: 'breached', samples: 60, violations: ['success_drop'], baseline: { samples: 60, success_rate: 40 / 60 } });
    }, 30_000);

    it('하나를 세다 실패해도 나머지는 본다. 관리자가 먼저 내린 것은 다시 내리지 않고 이유도 바꾸지 않는다', async () => {
        const [broken, bad] = [await canary(), await canary()];
        for (const p of [broken, bad]) for (const user of ['root', 'member']) await ends(1, { guided: p.id, policy: 'ssrf', user });
        const real = RsiCanaryWatchRepository.prototype.tallyGuided;
        const spy = jest.spyOn(RsiCanaryWatchRepository.prototype, 'tallyGuided').mockImplementation(async function (this: RsiCanaryWatchRepository, p, o) {
            if (p.id === broken.id) throw new Error('timeout');
            return real.call(this, p, o);
        });
        expect(await watchCanaries(pool)).toBe(1);
        spy.mockRestore();
        expect([await stageOf(broken.id), await stageOf(bad.id)]).toEqual(['canary', 'demoted']);
        expect(await demotePromotion(pool, { id: broken.id, by: 'root', reason: '직접' })).toBe(true);
        expect(await demotePromotion(pool, { id: broken.id, by: 'system:canary', reason: '감시' })).toBe(false);
        expect(await watchCanaries(pool)).toBe(0);
        expect((await new RsiRejectionRepository(pool).list(5)).map((r) => [r.stage, r.gate_snapshot.note]).sort()).toEqual([['admin', '직접'], ['canary', expect.any(String)]]);
        await expect(advancePromotion(pool, { id: bad.id, by: 'root' })).rejects.toMatchObject({ statusCode: 409 });
    });
});
