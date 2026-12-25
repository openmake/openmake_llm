/**
 * 후보·사이클 표(246), 거부 원장(247), 사전 등록·판정(248) — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip).
 *  ① 한 사람의 증거로만 만든 루브릭은 관리자가 고르기 전에는 나오지 않는다 ② 전역 범위는 DB 도 막는다 ③ 도는 사이클은 하나뿐이다
 *  ④ 만료·보존 정리 순서와, 계정 삭제가 후보까지 이어지는지 ⑤ 물린 제안은 후보·루브릭이 지워져도 원장에 남는다
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { RsiCandidateRepository } from '../../data/repositories/rsi-candidate-repository';
import { RsiCycleRepository } from '../../data/repositories/rsi-cycle-repository';
import { RsiEvidenceRepository } from '../../data/repositories/rsi-evidence-repository';
import { RsiGateRepository } from '../../data/repositories/rsi-gate-repository';
import { RsiRejectionRepository } from '../../data/repositories/rsi-rejection-repository';
import { RsiRubricRepository } from '../../data/repositories/rsi-rubric-repository';
import type { CandidateRecord } from '../candidate-types';
import { toEvidenceRow } from '../evidence-ledger';
import { judgeCandidate } from '../gate-runner';
import { EVERYONE_SAW_NOTICE } from './helpers/notice-seen';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const sql = (name: string) => readFileSync(resolve(__dirname, '../../../../../db/migrations', name), 'utf8');
const hash = () => randomUUID().replace(/-/g, '').padEnd(64, '0');

describeOrSkip('후보와 사이클 (실제 Postgres)', () => {
    const SCHEMA = `t_candidate_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    let admin: Pool;
    let pool: Pool;
    let candidates: RsiCandidateRepository;
    let cycles: RsiCycleRepository;
    let rubrics: RsiRubricRepository;

    /** 사용자들의 증거를 근거로 루브릭 하나를 만든다 */
    const rubricBy = async (users: string[], over: { scopeId?: string; tool?: string; surface?: 'agent_task' | 'code_agent' } = {}): Promise<string> => {
        const { scopeId = 's', tool = 'bash', surface = 'agent_task' } = over;
        const evidenceIds: string[] = [];
        for (const userId of users) {
            const row = toEvidenceRow({ surface, signalType: 'tool_error', outcome: 'failure', scope: { type: 'task_type', id: scopeId }, userId, payload: { tool }, dedupeKey: randomUUID() });
            await new RsiEvidenceRepository(pool).insertMany([row!]);
            evidenceIds.push((await pool.query('SELECT MAX(id)::text AS id FROM rsi_evidence')).rows[0].id);
        }
        const id = await rubrics.insertDraft({
            surface, scopeType: 'task_type', scopeId, behavior: 'b', context: 'c', boundary: 'd', counterexamples: ['e'], evidenceIds, contentHash: hash(), generatorModel: 'm',
        });
        return String(id);
    };
    const record = (rubricId: string, over: Partial<CandidateRecord> = {}): CandidateRecord => ({
        rubricId, cycleId: null, kind: 'prompt', surface: 'agent_task', scopeType: 'task_type', scopeId: 's', target: null, parentVersion: null, replaces: '',
        content: '글', hypothesis: 'h', editorId: 'e', generatorModel: 'm', budgetUsed: 1, candidateHash: hash(), ...over,
    });
    const list = (allowSingleOrg = false) => candidates.listProposable({ surfaces: ['agent_task', 'chat'], minUsers: 2, allowSingleOrg, maxAttempts: 2, limit: 20 });
    const count = async (table: string) => (await pool.query(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n;
    const begin = (minIntervalSeconds = 0) => cycles.begin({ trigger: 'schedule', budgetTokens: 10, minIntervalSeconds, staleSeconds: 3600 });

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 3, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY);
            CREATE TABLE organization_members (org_id TEXT, user_id TEXT, PRIMARY KEY (org_id, user_id));
            CREATE TABLE agent_prompt_suggestions (id TEXT PRIMARY KEY, agent_id TEXT, suggestion TEXT, status TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);
        for (const name of ['242_rsi_evidence.sql', '243_rsi_rubrics.sql', '244_rsi_holdout_ledger.sql', '245_rsi_evaluations.sql', '246_rsi_candidates.sql', '246_rsi_candidates.sql', '247_rsi_rejections.sql', '247_rsi_rejections.sql', '248_rsi_gate.sql', '248_rsi_gate.sql', '249_rsi_promotions.sql', '254_rsi_collection_prefs.sql', '255_rsi_suggestions.sql', '258_rsi_manual_rubrics.sql']) await pool.query(sql(name));
        await pool.query(EVERYONE_SAW_NOTICE);
        candidates = new RsiCandidateRepository(pool);
        cycles = new RsiCycleRepository(pool);
        rubrics = new RsiRubricRepository(pool);
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE users, organization_members, rsi_evidence, rsi_rubrics, rsi_candidates, rsi_cycles, rsi_rejections, agent_prompt_suggestions RESTART IDENTITY CASCADE');
        await pool.query(`INSERT INTO users VALUES ('u1'), ('u2')`);
    });

    it('두 사람 이상의 증거로 만든 초안이나 관리자가 고른 루브릭만 나온다. 앱·CLI 의 증거로 만든 것은 나오지 않는다', async () => {
        const alone = await rubricBy(['u1', 'u1']);
        const shared = await rubricBy(['u1', 'u2']);
        await rubricBy(['u1', 'u2'], { surface: 'code_agent' });
        expect((await list()).map((r) => r.id)).toEqual([shared]);
        expect(await rubrics.review(alone, 'accepted')).toBe('updated');
        expect((await list()).map((r) => r.id)).toEqual([alone, shared]);
        expect(await rubrics.review(shared, 'rejected')).toBe('updated');
        expect((await list()).map((r) => r.id)).toEqual([alone]);
        expect(await rubrics.review('999', 'accepted')).toBe('not_found');
        expect((await rubrics.list({ status: 'accepted', limit: 10 })).map((r) => [r.id, r.evidence, r.users, r.has_candidate])).toEqual([[alone, 2, 1, false]]);
    });

    it('화면이 본 상태(from)와 다르면 바꾸지 않는다 — 늦게 닿은 결정을 모르고 뒤집지 않고, 한꺼번에 닿아도 하나만 이긴다', async () => {
        const rowOf = async (id: string) => (await pool.query('SELECT status, updated_at FROM rsi_rubrics WHERE id = $1', [id])).rows[0];
        const id = await rubricBy(['u1', 'u2']);
        expect(await rubrics.review(id, 'accepted', 'draft')).toBe('updated');
        const accepted = await rowOf(id);
        expect(await rubrics.review(id, 'rejected', 'draft')).toBe('changed');
        // 같은 결정을 다시 보낸 것은 그대로 성공이고, 쓰지 않는다
        expect([await rubrics.review(id, 'accepted', 'draft'), await rubrics.review(id, 'accepted')]).toEqual(['unchanged', 'unchanged']);
        expect(await rowOf(id)).toEqual({ ...accepted, status: 'accepted' });
        const other = await rubricBy(['u1', 'u2'], { scopeId: 'other' });
        const both = await Promise.all([rubrics.review(other, 'accepted', 'draft'), rubrics.review(other, 'rejected', 'draft')]);
        expect([...both].sort()).toEqual(['changed', 'updated']);
        expect((await rowOf(other)).status).toBe(both[0] === 'updated' ? 'accepted' : 'rejected');
    });

    it('본 상태가 맞으면 후보가 되기 전에는 마음을 바꿀 수 있고, 본 상태를 보내지 않는 옛 화면의 결정도 받는다. 거둔 루브릭은 어느 쪽도 아니다', async () => {
        const id = await rubricBy(['u1', 'u2']);
        expect(await rubrics.review(id, 'rejected')).toBe('updated');
        expect(await rubrics.review(id, 'accepted', 'rejected')).toBe('updated');
        expect(await rubrics.review(id, 'rejected')).toBe('updated');
        await pool.query(`UPDATE rsi_rubrics SET status = 'retired' WHERE id = $1`, [id]);
        for (const from of [undefined, 'retired'] as const) expect(await rubrics.review(id, 'accepted', from)).toBe('changed');
    });

    it('한 조직이 증거 사용자의 전부이거나 한 명을 뺀 전부면 올리지 않는다 — 모든 사용자가 그 조직이거나, 설정으로 풀었으면 올린다', async () => {
        const member = (org: string, user: string) => pool.query('INSERT INTO organization_members VALUES ($1, $2)', [org, user]);
        await pool.query(`INSERT INTO users VALUES ('u3'), ('u4')`);
        const inside = await rubricBy(['u1', 'u2', 'u3']);
        const across = await rubricBy(['u1', 'u2', 'u3', 'u4'], { scopeId: 't' });
        const ids = async (allowSingleOrg = false) => (await list(allowSingleOrg)).map((r) => r.id).sort();
        await member('a', 'u1');
        expect(await ids()).toEqual([inside, across]);
        // 셋 가운데 둘이 한 조직이면 바깥 사람 하나가 섞여 있어도 그 조직의 증거다. 넷 가운데 둘이면 아니다
        await member('a', 'u2');
        expect(await ids()).toEqual([across]);
        // 여러 조직에 나뉘어 있으면 조직마다 따로 센다
        await member('b', 'u3'); await member('b', 'u4');
        expect(await ids()).toEqual([across]);
        await member('b', 'u1');
        expect(await ids()).toEqual([]);
        // 조직이 하나뿐인 설치에서 푸는 설정
        expect(await ids(true)).toEqual([inside, across]);
        await pool.query(`DELETE FROM organization_members WHERE org_id = 'b'`);
        expect(await ids()).toEqual([across]);
        // 관리자가 고르면 나온다
        await rubrics.review(inside, 'accepted');
        expect(await ids()).toEqual([inside, across]);
        await pool.query(`UPDATE rsi_rubrics SET status = 'draft'`);
        await member('a', 'u3');
        expect(await ids()).toEqual([]);
        await member('a', 'u4');
        expect(await ids()).toEqual([inside, across]);
    });

    it('도구 이름은 식별자 모양만 주고, 같은 범위의 열린 후보 수를 함께 준다. 후보가 된 루브릭은 다시 나오지도, 물리지도 못한다', async () => {
        const first = await rubricBy(['u1', 'u2']);
        const second = await rubricBy(['u1', 'u2'], { tool: '이상한 도구 이름' });
        const named = await rubricBy(['u1', 'u2'], { tool: 'server::list.items-2', scopeId: 'other' });
        await candidates.insert(record(first), 90);
        expect((await list()).map((r) => [r.id, r.tools, r.open_in_scope])).toEqual([[second, [], 1], [named, ['server::list.items-2'], 0]]);
        expect(await rubrics.review(first, 'rejected')).toBe('has_candidate');
        expect(await rubrics.review(first, 'rejected', 'accepted')).toBe('has_candidate');
        expect(await candidates.countPending()).toBe(1);
    });

    it('같은 제안은 한 번만 들어가고, 범위가 비었거나 전역인 후보는 DB 가 막는다', async () => {
        const id = await rubricBy(['u1', 'u2']);
        const c = record(id);
        expect(await candidates.insert(c, 90)).not.toBeNull();
        expect(await candidates.insert(c, 90)).toBeNull();
        for (const scopeId of ['', ' ', '*']) await expect(candidates.insert(record(id, { scopeId }), 90)).rejects.toThrow(/check/i);
        await expect(candidates.insert(record(id, { kind: 'tool_guide' }), 90)).rejects.toThrow(/check/i);
        await expect(candidates.insert(record(id, { replaces: '지울 글' }), 90)).rejects.toThrow(/check/i);
    });

    it('제안에 두 번 실패한 루브릭은 더 나오지 않는다', async () => {
        const id = await rubricBy(['u1', 'u2']);
        for (const expected of [1, 0]) {
            const cycle = String(await begin());
            await cycles.finish(cycle, { status: 'completed', tokensUsed: 3, result: { failed_rubrics: [id] } });
            expect(await list()).toHaveLength(expected);
        }
    });

    it('도는 사이클은 하나뿐이고, 간격을 지키고, 죽은 사이클은 다음 시작이 닫는다', async () => {
        const started = await Promise.all([begin(), begin(), begin()]);
        const id = String(started.find(Boolean));
        expect(started.filter(Boolean)).toHaveLength(1);
        await cycles.finish(id, { status: 'completed', tokensUsed: 7, result: { proposals_blocked: 'pending_full' } });
        expect(await cycles.get(id)).toMatchObject({ status: 'completed', tokens_used: 7, result: { proposals_blocked: 'pending_full' } });
        expect(await begin(3600)).toBeNull();

        const stuck = String(await begin());
        await pool.query(`UPDATE rsi_cycles SET started_at = NOW() - INTERVAL '2 hours' WHERE id = $1`, [stuck]);
        expect(await begin()).not.toBeNull();
        expect(await cycles.get(stuck)).toMatchObject({ status: 'failed', result: { error: 'stale' } });
        await cycles.finish(stuck, { status: 'completed', tokensUsed: 1, result: {} });
        expect((await cycles.get(stuck))?.status).toBe('failed');
    });

    it('만료된 후보는 닫히고, 보존 일수가 지나면 루브릭·증거까지 차례로 지워진다', async () => {
        const id = await rubricBy(['u1', 'u2']);
        await candidates.insert(record(id), 90);
        await pool.query(`UPDATE rsi_rubrics SET created_at = NOW() - INTERVAL '100 days'; UPDATE rsi_evidence SET recorded_at = NOW() - INTERVAL '100 days'`);
        expect(await candidates.expire(90)).toEqual({ expired: 0, purged: 0 });
        expect(await rubrics.purge(90)).toBe(0);

        await pool.query('UPDATE rsi_candidates SET expires_at = NOW()');
        // 승인된 것은 여기서 닫지 않는다 — 다시 쟀는지 보고 rsi/expiry 가 정한다
        for (const live of ['approved', 'canary', 'active']) {
            await pool.query('UPDATE rsi_candidates SET status = $1', [live]);
            expect(await candidates.expire(90)).toEqual({ expired: 0, purged: 0 });
        }
        await pool.query(`UPDATE rsi_candidates SET status = 'draft'`);
        const [{ candidate_hash: before }] = (await pool.query('SELECT candidate_hash FROM rsi_candidates')).rows;
        expect(await candidates.expire(90)).toEqual({ expired: 1, purged: 0 });
        // 만료는 거부가 아니다 — 같은 제안이 다시 들어올 수 있고, 만료된 것의 기록은 그대로 있다
        const again = await candidates.insert(record(id, { candidateHash: before }), 90);
        expect(again).not.toBeNull();
        expect(await candidates.insert(record(id, { candidateHash: before }), 90)).toBeNull();
        await pool.query('DELETE FROM rsi_candidates WHERE id = $1', [again]);
        await pool.query(`UPDATE rsi_candidates SET updated_at = NOW() - INTERVAL '91 days'`);
        expect(await candidates.expire(90)).toEqual({ expired: 0, purged: 1 });
        expect(await rubrics.purge(90)).toBe(1);
        expect(await new RsiEvidenceRepository(pool).purge(90)).toBe(2);
    });

    it('견줄 글은 같은 표면·범위의 후보와 승인된 옛 F2 지침이다 — 만료된 것은 빼고, 물린 것은 쓰는 지침이 아니라고 표시한다', async () => {
        const agent = { surface: 'chat', scopeType: 'agent', scopeId: 'writer' } as const;
        const id = await rubricBy(['u1', 'u2']);
        const put = async (content: string, status: string, over: Partial<CandidateRecord> = {}) => {
            const c = await candidates.insert(record(id, { ...agent, content, ...over }), 90);
            await pool.query('UPDATE rsi_candidates SET status = $2 WHERE id = $1', [c, status]);
        };
        await put('쓰는 중', 'active', { kind: 'tool_guide', target: 'bash' });
        await put('물림', 'rejected');
        await put('만료', 'expired');
        await put('다른 범위', 'active', { scopeId: 'other' });
        await pool.query(`INSERT INTO agent_prompt_suggestions (id, agent_id, suggestion, status) VALUES ('a', 'writer', '옛 지침', 'approved'), ('b', 'writer', '승인 전', 'pending'), ('c', 'other', '남의 것', 'approved')`);
        expect((await candidates.listNearby({ ...agent, limit: 10 })).map((n) => [n.ref, n.kind, n.target, n.content, n.in_force]))
            .toEqual([['candidate:1', 'tool_guide', 'bash', '쓰는 중', true], ['candidate:2', 'prompt', null, '물림', false], ['f2:a', null, null, '옛 지침', true]]);
        expect(await candidates.listNearby({ ...agent, scopeType: 'model', limit: 10 })).toEqual([]);
    });

    it('물린 제안은 한 해시에 한 줄로 남고, 후보·루브릭이 지워져도 사라지지 않는다', async () => {
        const rejections = new RsiRejectionRepository(pool);
        const rubricId = await rubricBy(['u1', 'u2']);
        const c = record(rubricId);
        expect(await rejections.has([hash(), c.candidateHash])).toBe(false);
        await rejections.record({ ...c, stage: 'critic', reasons: ['overfit'], snapshot: { matched: [] } });
        await rejections.record({ ...c, stage: 'gate', reasons: ['sealed'], snapshot: {} });
        await pool.query('DELETE FROM rsi_rubrics');
        expect(await rejections.has([hash(), c.candidateHash])).toBe(true);
        expect((await rejections.list(10)).map((r) => [r.stage, r.reasons, r.rubric_id, r.gate_snapshot])).toEqual([['critic', ['overfit'], rubricId, { matched: [] }]]);
        await expect(rejections.record({ ...c, candidateHash: hash(), stage: 'admin', reasons: [], snapshot: {} })).rejects.toThrow(/check/i);
        await pool.query(sql('rollbacks/247_rsi_rejections.sql'));
        await pool.query(sql('247_rsi_rejections.sql'));
    });

    it('사전 등록은 한 번이고, 판정은 상태와 함께 남는다. 결정된 후보는 등록도 판정도 되지 않는다', async () => {
        const gate = new RsiGateRepository(pool);
        const c = record(await rubricBy(['u1', 'u2']));
        const id = String(await candidates.insert(c, 90));
        const plan = {
            protocolHash: 'p', splitManifestHash: 's', baselinePromptHash: 'b', candidatePromptHash: 'c', modelId: 'm', modelVersion: '1', seed: 1, repeats: 3, ring0Hash: 'r',
            thresholds: { margin: 0, anchorMargin: 0.1, minSealedCases: 30, maxTokensDelta: 0.1, maxLatencyDelta: 0.1 },
        };
        expect(await gate.getRegistration(id)).toBeNull();
        expect(await gate.register(id, plan, 'admin')).toBe(true);
        expect(await gate.register(id, { ...plan, seed: 2 }, 'admin')).toBe(false);
        expect(await gate.getRegistration(id)).toEqual({ ...plan, candidateHash: c.candidateHash, registeredAt: expect.any(String) });

        // 경계 문장이 없는 글이라 평가 전에 형식에서 물린다
        const report = await judgeCandidate(pool, id, { by: 'judge-admin' });
        expect(report.verdict).toBe('reject');
        expect((await pool.query('SELECT status FROM rsi_candidates')).rows).toEqual([{ status: 'rejected' }]);
        expect((await gate.listReports(id, 5)).map((r) => [r.verdict, r.report.requiresApproval])).toEqual([['reject', true]]);
        expect((await new RsiRejectionRepository(pool).list(5)).map((r) => [r.stage, r.reasons])).toEqual([['gate', ['form:no_boundary']]]);
        await expect(judgeCandidate(pool, id, { by: 'judge-admin' })).rejects.toMatchObject({ statusCode: 409 });
        expect(await gate.record({ candidateId: id, report, ring0Hash: 'r' })).toBe(false);

        const other = String(await candidates.insert(record(c.rubricId), 90));
        await pool.query(`UPDATE rsi_candidates SET status = 'gated' WHERE id = $1`, [other]);
        expect(await gate.register(other, plan, 'scheduler')).toBe(false);
        // Ring 0 을 확인하지 못한 판정은 통과로 남길 수 없다
        await pool.query(`UPDATE rsi_candidates SET status = 'sealed' WHERE id = $1`, [other]);
        await expect(gate.record({ candidateId: other, report: { ...report, verdict: 'pass' }, ring0Hash: null })).rejects.toThrow(/check/i);
        expect((await pool.query('SELECT status FROM rsi_candidates WHERE id = $1', [other])).rows).toEqual([{ status: 'sealed' }]);
    });

    it('근거를 낸 계정이 모두 지워지면 루브릭과 후보도 사라진다. 롤백은 두 표만 걷는다', async () => {
        await candidates.insert(record(await rubricBy(['u1', 'u2'])), 90);
        await pool.query(`DELETE FROM users WHERE id = 'u1'`);
        await rubrics.purge(90);
        expect(await count('rsi_candidates')).toBe(1);
        await pool.query(`DELETE FROM users WHERE id = 'u2'`);
        await rubrics.purge(90);
        expect(await count('rsi_candidates')).toBe(0);

        for (const name of ['258_rsi_manual_rubrics', '255_rsi_suggestions']) await pool.query(sql(`rollbacks/${name}.sql`));
        await pool.query(sql('rollbacks/254_rsi_collection_prefs.sql'));
        await pool.query(sql('rollbacks/249_rsi_promotions.sql'));
        await pool.query(sql('rollbacks/248_rsi_gate.sql'));
        await pool.query(sql('rollbacks/246_rsi_candidates.sql'));
        expect((await pool.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name LIKE 'rsi_%' ORDER BY 1`, [SCHEMA])).rows.map((r) => r.table_name))
            .toEqual(['rsi_evaluations', 'rsi_evidence', 'rsi_holdout_ledger', 'rsi_rejections', 'rsi_rubric_evidence', 'rsi_rubrics']);
        for (const name of ['246_rsi_candidates.sql', '248_rsi_gate.sql']) await pool.query(sql(name));
    });
});
