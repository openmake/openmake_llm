/**
 * 루브릭 표(243) — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용, 없으면 skip).
 *  ① 실패 증거만 범위·종류별로 묶이고, 이미 근거가 된 증거는 다시 읽지 않는다 ② 근거 없이는 저장되지 않는다
 *  ③ 인용된 증거는 보존 정리에서 남고, 초안이 만료되면 함께 정리된다 ④ 계정을 지우면 그 사람의 증거로만 만든 루브릭이 사라진다
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { RsiEvidenceRepository } from '../../data/repositories/rsi-evidence-repository';
import { RsiRubricRepository, type RubricRecord } from '../../data/repositories/rsi-rubric-repository';
import { toClientEvent } from '../client-evidence';
import { toEvidenceRow } from '../evidence-ledger';
import type { EvidenceEvent } from '../evidence-types';
import { EVERYONE_SAW_NOTICE } from './helpers/notice-seen';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const sql = (name: string) => readFileSync(resolve(__dirname, '../../../../../db/migrations', name), 'utf8');

describeOrSkip('루브릭 (실제 Postgres)', () => {
    const SCHEMA = `t_rubric_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    let admin: Pool;
    let pool: Pool;
    let evidence: RsiEvidenceRepository;
    let rubrics: RsiRubricRepository;

    const add = (over: Partial<EvidenceEvent>) => evidence.insertMany([toEvidenceRow({
        surface: 'agent_task', signalType: 'tool_error', outcome: 'failure', scope: { type: 'task_type', id: 's' }, userId: 'u1', payload: { tool: 'bash', count: 2 }, ...over,
    })!]);
    const record = (over: Partial<RubricRecord>): RubricRecord => ({
        surface: 'agent_task', scopeType: 'task_type', scopeId: 's', behavior: 'b', context: 'c', boundary: 'd', counterexamples: ['e'],
        evidenceIds: [], contentHash: randomUUID().replace(/-/g, '').padEnd(64, '0'), generatorModel: 'm', ...over,
    });
    const list = (over: Partial<Parameters<RsiRubricRepository['listFailureKinds']>[0]> = {}) => rubrics.listFailureKinds({
        surfaces: ['agent_task', 'chat', 'code_agent'], lookbackDays: 14, minOccurrences: 1, minUsers: 2, scopesPerSurface: 10, kindsPerScope: 20, evidencePerKind: 20, ...over,
    });
    const ids = async (table: string) => (await pool.query(`SELECT id::text FROM ${table} ORDER BY id`)).rows.map((r) => r.id);

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 2, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'), ('u2');
            CREATE TABLE agent_feedback (LIKE public.agent_feedback INCLUDING DEFAULTS); CREATE TABLE message_feedback (LIKE public.message_feedback INCLUDING DEFAULTS);`);
        for (const name of ['242_rsi_evidence.sql', '243_rsi_rubrics.sql', '243_rsi_rubrics.sql', '246_rsi_candidates.sql', '247_rsi_rejections.sql', '248_rsi_gate.sql', '249_rsi_promotions.sql', '254_rsi_collection_prefs.sql', '258_rsi_manual_rubrics.sql']) await pool.query(sql(name));
        await pool.query(EVERYONE_SAW_NOTICE);
        evidence = new RsiEvidenceRepository(pool);
        rubrics = new RsiRubricRepository(pool);
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
        await admin.end();
    });
    beforeEach(() => pool.query('TRUNCATE rsi_evidence, rsi_rubrics RESTART IDENTITY CASCADE'));

    it('증거나 루브릭이 하나라도 있어야 정리할 것이 있다고 답한다', async () => {
        expect(await evidence.hasStored()).toBe(false);
        await add({});
        expect(await evidence.hasStored()).toBe(true);
    });

    it('실패만 범위·종류별로 묶고 횟수를 더한다 — 이상한 횟수는 1로 본다', async () => {
        await add({});
        await add({ userId: 'u2', payload: { tool: 'bash', count: 3 } });
        await add({ payload: { tool: 'web', count: 'many' } });
        await add({ payload: { tool: 'web', count: -5 } });
        await add({ outcome: 'success' });
        await add({ outcome: 'cancelled' });
        await add({ scope: { type: 'agent', id: 'x' }, outcome: 'denied' });
        const kinds = await list();
        expect(kinds.map((k) => [k.scope_id, k.outcome, k.payload, k.occurrences, k.evidence_ids])).toEqual(expect.arrayContaining([
            ['s', 'failure', { tool: 'bash' }, 5, ['2', '1']],
            ['x', 'denied', { tool: 'bash' }, 2, ['7']],
        ]));
        expect(kinds.filter((k) => k.payload.tool === 'web').reduce((n, k) => n + k.occurrences, 0)).toBe(2);
        expect(kinds.some((k) => ['success', 'cancelled'].includes(k.outcome))).toBe(false);
    });

    it('저장소 범위의 실패는 그 에이전트의 것으로 묶는다 — 저장소가 달라도 같은 실패는 한 종류이고, 에이전트를 모르는 것은 뺀다', async () => {
        const at = (repo: string, userId: string, agentId: string | null, tool = 'edit') => add({
            surface: 'code_agent', scope: { type: 'repo', id: repo.repeat(16) }, agentId, userId, payload: { tool, reason: 'edit_no_match', target: repo.repeat(16), question: Number(userId.slice(1)), count: 1 },
        });
        await at('a', 'u1', 'build');
        await at('b', 'u2', 'build');
        await at('b', 'u2', 'plan', 'shell');
        // 하위 에이전트의 것 — 두 명이 여러 번 겪었어도 차례를 차지하지 않는다
        for (const userId of ['u1', 'u2', 'u1', 'u2']) await at('c', userId, null);
        const kinds = await list();
        expect(kinds.map((k) => [k.place, k.surface, k.scope_type, k.scope_id, k.occurrences, k.payload, k.evidence_ids])).toEqual([
            [1, 'code_agent', 'agent', 'build', 2, { tool: 'edit', reason: 'edit_no_match' }, ['2', '1']],
            [2, 'code_agent', 'agent', 'plan', 1, { tool: 'shell', reason: 'edit_no_match' }, ['3']],
        ]);
    });

    it('한 범위 안에서도 두 명 이상이 겪은 종류를 먼저 본다 — 한 사람의 여러 실패가 자리를 다 채우지 못한다', async () => {
        for (const userId of ['u1', 'u2']) await add({ userId, payload: { tool: 'shared', count: 1 } });
        for (const tool of ['a', 'b', 'c']) await add({ payload: { tool, count: 50 } });
        expect((await list({ kindsPerScope: 2 })).map((k) => k.payload.tool)).toEqual(['shared', 'c']);
    });

    it('근거로 남기는 증거는 사용자마다 돌아가며 고른다 — 한 사람이 많이 겪었어도 다른 사람의 것이 함께 남는다', async () => {
        for (const userId of ['u2', 'u2', 'u1', 'u1', 'u1', 'u1', 'u1']) await add({ userId });
        expect((await list({ evidencePerKind: 5 })).map((k) => k.evidence_ids)).toEqual([['7', '2', '6', '1', '5']]);
    });

    it('차례는 표면마다 매긴다 — 두 명 이상이 겪은 범위가 먼저이고, 한 사용자의 실패가 아무리 많아도 다른 표면과 다른 사용자를 밀어내지 못한다', async () => {
        const at = (surface: EvidenceEvent['surface'], id: string, userId: string, count: number) => add({ surface, scope: { type: 'task_type', id }, userId, payload: { tool: id, count } });
        for (let i = 0; i < 4; i++) await at('agent_task', `alone-${i}`, 'u1', 90 - i);
        for (const user of ['u1', 'u2']) await at('agent_task', 'shared', user, 2);
        await at('chat', 'few', 'u2', 3);
        await at('chat', 'once', 'u2', 1);
        await at('code_agent', 'closed', 'u1', 100);
        const places = (await list({ surfaces: ['agent_task', 'chat'], minOccurrences: 3, scopesPerSurface: 3 })).map((k) => [k.place, k.surface, k.scope_id, k.occurrences]);
        expect(places).toEqual([[1, 'agent_task', 'shared', 4], [1, 'chat', 'few', 3], [2, 'agent_task', 'alone-0', 90], [3, 'agent_task', 'alone-1', 89]]);
    });

    it('한 범위에서 보는 종류에도 상한이 있다 — 많이 난 것부터', async () => {
        for (let i = 1; i <= 4; i++) await add({ payload: { tool: `t${i}`, count: i } });
        expect((await list({ kindsPerScope: 2 })).map((k) => k.payload.tool)).toEqual(['t4', 't3']);
    });

    it('클라이언트 증거는 다시 올려도 한 번만 남고, 차례·시간이 달라도 같은 실패는 한 종류로 묶인다', async () => {
        const row = (n: number) => {
            const event = toClientEvent({
                ts: `2026-01-01T00:00:0${n}Z`, signal_type: 'tool_error', outcome: 'failure', surface: 'code_agent',
                scope: { type: 'repo', id: '0123456789abcdef' }, agent_id: 'build', detail: { tool: 'bash', exit_code: 1, n, seconds: n * 7 },
            }, { userId: 'u1', client: 'omk-code', clientVersion: `0.4.${n}` });
            if (!event) throw new Error('모양이 틀렸다');
            return toEvidenceRow(event)!;
        };
        expect(await evidence.insertMany([row(1), row(2), row(3)])).toBe(3);
        expect(await evidence.insertMany([row(2), row(3), row(4)])).toBe(1);
        expect(await list()).toEqual([expect.objectContaining({
            surface: 'code_agent', scope_type: 'agent', scope_id: 'build', occurrences: 4, payload: { tool: 'bash', exit_code: 1, client: 'omk-code' }, evidence_ids: expect.any(Array),
        })]);
    });

    it('초안과 근거를 함께 넣고, 근거가 된 증거는 다시 읽지 않고, 같은 내용은 두 번 넣지 않는다', async () => {
        await add({});
        const first = record({ evidenceIds: ['1'] });
        expect(await rubrics.insertDraft(first)).toBe('1');
        expect(await list()).toEqual([]);
        expect(await rubrics.insertDraft(first)).toBeNull();
        expect((await pool.query('SELECT status, version FROM rsi_rubrics')).rows).toEqual([{ status: 'draft', version: 1 }]);
    });

    it('근거가 없거나 없는 증거를 가리키면 루브릭도 남지 않는다', async () => {
        await add({});
        await expect(rubrics.insertDraft(record({}))).rejects.toThrow('근거 없는');
        await expect(rubrics.insertDraft(record({ evidenceIds: ['1', '999'] }))).rejects.toMatchObject({ code: '23503' });
        expect(await ids('rsi_rubrics')).toEqual([]);
    });

    it('초안이 인용한 증거도 보존 기간이 지나면 지워지고, 근거를 모두 잃은 초안도 함께 정리된다', async () => {
        await add({});
        await add({});
        await rubrics.insertDraft(record({ evidenceIds: ['1'] }));
        await pool.query(`UPDATE rsi_evidence SET recorded_at = NOW() - interval '91 days'`);
        expect(await rubrics.purge(90)).toBe(0);
        expect([await evidence.purge(90), await rubrics.purge(90)]).toEqual([2, 1]);
    });

    it('계정을 지우면 그 사람의 증거로만 만든 루브릭은 정리되고, 다른 근거가 남은 것은 남는다', async () => {
        await add({});
        await add({ userId: 'u2' });
        await rubrics.insertDraft(record({ evidenceIds: ['1'] }));
        await rubrics.insertDraft(record({ evidenceIds: ['1', '2'] }));
        await pool.query(`DELETE FROM users WHERE id = 'u1'`);
        expect(await rubrics.purge(90)).toBe(1);
        expect(await ids('rsi_rubrics')).toEqual(['2']);
        await pool.query(`INSERT INTO users VALUES ('u1')`);
    });

    it('롤백은 루브릭 표만 걷는다', async () => {
        // 롤백은 번호의 역순 — 후보 표가 루브릭을 가리킨다
        for (const name of ['258_rsi_manual_rubrics', '254_rsi_collection_prefs', '249_rsi_promotions', '248_rsi_gate', '247_rsi_rejections', '246_rsi_candidates']) await pool.query(sql(`rollbacks/${name}.sql`));
        await pool.query(sql('rollbacks/243_rsi_rubrics.sql'));
        await pool.query(sql('rollbacks/243_rsi_rubrics.sql'));
        const { rows } = await pool.query('SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1', [SCHEMA]);
        expect(rows.map((r) => r.table_name)).toEqual(['agent_feedback', 'message_feedback', 'rsi_evidence', 'users']);
        await pool.query(sql('243_rsi_rubrics.sql'));
    });
});
