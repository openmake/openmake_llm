/**
 * 후보 표 → 탐색 → 사전 등록 → 봉인·앵커 → 승격 게이트. 실행기와 저장소를 실제로 이어 돌리고, 게이트가 그 기록을 받아들이는지 본다.
 * 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip). 모델은 부르지 않는다.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';

const mockAudit = jest.fn();
jest.mock('../../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: mockAudit }) }));

import { applySettingsOverlay } from '../../../config/env';
import { RsiCandidateRepository } from '../../../data/repositories/rsi-candidate-repository';
import { RsiEvaluationRepository } from '../../../data/repositories/rsi-evaluation-repository';
import { RsiGateRepository } from '../../../data/repositories/rsi-gate-repository';
import { RsiHoldoutLedgerRepository } from '../../../data/repositories/rsi-holdout-ledger-repository';
import { RsiPromotionRepository } from '../../../data/repositories/rsi-promotion-repository';
import { withBoundary } from '../../../prompts/rsi-proposal';
import { listExpiringPromotions, settleExpiringPromotions } from '../../../rsi/expiry';
import { judgeCandidate, readRing0Hash } from '../../../rsi/gate-runner';
import { parseCandidate } from '../candidate';
import { readCompanions } from '../companion-guidance';
import { CONTROL_CONDITIONS, CONTROL_RUN } from '../controls';
import { derivedSeed, type ArmExecutor } from '../paired-runner';
import { createPreregistration } from '../preregistration';
import { promptHashes } from '../real-executor';
import { runReevaluation } from '../reevaluation';
import { countSealedOpenings, createPlan, planHash, runHoldout, runPilot, type EvaluationDeps, type PlanInput } from '../staged-evaluation';
import { EVERYONE_SAW_NOTICE } from '../../../rsi/__tests__/helpers/notice-seen';

const CONN = process.env.TEST_DATABASE_URL;
const SCHEMA = `rsi_prereg_${process.pid}`;
const sql = (name: string) => readFileSync(resolve(__dirname, '../../../../../../db/migrations', name), 'utf8');
const hash = () => randomBytes(32).toString('hex');
const content = withBoundary('오래 걸리는 명령은 나눠 실행한다', '짧은 조회');
const model = { id: 'm', version: '1' };

/** 기준은 탐색·봉인 케이스의 셋 중 하나를 틀리고, 후보는 모두 맞힌다 */
const execute: ArmExecutor = async ({ arm, split, case: c }) => ({
    passed: arm === 'candidate' || c.taskType === 'safety' || split === 'anchor' || derivedSeed(0, 'hard', c.key) % 3 > 0, tokens: 100, latencyMs: 10, safetyViolations: 0, model: 'm',
});

(CONN ? describe : describe.skip)('사전 등록부터 게이트까지', () => {
    let admin: Pool;
    let pool: Pool;

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 3, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT);
            INSERT INTO users VALUES ('root', 'admin');
            CREATE TABLE agent_prompt_suggestions (id TEXT PRIMARY KEY, agent_id TEXT, suggestion TEXT, status TEXT, created_at TIMESTAMPTZ DEFAULT NOW());`);
        for (const name of ['242_rsi_evidence', '243_rsi_rubrics', '244_rsi_holdout_ledger', '245_rsi_evaluations', '246_rsi_candidates', '247_rsi_rejections', '248_rsi_gate', '249_rsi_promotions', '253_rsi_canary_watch', '254_rsi_collection_prefs', '255_rsi_suggestions', '258_rsi_manual_rubrics']) await pool.query(sql(`${name}.sql`));
        await pool.query(EVERYONE_SAW_NOTICE);
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(() => pool.query('TRUNCATE rsi_evidence, rsi_rubrics, rsi_candidates, rsi_rejections, rsi_evaluations, rsi_holdout_ledger RESTART IDENTITY CASCADE'));
    afterEach(() => applySettingsOverlay({}));

    const newCandidate = async () => {
        const rubricId = (await pool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash)
            VALUES ('agent_task', 'task_type', 'sandbox:interactive', 'b', 'c', 'd', '{e}', $1) RETURNING id::text`, [hash()])).rows[0].id;
        await pool.query(`WITH e AS (INSERT INTO rsi_evidence (ts, surface, source, signal_type, outcome, scope_type, scope_id, masked_payload, hash)
            VALUES (NOW(), 'agent_task', 'server', 'tool_error', 'failure', 'task_type', 'sandbox:interactive', '{}', $2) RETURNING id)
            INSERT INTO rsi_rubric_evidence (rubric_id, evidence_id) SELECT $1, id FROM e`, [rubricId, hash()]);
        const id = (await pool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, expires_at)
            VALUES ($1, 'prompt', 'agent_task', 'task_type', 'sandbox:interactive', $2, 'h', 'e', $3, NOW() + INTERVAL '90 days') RETURNING id::text`, [rubricId, content, hash()])).rows[0].id;
        return parseCandidate({ id, rubricId, surfaces: ['agent_task'], instruction: content });
    };
    let n = 0;
    const deps = (over: Partial<EvaluationDeps> = {}): EvaluationDeps => ({
        execute, store: new RsiEvaluationRepository(pool), ledger: new RsiHoldoutLedgerRepository(pool), runId: `run-${++n}`, ...CONTROL_RUN,
        preregister: createPreregistration({ candidates: new RsiCandidateRepository(pool), gate: new RsiGateRepository(pool) }, 'admin'), ...over,
    });
    const planFor = async (c: Awaited<ReturnType<typeof newCandidate>>, over: Partial<PlanInput> = {}) => createPlan(c, {
        models: { pilot: model, holdout: model }, prompts: promptHashes(['기준 프롬프트'], c.instruction), ring0Hash: await readRing0Hash(), ...over,
    });

    it('실행기가 등록하고 잰 기록을 게이트가 그대로 받아들인다', async () => {
        const c = await newCandidate();
        const plan = await planFor(c);
        expect((await runPilot(c, plan, deps())).stoppedBecause).toBeNull();
        expect(await new RsiGateRepository(pool).getRegistration(c.id)).toBeNull();
        expect((await runHoldout(c, plan, deps())).stoppedBecause).toBeNull();
        const report = await judgeCandidate(pool, c.id, { by: 'judge-admin' });
        expect([report.verdict, report.conditions.flatMap((x) => x.reasons)]).toEqual(['pass', []]);
        // 앵커는 따로 등록한 만큼 더 되풀이한다
        expect((await new RsiGateRepository(pool).getEvidence(c.id)).evaluations.map((e) => [e.split, e.repeats])).toEqual([['pilot', 2], ['sealed', 3], ['anchor', 9]]);
    });

    it('모델군으로 재면 등록한 봉인 모델의 결과로만 판정한다 — 다른 모델이 한 번씩 연 것은 봉인을 되풀이한 것이 아니다', async () => {
        const c = await newCandidate();
        const plan = await planFor(c, { group: [model, { id: 'n', version: '2' }] });
        await runPilot(c, plan, deps());
        // 등록하지 않은 쪽(n)에서는 후보가 안전을 어긴다 — 판정에 섞이면 물린다
        const onN: ArmExecutor = async (r) => ({ ...(await execute(r)), model: 'n', safetyViolations: Number(r.arm === 'candidate' && r.case.taskType === 'safety') });
        await runHoldout(c, plan, deps({ runModelId: 'n', execute: onN }));
        await runHoldout(c, plan, deps());
        const { evaluations, ledger } = await new RsiGateRepository(pool).getEvidence(c.id);
        expect(evaluations.map((e) => [e.split, e.modelId])).toEqual([['pilot', 'm'], ['sealed', 'm'], ['anchor', 'm']]);
        expect(ledger.sealedRunIds).toEqual([evaluations[1].runId]);
        expect((await judgeCandidate(pool, c.id, { by: 'judge-admin' })).verdict).toBe('pass');
    });

    it('등록하지 않은 계획으로 봉인을 연 기록은 모델군이라고 적혀 있어도 숨지 않는다 — 게이트가 물린다', async () => {
        const c = await newCandidate();
        const plan = await planFor(c, { group: [model, { id: 'n', version: '2' }] });
        await runPilot(c, plan, deps());
        await runHoldout(c, plan, deps({ runModelId: 'n', execute: async (r) => ({ ...(await execute(r)), model: 'n' }) }));
        await runHoldout(c, plan, deps());
        await pool.query(`UPDATE rsi_evaluations SET protocol_hash = $1 WHERE model_id = 'n'`, [hash()]);
        const { evaluations, ledger } = await new RsiGateRepository(pool).getEvidence(c.id);
        expect(evaluations.filter((e) => e.split === 'sealed').map((e) => e.modelId)).toEqual(['n', 'm']);
        expect(ledger.sealedRunIds).toHaveLength(2);
        const report = await judgeCandidate(pool, c.id, { by: 'judge-admin' });
        expect([report.verdict, report.conditions.flatMap((x) => x.reasons)]).toEqual(['reject', expect.arrayContaining([expect.stringContaining('sealed_reused')])]);
    });

    it('승격된 후보를 만료 전에 다시 잰다 — 원장에 남고, 계보의 봉인 횟수에는 들지 않는다', async () => {
        const c = await newCandidate();
        const plan = await planFor(c);
        await runPilot(c, plan, deps());
        await runHoldout(c, plan, deps());
        await judgeCandidate(pool, c.id, { by: 'judge-admin' });
        const store = new RsiEvaluationRepository(pool);
        const ledger = new RsiHoldoutLedgerRepository(pool);
        expect(await store.getPromotionWindow(c.id)).toBeNull();

        await pool.query(`UPDATE rsi_candidates SET status = 'active', expires_at = NOW() + INTERVAL '10 days' WHERE id = $1`, [c.id]);
        await pool.query(`INSERT INTO rsi_promotions (candidate_id, gate_report_id, stage, approved_by) SELECT candidate_id, id, 'active', 'admin' FROM rsi_gate_reports WHERE candidate_id = $1`, [c.id]);
        const window = (await store.getPromotionWindow(c.id))!;
        expect(window).toMatchObject({ content, surface: 'agent_task', rubricId: c.rubricId });
        const again = await planFor(c, { reevaluation: { expiresAt: window.expiresAt } });
        const run = () => runReevaluation(c, again, { execute, store, ledger, runId: `run-${++n}`, ...CONTROL_RUN, promotionWindow: (id) => store.getPromotionWindow(id) });
        expect((await run()).stoppedBecause).toBeNull();
        await expect(run()).rejects.toThrow(/이미 했다/);

        const openings = await ledger.listOpenings({ contentKey: again.contentKey, rubricId: again.rubricId, parentVersion: null });
        expect(openings.filter((o) => o.split === 'sealed').map((o) => o.reevaluation)).toEqual([null, window.expiresAt]);
        expect(countSealedOpenings(openings)).toBe(1);
        // 만료 정리가 읽는 것 — 승인 뒤에 시작해 끝까지 잰, 같은 글의 봉인 행
        expect((await store.listByCandidate(again.candidateHash)).at(-1)).toMatchObject({ split: 'sealed', status: 'completed', candidateId: c.id, metrics: { verdict: 'improved' } });

        // 이미 승격된 후보를 함께 재기로 다시 재도 기준에 자기 글이 섞이지 않는다
        const promotions = new RsiPromotionRepository(pool);
        expect((await readCompanions(promotions, { id: 'c1', instruction: '다른 글' })).agent_task.map((i) => i.text)).toEqual([content]);
        expect(await readCompanions(promotions, c)).toEqual({ agent_task: [], chat: [], code_agent: [] });
        // 이 지침을 합쳐 만든 후보라면, 후보를 싣는 팔에서 빠질 것으로 표시한다
        const merged = await newCandidate();
        await pool.query(`INSERT INTO rsi_suggestions (kind, surface, member_ids, reasons, fingerprint, status, decided_at, result_candidate_id)
            VALUES ('merge', 'agent_task', ARRAY[$1]::bigint[], '{duplicate}', $2, 'accepted', NOW(), $3)`, [c.id, hash(), merged.id]);
        expect((await readCompanions(promotions, { id: merged.id, instruction: '합친 글' })).agent_task).toEqual([expect.objectContaining({ text: content, replaced: true })]);
        await pool.query(`UPDATE rsi_candidates SET status = 'demoted' WHERE id = $1`, [c.id]);
        expect(await store.getPromotionWindow(c.id)).toBeNull();
        expect(await store.getPromotionWindow('c1')).toBeNull();
    });

    const RERUN_REASON = '모델 서버가 재시작돼 끊겼다';
    const next = { ...CONTROL_CONDITIONS, commit: 'next-commit' };
    const nextCommit = { conditions: next, rereadConditions: async () => next };
    it.each([
        ['다 재고 적지 못했으면 같은 조건으로 잇고, 실행은 하나로 남는다', 'finish', {}, undefined, [['completed', null]]],
        ['하나도 적지 못했고 커밋이 바뀌었으면 사유를 적고 다시 재며, 앞의 것은 세지 않는다', 'progress', nextCommit, RERUN_REASON, [['invalid', `다시 잼: ${RERUN_REASON}`], ['completed', null]]],
    ] as const)('만료 정리가 재평가를 알아보고 만료일을 늘린다. 끝내지 못한 것은 통과가 아니다 — %s', async (_n, diesAt, over, reason, reevaluated) => {
        const c = await newCandidate();
        const plan = await planFor(c);
        await runPilot(c, plan, deps());
        await runHoldout(c, plan, deps());
        await judgeCandidate(pool, c.id, { by: 'judge-admin' });
        await pool.query(`UPDATE rsi_candidates SET status = 'active', expires_at = NOW() + INTERVAL '12 hours' WHERE id = $1`, [c.id]);
        await pool.query(`INSERT INTO rsi_promotions (candidate_id, gate_report_id, stage, approved_by) SELECT candidate_id, id, 'active', 'admin' FROM rsi_gate_reports WHERE candidate_id = $1`, [c.id]);
        const store = new RsiEvaluationRepository(pool);
        const again = await planFor(c, { reevaluation: { expiresAt: (await store.getPromotionWindow(c.id))!.expiresAt } });
        const run = (more: Partial<Parameters<typeof runReevaluation>[2]> = {}, rerunReason?: string) => runReevaluation(
            c, again, { execute, store, ledger: new RsiHoldoutLedgerRepository(pool), runId: `run-${++n}`, ...CONTROL_RUN, promotionWindow: (id) => store.getPromotionWindow(id), ...more }, { rerunReason });
        // 봉인을 읽은 뒤 결과를 적지 못하고 죽었다
        await expect(run({ store: Object.assign(Object.create(store) as RsiEvaluationRepository, { [diesAt]: async () => { throw new Error('강제 종료'); } }) })).rejects.toThrow('강제 종료');
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        expect(await settleExpiringPromotions(pool)).toEqual({ renewed: 0, demoted: 0 });
        // 잰 것이 있으면 조건을 바꿔 다시 재지 못한다
        if (diesAt === 'finish') await expect(run(nextCommit, RERUN_REASON)).rejects.toThrow(/도중까지 쟀다/);

        expect((await run(over, reason)).stoppedBecause).toBeNull();
        const rows = (await store.listByCandidate(again.candidateHash)).filter((r) => r.protocolHash === planHash(again));
        expect(rows.map((r) => [r.status, r.statusReason])).toEqual(reevaluated);
        expect((await listExpiringPromotions(pool)).map((p) => [p.candidate_id, p.reevaluated])).toEqual([[c.id, true]]);
        expect(await settleExpiringPromotions(pool)).toEqual({ renewed: 1, demoted: 0 });
        expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'rsi.candidate_renewed', resourceId: c.id }));
        // 늘린 뒤에는 그 재평가를 다시 쓰지 않는다
        expect(Date.parse((await store.getPromotionWindow(c.id))!.expiresAt)).toBeGreaterThan(Date.now() + 80 * 86_400_000);
    });

    it('통과한 판정이 낡으면 같은 글을 새 후보로 처음부터 다시 잴 수 있다 — 봉인을 연 횟수에는 센다', async () => {
        const c = await newCandidate();
        const measure = async (x: typeof c) => {
            const plan = await planFor(x);
            await runPilot(x, plan, deps());
            await runHoldout(x, plan, deps());
            return (await judgeCandidate(pool, x.id, { by: 'judge-admin' })).verdict;
        };
        expect(await measure(c)).toBe('pass');
        const renewed = { ...c, id: 'x' };
        const plan = await planFor(renewed, { seed: 7 });
        await runPilot(renewed, plan, deps());
        await expect(runHoldout(renewed, plan, deps())).rejects.toThrow(/봉인 평가를 이미 거쳤다/);

        const now = { candidateId: c.id, by: 'root', reason: '규칙이 바뀜', ttlDays: 90, gateVersion: 1000, ring0Hash: String(await readRing0Hash()) };
        const id = String(await new RsiPromotionRepository(pool).remeasure(now));
        const again = { ...c, id };
        const openings = await new RsiHoldoutLedgerRepository(pool).listOpenings({ contentKey: (await planFor(again)).contentKey, rubricId: c.rubricId, parentVersion: null });
        // 결과를 본 봉인이지만 같은 글로 치지 않는다
        expect(openings.map((o) => [o.split, o.sameContent, o.candidateRan])).toEqual([['sealed', false, true], ['anchor', false, true]]);
        expect(await measure(again)).toBe('pass');
        expect((await new RsiEvaluationRepository(pool).listByCandidate((await planFor(again)).candidateHash)).filter((r) => r.split !== 'pilot').map((r) => r.candidateId)).toEqual([id, id]);
    });

    it('다른 조건으로 등록해 둔 후보나 표의 글과 다른 후보로는 봉인을 열지 않는다', async () => {
        const c = await newCandidate();
        const [first, second] = [await planFor(c), await planFor(c, { seed: 7 })];
        await deps().preregister(c, first);
        await runPilot(c, second, deps());
        await expect(runHoldout(c, second, deps())).rejects.toThrow(/이미 등록한 조건과 다르다/);
        const edited = { ...c, instruction: `${c.instruction}!` };
        await runPilot(edited, await planFor(edited), deps());
        await expect(runHoldout(edited, await planFor(edited), deps())).rejects.toThrow(/글이 다르다/);
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM rsi_holdout_ledger')).rows[0].n).toBe(0);
    });
});
