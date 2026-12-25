/**
 * 승격 표(249) — 승인 없이는 어떤 길로도 적용되지 않고, 카나리 대상에게만 보이는지. 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip).
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { applySettingsOverlay } from '../../config/env';
import { RSI_CANARY_STAGE_ORDER } from '../../config/rsi';
import { RSI_GATE_VERSION } from '../../config/rsi-gate';
import * as database from '../../data/models/unified-database';
import { RsiCanaryRepository } from '../../data/repositories/rsi-canary-repository';
import { RsiEvidenceRepository } from '../../data/repositories/rsi-evidence-repository';
import { RsiGateRepository } from '../../data/repositories/rsi-gate-repository';
import { RsiPromotionRepository } from '../../data/repositories/rsi-promotion-repository';
import { RsiRejectionRepository } from '../../data/repositories/rsi-rejection-repository';
import { RsiReviewRepository } from '../../data/repositories/rsi-review-repository';
import type { GateReport } from '../gate';
import * as gateRunner from '../gate-runner';
import { clearGuidanceCache, selectGuidance } from '../guidance';
import { guidanceNote } from '../guidance-note';
import * as killSwitch from '../kill-switch';
import { advancePromotion, approveCandidate as approve, demotePromotion, pausePromotion, resumePromotion, rollbackPromotion } from '../promotion';
import { AppError } from '../../utils/error-handler';
import { EVERYONE_SAW_NOTICE } from './helpers/notice-seen';

const CONN = process.env.TEST_DATABASE_URL;
const SCHEMA = `rsi_promotion_${process.pid}`;
const sql = (name: string) => readFileSync(resolve(__dirname, '../../../../../db/migrations', name), 'utf8');
const hash = () => randomBytes(32).toString('hex');

(CONN ? describe : describe.skip)('RSI 승격 상태(249)', () => {
    let admin: Pool;
    let pool: Pool;
    let promotions: RsiPromotionRepository;
    let released: jest.SpyInstance;

    const candidate = async (over: { status?: string; kind?: string; scopeType?: string; verdict?: GateReport['verdict'] | null } = {}): Promise<string> => {
        const { status = 'gated', kind = 'prompt', scopeType = 'task_type', verdict = 'pass' } = over;
        const rubric = (await pool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash)
            VALUES ('agent_task', 'task_type', 's', 'b', 'c', 'd', '{e}', $1) RETURNING id`, [hash()])).rows[0].id;
        // 근거가 없는 지침은 실리지 않는다 — 감시가 세지 않는 오래된 신호 하나를 근거로 둔다
        await pool.query(`WITH e AS (INSERT INTO rsi_evidence (ts, surface, signal_type, outcome, scope_type, scope_id, hash)
            VALUES (NOW() - INTERVAL '60 days', $2, 'tool_error', 'failure', 'task_type', 's', $3) RETURNING id) INSERT INTO rsi_rubric_evidence SELECT $1, id FROM e`, [rubric, 'agent_task', hash()]);
        const { id, candidate_hash: candidateHash } = (await pool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, target, content, hypothesis, editor_id, candidate_hash, status, expires_at)
            VALUES ($1, $2, 'agent_task', $3, 's', $4, '글', 'h', 'e', $5, $6, NOW() + INTERVAL '1 day') RETURNING id::text, candidate_hash`,
        [rubric, kind, scopeType, kind === 'skill' ? 'x' : null, hash(), status])).rows[0];
        if (verdict) await pool.query(`INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report) VALUES ($1, $2, $3, $4, 'r', '{}')`, [id, candidateHash, verdict, RSI_GATE_VERSION]);
        return id;
    };
    /** 지금 내용을 보고 승인한다 — 본 것과 달라진 경우는 따로 시험한다 */
    const approveCandidate = async (db: Pool, p: { candidateId: string; approver: string }) =>
        approve(db, { ...p, reviewHash: (await new RsiReviewRepository(db).getCandidate(p.candidateId))?.review_hash ?? '' });
    const statusOf = async (id: string) => (await pool.query('SELECT status FROM rsi_candidates WHERE id = $1', [id])).rows[0]?.status;
    const seenBy = async (userId: string, canaryStages = RSI_CANARY_STAGE_ORDER) =>
        (await promotions.listApplicable({ surface: 'agent_task', userId, canaryStages, limit: 10 })).map((g) => g.id);

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 3, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'user')`);
        for (const name of ['242_rsi_evidence.sql', '243_rsi_rubrics.sql', '246_rsi_candidates.sql', '247_rsi_rejections.sql', '248_rsi_gate.sql', '249_rsi_promotions.sql', '249_rsi_promotions.sql', '253_rsi_canary_watch.sql', '254_rsi_collection_prefs.sql', '255_rsi_suggestions.sql', '258_rsi_manual_rubrics.sql']) await pool.query(`BEGIN; ${sql(name)}; COMMIT`);
        await pool.query(EVERYONE_SAW_NOTICE);
        promotions = new RsiPromotionRepository(pool);
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(async () => {
        process.env.RSI_CANARY_STAGES = 'admin,opt_in,all';
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        released = jest.spyOn(killSwitch, 'assertKillSwitchReleased').mockResolvedValue(undefined);
        jest.spyOn(gateRunner, 'readRing0Hash').mockResolvedValue('r');
        await pool.query('TRUNCATE users, rsi_evidence, rsi_rubrics, rsi_candidates, rsi_rejections, rsi_promotions, rsi_gate_reports, rsi_canary_opt_ins RESTART IDENTITY CASCADE');
        await pool.query(`INSERT INTO users VALUES ('root', 'admin'), ('member', 'user'), ('other', 'user')`);
    });
    afterEach(() => { delete process.env.RSI_CANARY_STAGES; applySettingsOverlay({}); jest.restoreAllMocks(); });

    it('관리자가 게이트를 통과한 후보만 승인할 수 있다', async () => {
        const refused = [
            [await candidate(), 'member'], [await candidate(), 'nobody'], [await candidate({ status: 'sealed' }), 'root'], [await candidate({ verdict: 'hold' }), 'root'],
            [await candidate({ verdict: null }), 'root'], [await candidate({ kind: 'skill' }), 'root'], [await candidate({ scopeType: 'repo' }), 'root'],
        ];
        for (const [candidateId, approver] of refused) await expect(approveCandidate(pool, { candidateId, approver })).rejects.toMatchObject({ statusCode: 409 });
        // 판정 뒤에 내용이 바뀐 후보
        const changed = await candidate();
        await pool.query('UPDATE rsi_candidates SET candidate_hash = $2 WHERE id = $1', [changed, hash()]);
        await expect(approveCandidate(pool, { candidateId: changed, approver: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        expect((await pool.query('SELECT 1 FROM rsi_promotions')).rows).toEqual([]);

        const id = await candidate({ verdict: 'review' });
        const promotion = await approveCandidate(pool, { candidateId: id, approver: 'root' });
        expect(await statusOf(id)).toBe('approved');
        await expect(approveCandidate(pool, { candidateId: id, approver: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        // 승인만으로는 관리자에게도 적용되지 않는다
        expect(await seenBy('root')).toEqual([]);
        expect(await promotions.get(promotion)).toMatchObject({ stage: 'approved', canary_stage: null, approved_by: 'root' });
    });

    it('승인자가 본 뒤에 글·범위·판정이 바뀌면 승인되지 않는다', async () => {
        const seen = async (id: string) => (await new RsiReviewRepository(pool).getCandidate(id))?.review_hash ?? '';
        // candidate_hash 는 그대로다 — 문장부호만 바뀐 글, 넓어진 범위, 새 판정도 걸려야 한다
        const changes = [
            `UPDATE rsi_candidates SET content = '글.' WHERE id = $1`, `UPDATE rsi_candidates SET scope_id = 'wider' WHERE id = $1`,
            `INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report) SELECT id, candidate_hash, 'review', ${RSI_GATE_VERSION}, 'r', '{}' FROM rsi_candidates WHERE id = $1`,
        ];
        for (const change of changes) {
            const id = await candidate();
            const reviewHash = await seen(id);
            await pool.query(change, [id]);
            await expect(approve(pool, { candidateId: id, approver: 'root', reviewHash })).rejects.toMatchObject({ statusCode: 409 });
            expect(await statusOf(id)).toBe('gated');
            // 다시 보고 승인하면 된다
            await approve(pool, { candidateId: id, approver: 'root', reviewHash: await seen(id) });
            expect(await statusOf(id)).toBe('approved');
        }
    });

    it('판정한 뒤에 게이트 판이나 Ring 0 이 바뀌었으면 승인되지 않는다. 옛 통과 뒤에 새로 판정한 것이 있으면 그것으로 본다', async () => {
        const [version, ring0] = [await candidate(), await candidate()];
        await pool.query('UPDATE rsi_gate_reports SET gate_version = $2 WHERE candidate_id = $1', [version, RSI_GATE_VERSION - 1]);
        await expect(approveCandidate(pool, { candidateId: version, approver: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        const hashNow = jest.spyOn(gateRunner, 'readRing0Hash');
        for (const now of ['changed', null]) {
            hashNow.mockResolvedValue(now);
            await expect(approveCandidate(pool, { candidateId: ring0, approver: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        }
        expect([await statusOf(version), await statusOf(ring0)]).toEqual(['gated', 'gated']);
        hashNow.mockResolvedValue('changed');
        await pool.query(`INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report) SELECT id, candidate_hash, 'pass', $2, 'changed', '{}' FROM rsi_candidates WHERE id = $1`, [ring0, RSI_GATE_VERSION]);
        await approveCandidate(pool, { candidateId: ring0, approver: 'root' });
        expect(await statusOf(ring0)).toBe('approved');
    });

    it('kill-switch 가 켜져 있으면 승인·넓히기·재개를 받지 않고, 좁히기·강등은 받는다', async () => {
        const [waiting, live] = [await candidate(), await candidate()];
        const id = await approveCandidate(pool, { candidateId: live, approver: 'root' });
        for (let i = 0; i < 2; i++) await advancePromotion(pool, { id, by: 'root' });
        await pausePromotion(pool, { id, by: 'system:canary', reason: '안전' });
        released.mockRejectedValue(new AppError('engaged', 409));
        await expect(approveCandidate(pool, { candidateId: waiting, approver: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        for (const change of [advancePromotion, resumePromotion]) await expect(change(pool, { id, by: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        expect([await statusOf(waiting), (await promotions.get(id))?.canary_stage]).toEqual(['gated', 'opt_in']);
        expect(await rollbackPromotion(pool, { id, by: 'root' })).toEqual({ stage: 'canary', canaryStage: 'admin' });
        expect(await demotePromotion(pool, { id, by: 'root', reason: '회귀' })).toBe(true);
        expect(await statusOf(live)).toBe('demoted');
    });

    it('멈춘 지침은 단계를 둔 채 실리지 않고, 넓힐 수 없고, 좁혀도 멈춘 채다. 재개하면 그 단계의 대상에게 다시 실린다', async () => {
        const c = await candidate();
        const id = await approveCandidate(pool, { candidateId: c, approver: 'root' });
        // 적용 중이 아니면 멈출 것이 없다
        expect(await pausePromotion(pool, { id, by: 'system:canary', reason: '안전' })).toBe(false);
        for (let i = 0; i < 4; i++) await advancePromotion(pool, { id, by: 'root' });
        expect(await seenBy('other')).toEqual([id]);
        expect(await Promise.all([1, 2].map(() => pausePromotion(pool, { id, by: 'system:canary', reason: '안전' })))).toEqual(expect.arrayContaining([true, false]));
        expect([await statusOf(c), await seenBy('root'), await seenBy('other')]).toEqual(['active', [], []]);
        await expect(advancePromotion(pool, { id, by: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        // 화면을 거치지 않고 저장소를 바로 불러도 넓혀지지 않는다
        expect(await promotions.move({ id, from: { stage: 'active', canaryStage: null }, to: { stage: 'canary', canaryStage: 'all' }, widens: true, by: 'root' })).toBe(false);
        await rollbackPromotion(pool, { id, by: 'root' });
        expect([(await promotions.get(id))?.canary_stage, await seenBy('root')]).toEqual(['all', []]);
        await resumePromotion(pool, { id, by: 'root', reason: '확인함' });
        expect([await seenBy('root'), await seenBy('other')]).toEqual([[id], [id]]);
        await pool.query(`UPDATE rsi_promotions SET paused_at = NOW(); UPDATE rsi_candidates SET expires_at = NOW()`);
        await expect(resumePromotion(pool, { id, by: 'root' })).rejects.toMatchObject({ statusCode: 409 });
    });

    it('설정에서 전체 카나리를 빼면 거기 있던 지침을 전체 적용으로 넓힐 수 없다', async () => {
        const id = await approveCandidate(pool, { candidateId: await candidate(), approver: 'root' });
        for (let i = 0; i < 3; i++) await advancePromotion(pool, { id, by: 'root' });
        process.env.RSI_CANARY_STAGES = 'admin,opt_in';
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        await expect(advancePromotion(pool, { id, by: 'root' })).rejects.toMatchObject({ statusCode: 409, code: 'RSI_WIDEST' });
        expect(await promotions.get(id)).toMatchObject({ stage: 'canary', canary_stage: 'all' });
    });

    it('승인 기록 없이 상태만 바꾼 후보는 적용되지 않는다', async () => {
        for (const status of ['approved', 'canary', 'active']) await candidate({ status });
        expect(await seenBy('root')).toEqual([]);
        await expect(pool.query(`INSERT INTO rsi_promotions (candidate_id, gate_report_id, approved_by) VALUES (1, 1, ' ')`)).rejects.toThrow(/check/i);
    });

    it('단계마다 대상만 본다 — 관리자, 참여자, 전체. 넓히는 것은 관리자만 한다', async () => {
        const c = await candidate();
        const id = await approveCandidate(pool, { candidateId: c, approver: 'root' });
        await new RsiCanaryRepository(pool).setOptIn('member', true);
        const seen: Array<[string, string[][]]> = [];
        for (let i = 0; i < 4; i++) {
            await expect(advancePromotion(pool, { id, by: 'member' })).rejects.toMatchObject({ statusCode: 409 });
            const step = await advancePromotion(pool, { id, by: 'root' });
            seen.push([step.canaryStage ?? step.stage, [await seenBy('root'), await seenBy('member'), await seenBy('other')]]);
            expect(await statusOf(c)).toBe(step.stage);
        }
        expect(seen).toEqual([['admin', [[id], [], []]], ['opt_in', [[id], [id], []]], ['all', [[id], [id], [id]]], ['active', [[id], [id], [id]]]]);
        await expect(advancePromotion(pool, { id, by: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        const { history } = (await pool.query('SELECT history FROM rsi_promotions')).rows[0];
        expect(history.map((h: { stage: string; by: string }) => [h.stage, h.by])).toEqual([['approved', 'root'], ['canary', 'root'], ['canary', 'root'], ['canary', 'root'], ['active', 'root']]);
    });

    it('참여를 거두거나 설정에서 그 단계를 빼면 카나리 지침이 보이지 않는다', async () => {
        const id = await approveCandidate(pool, { candidateId: await candidate(), approver: 'root' });
        await advancePromotion(pool, { id, by: 'root' });
        await advancePromotion(pool, { id, by: 'root' });
        await new RsiCanaryRepository(pool).setOptIn('member', true);
        await new RsiCanaryRepository(pool).setOptIn('member', true);
        expect(await seenBy('member')).toEqual([id]);
        expect(await seenBy('root', ['admin'] as never)).toEqual([]);
        await new RsiCanaryRepository(pool).setOptIn('member', false);
        expect(await seenBy('member')).toEqual([]);
    });

    it('강등은 관리자가 아니어도 되고, 바로 빠지며, 같은 제안을 원장에 남긴다. 두 번 불러도 같다', async () => {
        const c = await candidate();
        const id = await approveCandidate(pool, { candidateId: c, approver: 'root' });
        await advancePromotion(pool, { id, by: 'root' });
        for (let i = 0; i < 2; i++) await demotePromotion(pool, { id, by: 'system', reason: '성공률 하락' });
        expect([await statusOf(c), await seenBy('root')]).toEqual(['demoted', []]);
        expect((await new RsiRejectionRepository(pool).list(5)).map((r) => [r.stage, r.reasons])).toEqual([['admin', ['demoted']]]);
        expect((await pool.query(`SELECT history->-1->>'reason' AS reason FROM rsi_promotions`)).rows[0].reason).toBe('성공률 하락');
        await expect(advancePromotion(pool, { id, by: 'root' })).rejects.toMatchObject({ statusCode: 409 });
        await expect(demotePromotion(pool, { id: '999', by: 'system', reason: '' })).rejects.toMatchObject({ statusCode: 404 });
    });

    it('승인한 관리자의 계정을 지워도 지침과 승인 기록은 남고, 카나리 참여는 계정과 함께 지워진다', async () => {
        const id = await approveCandidate(pool, { candidateId: await candidate(), approver: 'root' });
        await advancePromotion(pool, { id, by: 'root' });
        await advancePromotion(pool, { id, by: 'root' });
        await new RsiCanaryRepository(pool).setOptIn('root', true);
        await new RsiCanaryRepository(pool).setOptIn('member', true);
        await pool.query(`DELETE FROM users WHERE id = 'root'`);
        expect(await promotions.get(id)).toMatchObject({ stage: 'canary', approved_by: 'root' });
        expect([await seenBy('member'), await seenBy('root')]).toEqual([[id], []]);
        expect((await pool.query('SELECT user_id FROM rsi_canary_opt_ins')).rows).toEqual([{ user_id: 'member' }]);
    });

    it('단계를 바꾸면 같은 프로세스의 다음 턴부터 바로 적용되거나 빠진다', async () => {
        jest.spyOn(database, 'getPool').mockReturnValue(pool);
        jest.spyOn(killSwitch, 'isRsiInjectionAllowed').mockResolvedValue(true);
        const seen = async () => (await selectGuidance({ userId: 'root', surface: 'agent_task', taskType: 's' })).map((g) => g.id);
        const id = await approveCandidate(pool, { candidateId: await candidate(), approver: 'root' });
        expect(await seen()).toEqual([]);
        await advancePromotion(pool, { id, by: 'root' });
        expect(await seen()).toEqual([id]);
        await demotePromotion(pool, { id, by: 'system', reason: '회귀' });
        expect(await seen()).toEqual([]);
        clearGuidanceCache();
    });

    it('만료되면 적용되지 않고 넓힐 수도 없다', async () => {
        const c = await candidate();
        const id = await approveCandidate(pool, { candidateId: c, approver: 'root' });
        await advancePromotion(pool, { id, by: 'root' });
        const [{ days }] = (await pool.query(`SELECT EXTRACT(DAY FROM expires_at - NOW())::int AS days FROM rsi_candidates`)).rows;
        expect(days).toBeGreaterThanOrEqual(89);
        await pool.query(`UPDATE rsi_candidates SET expires_at = NOW() - INTERVAL '1 second'`);
        expect(await seenBy('root')).toEqual([]);
        await expect(advancePromotion(pool, { id, by: 'root' })).rejects.toMatchObject({ statusCode: 409 });
    });

    it('자동 승격 설정을 켜도 판정만으로는 승인 대기에서 멈춘다', async () => {
        process.env.RSI_AUTO_PROMOTE = 'true';
        try {
            // 켤 수 없는 플래그라 설정을 읽는 것부터 실패하거나, 무시된다. 어느 쪽이든 후보는 승인되지 않는다
            try { applySettingsOverlay({}); } catch { /* 부팅을 막는 검사 */ }
            const c = await candidate({ status: 'sealed', verdict: null });
            const report = { version: 1, verdict: 'pass', requiresApproval: true, conditions: [], breaks: { sealed: [], anchor: [], anchorRepeated: [] }, numbers: null, exchange: null } as GateReport;
            expect(await new RsiGateRepository(pool).record({ candidateId: c, report, ring0Hash: 'r' })).toBe(true);
            expect([await statusOf(c), await seenBy('root')]).toEqual(['gated', []]);
            await expect(approveCandidate(pool, { candidateId: c, approver: 'scheduler' })).rejects.toThrow();
        } finally { delete process.env.RSI_AUTO_PROMOTE; applySettingsOverlay({}); }
    });

    it('작업에 남긴 지침 스텝을 도구 신호와 함께 읽는다', async () => {
        await pool.query(`CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, completed_at TIMESTAMPTZ, user_id TEXT);
            CREATE TABLE agent_task_steps (task_id TEXT, step_type TEXT, tool_name TEXT, denial JSONB, content TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
            INSERT INTO agent_tasks VALUES ('t', NOW() + INTERVAL '1 minute');`);
        await pool.query(`INSERT INTO agent_task_steps (task_id, step_type, content) VALUES ('t', 'rsi_guidance', $1), ('t', 'tool_result', 'ok'), ('t', 'tool_result', 'Error: x')`, [guidanceNote(['3'])]);
        const rows = await new RsiEvidenceRepository(pool).listToolSignals(['t'], new Date(0));
        expect(rows.map((r) => [r.step_type, r.error_head]).sort()).toEqual([['rsi_guidance', guidanceNote(['3'])], ['tool_result', 'Error: x']]);
    });

    it('되돌리면 적용 중이던 후보는 승인 대기로 돌아간다', async () => {
        const c = await candidate();
        const id = await approveCandidate(pool, { candidateId: c, approver: 'root' });
        await advancePromotion(pool, { id, by: 'root' });
        await pool.query(sql('rollbacks/249_rsi_promotions.sql'));
        expect(await statusOf(c)).toBe('gated');
        await pool.query(`BEGIN; ${sql('249_rsi_promotions.sql')}; ${sql('253_rsi_canary_watch.sql')}; COMMIT`);
        expect(await seenBy('root')).toEqual([]);
    });
});
