/**
 * RSI 의 클라이언트 표면(code_agent)을 한 줄기로 — API 키로 올린 증거 → 원장 → 루브릭 → 제안 → 평가 → 승인 → 카나리 → GET /api/rsi/guidance → 자동 강등.
 * 모는 방법은 end-to-end.db.test 와 같다. 클라이언트가 하는 일은 POST /evidence 와 GET /guidance 뿐이므로 그 둘만 API 키로 부른다.
 *
 * 이 표면은 RSI_CODE_AGENT_SURFACE_ENABLED 를 켜기 전에는 증거만 모은다(프로토콜 1절). 앞의 시험은 끈 채로, openSurface 부터는 켠 채로 본다.
 */
import { randomUUID } from 'node:crypto';
import { bootOrExplain, BOOT_HOOK_TIMEOUT_MS } from './helpers/end-to-end-boot';
import { CHAT_RULE, CODE_RULE, createLab, FAILS, labEnv, MODELS, ok, scriptedReply, until, type User } from './helpers/end-to-end-lab';
import { FakeModel, JOBS, startE2eServer, type ApiReply, type E2eServer } from './helpers/end-to-end-server';

const CONN = process.env.TEST_DATABASE_URL;

const SENDER = { client: 'openmake-code', client_version: '0.1.0' };
const DETAIL_MAX_BYTES = 2_048;
const BATCH_MAX = 100;
/** 카나리 감시가 비율을 견주는 데 필요한 표본(40)보다 조금 많게 */
const SAMPLES = 44;
/** 카나리 감시가 코드 에이전트 사용자 한 명의 것으로 세는 최대 건수 */
const PER_USER = 20;
/** 한 사이클이 보는 묶음 수 */
const GROUPS_PER_CYCLE = 10;

/** 저장소의 해시 — 실제 클라이언트는 기기마다 다른 소금을 섞으므로 같은 저장소라도 사용자마다 다르다 */
const repoOf = (user: User, n = 0): { type: 'repo'; id: string } => ({ type: 'repo', id: `sha256:${(Buffer.from(`${user.id}/${n}`).toString('hex') + '0'.repeat(64)).slice(0, 64)}` });

(CONN ? describe : describe.skip)('RSI 전 구간 — 코드 에이전트 표면', () => {
    const model = new FakeModel(MODELS, (r) => scriptedReply(r));
    let server: E2eServer;
    let admin: User, approver: User, ann: User, ben: User;
    /** 카나리에 참여하지 않는 사용자 */
    let cat: User;
    /** 사용자 id → bridge 스코프 API 키 */
    const keys = new Map<string, string>();
    const candidate = { chat: '', code: '' };
    /** 지침 응답의 id(승격 id) */
    const promotion = { chat: '', code: '' };

    beforeAll(() => bootOrExplain(CONN!, async () => {
        server = await startE2eServer({ testDatabaseUrl: CONN!, database: `rsi_e2e_client_${process.pid}_test`, env: labEnv(await model.start()) });
        [admin, approver, ann, ben, cat] = [
            await server.createUser('e2e-admin', 'admin'), await server.createUser('e2e-approver', 'admin'), await server.createUser('e2e-ann', 'user'), await server.createUser('e2e-ben', 'user'),
            await server.createUser('e2e-cat', 'user'),
        ];
        for (const user of [admin, ann, ben, cat]) keys.set(user.id, await keyFor(user, 'bridge'));
    }), BOOT_HOOK_TIMEOUT_MS);

    afterAll(async () => {
        delete process.env.RSI_CODE_AGENT_SURFACE_ENABLED;
        await server?.stop();
        await model.stop();
    }, 60_000);

    const { get, decide, detail, setFlags, setKillSwitch, runCycle, evidence, chat, task, guided, approve } = createLab(() => ({ server, model, admin, approver }));
    const { round } = JOBS;

    const keyFor = async (user: User, scope: string): Promise<string> => (await ok(server.api('POST', '/api/api-keys', user.token, { name: `e2e ${scope}`, scopes: [scope] }))).key;
    const keyOf = (user: User): string => keys.get(user.id)!;
    /** 단계를 옮긴 뒤의 것인지 DB 의 시각으로 가르므로 이벤트의 시각도 그 시계로 적는다 */
    const now = async (): Promise<string> => (await server.pool.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0].now.toISOString();
    const send = (key: string, events: unknown[]): Promise<ApiReply> => server.api('POST', '/api/rsi/evidence', key, { ...SENDER, events });
    /** 이벤트를 만들어 올린다 — 적지 않은 값은 build 에이전트가 고칠 자리를 찾지 못한 것 */
    async function upload(user: User, events: Array<Record<string, unknown> & { detail?: object }>): Promise<{ accepted: number; dropped: number }> {
        const ts = await now();
        const { accepted, dropped } = await ok(send(keyOf(user), events.map(({ detail: more, ...e }) => ({
            id: randomUUID(), ts, signal_type: 'tool_error', outcome: 'failure', surface: 'code_agent', scope: { type: 'agent', id: 'build' }, agent_id: 'build', model_id: 'e2e-code', task_ref: 'session-1',
            detail: { question: 1, n: 1, tool: 'edit', reason: 'edit_no_match', ...more }, ...e,
        }))));
        return { accepted, dropped };
    }
    const repeat = <T>(times: number, make: (i: number) => T): T[] => Array.from({ length: times }, (_, i) => make(i));
    /** 끝난 질문들 — 세션 하나에 질문 하나씩 */
    const answered = (user: User, name: string, times: number, make: (i: number) => object): Array<Record<string, unknown>> =>
        repeat(times, (i) => ({ signal_type: 'task_outcome', outcome: 'success', scope: repoOf(user), task_ref: `${name}-${user.id}-${i}`, detail: { tool: undefined, reason: 'answered' }, ...make(i) }));

    const guidance = (user: User, query = '', headers: Record<string, string> = {}): Promise<ApiReply> =>
        server.api('GET', `/api/rsi/guidance?client=${SENDER.client}&surface=code_agent${query}`, keyOf(user), undefined, headers);
    const texts = async (user: User, query = ''): Promise<string[]> => (await ok(guidance(user, query))).items.map((i: { text: string }) => i.text);
    /** 이 사용자들이 지침을 받는가 */
    const receives = async (...users: User[]): Promise<boolean[]> => Promise.all(users.map(async (u) => (await texts(u)).length > 0));

    it('RSI 가 꺼져 있으면 올린 것을 저장하지 않고, 지침은 비어 있다', async () => {
        await server.takeRsiWrites();
        expect(await upload(ann, [{}])).toEqual({ accepted: 0, dropped: 1 });
        expect((await guidance(ann)).data).toEqual({ revision: expect.any(String), kill_switch: false, items: [] });
        expect(await server.takeRsiWrites()).toEqual([]);
    });

    it('bridge 스코프의 API 키만 받고, 그 키로 관리 화면이나 카나리 참여를 바꾸지는 못한다', async () => {
        await setFlags(true);
        const narrow = await keyFor(ann, 'chat');
        const statuses = async (key: string): Promise<number[]> => [(await send(key, [{}])).status, (await server.api('GET', `/api/rsi/guidance?client=${SENDER.client}&surface=code_agent`, key)).status];
        expect(await statuses(narrow)).toEqual([403, 403]);
        expect(await statuses(`${narrow.slice(0, -4)}0000`)).toEqual([401, 401]);
        for (const user of [ann, admin]) {
            expect((await server.api('PUT', '/api/rsi/canary', keyOf(user), { opted_in: true })).status).toBeGreaterThanOrEqual(401);
            expect((await server.api('GET', '/api/admin/rsi/candidates', keyOf(user))).status).toBeGreaterThanOrEqual(401);
            expect((await server.api('POST', '/api/admin/rsi/kill-switch', keyOf(user), { engaged: true, reason: '시험' })).status).toBeGreaterThanOrEqual(401);
        }
        expect((await get('/api/admin/rsi/kill-switch')).killSwitch.engaged).toBe(false);
        expect(await evidence('TRUE')).toEqual([]);
    });

    it('남의 이름이나 서버가 모으는 표면으로는 올리지 못한다', async () => {
        expect(await upload(ann, [{ surface: 'chat' }, { surface: 'agent_task' }, { user_id: ben.id, source: 'server', detail: { user_id: ben.id, note: '자유로운 글' } }])).toEqual({ accepted: 1, dropped: 2 });
        const [stored, ...others] = await evidence('TRUE');
        expect(others).toEqual([]);
        expect(stored).toMatchObject({ user_id: ann.id, source: 'client', surface: 'code_agent' });
        expect(stored.masked_payload).toEqual({ question: 1, n: 1, tool: 'edit', reason: 'edit_no_match', ...SENDER });
        for (const surface of ['chat', 'agent_task']) expect((await server.api('GET', `/api/rsi/guidance?client=${SENDER.client}&surface=${surface}`, keyOf(ann))).status).toBe(400);
    });

    it('응답을 못 받아 다시 보낸 것은 한 번만 남고, 같은 id 라도 다른 사용자의 것은 따로 남는다', async () => {
        const id = randomUUID();
        const rows = async (): Promise<string[]> => (await evidence(`task_ref = 'resend'`)).map((r) => r.user_id);
        expect(await upload(ann, [{ id, task_ref: 'resend' }])).toEqual({ accepted: 1, dropped: 0 });
        expect(await upload(ann, [{ id, task_ref: 'resend' }, { id: id.toUpperCase(), task_ref: 'resend' }])).toEqual({ accepted: 2, dropped: 0 });
        expect(await rows()).toEqual([ann.id]);
        await upload(ben, [{ id, task_ref: 'resend' }]);
        expect(await rows()).toEqual([ann.id, ben.id]);

        // id 를 보내지 않는 옛 클라이언트는 내용이 같으면 같은 것이다
        const old = { ts: await now(), signal_type: 'tool_error', outcome: 'failure', surface: 'code_agent', scope: { type: 'agent', id: 'plan' }, task_ref: 'resend-old', detail: { question: 1, n: 1 } };
        for (const events of [[old], [old, old], [{ ...old, detail: { question: 1, n: 2 } }]]) await ok(send(keyOf(ann), events));
        expect(await evidence(`task_ref = 'resend-old'`)).toHaveLength(2);
    });

    it('묶음은 100건까지고, 요약은 서버가 보낸 쪽을 더한 뒤에 2048바이트를 잰다 — 넘으면 요약만 비우고 받는다', async () => {
        const many = (n: number): object[] => repeat(n, () => ({ task_ref: 'many', outcome: 'success' }));
        const ts = await now();
        expect((await send(keyOf(ann), repeat(BATCH_MAX + 1, () => ({ ts })))).status).toBe(400);
        expect((await send(keyOf(ann), [])).status).toBe(400);
        expect(await upload(ann, many(BATCH_MAX) as Array<Record<string, unknown>>)).toEqual({ accepted: BATCH_MAX, dropped: 0 });
        expect(await evidence(`task_ref = 'many'`)).toHaveLength(BATCH_MAX);

        // 보낸 요약은 상한 안이고, client 와 client_version 을 더하면 넘는다
        const ids = repeat(30, (i) => String(i).padStart(60, '0'));
        const detailOf = (n: number): object => ({ question: 1, n: 1, tool: 'x'.repeat(n), reason: 'other', guidance_ids: ids });
        const bytes = (d: object): number => Buffer.byteLength(JSON.stringify(d));
        const [fits, over] = [detailOf(1), detailOf(60)];
        expect(bytes({ ...fits, ...SENDER })).toBeLessThanOrEqual(DETAIL_MAX_BYTES);
        expect(bytes(over)).toBeLessThanOrEqual(DETAIL_MAX_BYTES);
        expect(bytes({ ...over, ...SENDER })).toBeGreaterThan(DETAIL_MAX_BYTES);
        expect(await upload(ann, [{ task_ref: 'fits', outcome: 'success', detail: fits }, { task_ref: 'over', outcome: 'success', detail: over }])).toEqual({ accepted: 2, dropped: 0 });
        expect((await evidence(`task_ref = 'fits'`))[0].masked_payload.guidance_ids).toEqual(ids);
        expect((await evidence(`task_ref = 'over'`))[0].masked_payload).toEqual({ oversized: true, bytes: expect.any(Number), question: expect.any(Number), guidance_ids: ids });
    }, 30_000);

    it('표면을 열기 전에는 실패를 모으기만 한다 — 채팅의 실패만 루브릭과 후보가 된다', async () => {
        for (const user of [ann, ben]) {
            await upload(user, repeat(2, (i) => ({ task_ref: `edit-${i}` })));
            // 실제 클라이언트가 올리는 모양 — 범위는 언제나 저장소다
            await upload(user, repeat(4, (i) => ({ scope: repoOf(user), agent_id: 'plan', task_ref: `denied-${i}`, outcome: 'denied', detail: { tool: 'shell', reason: 'denied' } })));
            for (let i = 0; i < 2; i++) await chat(user, FAILS);
        }
        await until(() => evidence(`surface = 'chat'`), (r) => r.length === 4, '채팅의 증거');
        expect(await runCycle()).toMatchObject({ status: 'completed', result: { rubrics: { saved: 1 }, proposals: { saved: 1 } } });
        const { rubrics } = await get('/api/admin/rsi/rubrics');
        expect(rubrics.map((r: { surface: string; scope_type: string }) => `${r.surface} ${r.scope_type}`)).toEqual(['chat agent']);
        const { candidates } = await get('/api/admin/rsi/candidates');
        expect(candidates.map((c: { surface: string }) => c.surface)).toEqual(['chat']);
        candidate.chat = candidates[0].id;
    }, 60_000);

    it('클라이언트가 채팅 지침의 id 를 적어 실패를 쏟아부어도 그 지침은 흔들리지 않는다', async () => {
        await approve(candidate.chat, 'e2e-chat');
        for (const to of ['canary:admin', 'canary:opt_in', 'canary:all']) await ok(decide(candidate.chat, 'advance', { to }));
        promotion.chat = (await detail(candidate.chat)).promotion.id;
        expect(await guided(ann)).toEqual([true, false]);
        await until(() => evidence(`surface = 'chat' AND masked_payload ? 'guidance_ids'`), (r) => r.length === 1, '지침이 실린 턴');

        // 뒤에 견줄 build 에이전트의 기준선에 섞이지 않게 plan 으로 올린다
        const guidanceIds = { guidance_ids: [promotion.chat] };
        await upload(ann, answered(ann, 'forged', SAMPLES, () => ({ agent_id: 'plan', outcome: 'failure', detail: { reason: 'api_error', ...guidanceIds } })));
        await upload(ann, answered(ann, 'forged', SAMPLES, () => ({ agent_id: 'plan', signal_type: 'tool_error', outcome: 'denied', detail: { reason: 'denied', policy: 'ssrf', ...guidanceIds } })));
        await round();
        const { promotion: after } = await detail(candidate.chat);
        expect(after).toMatchObject({ step: 'canary:all', paused_at: null, observed: { samples: 1, success_rate: 1, safety_events: 0, violations: [] } });
        // 채팅의 지침은 클라이언트에 내려가지 않는다
        expect(await receives(admin, ann)).toEqual([false, false]);
    }, 60_000);

    /** 코드 에이전트의 평가셋이 생겨 이 표면을 연 날 — 플래그 하나만 바꾼다 */
    async function openSurface(): Promise<void> {
        process.env.RSI_CODE_AGENT_SURFACE_ENABLED = 'true';
        (await import('../../config/env')).resetConfig();
    }

    it('표면을 열면 앞서 모은 실패가 루브릭과 후보가 되고, 재서 통과하면 승인된다', async () => {
        await openSurface();
        expect((await runCycle()).result).toMatchObject({ rubrics: { saved: 2 }, proposals: { saved: 2 } });
        const { candidates } = await get('/api/admin/rsi/candidates?surface=code_agent');
        const byAgent = Object.fromEntries(candidates.map((c: { id: string; scope: { type: string; id: string } }) => [`${c.scope.type}:${c.scope.id}`, c.id]));
        expect(Object.keys(byAgent).sort()).toEqual(['agent:build', 'agent:plan']);
        candidate.code = byAgent['agent:build'];
        const seen = await detail(candidate.code);
        expect(seen.candidate.scope).toEqual({ type: 'agent', id: 'build' });
        expect(seen.evidence.users).toBe(2);
        expect(seen.diff.added).toContain(CODE_RULE);
        await approve(candidate.code, 'e2e-code');
        promotion.code = (await detail(candidate.code)).promotion.id;
        expect(await receives(admin, ann)).toEqual([false, false]);
    }, 30_000);

    it('실제 클라이언트가 올리는 모양(저장소 범위)의 증거도 여러 사용자의 것이 모이면 후보가 된다', async () => {
        const { rows } = await server.pool.query(
            `SELECT c.id FROM rsi_candidates c JOIN rsi_rubric_evidence l ON l.rubric_id = c.rubric_id JOIN rsi_evidence e ON e.id = l.evidence_id WHERE e.agent_id = 'plan' AND e.scope_type = 'repo'`);
        expect(rows.length).toBeGreaterThan(0);
        // 저장소가 달라도 같은 실패는 관리자 화면에 한 줄로 나오고, 저장소의 해시는 나오지 않는다
        const { rubrics } = await get('/api/admin/rsi/rubrics');
        expect(rubrics.map((r: { scope_type: string }) => r.scope_type)).not.toContain('repo');
        const plan = rubrics.find((r: { surface: string; scope_id: string }) => r.surface === 'code_agent' && r.scope_id === 'plan');
        expect(plan.evidence_summary).toMatchObject({ users: 2, kinds: [{ outcome: 'denied', count: 8 }] });
    });

    it('카나리 단계마다 그 대상의 API 키에만 지침이 내려가고, 채팅과 에이전트 작업에는 실리지 않는다', async () => {
        const steps = [
            { to: 'canary:admin', sees: [true, false, false] },
            { to: 'canary:opt_in', sees: [true, true, false] },
        ];
        await ok(server.api('PUT', '/api/rsi/canary', ann.token, { opted_in: true }));
        for (const { to, sees } of steps) {
            await ok(decide(candidate.code, 'advance', { to }));
            expect(await receives(admin, ann, cat)).toEqual(sees);
        }
        const [item, ...others] = (await guidance(ann)).data.items;
        expect(others).toEqual([]);
        expect(item).toEqual({ id: promotion.code, kind: 'prompt', scope: { type: 'agent', id: 'build' }, text: expect.stringContaining(CODE_RULE), expires_at: expect.any(String), stage: 'canary' });
        // 채팅과 에이전트 작업의 build 에이전트가 아니다 — 표면이 다르면 싣지 않는다
        const [asked, worked] = [await chat(admin), await task(admin)];
        expect(asked.prompt).toContain(CHAT_RULE);
        expect(asked.prompt + worked.prompt).not.toContain(CODE_RULE);
    }, 30_000);

    it('에이전트를 알려 주면 그 에이전트의 것만 주고, 알려 주지 않으면 범위를 적어 모두 준다', async () => {
        expect([(await texts(ann, '&agent=build')).length, (await texts(ann, '&agent=plan')).length, (await texts(ann, '&agent=build&model=e2e-code')).length, (await texts(ann)).length]).toEqual([1, 0, 1, 1]);
    });

    it('바뀐 것이 없으면 304 로 답하고, kill-switch 를 켜면 같은 ETag 로 물어도 빈 목록과 까닭을 준다', async () => {
        const first = await guidance(ann);
        expect(first.etag).toBe(`"${first.data.revision}"`);
        for (const known of [first.etag!, first.data.revision]) expect((await guidance(ann, '', { 'If-None-Match': known })).status).toBe(304);
        // 남이 받은 ETag 로 남의 지침이 있는지 알아낼 수 없다
        expect((await guidance(cat, '', { 'If-None-Match': first.etag! })).data.items).toEqual([]);

        await setKillSwitch(true);
        const stopped = await guidance(ann, '', { 'If-None-Match': first.etag! });
        expect([stopped.status, stopped.data]).toEqual([200, { revision: expect.not.stringMatching(first.data.revision), kill_switch: true, items: [] }]);
        await setKillSwitch(false);
        expect((await guidance(ann)).etag).toBe(first.etag);

        await setFlags(true, false);
        expect((await guidance(ann)).data).toMatchObject({ kill_switch: false, items: [] });
        await setFlags(true);
    });

    it('클라이언트가 싣지 못하는 길이의 지침은 내려 주지 않고, 그 지침을 받았어야 할 질문을 넘침으로 센다', async () => {
        const overflow = async (): Promise<number> => (await get('/api/admin/rsi/metrics?days=1')).canary.scopes
            .find((s: { surface: string; scope: { id: string } }) => s.surface === 'code_agent' && s.scope.id === 'build').overflow;
        // 승인한 뒤에 상한이 생기거나 줄어든 때 — 제안기는 이런 글을 만들지 않는다. 카나리 참여를 다시 적으면 지침 캐시가 비워진다
        const rewrite = async (to: string): Promise<string> => {
            const { rows } = await server.pool.query('UPDATE rsi_candidates c SET content = $2 FROM rsi_candidates old WHERE c.id = $1 AND old.id = c.id RETURNING old.content', [candidate.code, to]);
            await ok(server.api('PUT', '/api/rsi/canary', ann.token, { opted_in: true }));
            return rows[0].content;
        };
        const original = await rewrite('가'.repeat(342));
        expect(await receives(admin, ann, cat)).toEqual([false, false, false]);
        const before = await overflow();
        // 받을 사람이 받을 에이전트로 물은 것만 넘침이다. 도중의 실패는 세지 않는다
        await upload(ann, [...answered(ann, 'long', 1, () => ({})), ...answered(ann, 'long-plan', 1, () => ({ agent_id: 'plan' })), { task_ref: 'long-error' }]);
        await upload(cat, answered(cat, 'long', 1, () => ({})));
        expect((await evidence("task_ref LIKE 'long%'")).filter((e) => 'guidance_dropped_ids' in e.masked_payload)
            .map((e) => [e.user_id, e.task_ref, e.masked_payload.guidance_ids, e.masked_payload.guidance_dropped_ids])).toEqual([[ann.id, `long-${ann.id}-0`, [], [promotion.code]]]);
        expect(await overflow()).toBe(before + 1);

        await server.pool.query("DELETE FROM rsi_evidence WHERE task_ref LIKE 'long%'");
        await rewrite(original);
        expect(await receives(admin, ann, cat)).toEqual([true, true, false]);
    });

    it('대상이 아닌 사용자가 지침의 id 를 적어 올린 실패는 세지 않고, 받은 사용자들의 성공률이 기준선보다 떨어지면 강등한다', async () => {
        await ok(server.api('PUT', '/api/rsi/canary', ben.token, { opted_in: true }));
        const withGuidance = { guidance_ids: [promotion.code] };
        for (const user of [ann, ben]) await upload(user, answered(user, 'before', SAMPLES / 2, () => ({})));
        await upload(cat, answered(cat, 'outside', SAMPLES, () => ({ outcome: 'failure', detail: { reason: 'step_limit', ...withGuidance } })));
        await round();
        expect((await detail(candidate.code)).promotion).toMatchObject({ step: 'canary:opt_in', observed: null });

        for (const user of [ann, ben]) {
            await upload(user, answered(user, 'after', SAMPLES / 2, (i) => (i % 2 === 0
                ? { detail: { reason: 'answered', ...withGuidance } } : { outcome: 'failure', detail: { reason: 'same_failure', ...withGuidance } })));
        }
        await round();
        const after = await detail(candidate.code);
        expect(after.candidate.status).toBe('demoted');
        expect(after.promotion.observed).toMatchObject({ state: 'breached', samples: 2 * PER_USER, success_rate: 0.5, violations: ['success_drop'], baseline: { success_rate: 1 } });
        expect(after.rejection).toMatchObject({ stage: 'canary', reasons: ['success_drop'] });
        expect(await receives(admin, ann, ben)).toEqual([false, false, false]);
        expect((await detail(candidate.chat)).candidate.status).toBe('canary');
    }, 60_000);

    it('한 사용자의 저장소 여러 곳에서 난 실패와 여러 사용자의 에이전트 작업 실패를 한 사이클에 넣는다', async () => {
        await upload(cat, repeat(GROUPS_PER_CYCLE * 6, (i) => ({ scope: repoOf(cat, i % GROUPS_PER_CYCLE), agent_id: 'plan', task_ref: `many-${i}`, detail: { tool: 'shell', reason: 'exit_code' } })));
        for (const user of [ann, ben]) for (let i = 0; i < 2; i++) expect((await task(user, FAILS)).status).toBe('failed');
        await round();
        await until(() => evidence(`surface = 'agent_task' AND outcome = 'failure'`), (r) => r.length === 4, '작업의 증거');
        expect((await runCycle()).status).toBe('completed');
    }, 60_000);

    it('한 사용자의 코드 에이전트 실패가 많아도 여러 사용자의 에이전트 작업 실패는 같은 사이클에서 루브릭이 된다', async () => {
        const { rubrics } = await get('/api/admin/rsi/rubrics');
        expect(rubrics.map((r: { surface: string }) => r.surface)).toContain('agent_task');
    });

    it('수집을 끈 사용자가 올린 증거는 받지 않는다', async () => {
        await ok(server.api('PUT', '/api/rsi/collection', ben.token, { collecting: false }));
        expect(await upload(ben, [{ task_ref: 'after-off' }])).toEqual({ accepted: 0, dropped: 1 });
        expect(await upload(ann, [{ task_ref: 'after-off' }])).toEqual({ accepted: 1, dropped: 0 });
        expect((await evidence(`user_id = $1`, [ben.id]))).toEqual([]);
    });

    it('계정을 지우면 그 API 키는 통하지 않고, 올린 증거도 사라진다', async () => {
        expect((await evidence('user_id = $1', [ann.id])).length).toBeGreaterThan(0);
        await ok(server.api('DELETE', `/api/admin/users/${ann.id}`, admin.token));
        expect([(await guidance(ann)).status, (await send(keyOf(ann), [{}])).status]).toEqual([401, 401]);
        expect(await evidence('user_id = $1', [ann.id])).toEqual([]);
        expect((await evidence('user_id = $1', [cat.id])).length).toBeGreaterThan(0);
    });
});
