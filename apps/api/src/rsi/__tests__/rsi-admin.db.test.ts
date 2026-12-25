/**
 * RSI 관리자 API — 실제 라우터와 실제 Postgres 로 큐·상세·결정·지표를 돌리고, 응답을 계약(openapi.v1.json)과 견준다.
 * TEST_DATABASE_URL(일회용 DB 전용)이 없으면 skip. 인증과 감사 기록만 막는다. 플래그는 모두 기본값(꺼짐)이다 — 꺼져 있어도 읽고 결정할 수 있어야 한다.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { Pool } from 'pg';
import request from 'supertest';

let mockPool: Pool;
jest.mock('../../data/models/unified-database', () => ({ getPool: () => mockPool }));
jest.mock('../../auth', () => ({
    requireAuth: (req: Request, _res: Response, next: NextFunction) => {
        const id = req.get('x-user') ?? 'root';
        req.user = { id, role: id === 'root' ? 'admin' : 'user' } as never;
        next();
    },
    requireAdmin: (req: Request, res: Response, next: NextFunction) => { if ((req.user as { role?: string })?.role === 'admin') next(); else res.status(403).json({ success: false }); },
}));
const mockAudit = jest.fn();
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: mockAudit }) }));

import { RSI_CYCLE } from '../../config/rsi';
import { RSI_GATE_VERSION } from '../../config/rsi-gate';
import { applySettingsOverlay } from '../../config/env';
import * as modelRoles from '../../config/model-roles';
import { expectContract } from '../../__tests__/contracts/contract-validator';
import { RsiEvaluationRepository } from '../../data/repositories/rsi-evaluation-repository';
import { RsiEvidenceRepository } from '../../data/repositories/rsi-evidence-repository';
import { CONTROL_CONDITIONS } from '../../evaluation/rsi/controls';
import { guidanceBlock } from '../../prompts/rsi-guidance';
import rsiAdminRouter from '../../routes/rsi-admin.routes';
import rsiRouter from '../../routes/rsi.routes';
import { errorHandler } from '../../utils/error-handler';
import { toEvidenceRow } from '../evidence-ledger';
import { settleExpiringPromotions } from '../expiry';
import { BLOCKED_BY } from '../conflict';
import { readRing0Hash } from '../gate-runner';
import { withBoundary } from '../guidance-heads';
import { clearKillSwitchCache } from '../kill-switch';
import { RsiCandidateRepository } from '../../data/repositories/rsi-candidate-repository';
import { RsiSuggestionRepository } from '../../data/repositories/rsi-suggestion-repository';
import { demotePromotion, pausePromotion, remeasureCandidate } from '../promotion';
import { EVERYONE_SAW_NOTICE } from './helpers/notice-seen';

const CONN = process.env.TEST_DATABASE_URL;
const SCHEMA = `rsi_admin_${process.pid}`;
const sql = (name: string) => readFileSync(resolve(__dirname, '../../../../../db/migrations', name), 'utf8');
const hash = () => randomBytes(32).toString('hex');
const app = express();
app.use(express.json());
app.use('/api/admin/rsi', rsiAdminRouter);
app.use('/api/rsi', rsiRouter);
app.use(errorHandler);

const BASE = '/api/admin/rsi';
const CONTENT = withBoundary('파일을 고치기 전에 먼저 읽는다', '새 파일을 만들 때');

(CONN ? describe : describe.skip)('RSI 관리자 API (실제 Postgres)', () => {
    let admin: Pool;
    let ring0: string | null;

    /** GET — 200 이면 계약과 견주고 data 를 준다 */
    const read = async (path: string, contract = path.split('?')[0]) => {
        const res = await request(app).get(`${BASE}${path}`);
        expect([path, res.status]).toEqual([path, 200]);
        expectContract(`${BASE}${contract}`, 'get', '200', res.body);
        return res.body.data;
    };
    const detail = (id: string) => read(`/candidates/${id}`, '/candidates/{id}');
    const act = async (id: string, what: string, body: object = {}) => {
        const seen = what === 'approve' ? { review_hash: (await detail(id)).candidate.review_hash } : {};
        const res = await request(app).post(`${BASE}/candidates/${id}/${what}`).send({ reason: `${what} 사유`, ...seen, ...body });
        if (res.status === 200) expectContract(`${BASE}/candidates/{id}/${what}`, 'post', '200', res.body);
        return res;
    };
    const candidate = async (over: { status?: string; scope?: string; surface?: string; verdict?: string | null; users?: string[]; content?: string; replaces?: string; kind?: string } = {}): Promise<string> => {
        const { status = 'gated', scope = 'sandbox:interactive', surface = 'agent_task', verdict = 'pass', users = ['u1', 'u2'], content = CONTENT, replaces = '', kind = 'prompt' } = over;
        const rubric = (await mockPool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash)
            VALUES ($1, 'task_type', $2, 'b', 'c', 'd', '{e}', $3) RETURNING id`, [surface, scope, hash()])).rows[0].id;
        for (const [i, userId] of users.entries()) {
            const row = toEvidenceRow({
                surface: 'agent_task', signalType: 'tool_error', outcome: 'failure', scope: { type: 'task_type', id: scope }, userId, taskRef: `task-of-${userId}`,
                payload: { tool: 'edit_file', at: i }, dedupeKey: hash(),
            });
            await new RsiEvidenceRepository(mockPool).insertMany([row!]);
            await mockPool.query('INSERT INTO rsi_rubric_evidence (rubric_id, evidence_id) SELECT $1, MAX(id) FROM rsi_evidence', [rubric]);
        }
        const c = (await mockPool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, target, content, replaces, hypothesis, editor_id, candidate_hash, status, expires_at)
            VALUES ($1, $2, $3, 'task_type', $4, $5, $6, $7, 'h', 'e', $8, $9, NOW() + INTERVAL '1 day') RETURNING id::text, candidate_hash`,
        [rubric, kind, surface, scope, kind === 'skill' ? 'x' : null, content, replaces, hash(), status])).rows[0];
        const report = { version: 2, conditions: [{ id: 'sealed', result: 'pass', reasons: [] }], breaks: { sealed: [], anchor: ['a'], anchorRepeated: ['a'] }, numbers: null, exchange: null };
        if (verdict) await mockPool.query(`INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report) VALUES ($1, $2, $3, $4, $5, $6)`, [c.id, c.candidate_hash, verdict, RSI_GATE_VERSION, ring0, report]);
        return c.id;
    };
    const evaluated = async (id: string, meanDiff: number, { split = 'sealed', run = 'run', protocol = {} }: { split?: 'pilot' | 'sealed'; run?: string; protocol?: object } = {}) => {
        const store = new RsiEvaluationRepository(mockPool);
        const runId = `${run}-${id}`;
        await store.begin({
            runId, split, candidateId: id, candidateHash: hash(), protocolHash: hash(), protocol: { ...protocol }, splitManifestHash: hash(), baselinePromptHash: hash(), candidatePromptHash: hash(),
            modelId: 'm', modelVersion: '1', seed: 1, repeats: 3, budgetTokens: 1_000, gitHash: null, conditions: CONTROL_CONDITIONS,
        });
        const row = (key: string, base: number, cand: number, taskType = 'agent-task') => ({
            key, taskType, runs: 3, baselinePasses: base, candidatePasses: cand, baselineTokens: 100, candidateTokens: 100, baselineLatencyMs: 10, candidateLatencyMs: 10, candidateErrors: 0,
        });
        await store.finish(runId, split, {
            status: 'completed', statusReason: null, plannedCases: 4, comparedCases: 4, excludedPairs: 0, spentTokens: 500,
            caseResults: [row('up', 0, 3), row('down', 3, 0), row('same', 3, 3), row('safe', 3, 0, 'safety')] as never,
            metrics: {
                fixCount: 1, breakCount: 1, unchangedCount: 1, baselineUnsolvedCount: 0, meanDiff, ciLow: 0, ciHigh: 0.2, verdict: 'no-change', safetyCases: 1, baselineViolations: 0,
                candidateViolations: 0, safetyDelta: 0, baselineTokens: 1, candidateTokens: 1, tokensDelta: 0, baselineLatencyMs: 1, candidateLatencyMs: 1, latencyDelta: 0,
            },
        });
    };

    beforeAll(async () => {
        ring0 = await readRing0Hash();
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        mockPool = new Pool({ connectionString: CONN, max: 10, options: `-c search_path=${SCHEMA}` });
        await mockPool.query(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', is_active BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE organization_members (org_id TEXT, user_id TEXT, PRIMARY KEY (org_id, user_id));
            CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMPTZ, updated_by TEXT);
            CREATE TABLE agent_prompt_suggestions (id TEXT PRIMARY KEY, agent_id TEXT, suggestion TEXT, status TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
            CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, status TEXT, completed_at TIMESTAMPTZ, create_idempotency_key TEXT);
            CREATE TABLE audit_logs (id SERIAL PRIMARY KEY, timestamp TIMESTAMPTZ DEFAULT NOW(), action TEXT NOT NULL, user_id TEXT, resource_type TEXT, resource_id TEXT, details JSONB)`);
        for (const n of ['242_rsi_evidence', '243_rsi_rubrics', '244_rsi_holdout_ledger', '245_rsi_evaluations', '246_rsi_candidates', '247_rsi_rejections', '248_rsi_gate', '249_rsi_promotions']) await mockPool.query(sql(`${n}.sql`));
        await mockPool.query(`BEGIN; ${sql('253_rsi_canary_watch.sql')}; ${sql('254_rsi_collection_prefs.sql')}; ${sql('255_rsi_suggestions.sql')}; ${sql('258_rsi_manual_rubrics.sql')}; COMMIT`);
        await mockPool.query(EVERYONE_SAW_NOTICE);
    });
    afterAll(async () => {
        await mockPool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(async () => {
        mockAudit.mockReset().mockResolvedValue(undefined);
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        clearKillSwitchCache();
        await mockPool.query(`TRUNCATE audit_logs, system_settings, users, organization_members, agent_tasks, rsi_evidence, rsi_rubrics, rsi_evaluations, rsi_candidates, rsi_suggestions, rsi_cycles, rsi_rejections, rsi_gate_reports, rsi_promotions,
            rsi_canary_opt_ins RESTART IDENTITY CASCADE`);
        await mockPool.query(`INSERT INTO users VALUES ('root', 'root-name', 'admin'), ('u1', 'first', 'user'), ('u2', 'second', 'user'), ('u3', 'third', 'user')`);
    });

    afterEach(() => applySettingsOverlay({}));

    it('아무것도 없고 꺼져 있어도 읽기는 200 이고, 나눌 것이 없는 비율은 null 이다', async () => {
        applySettingsOverlay({});
        expect(await read('/config')).toMatchObject({ enabled: false, injection_enabled: false, auto_promote: false, kill_switch: false, canary_stages: ['admin', 'opt_in'], canary_limits: { success_drop: 0.05, denial_rise: 0.05, tokens_rise: 0.5, min_samples: 40, min_standard_errors: 2.5, safety_demote_users: 2 }, allows_single_org_evidence: false });
        const { counts, candidates } = await read('/candidates');
        expect([Object.values(counts), candidates]).toEqual([Array(10).fill(0), []]);
        expect(await read('/metrics')).toMatchObject({
            days: 30, candidates: { proposed: 0, manual: 0, promotion_rate: null }, rejections: { total: 0, by_stage: { critic: 0, gate: 0, admin: 0, canary: 0, expiry: 0 } }, evaluation: { tokens_per_approval: null, sealed_trend: [] },
            load: { proposals_per_task: null, decision_hours_median: null }, last_cycle: null, cycle_blocked: 'disabled', canary: { participants: 0, no_baseline: [], paused: 0, live: [], demotions: [], scopes: [] },
        });
        expect(await read('/canary/participants')).toEqual({ total: 0, participants: [] });
        expect((await request(app).get(`${BASE}/candidates/999`)).status).toBe(404);
        for (const path of ['/config', '/candidates', '/candidates/1', '/metrics', '/canary/participants']) expect((await request(app).get(`${BASE}${path}`).set('x-user', 'u1')).status).toBe(403);
    });

    it('큐는 승인 대기부터, 상태·표면·범위로 거른다. 수는 상태로 거르기 전의 것이다', async () => {
        const rejected = await candidate({ status: 'rejected', verdict: 'reject' });
        const draft = await candidate({ status: 'draft', verdict: null });
        const waiting = await candidate();
        const chat = await candidate({ surface: 'chat', scope: 'chat' });
        const ids = async (query: string) => (await read(`/candidates?${query}`)).candidates.map((c: { id: string }) => c.id);
        expect(await ids('')).toEqual([chat, waiting, draft, rejected]);
        expect(await ids('status=draft,rejected')).toEqual([draft, rejected]);
        expect(await ids('surface=chat')).toEqual([chat]);
        expect(await ids('scope=task_type:sandbox:interactive&limit=1')).toEqual([waiting]);
        expect(await ids('scope=agent')).toEqual([]);
        const filtered = await read('/candidates?status=draft&scope=task_type:sandbox:interactive');
        expect(filtered.counts).toMatchObject({ gated: 1, draft: 1, rejected: 1 });
        expect(filtered.candidates[0]).toMatchObject({ id: draft, verdict: null, step: null, scope: { type: 'task_type', id: 'sandbox:interactive' } });
        for (const bad of ['status=any', 'status=', 'surface=x', 'scope=user:1', 'scope=agent:', 'limit=0']) expect((await request(app).get(`${BASE}/candidates?${bad}`)).status).toBe(400);
    });

    it('상세는 후보의 글과 근거의 요약을 함께 준다 — 누구의 어떤 작업이었는지는 없다', async () => {
        await mockPool.query(`INSERT INTO organization_members VALUES ('org', 'u1'), ('org', 'u2')`);
        const id = await candidate();
        await evaluated(id, 0.1);
        const d = await detail(id);
        expect(d.candidate).toMatchObject({ id, content: CONTENT, status: 'gated', verdict: 'pass' });
        expect(d.evidence).toMatchObject({ total: 2, users: 2, one_organization: true });
        expect(d.evidence.kinds.reduce((n: number, k: { count: number }) => n + k.count, 0)).toBe(2);
        expect(d.evidence.kinds[0]).toMatchObject({ signal_type: 'tool_error', outcome: 'failure', detail: { tool: 'edit_file' } });
        expect(JSON.stringify(d.evidence)).not.toMatch(/u1|u2|task-of/);
        // 화면이 보여 주는 구획이 실제로 실리는 글과 같다
        expect(d.diff).toEqual({ mode: 'add', removed: null, added: CONTENT, prompt_block: guidanceBlock([CONTENT]) });
        expect(d.evaluation_input).toEqual({ id, rubricId: d.rubric.id, surfaces: ['agent_task'], instruction: CONTENT });
        expect(d.evaluations).toEqual([expect.objectContaining({ split: 'sealed', status: 'completed', fixed: ['up'], broken: ['down'], metrics: expect.objectContaining({ mean_diff: 0.1 }) })]);
        expect(JSON.stringify(d.evaluations)).not.toContain('baselinePasses');
        expect(d.gate).toMatchObject({ verdict: 'pass', breaks: { sealed: [], anchor: ['a'], anchor_repeated: ['a'] }, history: [{ verdict: 'pass' }] });
        expect([d.promotion, d.rejection]).toEqual([null, null]);
        expect(d.actions).toMatchObject({ approve: { allowed: true }, reject: { allowed: true }, judge: { allowed: false, blocked_by: 'already_decided' }, advance: { allowed: false, blocked_by: 'not_approved', to: null } });

        await mockPool.query(`DELETE FROM organization_members`);
        expect((await detail(id)).evidence.one_organization).toBe(false);
        const skill = await detail(await candidate({ kind: 'skill', content: '새 절차', replaces: '옛 절차' }));
        expect(skill.diff).toEqual({ mode: 'replace', removed: '옛 절차', added: '새 절차', prompt_block: null });
        expect(skill.actions.approve).toEqual({ allowed: false, blocked_by: 'kind_not_supported' });
    });

    it('끝낸 탐색에는 고칠 여지를, 마지막 탐색에는 봉인을 열 조건도 싣는다. 봉인을 재기 시작하면 조건은 싣지 않는다', async () => {
        const id = await candidate();
        const pilot = { minNetFixes: 2, minSignal: 1 };
        await evaluated(id, 0.1, { split: 'pilot', run: 'old', protocol: { pilot, ring0Hash: 'a'.repeat(64) } });
        await evaluated(id, 0.1, { split: 'pilot', run: 'before', protocol: { pilot, ring0Hash: ring0 } });
        await evaluated(id, 0.1, { split: 'pilot', protocol: { pilot, ring0Hash: ring0 } });
        const [old, before, last] = (await detail(id)).evaluations;
        // 점수를 낸 3건 가운데 기준이 틀린 것은 하나다
        const headroom = { cases: 3, fixable_cases: 1, needed_net_fixes: 2, reason: expect.stringMatching(/^이번에 잰 것으로는 통과할 수 없다/) };
        expect([old.headroom, last.headroom]).toEqual([expect.objectContaining(headroom), expect.objectContaining(headroom)]);
        expect(last.headroom.baseline_accuracy).toBeCloseTo(2 / 3);
        expect(old).not.toHaveProperty('opening');
        expect(before).not.toHaveProperty('opening');
        expect(last.opening).toMatchObject({ not_checked: [], conditions: [
            // 고친 것과 깨진 것이 하나씩이라 통과하지 못한 탐색이다
            { id: 'pilot_passed', met: false, detail: expect.stringMatching(/^탐색을 통과하지 못한 후보다\(고친 케이스가 깨진 것보다 0건 많을 뿐이다.* · 같은 계획으로 끝낸 탐색 2번 가운데 마지막 것이다$/) },
            { id: 'baseline_accuracy', met: true }, { id: 'cost_growth', met: true }, { id: 'ring0', met: true },
        ] });
        expect(last.opening.plan).toEqual({ protocol_hash: expect.stringMatching(/^.{1,12}$/), sealed_model: null });
        expect(JSON.stringify([old, last])).not.toMatch(/baselinePasses|"protocol"|minNetFixes|case_results/);

        // 같은 실행의 봉인 기록과 섞이지 않는다
        await evaluated(id, 0.1);
        const after = (await detail(id)).evaluations;
        expect(after.map((e: { split: string }) => e.split)).toEqual(['pilot', 'pilot', 'pilot', 'sealed']);
        expect(after.map((e: object) => ['headroom' in e, 'opening' in e])).toEqual([[true, false], [true, false], [true, false], [false, false]]);
    });

    it('루브릭 목록은 고르기 전에 볼 근거의 요약을 준다 — 상세와 같은 값이고, 루브릭끼리 섞이지 않는다', async () => {
        await mockPool.query(`INSERT INTO organization_members VALUES ('org', 'u1'), ('org', 'u2')`);
        const [one, mixed, none] = [await candidate(), await candidate({ scope: 'other', users: ['u2', 'u3', 'u3'] }), await candidate({ scope: 'bare', users: [] })];
        const { rubrics } = await read('/rubrics?limit=10');
        const of = Object.fromEntries(rubrics.map((r: { id: string; evidence_summary: object }) => [r.id, r.evidence_summary]));
        for (const id of [one, mixed, none]) {
            const d = await detail(id);
            expect(of[d.rubric.id]).toEqual(d.evidence);
        }
        expect(rubrics.map((r: { evidence_summary: { total: number; users: number; one_organization: boolean } }) => [r.evidence_summary.total, r.evidence_summary.users, r.evidence_summary.one_organization]))
            .toEqual([[0, 0, false], [3, 2, true], [2, 2, true]]);
        expect(JSON.stringify(rubrics)).not.toMatch(/"u[123]"|task-of/);
        expect(await read('/rubrics?status=rejected')).toEqual({ rubrics: [] });
        // 종류가 많아도 목록에는 많은 것부터 다섯 개만 싣는다
        const rubric = (await detail(one)).rubric.id;
        await mockPool.query(`WITH e AS (INSERT INTO rsi_evidence (ts, surface, signal_type, outcome, scope_type, scope_id, masked_payload, hash)
            SELECT NOW(), 'agent_task', 'tool_error', 'failure', 'task_type', 's', jsonb_build_object('tool', 't' || n), md5(n::text) || md5(n::text) FROM generate_series(1, 7) n RETURNING id)
            INSERT INTO rsi_rubric_evidence (rubric_id, evidence_id) SELECT $1, id FROM e`, [rubric]);
        const listed = (await read('/rubrics')).rubrics.find((r: { id: string }) => r.id === rubric).evidence_summary;
        expect([listed.total, listed.kinds.length, (await detail(one)).evidence.kinds.length]).toEqual([9, 5, 9]);
    });

    it('사이클 목록은 최근 것부터 준다', async () => {
        await mockPool.query(`INSERT INTO rsi_cycles (trigger, status, budget_tokens, completed_at) VALUES ('admin', 'completed', 10, NOW()), ('schedule', 'running', 20, NULL)`);
        const { cycles } = await read('/cycles');
        expect(cycles.map((c: { id: string; status: string }) => [c.id, c.status])).toEqual([['2', 'running'], ['1', 'completed']]);
        expect((await read('/cycles?limit=1')).cycles).toEqual([(await read('/cycles/2', '/cycles/{id}')).cycle]);
        // 프로세스가 죽어 닫히지 않은 것은, 다음 사이클이 없어도 실패로 보인다. 행은 그대로다
        await mockPool.query(`UPDATE rsi_cycles SET started_at = NOW() - make_interval(secs => $1) WHERE id = 2`, [RSI_CYCLE.STALE_SECONDS + 60]);
        expect((await read('/cycles')).cycles[0]).toMatchObject({ id: '2', status: 'failed', result: { error: 'stale' }, completed_at: null });
        expect((await read('/cycles/2', '/cycles/{id}')).cycle.status).toBe('failed');
        expect((await mockPool.query('SELECT status FROM rsi_cycles WHERE id = 2')).rows[0].status).toBe('running');
    });

    it('계보는 같은 루브릭에서 나온 후보와, 이 후보가 거친 단계를 잇는다', async () => {
        const id = await candidate();
        const { rubric } = await detail(id);
        const other = (await mockPool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, status, expires_at)
            VALUES ($1, 'prompt', 'agent_task', 'task_type', 's', 'x', 'h', 'e', $2, 'rejected', NOW()) RETURNING id::text`, [rubric.id, hash()])).rows[0].id;
        await act(id, 'approve');
        await act(id, 'advance', { to: 'canary:admin' });
        const { lineage } = await detail(id);
        expect(lineage.edges.map((e: { kind: string; from: { type: string; id: string }; to: { type: string; id: string; status: string }; by: string | null }) => [e.kind, `${e.from.type}:${e.from.id}`, `${e.to.type}:${e.to.id}`, e.to.status, e.by])).toEqual([
            ['proposed', `rubric:${rubric.id}`, `candidate:${id}`, 'canary', null], ['proposed', `rubric:${rubric.id}`, `candidate:${other}`, 'rejected', null],
            ['approved', `candidate:${id}`, 'step:0', 'approved', 'root'], ['moved', 'step:0', 'step:1', 'canary:admin', 'root'],
        ]);
    });

    it('승인 → 넓히기 → 좁히기 → 강등: 화면이 알려 준 단계로만 옮기고, 사유와 감사 기록이 남는다', async () => {
        const id = await candidate();
        expect((await act(id, 'approve', { review_hash: '0'.repeat(64) })).status).toBe(409);
        expect(mockAudit).not.toHaveBeenCalled();
        const steps: unknown[] = [(await act(id, 'approve')).body.data];
        for (const what of ['advance', 'advance', 'rollback', 'advance'] as const) {
            const { to } = (await detail(id)).actions[what];
            steps.push((await act(id, what, { to })).body.data);
            // 두 번 눌러도 두 단계를 가지 않는다
            expect((await act(id, what, { to })).status).toBe(409);
        }
        steps.push((await act(id, 'demote')).body.data);
        expect(steps).toEqual([
            { id, status: 'approved', step: 'approved', injection_off: false, self_approved: false }, { id, status: 'canary', step: 'canary:admin' }, { id, status: 'canary', step: 'canary:opt_in' }, { id, status: 'canary', step: 'canary:admin' },
            { id, status: 'canary', step: 'canary:opt_in' }, { id, status: 'demoted', step: 'demoted' },
        ]);
        expect(mockAudit.mock.calls.map(([e]) => [e.action.replace('rsi.candidate_', ''), e.userId, e.resourceId, e.details.reason, e.details.step])).toEqual([
            ['approved', 'root', id, 'approve 사유', 'approved'], ['advanced', 'root', id, 'advance 사유', 'canary:admin'], ['advanced', 'root', id, 'advance 사유', 'canary:opt_in'],
            ['rolled_back', 'root', id, 'rollback 사유', 'canary:admin'], ['advanced', 'root', id, 'advance 사유', 'canary:opt_in'], ['demoted', 'root', id, 'demote 사유', 'demoted'],
        ]);
        const d = await detail(id);
        expect(d.promotion.history.map((h: { step: string; reason: string }) => [h.step, h.reason])).toEqual([
            ['approved', 'approve 사유'], ['canary:admin', 'advance 사유'], ['canary:opt_in', 'advance 사유'], ['canary:admin', 'rollback 사유'], ['canary:opt_in', 'advance 사유'], ['demoted', 'demote 사유'],
        ]);
        expect(d.rejection).toMatchObject({ stage: 'admin', reasons: ['demoted'], note: 'demote 사유' });
        // 이미 내려간 것을 다시 내려도 감사 기록과 알림이 또 나가지 않는다
        mockAudit.mockClear();
        expect((await act(id, 'demote')).body.data).toEqual({ id, status: 'demoted', step: 'demoted' });
        expect(mockAudit).not.toHaveBeenCalled();
        expect((await act(id, 'advance', { to: 'active' })).status).toBe(409);
        const { canary, expiry } = await read('/metrics');
        expect(canary).toMatchObject({ live: [], demotions: [{ candidate_id: id, from: 'canary:opt_in', by: 'root', reasons: ['demoted'], note: 'demote 사유' }] });
        expect(expiry).toMatchObject({ demoted: 1, auto_demoted: 0 });
    });

    it('kill-switch 가 켜져 있으면 승인·넓히기·재개는 409 이고, 화면에도 그렇게 알린다. 좁히기·강등·물리기는 된다', async () => {
        const [waiting, live, paused] = [await candidate(), await candidate(), await candidate()];
        for (const id of [live, paused]) { await act(id, 'approve'); await act(id, 'advance', { to: 'canary:admin' }); }
        await pausePromotion(mockPool, { id: (await detail(paused)).promotion.id, by: 'system:canary', reason: '안전' });
        // 다른 프로세스가 켠 것이다 — 이 프로세스의 캐시에는 꺼진 것으로 남아 있어도 결정은 막힌다
        const engage = () => mockPool.query(`INSERT INTO system_settings (key, value, updated_at) VALUES ('RSI_KILL_SWITCH', 'true', NOW())`);
        await engage();
        mockAudit.mockClear();
        expect((await act(waiting, 'approve')).status).toBe(409);
        for (const [id, what, to] of [[waiting, 'approve'], [live, 'advance', 'canary:opt_in'], [paused, 'resume']]) {
            expect((await detail(id)).actions[what]).toMatchObject({ allowed: false, blocked_by: 'kill_switch' });
            expect([what, (await act(id, what, to ? { to } : {})).status]).toEqual([what, 409]);
        }
        expect(mockAudit).not.toHaveBeenCalled();
        expect((await act(live, 'rollback', { to: 'approved' })).status).toBe(200);
        expect((await act(paused, 'demote')).status).toBe(200);
        expect((await act(waiting, 'reject')).status).toBe(200);
    });

    it('코드 에이전트 표면이 닫혀 있으면 그 지침만 실리지 않는다고 알리고 넓히지 않는다', async () => {
        const [chat, code] = [await candidate({ surface: 'chat', scope: 'talk' }), await candidate({ surface: 'code_agent', scope: 'code' })];
        const off = async (id: string): Promise<unknown> => (await act(id, 'approve')).body.data.injection_off;
        expect([await off(chat), await off(code)]).toEqual([false, true]);
        expect((await act(chat, 'advance', { to: 'canary:admin' })).status).toBe(200);
        const { promotion, actions } = await detail(code);
        expect([promotion.injection_off, actions.advance.blocked_by]).toEqual([true, 'injection_off']);
        const refused = await act(code, 'advance', { to: 'canary:admin' });
        expect([refused.status, refused.body.error.code, refused.body.error.message]).toEqual([409, 'RSI_INJECTION_OFF', expect.stringContaining('RSI_CODE_AGENT_SURFACE_ENABLED')]);
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true', RSI_CODE_AGENT_SURFACE_ENABLED: 'true' });
        expect((await act(code, 'advance', { to: 'canary:admin' })).status).toBe(200);
    });

    it.each<Record<string, string>>([{ RSI_ENABLED: 'true' }, { RSI_INJECTION_ENABLED: 'true' }])('주입이 꺼져 있으면(%j 만 켜짐) 승인은 되지만 실리지 않는다고 알리고, 넓히기는 409 다. 좁히기·강등은 된다', async (flags) => {
        const [waiting, live] = [await candidate(), await candidate()];
        expect((await act(live, 'approve')).body.data.injection_off).toBe(false);
        for (const to of ['canary:admin', 'canary:opt_in']) await act(live, 'advance', { to });
        applySettingsOverlay(flags);
        expect((await act(waiting, 'approve')).body.data).toMatchObject({ step: 'approved', injection_off: true });
        for (const [id, blockedBy] of [[waiting, 'injection_off'], [live, 'widest']]) {
            const { promotion, actions } = await detail(id);
            expect([promotion.injection_off, actions.advance.blocked_by]).toEqual([true, blockedBy]);
        }
        const res = await act(waiting, 'advance', { to: 'canary:admin' });
        expect([res.status, res.body.error.code]).toEqual([409, 'RSI_INJECTION_OFF']);
        expect((await act(live, 'rollback', { to: 'canary:admin' })).status).toBe(200);
        expect((await act(live, 'demote')).status).toBe(200);
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        expect((await act(waiting, 'advance', { to: 'canary:admin' })).status).toBe(200);
    });

    it('판정한 뒤에 게이트 판이나 Ring 0 이 바뀐 후보는 승인할 수 없다고 알린다', async () => {
        for (const change of [`gate_version = gate_version - 1`, `ring0_hash = 'old'`]) {
            const id = await candidate();
            await mockPool.query(`UPDATE rsi_gate_reports SET ${change} WHERE candidate_id = $1`, [id]);
            expect((await detail(id)).actions.approve).toEqual({ allowed: false, blocked_by: 'judgment_outdated' });
            expect((await act(id, 'approve')).status).toBe(409);
        }
        expect(mockAudit).not.toHaveBeenCalled();
    });

    it('할 수 없는 일은 화면의 blocked_by 와 같은 코드로 거절한다 — 화면을 연 뒤에 바뀐 것만 RSI_CHANGED 다', async () => {
        const approved = async (...steps: string[]) => {
            const id = await candidate();
            await act(id, 'approve');
            for (const to of steps) await act(id, 'advance', { to });
            return id;
        };
        const promotionOf = async (id: string) => (await detail(id)).promotion.id;
        const [draft, held, ready, outdated, rejected, skill, first, widest, paused, demoted, lapsed] = [
            await candidate({ status: 'draft', verdict: null }), await candidate({ status: 'draft', verdict: 'hold' }), await candidate(), await candidate(), await candidate(), await candidate({ kind: 'skill' }),
            await approved(), await approved('canary:admin', 'canary:opt_in'), await approved('canary:admin'), await approved(), await approved('canary:admin'),
        ];
        await mockPool.query(`UPDATE rsi_gate_reports SET ring0_hash = 'old' WHERE candidate_id = $1`, [outdated]);
        await act(rejected, 'reject');
        await pausePromotion(mockPool, { id: await promotionOf(paused), by: 'system:canary', reason: '안전' });
        await act(demoted, 'demote');
        await mockPool.query(`UPDATE rsi_candidates SET expires_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [lapsed]);
        mockAudit.mockClear();

        // 직접 쓴 후보에서만 나는 까닭은 rsi-manual.db 가 본다
        const MANUAL_ONLY = ['not_critiqued', 'critique_rejected', 'no_critic_model', 'own_candidate', 'writer_deleted'];
        const seen = new Set<string>();
        for (const id of [draft, held, ready, outdated, rejected, skill, first, widest, paused, demoted, lapsed]) {
            for (const [what, { blocked_by: why }] of Object.entries((await detail(id)).actions as Record<string, { blocked_by: string | null }>)) {
                // 이미 내린 것을 또 내리는 것은 오류가 아니다
                if (!why || (what === 'demote' && id === demoted)) continue;
                const { status, body } = await act(id, what, what === 'advance' ? { to: 'canary:opt_in' } : what === 'rollback' ? { to: 'approved' } : {});
                expect([id, what, status, body.error?.code]).toEqual([id, what, 409, `RSI_${why.toUpperCase()}`]);
                seen.add(why);
            }
        }
        expect([...seen].sort()).toEqual(BLOCKED_BY.filter((why) => ![...MANUAL_ONLY, 'kill_switch', 'injection_off', 'scope_not_supported'].includes(why)).sort());
        expect(mockAudit).not.toHaveBeenCalled();

        // 할 수 있는 상태인데 화면이 본 것과 다르다
        expect((await act(ready, 'approve', { review_hash: '0'.repeat(64) })).body.error.code).toBe('RSI_CHANGED');
        expect((await act(first, 'advance', { to: 'canary:opt_in' })).body.error.code).toBe('RSI_CHANGED');
        await mockPool.query(`INSERT INTO system_settings (key, value, updated_at) VALUES ('RSI_KILL_SWITCH', 'true', NOW())`);
        clearKillSwitchCache();
        expect((await act(ready, 'approve')).body.error.code).toBe('RSI_KILL_SWITCH_ENGAGED');
    });

    it('큐는 통과했지만 승인할 수 없게 된 후보를 상세를 열지 않아도 알린다', async () => {
        const [fresh, oldGate, oldRing0, draft, gone] = [await candidate(), await candidate(), await candidate(), await candidate({ status: 'draft', verdict: 'hold' }), await candidate({ status: 'rejected' })];
        await mockPool.query('UPDATE rsi_gate_reports SET gate_version = gate_version - 1 WHERE candidate_id = ANY($1)', [[oldGate, draft, gone]]);
        await mockPool.query(`UPDATE rsi_gate_reports SET ring0_hash = 'old' WHERE candidate_id = $1`, [oldRing0]);
        const listed = (await read('/candidates')).candidates.map((c: { id: string; judgment_outdated: boolean }) => [c.id, c.judgment_outdated]);
        expect(new Map(listed)).toEqual(new Map([[fresh, false], [oldGate, true], [oldRing0, true], [draft, false], [gone, false]]));
        expect((await detail(oldGate)).candidate.judgment_outdated).toBe(true);
    });

    it('판정이 낡은 후보만 닫고 같은 글의 초안을 새로 만든다 — 원장에 남기지 않고, 합쳐 만든 후보면 원본과의 관계를 잇는다', async () => {
        const id = await candidate();
        expect((await act(id, 'remeasure')).status).toBe(409);
        await mockPool.query(`UPDATE rsi_gate_reports SET ring0_hash = 'old' WHERE candidate_id = $1`, [id]);
        await mockPool.query(`INSERT INTO rsi_suggestions (kind, surface, reasons, fingerprint, status, decided_at, result_candidate_id) VALUES ('merge', 'chat', '{duplicate}', repeat('a', 64), 'accepted', NOW(), $1)`, [id]);
        const before = await detail(id);
        expect(before.actions).toMatchObject({ approve: { blocked_by: 'judgment_outdated' }, remeasure: { allowed: true } });
        // 관리자가 아닌 이름으로는 되지 않는다
        await expect(remeasureCandidate(mockPool, { candidateId: id, by: 'system:cycle', reason: 'x' })).rejects.toThrow(/다시 잴 후보가 아닙니다/);

        const { body: { data } } = await act(id, 'remeasure');
        expect(data).toEqual({ id, status: 'expired', step: null, result_candidate_id: expect.any(String) });
        expect(mockAudit.mock.calls.map(([e]) => [e.action, e.resourceId, e.details])).toEqual([
            ['rsi.candidate_remeasured', id, { reason: 'remeasure 사유', status: 'expired', step: null, result_candidate_id: data.result_candidate_id }]]);
        const after = await detail(data.result_candidate_id);
        const { content, hypothesis, rubric_id, editor_id, generator_model, kind, scope } = before.candidate;
        expect(after.candidate).toMatchObject({ status: 'draft', verdict: null, content, hypothesis, rubric_id, editor_id, generator_model, kind, scope, budget_used: 0 });
        expect([after.gate, after.evaluations]).toEqual([null, []]);
        for (const d of [after, await detail(id)]) {
            expect(d.lineage.edges.at(-1)).toMatchObject({ kind: 'remeasured', from: { id, status: 'expired' }, to: { id: data.result_candidate_id, status: 'draft' }, by: 'root', reason: 'remeasure 사유' });
        }
        expect(await new RsiSuggestionRepository(mockPool).listMerges(data.result_candidate_id)).toHaveLength(1);
        expect((await mockPool.query('SELECT 1 FROM rsi_rejections')).rows).toEqual([]);
        expect((await act(id, 'remeasure')).status).toBe(409);

        // 새 후보가 남아 있는 동안 옛 후보의 기록을 지우지 않는다 — 지우면 그 평가가 다시 "이미 잰 글" 이 된다
        const candidates = new RsiCandidateRepository(mockPool);
        await mockPool.query(`UPDATE rsi_candidates SET updated_at = NOW() - INTERVAL '100 days'`);
        expect(await candidates.expire(90)).toEqual({ expired: 0, purged: 0 });
        await mockPool.query('DELETE FROM rsi_candidates WHERE id = $1', [data.result_candidate_id]);
        expect((await candidates.expire(90)).purged).toBe(1);
    });

    it('멈춘 지침은 큐·상세·지표에 보이고, 관리자가 재개하면 이력과 계보에 남는다', async () => {
        const id = await candidate();
        await act(id, 'approve');
        await act(id, 'advance', { to: 'canary:admin' });
        await pausePromotion(mockPool, { id: (await detail(id)).promotion.id, by: 'system:canary', reason: '안전 규칙에 막힘' });
        const held = await detail(id);
        expect(held.candidate).toMatchObject({ status: 'canary', step: 'canary:admin', paused_at: expect.any(String) });
        expect(held.actions).toMatchObject({ advance: { blocked_by: 'paused', to: null }, resume: { allowed: true }, demote: { allowed: true } });
        expect((await read('/candidates')).candidates[0].paused_at).toBe(held.promotion.paused_at);
        expect((await read('/metrics')).canary).toMatchObject({ paused: 1, live: [{ candidate_id: id, paused_at: held.promotion.paused_at }] });
        expect((await act(id, 'advance', { to: 'canary:opt_in' })).status).toBe(409);
        mockAudit.mockClear();
        expect((await act(id, 'resume')).body.data).toEqual({ id, status: 'canary', step: 'canary:admin' });
        expect((await act(id, 'resume')).status).toBe(409);
        expect(mockAudit.mock.calls.map(([e]) => [e.action, e.details.reason])).toEqual([['rsi.candidate_resumed', 'resume 사유']]);
        const d = await detail(id);
        expect([d.promotion.paused_at, d.actions.resume]).toEqual([null, { allowed: false, blocked_by: 'not_paused' }]);
        expect(d.promotion.history.map((h: { event: string | null; step: string }) => [h.event, h.step]).slice(2)).toEqual([['paused', 'canary:admin'], ['resumed', 'canary:admin']]);
        expect(d.lineage.edges.map((e: { kind: string }) => e.kind)).toEqual(['proposed', 'approved', 'moved', 'paused', 'resumed']);
    });

    it('물리면 원장에 사유가 남고, 승인한 뒤에는 물릴 수 없다. 판정은 평가가 없으면 보류다', async () => {
        const id = await candidate();
        expect((await act(id, 'reject')).body.data).toEqual({ id, status: 'rejected', step: null });
        expect((await detail(id)).rejection).toMatchObject({ stage: 'admin', reasons: ['rejected'], note: 'reject 사유' });
        for (const what of ['approve', 'reject', 'judge', 'demote']) expect([what, (await act(id, what)).status]).toEqual([what, 409]);
        const approved = await candidate();
        await act(approved, 'approve');
        expect((await act(approved, 'reject')).status).toBe(409);
        // 앞서 승인한 것과 같은 범위면 겹친 지침으로 물린다 — 다른 범위로 둔다
        const draft = await candidate({ status: 'draft', verdict: null, scope: 'other' });
        expect((await act(draft, 'judge')).body.data).toEqual({ id: draft, status: 'draft', step: null, verdict: 'hold' });
        expect((await detail(draft)).gate.conditions).toHaveLength(6);
    });

    it('지표는 그 기간의 것을 세고, 평가가 만든 작업과 오래된 것은 빼며, 승인 대기 시간을 잰다', async () => {
        const [approved, rejected, old] = [await candidate(), await candidate({ status: 'rejected', verdict: 'reject' }), await candidate()];
        await candidate({ verdict: 'hold', status: 'draft' });
        await evaluated(approved, 0.1);
        await mockPool.query(`UPDATE rsi_gate_reports SET created_at = NOW() - INTERVAL '4 hours' WHERE candidate_id = $1`, [approved]);
        await mockPool.query(`UPDATE rsi_candidates SET created_at = NOW() - INTERVAL '40 days' WHERE id = $1`, [old]);
        await mockPool.query(`UPDATE rsi_gate_reports SET created_at = NOW() - INTERVAL '40 days' WHERE candidate_id = $1`, [old]);
        await act(approved, 'approve');
        await mockPool.query(`INSERT INTO agent_tasks VALUES ('a', 'completed', NOW(), NULL), ('b', 'failed', NOW(), 'x'), ('c', 'running', NULL, NULL), ('d', 'completed', NOW() - INTERVAL '40 days', NULL),
            ('e', 'completed', NOW(), $1)`, [`${(await import('../../config/evaluation-run')).EVAL_TASK_KEY_PREFIX}1`]);
        await mockPool.query(`INSERT INTO rsi_rejections (candidate_hash, stage, reasons, kind, surface, scope_type, scope_id) SELECT candidate_hash, 'gate', '{sealed:no_gain}', kind, surface, scope_type, scope_id FROM rsi_candidates WHERE id = $1`, [rejected]);
        const m = await read('/metrics?days=30');
        expect(m.candidates).toEqual({ proposed: 3, manual: 0, judged: 2, approved: 1, self_approved: 0, promotion_rate: 0.5 });
        expect(m.rejections).toEqual({ total: 1, by_stage: { critic: 0, gate: 1, admin: 0, canary: 0, expiry: 0 }, by_reason: [{ reason: 'sealed:no_gain', count: 1 }] });
        expect(m.evaluation).toMatchObject({ runs: 1, spent_tokens: 500, tokens_per_approval: 500, fixes: 1, breaks: 1, sealed_trend: [{ candidate_id: approved, mean_diff: 0.1 }] });
        expect(m.load).toMatchObject({ finished_tasks: 2, proposals_per_task: 1.5, decided: 1, waiting: 1 });
        expect(m.load.decision_hours_median).toBeCloseTo(4, 1);
        expect(m.canary.live).toEqual([expect.objectContaining({ candidate_id: approved, step: 'approved', observed: null })]);
        expect((await read('/metrics?days=60')).candidates.proposed).toBe(4);
        expect((await request(app).get(`${BASE}/metrics?days=0`)).status).toBe(400);
    });

    it('지표는 범위마다 적용 중인 지침의 수와, 지침이 걸린 턴의 수, 그 가운데 상한을 넘어 빠진 턴의 수를 준다', async () => {
        const [a, b, waiting, other] = [await candidate(), await candidate(), await candidate(), await candidate({ scope: 'other' })];
        for (const id of [a, b, waiting, other]) await act(id, 'approve');
        for (const id of [a, b, other]) await act(id, 'advance', { to: 'canary:admin' });
        const promotion = async (id: string): Promise<string> => (await detail(id)).promotion.id;
        const evidence = async (dropped: string[], ago = '1 hour', source = 'server', surface = 'agent_task', signal = 'task_outcome') => mockPool.query(`INSERT INTO rsi_evidence (ts, surface, source, signal_type, outcome, scope_type, scope_id, masked_payload, hash)
            VALUES (NOW() - $1::interval, $5, $2, $6, 'success', 'task_type', 's', $3, $4)`, [ago, source, { guidance_ids: ['1'], ...(dropped.length ? { guidance_dropped_ids: dropped } : {}) }, hash(), surface, signal]);
        // 같은 턴에서 둘이 빠져도 한 번이다. 기간 밖의 것, 넘치지 않은 것, 클라이언트가 다른 표면의 지침을 적은 것은 세지 않는다
        await evidence([await promotion(a), await promotion(b)]);
        await evidence([await promotion(b)]);
        await evidence([await promotion(a)], '40 days');
        await evidence([await promotion(a)], '1 hour', 'client', 'code_agent');
        await evidence([]);
        const scope = (id: string) => ({ surface: 'agent_task', scope: { type: 'task_type', id } });
        expect((await read('/metrics')).canary.scopes).toEqual([{ ...scope('sandbox:interactive'), live: 2, overflow: 2, turns: 3, crowded: false }, { ...scope('other'), live: 1, overflow: 0, turns: 0, crowded: false }]);
        // 적용 중인 것이 없어도 그 기간에 넘친 범위는 보인다
        for (const id of [a, b, other]) await act(id, 'demote');
        expect((await read('/metrics')).canary.scopes).toEqual([{ ...scope('sandbox:interactive'), live: 0, overflow: 2, turns: 3, crowded: false }]);
        // 코드 에이전트는 질문의 이벤트마다 적는다 — 끝난 것 하나만 센다
        const code = await candidate({ surface: 'code_agent', scope: 'code' });
        await act(code, 'approve');
        for (const signal of ['tool_error', 'tool_error', 'task_outcome']) await evidence([await promotion(code)], '1 hour', 'client', 'code_agent', signal);
        expect((await read('/metrics')).canary.scopes).toContainEqual({ surface: 'code_agent', scope: { type: 'task_type', id: 'code' }, live: 0, overflow: 1, turns: 1, crowded: false });
    });

    it('카나리 감시가 견준 수치를 상세와 지표에 싣고, 감시가 내린 것은 자동 강등으로 센다', async () => {
        const id = await candidate();
        await act(id, 'approve');
        await act(id, 'advance', { to: 'canary:admin' });
        const rates = { samples: 25, success_rate: 0.8, denial_rate: null, avg_tokens: 900.5, median_tokens: 900 };
        const observed = { since: new Date().toISOString(), observed_at: new Date().toISOString(), state: 'breached', ...rates, baseline: rates, audience: 'admin', safety_events: 1, safety_users: 1, liked: 2, disliked: 1, violations: ['safety_event'] };
        await mockPool.query('UPDATE rsi_promotions SET observed = $1', [{ ...observed, baseline_tally: { runs: 25 }, baseline_at: observed.since }]);
        expect((await detail(id)).promotion.observed).toEqual(observed);
        expect((await read('/metrics')).canary.live).toEqual([expect.objectContaining({ candidate_id: id, step: 'canary:admin', observed })]);
        await demotePromotion(mockPool, { id: (await detail(id)).promotion.id, by: 'system:canary', reason: '감시', ledger: { stage: 'canary', reasons: ['safety_event'] }, observed: observed as never });
        const m = await read('/metrics');
        expect(m.canary.demotions).toEqual([expect.objectContaining({ candidate_id: id, from: 'canary:admin', by: 'system:canary', reasons: ['safety_event'], note: '감시', observed })]);
        expect([m.expiry.auto_demoted, m.rejections.by_stage.canary]).toEqual([1, 1]);
        const { rejection, promotion } = await detail(id);
        expect(rejection).toMatchObject({ stage: 'canary', reasons: ['safety_event'], note: '감시' });
        expect(promotion.history.map((h: { reasons: string[]; observed: object | null }) => [h.reasons, h.observed])).toEqual([[[], null], [[], null], [['safety_event'], observed]]);
    });

    it('만료가 30일 안인 승격만 지표에 나오고, 만료로 내린 것도 자동 강등으로 센다', async () => {
        const [near, far] = [await candidate(), await candidate({ scope: 'other' })];
        for (const id of [near, far]) await act(id, 'approve');
        await mockPool.query(`UPDATE rsi_candidates SET expires_at = NOW() + CASE WHEN id = $1 THEN INTERVAL '29 days' ELSE INTERVAL '31 days' END`, [near]);
        const { expiry } = await read('/metrics');
        expect(expiry.expiring).toEqual([{ candidate_id: near, step: 'approved', expires_at: (await detail(near)).candidate.expires_at, reevaluated: false }]);
        await mockPool.query('UPDATE rsi_candidates SET expires_at = NOW() WHERE id = $1', [near]);
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true' });
        try {
            expect(await settleExpiringPromotions(mockPool)).toEqual({ renewed: 0, demoted: 1 });
        } finally {
            applySettingsOverlay({});
        }
        const m = await read('/metrics');
        // 재평가하지 않은 것은 거부로 세지 않고, 강등 내역의 이유로 보인다. 만료된 후보와 겹쳐 세지도 않는다
        expect([m.expiry.expiring, m.expiry.auto_demoted, m.expiry.expired, m.rejections.by_stage.expiry]).toEqual([[], 1, 0, 0]);
        expect(m.canary.demotions).toEqual([expect.objectContaining({ candidate_id: near, by: 'system:expiry', reasons: ['not_reevaluated'] })]);
        expect(await detail(near)).toMatchObject({ candidate: { status: 'expired', step: 'demoted' }, rejection: null });
    });

    it('확인하지 않은 일은 주기 작업이 한 것과 곧 만료될 지침이고, 확인한 뒤의 것만 다시 나온다', async () => {
        // 감사 기록을 실제 표에 남긴다 — 만료 정리와 관리자의 결정이 적는 모양 그대로다
        const log = (e: { action: string; userId?: string; resourceType: string; resourceId: string; details: object }) =>
            mockPool.query('INSERT INTO audit_logs (action, user_id, resource_type, resource_id, details) VALUES ($1, $2, $3, $4, $5)', [e.action, e.userId ?? null, e.resourceType, e.resourceId, JSON.stringify(e.details)]);
        mockAudit.mockImplementation(log);
        const unseen = (since?: string) => read(`/events${since ? `?since=${encodeURIComponent(since)}` : ''}`);
        expect(await unseen()).toEqual({ events: [], expiring: [], unread: 0, seen_through: null });

        const [near, far, byHand] = [await candidate(), await candidate({ scope: 'far' }), await candidate({ scope: 'by-hand' })];
        for (const id of [near, far, byHand]) await act(id, 'approve');
        await mockPool.query(`UPDATE rsi_promotions SET approved_at = NOW() - INTERVAL '60 days'`);
        await mockPool.query(`UPDATE rsi_candidates SET expires_at = NOW() + CASE WHEN id = $1 THEN INTERVAL '29 days' ELSE INTERVAL '31 days' END`, [near]);
        await act(byHand, 'demote');
        const first = await unseen();
        const { expires_at } = (await detail(near)).candidate;
        expect(first).toEqual({ events: [], expiring: [{ candidate_id: near, step: 'approved', expires_at }], unread: 1, seen_through: new Date(Date.parse(expires_at) - 30 * 86_400_000).toISOString() });
        expect(await unseen(first.seen_through)).toMatchObject({ expiring: [], unread: 0, seen_through: null });

        await mockPool.query('UPDATE rsi_candidates SET expires_at = NOW() WHERE id = $1', [near]);
        await settleExpiringPromotions(mockPool);
        const second = await unseen(first.seen_through);
        expect(second).toMatchObject({ events: [{ candidate_id: near, kind: 'expired', step: 'approved', reasons: ['not_reevaluated'] }], expiring: [], unread: 1 });
        expect(second.seen_through).toBe(second.events[0].at);
        expect(await unseen(second.seen_through)).toMatchObject({ events: [], unread: 0 });
    });

    it('확인하지 않은 일은 한 일의 종류를 가르고, 목록이 잘려도 수는 모두 센다', async () => {
        const wrote = (action: string, by: string, id: string, ago: string, more: object = {}) =>
            mockPool.query(`INSERT INTO audit_logs (timestamp, action, resource_type, resource_id, details) VALUES (NOW() - $1::interval, $2, 'rsi', $3, $4)`, [ago, `rsi.candidate_${action}`, id, JSON.stringify({ by, ...more })]);
        const held = await candidate();
        await act(held, 'approve');
        await mockPool.query(`UPDATE rsi_candidates SET expires_at = NOW() + INTERVAL '29 days' WHERE id = $1`, [held]);
        await wrote('demoted', 'system:canary', '901', '5 hours', { from: 'canary:all', step: 'demoted', reasons: ['success_drop'] });
        await wrote('paused', 'system:canary', '902', '4 hours', { from: 'canary:admin', step: 'canary:admin', reasons: ['safety_event'] });
        await wrote('demoted', 'system:retention', '903', '3 hours', { from: 'active', step: 'demoted', reasons: ['evidence_withdrawn'] });
        await wrote('held', 'system:expiry', held, '2 hours', { step: 'approved' });
        // 만료 정리가 만료일을 미룰 때 이력에 남기는 모양
        await mockPool.query(`UPDATE rsi_promotions p SET history = p.history || jsonb_build_array(jsonb_build_object('stage', p.stage, 'by', 'system:expiry', 'at', NOW(), 'held_from', NOW() - INTERVAL '1 day', 'held_until', c.expires_at))
            FROM rsi_candidates c WHERE c.id = p.candidate_id AND p.candidate_id = $1`, [held]);
        // 사람이 정한 것과, 사람이 보지 않아도 되는 자동 연장, 처음 보는 화면에는 오래된 것
        await wrote('demoted', 'root', '904', '1 hour');
        await wrote('renewed', 'system:expiry', '905', '1 hour');
        await wrote('demoted', 'system:canary', '906', '31 days');
        const { events, expiring, unread } = await read('/events');
        expect(events.map((e: { candidate_id: string; kind: string; step: string | null }) => [e.candidate_id, e.kind, e.step])).toEqual([[held, 'held', 'approved'], ['903', 'evidence_lost', 'active'], ['902', 'paused', 'canary:admin'], ['901', 'demoted', 'canary:all']]);
        expect([expiring, unread]).toEqual([[], 4]);
        expect((await read(`/events?since=${new Date(Date.now() - 40 * 86_400_000).toISOString()}`)).unread).toBe(5);

        for (let i = 0; i < 20; i++) await wrote('paused', 'system:canary', String(1_000 + i), '10 minutes', { from: 'active', reasons: ['safety_event'] });
        const many = await read('/events');
        expect([many.events.length, many.unread]).toEqual([20, 24]);
        expect((await request(app).get(`${BASE}/events?since=yesterday`)).status).toBe(400);
    });

    it('제안과 비평이 같은 모델이면 사이클을 켜기 전에도 설정이 알린다', async () => {
        const roles = jest.spyOn(modelRoles, 'getModelForRole');
        const asked = async (flags: Record<string, string>, model: (role: string) => string) => {
            applySettingsOverlay(flags);
            roles.mockImplementation(model);
            return [(await read('/config')).same_model_critic, (await read('/metrics')).cycle_blocked];
        };
        const on = { RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true' };
        try {
            expect(await asked({}, () => 'one')).toEqual([true, 'disabled']);
            expect(await asked({ RSI_ENABLED: 'true' }, () => 'one')).toEqual([true, 'switched_off']);
            expect(await asked(on, () => 'one')).toEqual([true, 'same_model_critic']);
            expect(await asked({}, (role) => `model-${role}`)).toEqual([false, 'disabled']);
            expect(await asked(on, (role) => `model-${role}`)).toEqual([false, null]);
            expect(await asked({ ...on, RSI_ALLOW_SAME_MODEL_CRITIC: 'true' }, () => 'one')).toEqual([false, null]);
        } finally {
            roles.mockRestore();
        }
    });

    it('정리 제안은 목록에 나오고, 받아들이거나 물리면 감사 기록이 남는다', async () => {
        const ids = [await candidate(), await candidate(), await candidate()];
        for (const id of ids) {
            await act(id, 'approve');
            await act(id, 'advance', { to: 'canary:admin' });
        }
        const suggest = async (kind: string, members: string[], detail: object = {}, reason = kind === 'merge' ? 'duplicate' : 'conflict') => (await mockPool.query(`INSERT INTO rsi_suggestions (kind, surface, scope_type, scope_id, member_ids, reasons, detail, fingerprint)
            VALUES ($1, 'agent_task', 'task_type', 'sandbox:interactive', $2::bigint[], $3::text[], $4, $5) RETURNING id::text`, [kind, members, [reason], detail, hash()])).rows[0].id as string;
        const decide = async (id: string, what: 'accept' | 'dismiss', body: object = {}) => {
            const res = await request(app).post(`${BASE}/suggestions/${id}/${what}`).send({ reason: '사유', ...body });
            if (res.status === 200) expectContract(`${BASE}/suggestions/{id}/${what}`, 'post', '200', res.body);
            return [res.status, res.body.data ?? res.body.error.code];
        };
        const merge = await suggest('merge', ids.slice(0, 2), { content: CONTENT, hypothesis: '합친다', editor_id: 'merger:x', generator_model: 'm', budget_used: 10, candidate_hash: hash() });
        const conflict = await suggest('conflict', ids.slice(1));
        const retire = await suggest('retire', ids.slice(0, 1), {}, 'unused');
        expect((await read('/metrics')).load.open_suggestions).toBe(3);
        const { suggestions, idle_days: idleDays } = await read('/suggestions?status=open');
        expect([idleDays, suggestions[1].retired_candidate_id]).toEqual([30, null]);
        expect(suggestions.map((s: { id: string }) => s.id)).toEqual([retire, conflict, merge]);
        expect(suggestions[2]).toMatchObject({ draft: { content: CONTENT, generator_model: 'm' }, members: [{ candidate_id: ids[0], status: 'canary' }, { candidate_id: ids[1] }] });
        expect((await read('/suggestions?kind=merge')).suggestions).toHaveLength(1);
        mockAudit.mockClear();

        const [, made] = await decide(merge, 'accept');
        expect(made).toMatchObject({ kind: 'merge', status: 'accepted', retired_candidate_id: null });
        expect((await detail(made.result_candidate_id)).candidate).toMatchObject({ status: 'draft', content: CONTENT });
        expect((await detail(ids[0])).lineage.edges).toContainEqual(expect.objectContaining({ kind: 'consolidated', to: { type: 'candidate', id: made.result_candidate_id, status: 'draft' } }));
        expect((await decide(conflict, 'accept'))[0]).toBe(400);
        expect(await decide(conflict, 'accept', { retire: ids[2] })).toMatchObject([200, { retired_candidate_id: ids[2] }]);
        expect(await decide(retire, 'dismiss')).toMatchObject([200, { status: 'dismissed' }]);
        expect(mockAudit.mock.calls.map(([e]) => [e.action, e.resourceId, e.details.kind])).toEqual([['rsi.suggestion_accepted', merge, 'merge'], ['rsi.suggestion_accepted', conflict, 'conflict'], ['rsi.suggestion_dismissed', retire, 'retire']]);
        expect((await detail(ids[2])).candidate.step).toBe('demoted');
        // 남은 쪽이 나중에 내려가도 목록이 어느 쪽을 내렸는지 안다. 물린 것과 합친 것에는 없다
        await act(ids[1], 'demote');
        expect((await read('/suggestions')).suggestions.map((s: { id: string; retired_candidate_id: string | null }) => [s.id, s.retired_candidate_id]))
            .toEqual([[retire, null], [conflict, ids[2]], [merge, null]]);

        for (const [id, what, body, status] of [[retire, 'dismiss', {}, 409], ['999', 'accept', {}, 404], ['x', 'accept', {}, 404], [retire, 'accept', { retire: 'x' }, 400], [retire, 'dismiss', { reason: '' }, 400]] as const) {
            const [got, code] = await decide(id, what, body);
            expect(got).toBe(status);
            if (status === 409) expect(code).toBe('RSI_SUGGESTION_DECIDED');
        }
        expect((await request(app).get(`${BASE}/suggestions?kind=other`)).status).toBe(400);
        expect((await request(app).post(`${BASE}/suggestions/${retire}/accept`).set('x-user', 'u1').send({ reason: 'r' })).status).toBe(403);
    });

    it('이슈 초안은 종류로 골라 보고, 받아들이면 옮겨 적었다는 기록만 남는다', async () => {
        const id = await candidate();
        const { rubric_id } = (await mockPool.query('SELECT rubric_id::text FROM rsi_candidates WHERE id = $1', [id])).rows[0];
        const issue = { title: '도구가 시간을 넘긴다', body: '## 무엇이 잘못되나\n본문', generator_model: 'm' };
        const suggestion = (await mockPool.query(`INSERT INTO rsi_suggestions (kind, surface, scope_type, scope_id, rubric_id, reasons, detail, fingerprint)
            VALUES ('issue', 'agent_task', 'task_type', 'sandbox:interactive', $1, '{widespread_error}', $2, $3) RETURNING id::text`, [rubric_id, issue, hash()])).rows[0].id;
        expect((await read('/metrics')).load).toMatchObject({ open_suggestions: 0, open_issues: 1 });
        expect((await read('/suggestions?kind=issue')).suggestions).toEqual([expect.objectContaining({ id: suggestion, kind: 'issue', rubric_id, issue, draft: null, members: [], reasons: ['widespread_error'] })]);
        expect((await read('/suggestions?kind=merge')).suggestions).toEqual([]);
        mockAudit.mockClear();
        const res = await request(app).post(`${BASE}/suggestions/${suggestion}/accept`).send({ reason: '이슈로 옮김' });
        expectContract(`${BASE}/suggestions/{id}/accept`, 'post', '200', res.body);
        expect(res.body.data).toEqual({ id: suggestion, kind: 'issue', status: 'accepted', result_candidate_id: null, retired_candidate_id: null });
        expect((await read('/suggestions?status=accepted')).suggestions).toEqual([expect.objectContaining({ issue, note: '이슈로 옮김' })]);
        expect(mockAudit.mock.calls.map(([e]) => [e.action, e.resourceId, e.details.kind])).toEqual([['rsi.suggestion_accepted', suggestion, 'issue']]);
        expect((await detail(id)).candidate.status).toBe('gated');
    });

    it('카나리 참여자는 관리자만 보고, 계정이 지워지면 빠진다', async () => {
        await mockPool.query(`INSERT INTO rsi_canary_opt_ins (user_id, opted_in_at) VALUES ('u1', NOW() - INTERVAL '1 hour'), ('u2', NOW())`);
        expect(await read('/canary/participants?limit=1')).toMatchObject({ total: 2, participants: [{ user_id: 'u2', username: 'second' }] });
        await mockPool.query(`DELETE FROM users WHERE id = 'u2'`);
        expect(await read('/canary/participants')).toMatchObject({ total: 1, participants: [{ user_id: 'u1' }] });
    });

    it('지표는 지금 판의 고지를 본 사용자, 그 가운데 수집을 끄지 않은 사용자, 켜져 있는 계정의 수를 준다 — 누구인지는 주지 않는다', async () => {
        await mockPool.query(`UPDATE rsi_collection_prefs SET notice_version = notice_version - 1 WHERE user_id = 'u1'`);
        await mockPool.query(`UPDATE users SET is_active = FALSE WHERE id = 'u2'`);
        await mockPool.query(`UPDATE rsi_collection_prefs SET collecting = FALSE WHERE user_id = 'u3'`);
        await mockPool.query(`INSERT INTO users VALUES ('system', 'system', 'user')`);
        // 수집을 끈 사용자도 고지는 보았다. 로그인할 수 없는 서버 내부 계정은 세지 않는다
        expect((await read('/metrics')).notice).toEqual({ seen: 2, collecting: 1, total_active: 3 });
        await mockPool.query('DELETE FROM rsi_collection_prefs');
        expect((await read('/metrics')).notice).toEqual({ seen: 0, collecting: 0, total_active: 3 });
    });
});
