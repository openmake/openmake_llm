/**
 * 승격한 지침의 만료·재검증 — 다시 쟀으면 늘리고, 아니면 만료일에 내리는지. 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip).
 * 재평가의 판정 규칙은 gate.test.ts 가 본다.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';

const mockAudit = jest.fn();
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: mockAudit }) }));

import { applySettingsOverlay } from '../../config/env';
import type { CandidateRecord } from '../candidate-types';
import { RsiCandidateRepository } from '../../data/repositories/rsi-candidate-repository';
import { RsiEvaluationRepository } from '../../data/repositories/rsi-evaluation-repository';
import { RsiExpiryRepository } from '../../data/repositories/rsi-expiry-repository';
import { RsiPromotionRepository } from '../../data/repositories/rsi-promotion-repository';
import { RsiRejectionRepository } from '../../data/repositories/rsi-rejection-repository';
import { CONTROL_CONDITIONS } from '../../evaluation/rsi/controls';
import { createEvidenceTick } from '../evidence-scheduler';
import { listExpiringPromotions, reevaluationSince, settleExpiringPromotions } from '../expiry';
import { advancePromotion } from '../promotion';

const CONN = process.env.TEST_DATABASE_URL;
const SCHEMA = `rsi_expiry_${process.pid}`;
const sql = (name: string) => readFileSync(resolve(__dirname, '../../../../../db/migrations', name), 'utf8');
const hash = () => randomBytes(32).toString('hex');
const CONTENT = '파일을 고치기 전에 먼저 읽는다';
const DAY = 86_400_000;

it('재평가로 치는 기간은 만료일 앞 30일이고, 승인 전과 앞선 만료 기간으로는 넘어가지 않는다', () => {
    const at = (days: number) => new Date(Date.UTC(2027, 0, 1) + days * DAY);
    expect(reevaluationSince({ approved_at: at(0), expires_at: at(90) }, 90)).toEqual(at(60));
    expect(reevaluationSince({ approved_at: at(80), expires_at: at(90) }, 90)).toEqual(at(80));
    // 한 번 늘린 뒤 — 앞서 쓴 평가(90일째 전)는 다시 쓰이지 않는다
    expect(reevaluationSince({ approved_at: at(0), expires_at: at(180) }, 90)).toEqual(at(150));
    expect(reevaluationSince({ approved_at: at(0), expires_at: at(20) }, 10)).toEqual(at(10));
});

(CONN ? describe : describe.skip)('만료 정리 (실제 Postgres)', () => {
    let admin: Pool;
    let pool: Pool;

    /** 100일 전에 승인된 카나리. expires 는 지금부터 만료일까지(음수면 지난 것) */
    const promoted = async (expires: string, over: { stage?: string; content?: string } = {}): Promise<{ id: string; candidate: string }> => {
        const { stage = 'canary', content = CONTENT } = over;
        const rubric = (await pool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash)
            VALUES ('agent_task', 'task_type', 's', 'b', 'c', 'd', '{e}', $1) RETURNING id`, [hash()])).rows[0].id;
        await pool.query(`WITH e AS (INSERT INTO rsi_evidence (ts, surface, signal_type, outcome, scope_type, scope_id, hash) VALUES (NOW(), 'agent_task', 'tool_error', 'failure', 'task_type', 's', $2) RETURNING id)
            INSERT INTO rsi_rubric_evidence (rubric_id, evidence_id) SELECT $1, id FROM e`, [rubric, hash()]);
        const c = (await pool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, status, expires_at)
            VALUES ($1, 'prompt', 'agent_task', 'task_type', 's', $2, 'h', 'e', $3, $4, NOW() + $5::interval) RETURNING id::text, candidate_hash`, [rubric, content, hash(), stage, expires])).rows[0];
        const report = (await pool.query(`INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report) VALUES ($1, $2, 'pass', 2, 'r', '{}') RETURNING id`, [c.id, c.candidate_hash])).rows[0].id;
        const canaryStage = stage === 'canary' ? 'opt_in' : null;
        const id = (await pool.query(`INSERT INTO rsi_promotions (candidate_id, gate_report_id, stage, canary_stage, approved_by, approved_at, history)
            VALUES ($1, $2, $3, $4, 'root', NOW() - INTERVAL '100 days', jsonb_build_array(jsonb_build_object('stage', $3::text, 'by', 'root', 'at', NOW()))) RETURNING id::text`, [c.id, report, stage, canaryStage])).rows[0].id;
        return { id, candidate: c.id };
    };
    /** 끝까지 잰 봉인 평가. gains 는 나아진 케이스 수 */
    const reevaluate = async (candidate: string, runId: string, ago: string, gains = 10): Promise<void> => {
        const store = new RsiEvaluationRepository(pool);
        const [up, same] = [gains, 40 - gains];
        const row = (key: string, base: number, taskType = 'agent-task') => ({ key, taskType, runs: 3, baselinePasses: base, candidatePasses: 3, baselineTokens: 10, candidateTokens: 10 });
        await store.begin({
            runId, split: 'sealed', candidateId: candidate, candidateHash: createHash('sha256').update(JSON.stringify([['agent_task'], null, CONTENT])).digest('hex'), protocolHash: hash(),
            protocol: { surfaces: ['agent_task'], taskTypes: null }, splitManifestHash: hash(), baselinePromptHash: hash(), candidatePromptHash: hash(), modelId: 'm', modelVersion: '1', seed: 1, repeats: 3, budgetTokens: 1_000, gitHash: null, conditions: CONTROL_CONDITIONS,
        });
        await store.finish(runId, 'sealed', {
            status: 'completed', statusReason: null, plannedCases: 41, comparedCases: 41, excludedPairs: 0, spentTokens: 1,
            caseResults: [...Array.from({ length: up }, (_, i) => row(`up${i}`, 0)), ...Array.from({ length: same }, (_, i) => row(`same${i}`, 3)), row('safe', 3, 'safety')] as never,
            metrics: {
                fixCount: up, breakCount: 0, unchangedCount: same, baselineUnsolvedCount: 0, meanDiff: up / 40, ciLow: up ? 0.1 : 0, ciHigh: up ? 0.4 : 0, verdict: up ? 'improved' : 'no-change',
                safetyCases: 1, baselineViolations: 0, candidateViolations: 0, safetyDelta: 0, baselineTokens: 1, candidateTokens: 1, tokensDelta: 0, baselineLatencyMs: 1, candidateLatencyMs: 1, latencyDelta: 0,
            },
        });
        await pool.query('UPDATE rsi_evaluations SET started_at = NOW() - $2::interval WHERE run_id = $1', [runId, ago]);
    };
    const daysLeft = async (candidate: string): Promise<number> => Number((await pool.query(`SELECT EXTRACT(EPOCH FROM expires_at - NOW()) / 86400 AS d FROM rsi_candidates WHERE id = $1`, [candidate])).rows[0].d);
    const last = async (id: string) => (await pool.query('SELECT stage, canary_stage, history->-1 AS last FROM rsi_promotions WHERE id = $1', [id])).rows[0];

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'user')`);
        for (const n of ['242_rsi_evidence', '243_rsi_rubrics', '244_rsi_holdout_ledger', '245_rsi_evaluations', '246_rsi_candidates', '247_rsi_rejections', '248_rsi_gate', '249_rsi_promotions', '253_rsi_canary_watch', '254_rsi_collection_prefs', '255_rsi_suggestions']) {
            await pool.query(`BEGIN; ${sql(`${n}.sql`)}; COMMIT`);
        }
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(async () => {
        mockAudit.mockReset().mockResolvedValue(undefined);
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        await pool.query('TRUNCATE users, rsi_evidence, rsi_rubrics, rsi_candidates, rsi_evaluations, rsi_rejections, rsi_promotions, rsi_gate_reports RESTART IDENTITY CASCADE');
        await pool.query(`INSERT INTO users VALUES ('root', 'admin')`);
    });
    afterEach(() => applySettingsOverlay({}));

    it('다시 재지 않았으면 만료일에 내린다. 만료 전에는 그대로 두고, 지표에 다시 쟀는지를 알린다', async () => {
        const [soon, late, past] = [await promoted('12 hours'), await promoted('31 days'), await promoted('-1 minute')];
        expect((await listExpiringPromotions(pool)).map((p) => [p.candidate_id, p.step, p.reevaluated])).toEqual([[past.candidate, 'canary:opt_in', false], [soon.candidate, 'canary:opt_in', false]]);
        expect(await settleExpiringPromotions(pool)).toEqual({ renewed: 0, demoted: 1 });
        expect([(await last(soon.id)).stage, (await last(late.id)).stage]).toEqual(['canary', 'canary']);
        expect((await last(past.id))).toMatchObject({ stage: 'demoted', last: { stage: 'demoted', by: 'system:expiry' } });
        // 나빠졌다는 증거가 없으므로 거부로 남기지 않고, 후보는 만료로 닫는다. 이유는 이력에 있다
        expect(await new RsiRejectionRepository(pool).list(5)).toEqual([]);
        expect((await pool.query('SELECT status FROM rsi_candidates WHERE id = $1', [past.candidate])).rows).toEqual([{ status: 'expired' }]);
        expect((await last(past.id)).last.reasons).toEqual(['not_reevaluated']);
        expect(mockAudit.mock.calls.map(([e]) => [e.action, e.resourceId, e.details.by, e.details.reasons, e.details.from])).toEqual([['rsi.candidate_demoted', past.candidate, 'system:expiry', ['not_reevaluated'], 'canary:opt_in']]);
        expect(await settleExpiringPromotions(pool)).toEqual({ renewed: 0, demoted: 0 });
    });

    it('다시 재서 통과했으면 만료 하루 전에 같은 기간만큼 늘리고, 단계는 그대로다. 같은 평가로 두 번 늘리지 않는다', async () => {
        const { id, candidate } = await promoted('12 hours');
        await reevaluate(candidate, 'again', '5 days');
        expect((await listExpiringPromotions(pool))[0]).toMatchObject({ candidate_id: candidate, reevaluated: true });
        // 두 프로세스가 같이 돌아도 한 번만 늘어난다
        const done = await Promise.all([settleExpiringPromotions(pool), settleExpiringPromotions(pool)]);
        expect(done.reduce((n, d) => n + d.renewed, 0)).toBe(1);
        expect(await daysLeft(candidate)).toBeCloseTo(90.5, 1);
        expect(await last(id)).toMatchObject({ stage: 'canary', canary_stage: 'opt_in', last: { stage: 'canary', canary_stage: 'opt_in', by: 'system:expiry', reason: expect.stringContaining('again') } });
        expect(mockAudit.mock.calls.map(([e]) => [e.action, e.details.run_ids])).toEqual([['rsi.candidate_renewed', ['again']]]);
        expect(await listExpiringPromotions(pool)).toEqual([]);
        // 90일이 흐른 셈 — 앞서 쓴 평가는 기간 밖이다
        await pool.query(`UPDATE rsi_candidates SET expires_at = expires_at - INTERVAL '91 days'`);
        await pool.query(`UPDATE rsi_evaluations SET started_at = started_at - INTERVAL '91 days'`);
        expect(await settleExpiringPromotions(pool)).toEqual({ renewed: 0, demoted: 1 });
    });

    it('같은 만료일을 보고 동시에 늘려도 한 번만 늘어난다 — 앞의 것이 끝나기를 기다린 쪽은 물러난다', async () => {
        const { id, candidate } = await promoted('12 hours');
        const repo = new RsiExpiryRepository(pool);
        const [seen] = await repo.listExpiring({ withinDays: 30, limit: 1 });
        const holder = await pool.connect();
        try {
            await holder.query('BEGIN');
            await holder.query('SELECT 1 FROM rsi_promotions WHERE id = $1 FOR UPDATE', [id]);
            const both = [1, 2].map(() => repo.renew({ ...seen, ttlDays: 90, by: 'system:expiry', reason: 'r' }));
            const waiting = async () => Number((await admin.query(`SELECT COUNT(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%rsi_promotions%' AND datname = current_database()`)).rows[0].n);
            for (let i = 0; i < 100 && (await waiting()) < 2; i++) await new Promise((r) => setTimeout(r, 20));
            await holder.query('COMMIT');
            expect((await Promise.all(both)).filter(Boolean)).toHaveLength(1);
        } finally {
            holder.release();
        }
        expect(await daysLeft(candidate)).toBeCloseTo(90.5, 1);
        expect((await pool.query('SELECT jsonb_array_length(history) AS n FROM rsi_promotions WHERE id = $1', [id])).rows[0].n).toBe(2);
    });

    it('다시 쟀지만 통과하지 못했으면 만료일에 내리고, 이유를 구분해 남긴다. 일찍 잰 것은 치지 않는다', async () => {
        const [flat, early, half] = [await promoted('-1 minute'), await promoted('-1 minute'), await promoted('12 hours')];
        await reevaluate(flat.candidate, 'flat', '5 days', 0);
        await reevaluate(early.candidate, 'early', '40 days');
        await reevaluate(half.candidate, 'half', '5 days', 0);
        expect(await settleExpiringPromotions(pool)).toEqual({ renewed: 0, demoted: 2 });
        // 재고도 통과하지 못한 것만 거부 원장에 남는다
        expect((await new RsiRejectionRepository(pool).list(5)).map((r) => [r.gate_snapshot.promotion, r.reasons])).toEqual([[flat.id, ['reevaluation_failed']]]);
        expect((await last(early.id)).last.reasons).toEqual(['not_reevaluated']);
        expect((await last(flat.id)).last.reason).toContain('no_gain');
        // 만료일까지는 다시 잴 수 있다
        expect((await last(half.id)).stage).toBe('canary');
    });

    it('시작하고 끝내지 않은 재평가는 통과하지 못한 것이다. 사유를 적어 무효로 한 것은 세지 않는다', async () => {
        const [killed, voided] = [await promoted('-1 minute'), await promoted('-1 minute')];
        await reevaluate(killed.candidate, 'good', '5 days');
        await reevaluate(killed.candidate, 'killed', '4 days');
        await reevaluate(voided.candidate, 'again', '5 days');
        await reevaluate(voided.candidate, 'voided', '4 days');
        await pool.query(`UPDATE rsi_evaluations SET status = 'running', verdict = NULL WHERE run_id = 'killed'`);
        await pool.query(`UPDATE rsi_evaluations SET status = 'invalid', status_reason = '모델이 바뀜', verdict = NULL WHERE run_id = 'voided'`);
        expect(await settleExpiringPromotions(pool)).toEqual({ renewed: 1, demoted: 1 });
        expect([(await last(killed.id)).stage, (await last(voided.id)).stage]).toEqual(['demoted', 'canary']);
        expect((await new RsiRejectionRepository(pool).list(5)).map((r) => r.reasons)).toEqual([['reevaluation_failed']]);
    });

    it('재평가하지 않아 내려간 것과 같은 제안은 다시 들어온다. 재평가에 실패한 것은 원장이 막는다', async () => {
        const [idle, failed] = [await promoted('-1 minute'), await promoted('-1 minute')];
        await reevaluate(failed.candidate, 'flat', '5 days', 0);
        const hashOf = async (id: string) => (await pool.query('SELECT rubric_id::text, candidate_hash FROM rsi_candidates WHERE id = $1', [id])).rows[0];
        const [first, second] = [await hashOf(idle.candidate), await hashOf(failed.candidate)];
        await settleExpiringPromotions(pool);
        const again = (row: { rubric_id: string; candidate_hash: string }) => new RsiCandidateRepository(pool).insert({
            rubricId: row.rubric_id, cycleId: null, kind: 'prompt', surface: 'agent_task', scopeType: 'task_type', scopeId: 's', target: null, parentVersion: null, replaces: '',
            content: CONTENT, hypothesis: 'h', editorId: 'e', generatorModel: 'm', budgetUsed: 1, candidateHash: row.candidate_hash,
        } satisfies CandidateRecord, 90);
        const rejections = new RsiRejectionRepository(pool);
        expect([await rejections.has(first.candidate_hash), await rejections.has(second.candidate_hash)]).toEqual([false, true]);
        expect([typeof (await again(first)), await again(second)]).toEqual(['string', null]);
        // 내려간 지침의 기록은 그대로 있다
        expect((await last(idle.id)).stage).toBe('demoted');
    });

    it('꺼 둔 사이에 만료일이 한참 지났어도 다시 잰 것이면 지금부터 센다', async () => {
        const { candidate } = await promoted('-95 days');
        await reevaluate(candidate, 'late', '1 day');
        expect(await settleExpiringPromotions(pool)).toEqual({ renewed: 1, demoted: 0 });
        expect(await daysLeft(candidate)).toBeCloseTo(90, 1);
    });

    it('승인만 된 것과 전체 적용된 것도 같다. 만료된 지침은 정리 전에도 실리지 않고, 넓힐 수 없다', async () => {
        const [approved, active] = [await promoted('-1 minute', { stage: 'approved' }), await promoted('-1 minute', { stage: 'active' })];
        expect(await new RsiPromotionRepository(pool).listApplicable({ surface: 'agent_task', userId: 'root', canaryStages: ['admin', 'opt_in', 'all'], limit: 10 })).toEqual([]);
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        await expect(advancePromotion(pool, { id: approved.id, by: 'root' })).rejects.toMatchObject({ statusCode: 409, code: 'RSI_REFUSED' });
        expect(await settleExpiringPromotions(pool)).toEqual({ renewed: 0, demoted: 2 });
        expect([(await last(approved.id)).stage, (await last(active.id)).stage]).toEqual(['demoted', 'demoted']);
    });

    it('RSI 가 꺼져 있으면 DB 를 읽지 않는다. 켜져 있으면 보존 정리와 같은 회차에 돌고, 실패해도 정리는 한다', async () => {
        const { id, candidate } = await promoted('-1 minute');
        await pool.query(`UPDATE rsi_rubrics SET created_at = NOW()`);
        applySettingsOverlay({});
        const query = jest.fn();
        expect(await settleExpiringPromotions({ query } as unknown as Pool)).toEqual({ renewed: 0, demoted: 0 });
        expect(query).not.toHaveBeenCalled();
        await createEvidenceTick(() => pool)();
        // 꺼져 있는 동안에는 승격 기록을 건드리지 않는다
        expect([(await last(id)).stage, (await pool.query('SELECT status FROM rsi_candidates WHERE id = $1', [candidate])).rows[0].status]).toEqual(['canary', 'canary']);
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        await createEvidenceTick(() => pool)();
        expect((await last(id)).stage).toBe('demoted');

        const draft = await promoted('-1 minute');
        await pool.query(`UPDATE rsi_candidates SET status = 'draft' WHERE id = $1`, [draft.candidate]);
        await pool.query('DELETE FROM rsi_promotions WHERE id = $1', [draft.id]);
        const broken = new Proxy(pool, { get: (t, k) => (k === 'query' ? (text: string, params?: unknown[]) => (text.includes('expires_exact') ? Promise.reject(new Error('broken')) : t.query(text, params)) : Reflect.get(t, k)) });
        await createEvidenceTick(() => broken)();
        expect((await pool.query('SELECT status FROM rsi_candidates WHERE id = $1', [draft.candidate])).rows[0].status).toBe('expired');
    });
});
