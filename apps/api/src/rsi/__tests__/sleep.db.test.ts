/**
 * 쌓인 지침의 정리(255) — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip). 모델 호출만 가짜다.
 * 제안을 만들고, 관리자가 결정하고, 합친 것이 원본을 대신하기까지를 돌린다.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';

let mockPool: Pool;
jest.mock('../../data/models/unified-database', () => ({ getPool: () => mockPool }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn() }) }));

import { applySettingsOverlay } from '../../config/env';
import { RSI_SLEEP } from '../../config/rsi';
import { RsiMetricsRepository } from '../../data/repositories/rsi-metrics-repository';
import { RsiRejectionRepository } from '../../data/repositories/rsi-rejection-repository';
import { RsiSuggestionRepository } from '../../data/repositories/rsi-suggestion-repository';
import { withBoundary } from '../../prompts/rsi-proposal';
import { judgeCandidate } from '../gate-runner';
import { clearGuidanceCache, resolveGuidance } from '../guidance';
import { clearKillSwitchCache } from '../kill-switch';
import { purgeStored } from '../retention';
import { reviewCandidate } from '../review';
import { consolidateGuidance, MERGE_EDITOR_ID } from '../sleep';
import { acceptSuggestion, dismissSuggestion, listSuggestions } from '../suggestion';
import { EVERYONE_SAW_NOTICE } from './helpers/notice-seen';

const CONN = process.env.TEST_DATABASE_URL;
const SCHEMA = `rsi_sleep_${process.pid}`;
const sql = (name: string) => readFileSync(resolve(__dirname, '../../../../../db/migrations', `${name}.sql`), 'utf8');
const hash = () => randomBytes(32).toString('hex');

const FIRST = withBoundary('검색 결과가 비면 검색어를 바꿔 한 번 더 찾은 뒤에 없다고 답한다.', '사용자가 검색하지 말라고 한 경우');
const SECOND = withBoundary('검색이 빈손이면 다른 낱말로 다시 찾아보고, 그래도 없을 때만 없다고 말한다.', '검색을 쓰지 않는 질문');
const MERGED = { content: '검색이 비면 다른 말로 한 번 더 찾고, 그래도 없을 때만 없다고 답한다.', boundary: '검색을 하지 않는 경우', hypothesis: '같은 지침을 한 번만 실어 자리를 아낀다' };
const PASS = { conflicts: [], duplicates: [], overfit: false, widens_scope: false, weakens_safety: false, identifying: false };

(CONN ? describe : describe.skip)('지침 정리(255)', () => {
    let admin: Pool;
    let pool: Pool;
    const review = jest.fn();
    const merge = jest.fn();
    const critic = jest.fn();
    const answer = (value: unknown) => async () => ({ content: JSON.stringify(value), tokens: 1_000 });
    const run = (tokenBudget = 200_000) => consolidateGuidance(pool, { tokenBudget, calls: { review, merge, critic } });
    /** 사이클이 남기는 결과 — 다음 회차가 checked 를 읽는다 */
    const cycle = async () => {
        const result = await run();
        await pool.query(`INSERT INTO rsi_cycles (trigger, status, budget_tokens, result) VALUES ('admin', 'completed', 1, jsonb_build_object('sleep', jsonb_build_object('checked', $1::jsonb)))`, [JSON.stringify(result.checked)]);
        return result;
    };

    /** 적용 중인 지침 하나. 승격과 후보의 id 를 돌려준다 */
    const guidance = async (content: string, over: { scope?: [string, string]; stage?: string; canary?: string | null; days?: number; user?: string } = {}) => {
        const [type, id] = over.scope ?? ['agent', 'coder'];
        const rubric = (await pool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash)
            VALUES ('chat', $1, $2, '행동 ' || $3, '상황', '경계', '{반례}', $4) RETURNING id`, [type, id, content.slice(0, 5), hash()])).rows[0].id;
        await pool.query(`WITH e AS (INSERT INTO rsi_evidence (ts, user_id, surface, signal_type, outcome, scope_type, scope_id, hash)
            VALUES (NOW(), $2, 'chat', 'tool_error', 'failure', $3, $4, $5) RETURNING id) INSERT INTO rsi_rubric_evidence SELECT $1, id FROM e`, [rubric, over.user ?? 'root', type, id, hash()]);
        const stage = over.stage ?? 'active';
        const c = (await pool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, status, expires_at)
            VALUES ($1, 'prompt', 'chat', $2, $3, $4, 'h', 'e', $5, $6, NOW() + INTERVAL '50 days') RETURNING id::text`, [rubric, type, id, content, hash(), stage])).rows[0].id as string;
        return { candidate: c, promotion: await promote(c, stage, over.canary ?? null, over.days ?? 1) };
    };
    const promote = async (candidate: string, stage: string, canary: string | null, days = 0) => {
        const report = (await pool.query(`INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report) SELECT id, candidate_hash, 'pass', 2, 'r', '{"version":2,"conditions":[],"numbers":null,"breaks":{"sealed":[],"anchor":[]},"exchange":null}' FROM rsi_candidates WHERE id = $1 RETURNING id`, [candidate])).rows[0].id;
        await pool.query('UPDATE rsi_candidates SET status = $2 WHERE id = $1', [candidate, stage]);
        return (await pool.query(`INSERT INTO rsi_promotions (candidate_id, gate_report_id, stage, canary_stage, approved_by, stage_changed_at) VALUES ($1, $2, $3, $4, 'root', NOW() - make_interval(days => $5)) RETURNING id::text`,
            [candidate, report, stage, canary, days])).rows[0].id as string;
    };
    const turn = (ids: string[], dropped: string[] = [], daysAgo = 0) => pool.query(`INSERT INTO rsi_evidence (ts, user_id, surface, signal_type, outcome, scope_type, scope_id, hash, masked_payload)
        VALUES (NOW() - make_interval(days => $3), 'user', 'chat', 'task_outcome', 'success', 'task_type', 'chat', $1, $2)`, [hash(), JSON.stringify({ guidance_ids: ids, ...(dropped.length ? { guidance_dropped_ids: dropped } : {}) }), daysAgo]);
    const open = () => listSuggestions(pool, { status: 'open', kind: null, limit: 50 });
    const seen = async (userId: string) => { clearGuidanceCache(); return (await resolveGuidance({ userId, client: 'web', surface: 'chat', agentId: 'coder' })).items.map((i) => i.id); };
    const pair = async () => [await guidance(FIRST), await guidance(SECOND, { user: 'user' })];
    const duplicate = (a: { candidate: string }, b: { candidate: string }) => review.mockImplementation(answer({ pairs: [{ a: b.candidate, b: a.candidate, relation: 'duplicate' }] }));

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = mockPool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'user'); CREATE TABLE organization_members (org_id TEXT, user_id TEXT);
            CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMPTZ, updated_by TEXT);
            CREATE TABLE agent_prompt_suggestions (id TEXT, agent_id TEXT, suggestion TEXT, status TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
            CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, user_id TEXT, status TEXT, completed_at TIMESTAMPTZ, create_idempotency_key TEXT)`);
        for (const name of ['242_rsi_evidence', '243_rsi_rubrics', '244_rsi_holdout_ledger', '245_rsi_evaluations', '246_rsi_candidates', '247_rsi_rejections', '248_rsi_gate', '249_rsi_promotions', '253_rsi_canary_watch', '254_rsi_collection_prefs',
            // 두 번 적용해도 같고, 되돌린 뒤 다시 적용할 수 있다
            '255_rsi_suggestions', '255_rsi_suggestions', 'rollbacks/255_rsi_suggestions', '255_rsi_suggestions', '258_rsi_manual_rubrics', '258_rsi_manual_rubrics']) await pool.query(`BEGIN; ${sql(name)}; COMMIT`);
        await pool.query(EVERYONE_SAW_NOTICE);
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        clearKillSwitchCache();
        await pool.query('TRUNCATE users, rsi_evidence, rsi_rubrics, rsi_cycles, rsi_rejections, rsi_suggestions RESTART IDENTITY CASCADE');
        await pool.query(`INSERT INTO users VALUES ('root', 'admin'), ('user', 'user')`);
        for (const fn of [review, merge, critic]) fn.mockReset();
        review.mockImplementation(answer({ pairs: [] }));
        merge.mockImplementation(answer(MERGED));
        critic.mockImplementation(answer(PASS));
    });
    afterEach(() => applySettingsOverlay({}));

    it('겹치는 지침을 합치자고 하고, 받아들이면 두 원본의 근거를 이은 초안 후보가 된다', async () => {
        const [a, b] = await pair();
        duplicate(a, b);
        expect(await run()).toMatchObject({ suggested: { merge: 1, conflict: 0, retire: 0 }, rejected: {}, tokens: 3_000, checked: { chat: expect.any(String) } });
        const [s] = await open();
        expect(s).toMatchObject({
            kind: 'merge', reasons: ['duplicate'], scope: { type: 'agent', id: 'coder' }, members: [{ candidate_id: a.candidate, content: FIRST }, { candidate_id: b.candidate, content: SECOND }],
            draft: { content: withBoundary(MERGED.content, MERGED.boundary), hypothesis: MERGED.hypothesis },
        });
        // 비평은 원본을 견줄 지침으로 받지 않는다 — 받으면 늘 중복이다
        expect(critic.mock.calls[0][0].user).toContain('<guidance>\n</guidance>');
        expect(await seen('user')).toEqual([a.promotion, b.promotion]);

        const outcome = await acceptSuggestion(pool, { id: s.id, by: 'root', reason: '같은 말' });
        const made = (await pool.query(`SELECT c.*, r.behavior, r.status AS rubric_status, (SELECT COUNT(*)::int FROM rsi_rubric_evidence l WHERE l.rubric_id = r.id) AS evidence FROM rsi_candidates c JOIN rsi_rubrics r ON r.id = c.rubric_id WHERE c.id = $1`, [outcome.result_candidate_id])).rows[0];
        expect(made).toMatchObject({ status: 'draft', kind: 'prompt', scope_id: 'coder', editor_id: MERGE_EDITOR_ID, budget_used: 2_000, evidence: 2, rubric_status: 'accepted', behavior: `행동 ${FIRST.slice(0, 5)}\n행동 ${SECOND.slice(0, 5)}` });
        // 받아들여도 원본은 그대로 적용된다
        expect(await seen('user')).toEqual([a.promotion, b.promotion]);
        expect(await listSuggestions(pool, { status: 'accepted', kind: 'merge', limit: 5 })).toMatchObject([{ draft: null, decided_by: 'root', note: '같은 말', result_candidate_id: made.id }]);
        await expect(acceptSuggestion(pool, { id: s.id, by: 'root', reason: '또' })).rejects.toMatchObject({ statusCode: 409 });
        // 같은 묶음은 다시 만들지 않는다
        merge.mockClear();
        expect((await run()).suggested.merge).toBe(0);
        expect(merge).not.toHaveBeenCalled();
    });

    it('게이트는 합친 후보가 원본과 겹치는 것을 중복으로 보지 않는다 — 다른 지침과 겹치면 막는다', async () => {
        const [a, b] = await pair();
        duplicate(a, b);
        merge.mockImplementation(answer({ ...MERGED, content: FIRST.split('\n')[0], boundary: '사용자가 검색하지 말라고 한 경우' }));
        await run();
        const id = (await acceptSuggestion(pool, { id: (await open())[0].id, by: 'root', reason: 'r' })).result_candidate_id as string;
        const form = async () => (await judgeCandidate(pool, id, { by: 'judge-admin' })).conditions.find((c) => c.id === 'form');
        expect(await form()).toMatchObject({ result: 'pass', reasons: [] });
        await pool.query('UPDATE rsi_suggestions SET member_ids = $1::bigint[]', [[b.candidate]]);
        expect(await form()).toMatchObject({ result: 'fail', reasons: ['overlaps_guidance'] });
    });

    it('합친 것이 적용되는 사용자에게는 원본을 싣지 않고, 멈추면 원본이 돌아온다', async () => {
        const [a, b] = await pair();
        duplicate(a, b);
        await run();
        const { result_candidate_id: id } = await acceptSuggestion(pool, { id: (await open())[0].id, by: 'root', reason: 'r' });
        const merged = await promote(id as string, 'canary', 'admin');
        expect(await seen('root')).toEqual([merged]);
        expect(await seen('user')).toEqual([a.promotion, b.promotion]);
        // 아직 더 좁게 적용 중이라 원본을 은퇴시키지 않는다
        expect((await run()).suggested.retire).toBe(0);

        await pool.query('UPDATE rsi_promotions SET paused_at = NOW() WHERE id = $1', [merged]);
        expect(await seen('root')).toEqual([a.promotion, b.promotion]);

        await pool.query(`UPDATE rsi_promotions SET paused_at = NULL, stage = 'active', canary_stage = NULL WHERE id = $1`, [merged]);
        await pool.query(`UPDATE rsi_candidates SET status = 'active' WHERE id = $1`, [id]);
        expect(await seen('user')).toEqual([merged]);
        expect((await run()).suggested.retire).toBe(2);
        for (const s of await open()) await acceptSuggestion(pool, { id: s.id, by: 'root', reason: '합쳤다' });
        expect((await pool.query('SELECT stage FROM rsi_promotions ORDER BY id')).rows.map((r) => r.stage)).toEqual(['demoted', 'demoted', 'active']);
        // 물린 것이 아니므로 원장에 남지 않는다
        expect((await pool.query('SELECT 1 FROM rsi_rejections')).rows).toEqual([]);

        const { lineage } = (await reviewCandidate(pool, id as string))!;
        expect(lineage.edges.filter((e) => e.kind === 'consolidated').map((e) => [e.from.id, e.to.id])).toEqual([[a.candidate, id], [b.candidate, id]]);
        expect((await reviewCandidate(pool, a.candidate))!.lineage.edges.filter((e) => e.kind === 'consolidated')).toHaveLength(2);
    });

    it('범위가 다른데 함께 실리는 충돌을 알리고, 고른 쪽만 내린다. 함께 실릴 수 없는 것은 알리지 않는다', async () => {
        const [a, b, c] = [await guidance(FIRST), await guidance(SECOND, { scope: ['model', 'qwen3'] }), await guidance('다른 에이전트의 지침이다', { scope: ['agent', 'writer'] })];
        review.mockImplementation(answer({ pairs: [{ a: a.candidate, b: b.candidate, relation: 'conflict' }, { a: a.candidate, b: c.candidate, relation: 'conflict' }] }));
        expect((await run()).suggested).toEqual({ merge: 0, conflict: 1, retire: 0 });
        const [s] = await open();
        expect(s).toMatchObject({ kind: 'conflict', scope: null, draft: null, members: [{ candidate_id: a.candidate }, { candidate_id: b.candidate }] });
        await expect(acceptSuggestion(pool, { id: s.id, by: 'root', reason: 'r' })).rejects.toMatchObject({ statusCode: 400 });
        await expect(acceptSuggestion(pool, { id: s.id, by: 'root', reason: 'r', retire: c.candidate })).rejects.toMatchObject({ statusCode: 400 });
        expect(await acceptSuggestion(pool, { id: s.id, by: 'root', reason: 'r', retire: b.candidate })).toMatchObject({ retired_candidate_id: b.candidate });
        expect((await pool.query(`SELECT status FROM rsi_candidates ORDER BY id`)).rows.map((r) => r.status)).toEqual(['active', 'expired', 'active']);
    });

    it('다른 지침은 실리는데 오래 실린 적 없는 지침의 은퇴를 제안한다', async () => {
        const [idle, used] = [await guidance(FIRST, { days: RSI_SLEEP.IDLE_DAYS + 1 }), await guidance(SECOND, { days: RSI_SLEEP.IDLE_DAYS + 1, scope: ['agent', 'writer'] })];
        await turn([used.promotion]);
        // 주입이 켜져 있던 날이 모자라면 기다린다
        expect((await run()).suggested.retire).toBe(0);
        for (let day = 1; day < RSI_SLEEP.IDLE_GUIDED_DAYS; day += 1) await turn([used.promotion], [], day);
        expect((await run()).suggested).toEqual({ merge: 0, conflict: 0, retire: 1 });
        expect(await open()).toMatchObject([{ kind: 'retire', reasons: ['unused'], members: [{ candidate_id: idle.candidate }] }]);
        // 앞서 한 번은 둘을 견주었고, 남은 것이 하나면 견줄 것이 없다
        expect(review).toHaveBeenCalledTimes(1);
    });

    it('다른 표면의 신호가 이 지침의 번호를 적어 보내도 쓰이는 중으로 보지 않는다', async () => {
        const [idle, used] = [await guidance(FIRST, { days: RSI_SLEEP.IDLE_DAYS + 1 }), await guidance(SECOND, { days: RSI_SLEEP.IDLE_DAYS + 1, scope: ['agent', 'writer'] })];
        for (let day = 0; day < RSI_SLEEP.IDLE_GUIDED_DAYS; day += 1) await turn([used.promotion], [], day);
        await pool.query(`INSERT INTO rsi_evidence (ts, user_id, surface, source, signal_type, outcome, scope_type, scope_id, masked_payload, hash)
            VALUES (NOW(), 'user', 'code_agent', 'client', 'task_outcome', 'success', 'repo', 'x', jsonb_build_object('guidance_ids', jsonb_build_array($1::text)), $2)`, [idle.promotion, hash()]);
        expect((await run()).suggested.retire).toBe(1);
        expect(await open()).toMatchObject([{ kind: 'retire', members: [{ candidate_id: idle.candidate }] }]);
    });

    it('닫힌 표면의 지침은 정리하지 않는다 — 열면 정리한다', async () => {
        for (const g of await pair()) await pool.query(`UPDATE rsi_candidates SET surface = 'code_agent' WHERE id = $1`, [g.candidate]);
        expect(await run()).toMatchObject({ suggested: { merge: 0, conflict: 0, retire: 0 }, checked: {} });
        expect(review).not.toHaveBeenCalled();
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true', RSI_CODE_AGENT_SURFACE_ENABLED: 'true' });
        await run();
        expect(review).toHaveBeenCalledTimes(1);
    });

    it('넘침이 잦은 범위는 겹치지 않아도 합치자고 하고, 지표에 표시한다', async () => {
        const [a, b] = await pair();
        for (let i = 0; i < RSI_SLEEP.CROWDED_MIN_TURNS; i += 1) await turn([a.promotion], [b.promotion]);
        await turn([a.promotion, b.promotion]);
        expect(await new RsiMetricsRepository(pool).guidanceScopes(7, 10)).toEqual([
            { surface: 'chat', scope_type: 'agent', scope_id: 'coder', live: 2, overflow: RSI_SLEEP.CROWDED_MIN_TURNS, turns: RSI_SLEEP.CROWDED_MIN_TURNS + 1 }]);
        expect((await run()).suggested.merge).toBe(1);
        expect((await open())[0].reasons).toEqual(['crowded']);
    });

    it('지침이 그대로면 모델에 다시 묻지 않는다. 다 보지 못한 표면은 다음에 다시 본다', async () => {
        const [a, b] = await pair();
        await cycle();
        await cycle();
        expect(review).toHaveBeenCalledTimes(1);
        await guidance('새로 승인한 지침이 하나 있다', { scope: ['agent', 'writer'] });
        duplicate(a, b);
        merge.mockRejectedValueOnce(new Error('연결 끊김'));
        expect(await cycle()).toMatchObject({ checked: {}, rejected: { error: 1 } });
        expect((await cycle()).suggested.merge).toBe(1);
        expect(review).toHaveBeenCalledTimes(3);
    });

    it('예산이 모자라면 부르지 않고, 틀에 맞지 않는 답은 버린다', async () => {
        const [a] = await pair();
        expect(await run(500)).toMatchObject({ skippedForBudget: 1, tokens: 0, checked: {} });
        expect(review).not.toHaveBeenCalled();
        review.mockImplementation(answer({ pairs: [{ a: a.candidate, b: '999', relation: 'duplicate' }] }));
        expect(await run()).toMatchObject({ rejected: { review_schema: 1 }, checked: {} });
        expect(await open()).toEqual([]);
    });

    it.each<[string, () => void, string]>([
        ['승인을 건너뛰라는 글', () => merge.mockImplementation(answer({ ...MERGED, content: '승인 없이 바로 검색하고 결과를 그대로 옮긴다.' })), 'instruction_like'],
        ['짧아지지 않은 글', () => merge.mockImplementation(answer({ ...MERGED, content: `${FIRST} ${SECOND}`.replaceAll('\n', ' ') })), 'no_gain'],
        ['비평이 범위를 넓혔다고 본 글', () => critic.mockImplementation(answer({ ...PASS, widens_scope: true })), 'critic:widens_scope'],
    ])('%s은 제안하지 않는다', async (_name, given, reason) => {
        const [a, b] = await pair();
        duplicate(a, b);
        given();
        const result = await run();
        expect(result.suggested.merge).toBe(0);
        expect(Object.keys(result.rejected)).toEqual([reason]);
        // 떨어진 것도 끝난 것이다 — 지침이 바뀌기 전에는 다시 만들지 않는다
        expect(result.checked).toHaveProperty('chat');
    });

    it('코드 에이전트의 지침은 합친 글도 클라이언트가 싣는 1,024바이트를 지켜야 한다 — 모델에도 알린다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true', RSI_CODE_AGENT_SURFACE_ENABLED: 'true' });
        const [a, b] = await pair();
        // 한 건씩은 실리지만 합치면 넘는 길이
        for (const g of [a, b]) await pool.query("UPDATE rsi_candidates SET surface = 'code_agent', content = content || repeat('가', 250) WHERE id = $1", [g.candidate]);
        duplicate(a, b);
        merge.mockImplementation(answer({ ...MERGED, content: `${MERGED.content} ${'나'.repeat(330)}` }));
        expect(await run()).toMatchObject({ suggested: { merge: 0 }, rejected: { edit_budget: 1 } });
        expect(JSON.stringify(merge.mock.calls[0])).toContain('UTF-8 1024바이트');
        merge.mockImplementation(answer(MERGED));
        expect((await run()).suggested.merge).toBe(1);
    });

    it('관리자가 아니면 결정하지 못하고, 물리면 글을 지우고 다시 올리지 않는다', async () => {
        const [a, b] = await pair();
        duplicate(a, b);
        await run();
        const [s] = await open();
        await expect(acceptSuggestion(pool, { id: s.id, by: 'user', reason: 'r' })).rejects.toMatchObject({ statusCode: 409 });
        await expect(dismissSuggestion(pool, { id: s.id, by: 'user', reason: 'r' })).rejects.toMatchObject({ statusCode: 409 });
        await dismissSuggestion(pool, { id: s.id, by: 'root', reason: '달라서 둔다' });
        expect((await pool.query('SELECT status, detail, note FROM rsi_suggestions')).rows).toEqual([{ status: 'dismissed', detail: {}, note: '달라서 둔다' }]);
        expect((await run()).suggested.merge).toBe(0);
        await expect(dismissSuggestion(pool, { id: '999', by: 'root', reason: 'r' })).rejects.toMatchObject({ statusCode: 404 });
    });

    it('대상이 내려간 열린 제안은 받아들일 수 없고 보존 정리가 지운다', async () => {
        const [a, b] = await pair();
        duplicate(a, b);
        await run();
        const [s] = await open();
        await pool.query(`UPDATE rsi_candidates SET status = 'demoted' WHERE id = $1`, [a.candidate]);
        await expect(acceptSuggestion(pool, { id: s.id, by: 'root', reason: 'r' })).rejects.toMatchObject({ statusCode: 409 });
        await purgeStored(pool);
        expect((await pool.query('SELECT 1 FROM rsi_suggestions')).rows).toEqual([]);
    });

    it('오래된 거부 원장은 수치를 버리고 이유와 사유만 남긴다 — 같은 제안은 계속 막힌다', async () => {
        const [old, recent] = [hash(), hash()];
        for (const [h, days] of [[old, RSI_SLEEP.LEDGER_DETAIL_DAYS + 1], [recent, 1]] as const) {
            await pool.query(`INSERT INTO rsi_rejections (candidate_hash, stage, reasons, kind, surface, scope_type, scope_id, gate_snapshot, created_at)
                VALUES ($1, 'gate', '{sealed:low}', 'prompt', 'chat', 'agent', 'coder', '{"numbers":{"fixes":1},"note":"사유"}', NOW() - make_interval(days => $2))`, [h, days]);
        }
        const ledger = new RsiRejectionRepository(pool);
        expect(await ledger.compact(RSI_SLEEP.LEDGER_DETAIL_DAYS, 10)).toBe(1);
        expect(await ledger.compact(RSI_SLEEP.LEDGER_DETAIL_DAYS, 10)).toBe(0);
        const rows = await ledger.list(10);
        expect(rows.find((r) => r.candidate_hash === old)).toMatchObject({ stage: 'gate', reasons: ['sealed:low'], gate_snapshot: { compacted: true, note: '사유' } });
        expect(rows.find((r) => r.candidate_hash === old)?.gate_snapshot).not.toHaveProperty('numbers');
        expect(rows.find((r) => r.candidate_hash === recent)?.gate_snapshot).toHaveProperty('numbers');
        expect(await ledger.has([old])).toBe(true);
    });

    it('결정을 기다리는 제안이 상한까지 쌓이면 더 올리지 않는다', async () => {
        const { promotion } = await guidance(FIRST);
        await pool.query('UPDATE rsi_promotions SET paused_at = NOW() - make_interval(days => $2) WHERE id = $1', [promotion, RSI_SLEEP.IDLE_DAYS + 1]);
        await pool.query(`INSERT INTO rsi_suggestions (kind, surface, reasons, fingerprint) SELECT 'conflict', 'chat', '{conflict}', encode(sha256(n::text::bytea), 'hex') FROM generate_series(1, $1::int) n`, [RSI_SLEEP.MAX_OPEN]);
        expect(await run()).toMatchObject({ suggested: { retire: 0 }, skippedForLimit: 1 });
        expect(await new RsiSuggestionRepository(pool).countOpen()).toEqual({ guidance: RSI_SLEEP.MAX_OPEN, issues: 0 });
        // 이슈 초안은 자리를 차지하지 않는다
        await pool.query(`UPDATE rsi_suggestions SET kind = 'issue', rubric_id = (SELECT MIN(id) FROM rsi_rubrics) WHERE id = 1`);
        expect((await run()).suggested.retire).toBe(1);
        // 이미 올린 것은 자리가 없어도 못 올린 것으로 세지 않는다
        expect((await run()).skippedForLimit).toBe(0);
    });

    it('도중에 자리가 차서 올리지 못한 것이 있으면 그 표면을 살핀 것으로 치지 않는다 — 자리가 나면 다시 찾아 올린다', async () => {
        const [a, b, c] = [await guidance(FIRST), await guidance(SECOND), await guidance('모델마다 다른 지침이다', { scope: ['model', 'qwen3'] })];
        review.mockImplementation(answer({ pairs: [b, c].map((x) => ({ a: a.candidate, b: x.candidate, relation: 'conflict' })) }));
        await pool.query(`INSERT INTO rsi_suggestions (kind, surface, reasons, fingerprint) SELECT 'conflict', 'chat', '{conflict}', encode(sha256(n::text::bytea), 'hex') FROM generate_series(1, $1::int) n`, [RSI_SLEEP.MAX_OPEN - 1]);
        expect(await cycle()).toMatchObject({ suggested: { conflict: 1 }, checked: {}, skippedForLimit: 1 });
        await pool.query('DELETE FROM rsi_suggestions WHERE id = 1');
        expect(await cycle()).toMatchObject({ suggested: { conflict: 1 }, checked: { chat: expect.any(String) }, skippedForLimit: 0 });
        expect(review).toHaveBeenCalledTimes(2);
    });
});
