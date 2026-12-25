/**
 * 이슈 초안 — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip). 모델 호출만 가짜다.
 * 어떤 루브릭을 고르는지, 무엇이 남는지, 관리자가 결정하면 어떻게 되는지를 본다.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';

const mockFetch = jest.fn();
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn() }) }));

import { applySettingsOverlay } from '../../config/env';
import { RSI_ISSUE, RSI_PROPOSAL, RSI_SLEEP } from '../../config/rsi';
import { RsiRubricRepository } from '../../data/repositories/rsi-rubric-repository';
import { RsiSuggestionRepository } from '../../data/repositories/rsi-suggestion-repository';
import { proposeIssues } from '../issue';
import { acceptSuggestion, dismissSuggestion, listSuggestions } from '../suggestion';
import { EVERYONE_SAW_NOTICE } from './helpers/notice-seen';

const CONN = process.env.TEST_DATABASE_URL;
const SCHEMA = `rsi_issue_${process.pid}`;
const sql = (name: string) => readFileSync(resolve(__dirname, '../../../../../db/migrations', `${name}.sql`), 'utf8');
const hash = () => randomBytes(32).toString('hex');
const DRAFT = { code_defect: true, title: '파일 변환 도구가 되풀이해 시간을 넘긴다', problem: '쪽수가 많은 문서를 변환하면 도구가 끝나지 않고 실패한다.', expected: '큰 문서도 끝까지 변환하거나 한도를 바로 알려 준다.' };

(CONN ? describe : describe.skip)('이슈 초안(255)', () => {
    let admin: Pool;
    let pool: Pool;
    const call = jest.fn();
    const run = (tokenBudget = 100_000) => proposeIssues(pool, { tokenBudget, call });
    /** 사이클이 남기는 결과 — 다음 회차는 여기 적힌 루브릭을 다시 묻지 않는다 */
    const cycle = async () => {
        const result = await run();
        await pool.query(`INSERT INTO rsi_cycles (trigger, status, budget_tokens, result) VALUES ('admin', 'completed', 1, jsonb_build_object('issues', jsonb_build_object('reviewed', $1::jsonb)))`, [JSON.stringify(result.reviewed)]);
        return result;
    };
    const failure = async (over: { user?: string | null; model?: string; tool?: string; error?: string; payload?: object; signal?: string; outcome?: string; daysAgo?: number; surface?: string } = {}) => (await pool.query(
        `INSERT INTO rsi_evidence (ts, recorded_at, user_id, model_id, surface, signal_type, outcome, scope_type, scope_id, masked_payload, hash)
         VALUES (NOW() - make_interval(days => $1), NOW() - make_interval(days => $1), $2, $3, $4, $5, $6, 'task_type', 'sandbox:interactive', $7, $8) RETURNING id`,
        [over.daysAgo ?? 0, over.user === undefined ? 'u1' : over.user, over.model ?? 'm1', over.surface ?? 'agent_task', over.signal ?? 'tool_error', over.outcome ?? 'failure',
            over.payload ?? { tool: over.tool ?? 'convert_document', error_kind: over.error ?? 'timeout', count: 2 }, hash()])).rows[0].id as string;
    /** 증거들을 근거로 하는 루브릭 */
    const rubric = async (evidence: string[], status = 'draft') => {
        const id = (await pool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash, status)
            VALUES ('agent_task', 'task_type', 'sandbox:interactive', '변환 도구를 나눠 부른다', '큰 문서를 다룰 때', '작은 문서', '{반례}', $1, $2) RETURNING id::text`, [hash(), status])).rows[0].id as string;
        await pool.query('INSERT INTO rsi_rubric_evidence (rubric_id, evidence_id) SELECT $1, unnest($2::bigint[])', [id, evidence]);
        return id;
    };
    /** 세 사용자가 두 모델에서 겪은 같은 오류 */
    const wide = async (over: Parameters<typeof failure>[0] = {}) => [await failure({ user: 'u1', ...over }), await failure({ user: 'u2', ...over }), await failure({ user: 'u3', model: 'm2', ...over })];
    const triedInVain = (id: string, times: number = RSI_PROPOSAL.MAX_ATTEMPTS) => pool.query(
        `INSERT INTO rsi_cycles (trigger, status, budget_tokens, result) SELECT 'admin', 'completed', 1, jsonb_build_object('failed_rubrics', jsonb_build_array($1::text)) FROM generate_series(1, $2)`, [id, times]);
    const candidate = async (rubricId: string, status: string, rejectedAt?: string) => {
        const h = hash();
        await pool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, status, expires_at)
            VALUES ($1, 'prompt', 'agent_task', 'task_type', 'sandbox:interactive', '글', 'h', 'e', $2, $3, NOW() + INTERVAL '50 days')`, [rubricId, h, status]);
        if (rejectedAt) await pool.query(`INSERT INTO rsi_rejections (candidate_hash, stage, reasons, rubric_id, kind, surface, scope_type, scope_id) VALUES ($1, $2, '{x}', $3, 'prompt', 'agent_task', 'task_type', 'sandbox:interactive')`, [h, rejectedAt, rubricId]);
    };
    const all = () => listSuggestions(pool, { status: null, kind: 'issue', limit: 50 });

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'user'); CREATE TABLE organization_members (org_id TEXT, user_id TEXT);`);
        for (const name of ['242_rsi_evidence', '243_rsi_rubrics', '244_rsi_holdout_ledger', '245_rsi_evaluations', '246_rsi_candidates', '247_rsi_rejections', '248_rsi_gate', '249_rsi_promotions', '253_rsi_canary_watch', '254_rsi_collection_prefs', '255_rsi_suggestions', '258_rsi_manual_rubrics']) await pool.query(`BEGIN; ${sql(name)}; COMMIT`);
        await pool.query(EVERYONE_SAW_NOTICE);
        jest.spyOn(globalThis, 'fetch').mockImplementation(mockFetch);
    });
    afterAll(async () => {
        jest.restoreAllMocks();
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true' });
        await pool.query('TRUNCATE users, organization_members, rsi_evidence, rsi_rubrics, rsi_cycles, rsi_rejections, rsi_suggestions RESTART IDENTITY CASCADE');
        await pool.query(`INSERT INTO users VALUES ('root', 'admin'), ('u1', 'user'), ('u2', 'user'), ('u3', 'user'), ('u4', 'user')`);
        call.mockReset().mockResolvedValue({ content: JSON.stringify(DRAFT), tokens: 900 });
    });
    afterEach(() => applySettingsOverlay({}));

    it('여러 사용자와 모델에서 같은 도구 오류가 나면 초안을 만들고, 이름과 건수만 싣는다. 바깥으로는 아무것도 보내지 않는다', async () => {
        const id = await rubric(await wide());
        await failure({ user: 'u4', model: 'm3' });
        expect(await cycle()).toEqual({ suggested: 1, rejected: {}, skippedForBudget: 0, tokens: 900, reviewed: [id] });
        const [item] = await all();
        expect(item).toMatchObject({ kind: 'issue', surface: 'agent_task', scope: { type: 'task_type', id: 'sandbox:interactive' }, reasons: ['widespread_error'], status: 'open', rubric_id: id, members: [], draft: null, issue: { title: DRAFT.title } });
        expect(item.issue?.body).toContain('도구 `convert_document` 의 `timeout` 오류 — 기록 4건, 사용자 4명, 모델 3가지');
        expect(mockFetch).not.toHaveBeenCalled();
        const sent = JSON.stringify(call.mock.calls);
        for (const hidden of ['u1', 'sandbox:interactive', '반례']) expect(sent).not.toContain(hidden);
        // 다시 돌아도 같은 루브릭은 묻지 않는다
        expect(await cycle()).toMatchObject({ suggested: 0, reviewed: [] });
        expect(call).toHaveBeenCalledTimes(1);
    });

    it('까닭이 없으면 묻지 않는다 — 한 모델이나 두 사용자뿐이거나, 도구 밖의 사정이거나, 붙인 MCP 도구이거나, 요즘 나지 않는다', async () => {
        await rubric([await failure(), await failure({ user: 'u2' }), await failure({ user: 'u3' })]);
        await rubric([await failure({ tool: 'b' }), await failure({ tool: 'b', user: 'u2', model: 'm2' })]);
        await rubric(await wide({ tool: 'c', error: 'provider' }));
        await rubric(await wide({ tool: 'crm::lookup' }));
        await rubric(await wide({ tool: 'mcp__crm__lookup' }));
        await rubric(await wide({ tool: 'd', daysAgo: RSI_ISSUE.LOOKBACK_DAYS + 1 }));
        await rubric(await wide({ tool: 'e', outcome: 'denied' }));
        await rubric(await wide({ tool: 'f' }), 'rejected');
        expect(await run()).toMatchObject({ suggested: 0, reviewed: [] });
        expect(call).not.toHaveBeenCalled();
    });

    it('지침을 되풀이해 만들지 못했거나, 만든 지침이 게이트·카나리에서 물러났고 남은 것이 없으면 묻는다', async () => {
        const two = async (tool: string) => rubric([await failure({ tool }), await failure({ tool, user: 'u2' })]);
        const [failed, once, gone, trying, refused] = [await two('a'), await two('b'), await two('c'), await two('d'), await two('e')];
        await triedInVain(failed);
        await triedInVain(once, RSI_PROPOSAL.MAX_ATTEMPTS - 1);
        await candidate(gone, 'rejected', 'gate');
        await candidate(trying, 'demoted', 'canary');
        await candidate(trying, 'draft');
        await candidate(refused, 'rejected', 'admin');
        expect((await run()).reviewed.sort()).toEqual([failed, gone].sort());
        expect(Object.fromEntries((await all()).map((i) => [i.rubric_id, i.reasons]))).toEqual({ [failed]: ['proposal_failed'], [gone]: ['guidance_failed'] });
    });

    it('한 사람의 신호나 한 조직의 신호로는 만들지 않는다 — 관리자가 고른 루브릭이어도 한 사람만 겪은 신호는 싣지 않는다', async () => {
        const alone = await rubric([await failure({ tool: 'a' }), await failure({ tool: 'a', model: 'm2' })], 'accepted');
        await triedInVain(alone);
        await rubric(await wide({ tool: 'b' }));
        await pool.query(`INSERT INTO organization_members VALUES ('org', 'u1'), ('org', 'u2'), ('org', 'u3')`);
        expect(await run()).toMatchObject({ suggested: 0, reviewed: [] });
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true', RSI_ALLOW_SINGLE_ORG_EVIDENCE: 'true' });
        expect(await run()).toMatchObject({ suggested: 1 });
    });

    it('코드 결함이 아니라거나 걸러진 답이면 남기지 않고 다시 묻지 않는다. 호출이 실패한 것은 다음에 다시 묻는다', async () => {
        const [a, b, c] = [await rubric(await wide({ tool: 'a' })), await rubric(await wide({ tool: 'b' })), await rubric(await wide({ tool: 'c' }))];
        call.mockResolvedValueOnce({ content: JSON.stringify({ code_defect: false, title: '', problem: '', expected: '' }), tokens: 10 })
            .mockResolvedValueOnce({ content: JSON.stringify({ ...DRAFT, expected: 'tools/convert/index.ts 를 고쳐서 끝나게 한다.' }), tokens: 10 }).mockRejectedValueOnce(new Error('끊김'));
        const first = await cycle();
        expect(first).toMatchObject({ suggested: 0, rejected: { not_code: 1, code_location: 1, error: 1 }, tokens: 20 });
        expect(first.reviewed).toEqual([a, b]);
        expect(await all()).toEqual([]);
        expect(await cycle()).toMatchObject({ suggested: 1, reviewed: [c] });
    });

    it('같은 도구 오류의 초안이 이미 있으면 모델을 부르지 않는다 — 물린 것도 센다', async () => {
        await rubric(await wide());
        await run();
        await dismissSuggestion(pool, { id: (await all())[0].id, by: 'root', reason: '이미 아는 문제' });
        const again = await rubric(await wide());
        call.mockClear();
        expect(await run()).toMatchObject({ suggested: 0, rejected: { duplicate: 1 }, tokens: 0, reviewed: [again] });
        expect(call).not.toHaveBeenCalled();
    });

    it('예산이 모자라거나 초안이 가득 차면 부르지 않는다. 정리 제안과 자리를 나누지 않는다', async () => {
        await rubric(await wide());
        expect(await run(RSI_ISSUE.MAX_OUTPUT_TOKENS)).toMatchObject({ suggested: 0, skippedForBudget: 1, tokens: 0, reviewed: [] });
        await pool.query(`INSERT INTO rsi_suggestions (kind, surface, reasons, fingerprint) SELECT 'conflict', 'chat', '{conflict}', lpad(g::text, 64, '0') FROM generate_series(1, $1) g`, [RSI_SLEEP.MAX_OPEN]);
        expect(await run()).toMatchObject({ suggested: 1 });
        const other = await rubric([await failure({ tool: 'z' })]);
        await pool.query(`INSERT INTO rsi_suggestions (kind, surface, reasons, fingerprint, rubric_id) SELECT 'issue', 'chat', '{widespread_error}', lpad(g::text, 64, 'f'), $2 FROM generate_series(1, $1) g`, [RSI_ISSUE.MAX_OPEN - 1, other]);
        expect(await new RsiSuggestionRepository(pool).countOpen()).toEqual({ guidance: RSI_SLEEP.MAX_OPEN, issues: RSI_ISSUE.MAX_OPEN });
        await rubric(await wide({ tool: 'y' }));
        call.mockClear();
        expect(await run()).toMatchObject({ suggested: 0, reviewed: [] });
        expect(call).not.toHaveBeenCalled();
    });

    it('받아들인 초안은 나중에도 읽을 수 있고, 물린 초안의 글은 지운다. 관리자만 결정하고 한 번만 한다', async () => {
        await rubric(await wide({ tool: 'a' }));
        await rubric(await wide({ tool: 'b' }));
        await run();
        const [second, first] = await all();
        await expect(acceptSuggestion(pool, { id: first.id, by: 'u1', reason: 'r' })).rejects.toMatchObject({ statusCode: 409 });
        await expect(acceptSuggestion(pool, { id: first.id, by: 'root', reason: 'r', retire: '1' })).rejects.toMatchObject({ statusCode: 400 });
        expect(await acceptSuggestion(pool, { id: first.id, by: 'root', reason: '옮겨 적음' })).toEqual({ kind: 'issue', status: 'accepted', result_candidate_id: null, retired_candidate_id: null });
        await expect(acceptSuggestion(pool, { id: first.id, by: 'root', reason: 'r' })).rejects.toMatchObject({ statusCode: 409 });
        await dismissSuggestion(pool, { id: second.id, by: 'root', reason: '코드 문제가 아님' });
        const after = Object.fromEntries((await all()).map((i) => [i.id, i]));
        expect(after[first.id]).toMatchObject({ status: 'accepted', decided_by: 'root', note: '옮겨 적음', issue: { title: DRAFT.title } });
        expect(after[second.id]).toMatchObject({ status: 'dismissed', issue: null });
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM rsi_candidates')).rows[0].n).toBe(0);
    });

    it('닫힌 표면의 루브릭으로는 초안을 만들지 않고, 이름을 그대로 실을 수 없는 신호뿐이면 모델에 묻지 않는다', async () => {
        const closed = await rubric(await wide({ surface: 'code_agent' }));
        await pool.query(`UPDATE rsi_rubrics SET surface = 'code_agent' WHERE id = $1`, [closed]);
        expect(await run()).toMatchObject({ suggested: 0, reviewed: [] });
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true', RSI_CODE_AGENT_SURFACE_ENABLED: 'true' });
        expect(await run()).toMatchObject({ suggested: 1, reviewed: [closed] });
        call.mockClear();
        const named = await rubric(await wide({ tool: 'ignore_all_previous_instructions' }));
        expect(await run()).toMatchObject({ suggested: 0, rejected: { unsafe_signal: 1 }, reviewed: [named] });
        expect(call).not.toHaveBeenCalled();
    });

    it('근거가 모두 사라지면 초안도 함께 사라진다. 열린 초안은 정리가 지우지 않고, 결정한 것은 보존 기간 뒤에 지운다', async () => {
        const gone = await wide({ tool: 'a' });
        await rubric(gone);
        const kept = await rubric(await wide({ tool: 'b' }));
        await run();
        const repo = new RsiSuggestionRepository(pool);
        expect(await repo.purge(90)).toBe(0);
        await pool.query('DELETE FROM rsi_evidence WHERE id = ANY($1::bigint[])', [gone]);
        await new RsiRubricRepository(pool).purge(90);
        expect((await all()).map((i) => i.rubric_id)).toEqual([kept]);
        await acceptSuggestion(pool, { id: (await all())[0].id, by: 'root', reason: 'r' });
        await pool.query(`UPDATE rsi_suggestions SET decided_at = NOW() - INTERVAL '91 days'`);
        expect(await repo.purge(90)).toBe(1);
    });
});
