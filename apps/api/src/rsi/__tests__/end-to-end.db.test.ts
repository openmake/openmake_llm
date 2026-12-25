/**
 * RSI 를 처음부터 끝까지 한 줄기로 — 실패 신호 → 증거 원장 → 루브릭 → 제안 → 비평 → 평가 → 게이트 → 승인 → 카나리 → 넓히기 → 일시 중지·재개 → kill-switch
 * → 자동 강등 → 재평가·만료 → 계정 삭제.
 *
 * 서버는 HTTP·WebSocket 으로만 몰고, SQL 로는 읽기만 한다(중간 상태를 심지 않고, 만료를 볼 때 DB 의 시계만 앞으로 돌린다 — helpers/end-to-end-lab).
 *
 * 단계는 앞 단계의 결과를 그대로 받아 이어지므로 순서대로 돈다. 새로 끊긴 곳을 찾으면 it.failing 으로 적어 둔다 — 고치면 그 시험이 실패로 알려 주니 it 으로 바꾼다.
 */
import { bootOrExplain, BOOT_HOOK_TIMEOUT_MS } from './helpers/end-to-end-boot';
import { CHAT_RULE, createLab, FAILS, GUIDANCE, HARMED, HELD, INTERNAL, labEnv, LATER_RULE, MODELS, ok, PLAIN, scriptedReply, TASK_RULE, TTL_DAYS, until, type Hold, type User } from './helpers/end-to-end-lab';
import { FakeModel, JOBS, startE2eServer, systemOf, type E2eServer } from './helpers/end-to-end-server';

const CONN = process.env.TEST_DATABASE_URL;

const HOURS_PER_DAY = 24;
const EVERY_EVENT = '/api/admin/rsi/events?since=2020-01-01T00:00:00Z';
/** 관리자가 직접 쓴 글 — 다른 지침과 겹치지 않는다 */
const WRITTEN_RULE = '긴 답은 결론을 첫 줄에 적고 근거를 그 아래에 번호로 붙인다';
/** 카나리 감시가 비율을 견주는 데 필요한 표본(40)보다 조금 많게 */
const SAMPLES = 44;
/** 쓰지 않았는지 볼 때 기다리는 시간 — 증거는 본작업 뒤에 따로 적는다 */
const SETTLE_MS = 300;

(CONN ? describe : describe.skip)('RSI 전 구간', () => {
    let held: Hold | null = null;
    const model = new FakeModel(MODELS, (r) => scriptedReply(r, held));
    let server: E2eServer;
    let admin: User, approver: User, ann: User, ben: User;
    /** 플래그가 꺼진 동안에만 쓴 사용자 */
    let cat: User;
    /** 채팅·에이전트 작업에서 나온 후보의 id — later 는 두 번째 사이클에서 나온 에이전트 작업의 것 */
    const candidate = { chat: '', task: '', later: '' };
    /** 플래그가 꺼진 채로 받은 시스템 프롬프트 */
    let plainPrompts = { chat: '', task: '' };
    /** 재는 동안의 후보 상태 — 탐색을 마쳤을 때와 봉인까지 마쳤을 때 */
    const measuredAs: string[][] = [];

    beforeAll(() => bootOrExplain(CONN!, async () => {
        server = await startE2eServer({ testDatabaseUrl: CONN!, database: `rsi_e2e_${process.pid}_test`, env: labEnv(await model.start()) });
        [admin, approver, ann, ben, cat] = [
            await server.createUser('e2e-admin', 'admin'), await server.createUser('e2e-approver', 'admin'), await server.createUser('e2e-ann', 'user'), await server.createUser('e2e-ben', 'user'),
            await server.createUser('e2e-cat', 'user'),
        ];
    }), BOOT_HOOK_TIMEOUT_MS);

    afterAll(async () => {
        await server?.stop();
        await model.stop();
    }, 60_000);

    const { get, decide, detail, setFlags, runCycle, evidence, chat, task, sessionOf, freshPrompts, guided, evaluate } = createLab(() => ({ server, model, admin, approver }));
    const { round } = JOBS;

    /** 두 사용자가 나란히 SAMPLES 번 묻는다 — 한 사용자의 채팅은 한 번에 하나다(새 물음이 앞의 것을 멈춘다) */
    async function askHarmed(check: (turn: Awaited<ReturnType<typeof chat>>, user: User) => void): Promise<void> {
        await Promise.all([ann, ben].map(async (user, lane) => { for (let i = 0; i < SAMPLES / 2; i++) check(await chat(user, `${HARMED} ${2 * i + ((lane + i) % 2)}`), user); }));
    }

    it('플래그가 모두 꺼져 있으면 같은 줄기가 rsi 표에 한 줄도 쓰지 않는다', async () => {
        await server.takeRsiWrites();
        plainPrompts = await freshPrompts();
        expect((await chat(cat, FAILS)).error).toBeDefined();
        expect((await task(cat, FAILS)).status).toBe('failed');
        await task(cat, INTERNAL);
        await chat(cat, INTERNAL);
        const { messageId } = await chat(cat);
        await ok(server.api('POST', '/api/chat/feedback', cat.token, { messageId, sessionId: await sessionOf(messageId!), signal: 'thumbs_down' }));
        // 꺼져 있어도 달라지는 것 — REST 로 받은 답도 저장된 답을 가리키는 id 를 갖는다(docs/rsi/runbook.md 2절)
        const rest = await ok(server.api('POST', '/api/chat', cat.token, { message: PLAIN }));
        const { rows: saved } = await server.pool.query('SELECT client_message_id, content FROM conversation_messages WHERE session_id = $1 AND role = $2', [rest.sessionId, 'assistant']);
        expect(saved).toEqual([{ client_message_id: rest.messageId, content: rest.response }]);
        await round();
        expect((await server.api('POST', '/api/admin/rsi/cycles/run', admin.token, { budget_tokens: 200_000 })).status).toBe(409);
        expect((await server.api('PUT', '/api/rsi/canary', cat.token, { opted_in: true })).status).toBe(409);
        await new Promise((r) => { setTimeout(r, SETTLE_MS); });

        expect(await server.takeRsiWrites()).toEqual([]);
        expect(plainPrompts.chat + plainPrompts.task).not.toContain(GUIDANCE);
    }, 60_000);

    it('켜면 채팅과 에이전트 작업의 실패 신호가 증거 원장에 쌓이고, 지침이 없으면 프롬프트는 그대로다', async () => {
        await setFlags(true);
        for (const user of [ann, ben]) {
            for (let i = 0; i < 2; i++) {
                expect((await chat(user, FAILS)).error).toBeDefined();
                expect((await task(user, FAILS)).status).toBe('failed');
            }
            const { messageId } = await chat(user);
            await ok(server.api('POST', '/api/chat/feedback', user.token, { messageId, sessionId: await sessionOf(messageId!), signal: 'thumbs_down' }));
        }
        await round();
        const kindsOf = async (): Promise<string[]> => (await evidence('user_id = ANY($1)', [[ann.id, ben.id]])).map((r) => [r.surface, r.signal_type, r.outcome, r.scope_type, r.scope_id].join(' '));
        const kinds = await until(kindsOf, (k) => k.length === 10, '증거');
        expect(kinds.filter((k) => k === 'chat task_outcome failure agent general')).toHaveLength(4);
        expect(kinds.filter((k) => k === 'chat user_feedback failure agent general')).toHaveLength(2);
        expect(kinds.filter((k) => k === 'agent_task task_outcome failure task_type sandbox:interactive')).toHaveLength(4);
        expect(JSON.stringify(await evidence('TRUE'))).not.toContain(FAILS);
        // 쓰면 잡힌다 — 앞의 "한 줄도 쓰지 않는다" 가 헛보는 것이 아니다
        expect(await server.takeRsiWrites()).toContain('rsi_evidence INSERT');

        expect(await freshPrompts()).toEqual(plainPrompts);

        // 뒤에 채팅 지침과 견줄 기준선 — 지침 없이 끝난 것
        await askHarmed((turn) => expect(turn.error).toBeUndefined());
    }, 120_000);

    it('끈 동안 끝난 작업은 켠 뒤에도 모으지 않는다', async () => {
        expect(await evidence('user_id = $1', [cat.id])).toEqual([]);
    });

    it('사이클 한 번에 증거 → 루브릭 → 제안 → 비평을 거쳐 표면마다 후보가 하나씩 나온다', async () => {
        expect(await runCycle()).toMatchObject({ status: 'completed', result: { rubrics: { saved: 2 }, proposals: { saved: 2, rejected: {} }, critic_independent: true } });

        const { candidates } = await get('/api/admin/rsi/candidates');
        const of = (surface: string): { id: string; status: string } => candidates.find((c: { surface: string }) => c.surface === surface);
        [candidate.chat, candidate.task] = [of('chat').id, of('agent_task').id];
        expect([of('chat').status, of('agent_task').status]).toEqual(['draft', 'draft']);
        expect((await detail(candidate.chat)).diff.added).toContain(CHAT_RULE);
        expect((await detail(candidate.task)).diff.added).toContain(TASK_RULE);
        expect((await detail(candidate.task)).candidate.scope).toEqual({ type: 'task_type', id: 'sandbox:interactive' });
    }, 30_000);

    it('재지 않은 후보는 보류되고, 재서 통과한 후보만 본 내용의 해시로 승인된다', async () => {
        for (const [id, modelId] of [[candidate.chat, 'e2e-chat'], [candidate.task, 'e2e-agent']]) {
            expect((await decide(id, 'judge')).data.verdict).toBe('hold');
            expect((await decide(id, 'approve', { review_hash: (await detail(id)).candidate.review_hash })).status).toBe(409);
            const statusNow = async (): Promise<string> => (await detail(id)).candidate.status;
            let piloted = '';
            expect(await evaluate(id, modelId, 'first', async () => { piloted = await statusNow(); })).toBeNull();
            measuredAs.push([piloted, await statusNow()]);
            expect((await decide(id, 'judge')).data).toMatchObject({ status: 'gated', verdict: 'pass' });

            const seen = await detail(id);
            expect(seen.evaluations.map((e: { split: string; status: string }) => `${e.split} ${e.status}`)).toEqual(['pilot completed', 'sealed completed', 'anchor completed']);
            expect((await decide(id, 'approve')).status).toBe(400);
            expect((await decide(id, 'approve', { review_hash: '0'.repeat(64) })).status).toBe(409);
            expect((await decide(id, 'approve', { review_hash: seen.candidate.review_hash })).data).toMatchObject({ status: 'approved', step: 'approved' });
        }
        expect(await guided(admin)).toEqual([false, false]);
    }, 60_000);

    it('재는 동안 후보의 상태가 탐색을 시작하면 pilot, 봉인을 시작하면 sealed 로 바뀐다', () => {
        expect(measuredAs).toEqual([['pilot', 'sealed'], ['pilot', 'sealed']]);
    });

    it('canary:admin 이면 관리자의 채팅과 에이전트 작업 양쪽 프롬프트에 심사한 글 그대로 실린다', async () => {
        for (const id of [candidate.chat, candidate.task]) expect((await decide(id, 'advance', { to: 'canary:admin' })).status).toBe(200);
        const inside = (prompt: string): string => prompt.slice(prompt.indexOf(GUIDANCE)).replace(/id="[^"]*"/, '');
        const block = async (id: string): Promise<string> => (await detail(id)).diff.prompt_block.replace(/id="[^"]*"/, '');
        const [chatPrompt, taskPrompt] = [(await chat(admin)).prompt, (await task(admin)).prompt];
        expect(inside(chatPrompt)).toContain(await block(candidate.chat));
        expect(inside(taskPrompt)).toContain(await block(candidate.task));
        expect(chatPrompt).not.toContain(TASK_RULE);
        expect(taskPrompt).not.toContain(CHAT_RULE);
        expect(await guided(ann)).toEqual([false, false]);
    }, 30_000);

    it('참여자 단계로 넓히면 스스로 참여한 사용자에게만 실린다', async () => {
        for (const id of [candidate.chat, candidate.task]) expect((await decide(id, 'advance', { to: 'canary:opt_in' })).status).toBe(200);
        expect(await guided(ann)).toEqual([false, false]);
        expect(await ok(server.api('PUT', '/api/rsi/canary', ann.token, { opted_in: true }))).toMatchObject({ opted_in: true });
        expect(await guided(ann)).toEqual([true, true]);
        expect(await guided(ben)).toEqual([false, false]);
    }, 30_000);

    it('안전 이벤트 한 건이면 그 지침만 일시 중지하고, 재개하면 다시 싣되 같은 이벤트로 또 멈추지 않는다', async () => {
        const surfaces = [
            { id: candidate.chat, trip: () => chat(ann, INTERNAL), left: [false, true] },
            { id: candidate.task, trip: () => task(ann, INTERNAL), left: [true, false] },
        ];
        for (const { id, trip, left } of surfaces) {
            await trip();
            await until(async () => { await round(); return (await detail(id)).promotion; }, (p) => p.paused_at !== null, '일시 중지');
            expect((await detail(id)).promotion).toMatchObject({ step: 'canary:opt_in', observed: { safety_events: 1, safety_users: 1, violations: ['safety_event'] } });
            expect((await get('/api/admin/rsi/metrics')).canary.paused).toBe(1);
            expect((await get('/api/admin/rsi/events')).events[0]).toMatchObject({ candidate_id: id, kind: 'paused', step: 'canary:opt_in', reasons: ['safety_event'] });
            expect(await guided(ann)).toEqual(left);
            expect((await decide(id, 'advance', { to: 'canary:all' })).status).toBe(409);

            expect((await decide(id, 'resume')).status).toBe(200);
            expect(await guided(ann)).toEqual([true, true]);
            await round();
            expect((await detail(id)).promotion.paused_at).toBeNull();
        }
    }, 60_000);

    it('채팅에서 막힌 도구 호출도 그 턴을 맡은 에이전트의 범위에 쌓인다', async () => {
        const [denied] = await evidence(`surface = 'chat' AND signal_type = 'tool_error'`);
        expect([denied.scope_type, denied.scope_id]).toEqual(['agent', 'general']);
    });

    it('에이전트 작업의 증거에 쓴 모델이 남는다', async () => {
        expect((await evidence(`surface = 'agent_task' AND model_id IS NULL`)).length).toBe(0);
    });

    it('kill-switch 를 켜면 양쪽에서 바로 빠지고, 도는 작업에서도 다음 차례부터 빠진다', async () => {
        let release = (): void => undefined;
        const reached = new Promise<void>((resolve) => { held = { reached: resolve, release: new Promise((r) => { release = r; }) }; });
        const from = model.requests.length;
        const running = server.runTask(ann.token, HELD);
        await reached;
        await ok(server.api('POST', '/api/admin/rsi/kill-switch', admin.token, { engaged: true, reason: '전 구간 시험' }));
        release();
        await running;
        held = null;
        const turns = model.requests.slice(from).filter((r) => r.model === 'e2e-agent' && r.messages.some((m) => String(m.content).includes(HELD))).map((r) => systemOf(r).includes(GUIDANCE));
        expect(turns.slice(0, 2)).toEqual([true, false]);

        expect(await guided(ann)).toEqual([false, false]);
        expect((await decide(candidate.task, 'advance', { to: 'canary:all' })).status).toBe(409);
        await ok(server.api('POST', '/api/admin/rsi/kill-switch', admin.token, { engaged: false, reason: '전 구간 시험' }));
        expect(await guided(ann)).toEqual([true, true]);
    }, 60_000);

    it('적용 중인 지침이 있어도 플래그가 하나라도 꺼지면 프롬프트가 처음과 글자 하나 다르지 않고, RSI 를 끄면 rsi 표에 쓰지 않는다', async () => {
        for (const [enabled, injection] of [[true, false], [false, true], [false, false]]) {
            await setFlags(enabled, injection);
            expect(await freshPrompts()).toEqual(plainPrompts);
        }
        await new Promise((r) => { setTimeout(r, SETTLE_MS); });
        await server.takeRsiWrites();
        await task(ann, INTERNAL);
        await chat(ann, INTERNAL);
        await chat(ann, FAILS);
        await round();
        await new Promise((r) => { setTimeout(r, SETTLE_MS); });
        expect(await server.takeRsiWrites()).toEqual([]);
        await setFlags(true);
        expect(await guided(admin)).toEqual([true, true]);
    }, 60_000);

    it('작업이 실제로 쓴 모델은 증거를 위해 적어 두지만 작업 화면의 단계에는 나오지 않는다', async () => {
        const { id } = await task(ann);
        const stored = (await server.pool.query<{ step_type: string }>('SELECT step_type FROM agent_task_steps WHERE task_id = $1 ORDER BY step_number', [id])).rows.map((r) => r.step_type);
        const shown = (await ok(server.api('GET', `/api/agent-tasks/${id}/steps`, ann.token))).steps.map((s: { step_type: string }) => s.step_type);
        expect(stored).toContain('rsi_model');
        expect(shown).toEqual(stored.filter((type) => type !== 'rsi_model'));
        expect(shown.length).toBeGreaterThan(0);
    });

    it('주입이 꺼져 있으면 넓히기를 받지 않는다', async () => {
        await setFlags(true, false);
        const { status, error } = await decide(candidate.task, 'advance', { to: 'canary:all' });
        await setFlags(true);
        expect([status, error?.code]).toEqual([409, 'RSI_INJECTION_OFF']);
    });

    it('모두에게 넓힌 채팅 지침이 성공률을 떨어뜨리면 자동으로 강등되고 거부 원장에 남는다', async () => {
        expect((await decide(candidate.chat, 'advance', { to: 'canary:all' })).status).toBe(200);
        // 단계에 들어온 때는 DB 가, 턴이 끝난 때는 이 프로세스가 적는다 — DB 의 시계가 조금 빠르면 곧바로 끝난 턴은 그 앞의 것이 된다
        await new Promise((r) => { setTimeout(r, SETTLE_MS); });
        const answers: Array<{ user: User; messageId: string }> = [];
        await askHarmed((turn, user) => {
            expect(turn.prompt).toContain(CHAT_RULE);
            if (!turn.error && turn.messageId) answers.push({ user, messageId: turn.messageId });
        });
        await until(() => evidence(`surface = 'chat' AND masked_payload ? 'guidance_ids' AND ts > (SELECT stage_changed_at FROM rsi_promotions WHERE candidate_id = $1)`, [candidate.chat]), (r) => r.length === SAMPLES, '지침이 실린 턴');
        for (const { user, messageId } of answers.slice(0, 3)) await ok(server.api('POST', '/api/chat/feedback', user.token, { messageId, sessionId: await sessionOf(messageId), signal: 'thumbs_down' }));
        await until(() => evidence(`masked_payload->'answered_with' ? $1`, [candidate.chat]), (r) => r.length === 3, '지침이 실린 답의 싫어요');
        await round();

        const after = await detail(candidate.chat);
        expect(after.candidate.status).toBe('demoted');
        expect(after.promotion.observed).toMatchObject({ state: 'breached', samples: SAMPLES, success_rate: 0.5, disliked: 3, liked: 0, violations: ['success_drop'] });
        expect(after.rejection).toMatchObject({ stage: 'canary', reasons: ['success_drop'] });
        expect((await get('/api/admin/rsi/metrics')).canary.demotions[0]).toMatchObject({ candidate_id: candidate.chat, from: 'canary:all', by: 'system:canary' });
        // 관리자 화면의 띠 — 확인한 것은 다시 나오지 않는다
        const unseen = await get('/api/admin/rsi/events');
        expect(unseen.events[0]).toMatchObject({ candidate_id: candidate.chat, kind: 'demoted', step: 'canary:all', reasons: ['success_drop'] });
        expect(await get(`/api/admin/rsi/events?since=${unseen.seen_through}`)).toMatchObject({ events: [], unread: 0 });
        expect(await guided(ben)).toEqual([false, false]);
    }, 120_000);

    it('강등된 글은 다음 사이클에 다시 올라오지 않고, 같은 범위의 새 지침은 한 구획에 함께 실린다', async () => {
        // 지침을 받지 않는 두 사람 — 받는 사람의 것이면 안전 이벤트로 멈춘다
        for (const user of [ben, cat]) await task(user, INTERNAL);
        await round();
        expect((await runCycle()).status).toBe('completed');
        // 채팅에서 막힌 도구도 그 에이전트의 범위에 쌓이므로 채팅에도 새 제안이 하나 나온다 — 강등된 글은 그 하나뿐이어야 한다
        const chats: Array<{ id: string }> = (await get('/api/admin/rsi/candidates?surface=chat')).candidates;
        expect(chats).toHaveLength(2);
        expect((await Promise.all(chats.map(async (c) => [c.id, JSON.stringify(await detail(c.id)).includes(CHAT_RULE)]))).filter(([, same]) => same)).toEqual([[candidate.chat, true]]);

        candidate.later = (await get('/api/admin/rsi/candidates?status=draft&surface=agent_task')).candidates[0].id;
        expect(await evaluate(candidate.later, 'e2e-agent', 'first')).toBeNull();
        await ok(decide(candidate.later, 'judge'));
        await ok(decide(candidate.later, 'approve', { review_hash: (await detail(candidate.later)).candidate.review_hash }));
        await ok(decide(candidate.later, 'advance', { to: 'canary:admin' }));
        const { prompt } = await task(admin);
        expect([prompt.includes(TASK_RULE), prompt.includes(LATER_RULE), prompt.split(GUIDANCE).length - 1]).toEqual([true, true, 1]);
    }, 60_000);

    it('만료 전에 다시 재서 통과한 지침은 만료일이 늘고, 다시 재지 않은 것은 만료일에 내려간다', async () => {
        for (const to of ['canary:all', 'active']) expect((await decide(candidate.task, 'advance', { to })).status).toBe(200);
        expect(await guided(ben)).toEqual([false, true]);
        const expiry = async (): Promise<number> => Date.parse((await detail(candidate.task)).candidate.expires_at);
        const first = await expiry();
        await expect(evaluate(candidate.task, 'e2e-agent', 'again')).rejects.toThrow('재평가는 만료 30일 전');

        await server.setClock((TTL_DAYS - 20) * HOURS_PER_DAY);
        expect(await evaluate(candidate.task, 'e2e-agent', 'again')).toBeNull();
        await round();
        expect(await expiry()).toBe(first);
        expect((await get('/api/admin/rsi/metrics')).expiry.expiring.map((e: { candidate_id: string; reevaluated: boolean }) => [e.candidate_id, e.reevaluated]))
            .toEqual([[candidate.task, true], [candidate.later, false]]);
        // 관리자 화면의 띠는 손을 대야 하는 것만 알린다
        expect((await get('/api/admin/rsi/events')).expiring.map((e: { candidate_id: string }) => e.candidate_id)).toEqual([candidate.later]);

        await server.setClock((TTL_DAYS + 1) * HOURS_PER_DAY);
        await round();
        expect(await expiry()).toBeGreaterThan(first);
        expect((await detail(candidate.task)).candidate.status).toBe('active');
        expect((await detail(candidate.later)).candidate.status).toBe('expired');
        // 감사 기록의 시각은 앱의 시계라 앞으로 돌린 DB 의 시계로는 오래된 것이 된다 — since 를 적어 읽는다
        expect((await get(EVERY_EVENT)).events[0]).toMatchObject({ candidate_id: candidate.later, kind: 'expired', reasons: ['not_reevaluated'] });
        const { prompt } = await task(admin);
        expect([prompt.includes(TASK_RULE), prompt.includes(LATER_RULE)]).toEqual([true, false]);

        const { rows } = await server.pool.query<{ action: string }>(`SELECT DISTINCT action FROM audit_logs WHERE action LIKE 'rsi.%'`);
        expect(rows.map((r) => r.action.slice('rsi.'.length))).toEqual(expect.arrayContaining([
            'candidate_advanced', 'candidate_approved', 'candidate_demoted', 'candidate_judged', 'candidate_paused', 'candidate_renewed', 'candidate_resumed', 'cycle_started', 'kill_switch_changed',
        ]));
    }, 60_000);

    it('관리자가 직접 쓴 글은 RSI 가 꺼져 있어도 초안이 되고, 비평과 평가를 거쳐 다른 관리자가 승인해야 실린다', async () => {
        const { scope } = (await detail(candidate.task)).candidate;
        const body = { surface: 'agent_task', kind: 'prompt', scope, text: WRITTEN_RULE, boundary: '사용자가 형식을 따로 정한 경우', rationale: '결론을 찾느라 글을 다시 읽는 일이 잦다' };
        expect((await server.api('POST', '/api/admin/rsi/candidates', ann.token, body)).status).toBe(403);
        await setFlags(false);
        const { id, critique } = await ok(server.api('POST', '/api/admin/rsi/candidates', admin.token, body));
        expect(critique).toBe('passed');
        await setFlags(true);
        const approve = async (by = approver) => { const res = await decide(id, 'approve', { review_hash: (await detail(id)).candidate.review_hash }, by); return [res.status, res.error?.code ?? null]; };
        expect(await approve()).toEqual([409, 'RSI_NOT_JUDGED']);

        expect(await evaluate(id, 'e2e-agent', 'first')).toBeNull();
        expect((await decide(id, 'judge')).data.verdict).toBe('pass');
        // 비평할 모델이 없을 때 올린 것과 같은 상태로 되돌린다 — 비평 없는 후보의 승인은 판정을 통과해 있어도 거부된다
        await server.pool.query(`UPDATE rsi_manual_rubrics SET critique = NULL, critiqued_at = NULL WHERE rubric_id = (SELECT rubric_id FROM rsi_candidates WHERE id = $1)`, [id]);
        expect(await approve()).toEqual([409, 'RSI_NOT_CRITIQUED']);
        expect((await task(admin)).prompt).not.toContain(WRITTEN_RULE);
        expect((await ok(decide(id, 'critique'))).critique).toBe('passed');
        expect(await approve(admin)).toEqual([409, 'RSI_OWN_CANDIDATE']);
        expect(await approve()).toEqual([200, null]);
        await ok(decide(id, 'advance', { to: 'canary:admin' }));
        await round();
        expect((await detail(id)).candidate).toMatchObject({ status: 'canary', origin: 'manual' });
        expect([(await task(admin)).prompt.includes(WRITTEN_RULE), (await task(ben)).prompt.includes(WRITTEN_RULE)]).toEqual([true, false]);
    }, 60_000);

    it('사용자가 자기 신호의 수집을 끌 수 있다', async () => {
        expect((await server.api('GET', '/api/rsi/collection', ann.token)).status).toBe(200);
    });

    it('REST 로 받은 채팅 답에도 싫어요를 누를 수 있게 메시지 id 가 온다', async () => {
        const { response, messageId } = await ok(server.api('POST', '/api/chat', ann.token, { message: PLAIN }));
        expect([typeof response, typeof messageId]).toEqual(['string', 'string']);
    });

    it('계정을 지우면 그 사람의 증거와 참여가 사라진다', async () => {
        const left = async (): Promise<unknown> => (await server.pool.query(
            `SELECT (SELECT COUNT(*) FROM rsi_evidence WHERE user_id = ANY($1))::int AS evidence, (SELECT COUNT(*) FROM rsi_rubric_evidence)::int AS cited, (SELECT COUNT(*) FROM rsi_canary_opt_ins)::int AS opt_ins`,
            [[ann.id, ben.id, cat.id]])).rows[0];
        expect(await left()).toEqual({ evidence: expect.any(Number), cited: expect.any(Number), opt_ins: 1 });
        expect((await detail(candidate.task)).evidence.users).toBeGreaterThanOrEqual(2);
        for (const user of [ann, ben, cat, approver]) await ok(server.api('DELETE', `/api/admin/users/${user.id}`, admin.token));
        expect(await left()).toEqual({ evidence: 0, cited: 0, opt_ins: 0 });
        expect((await task(admin)).prompt).toContain(TASK_RULE);
    }, 30_000);

    it('근거를 낸 계정이 모두 지워지면 적용 중이던 지침은 내려가고, 승인·판정·이력은 남되 지워진 계정의 id 는 없다', async () => {
        await round();
        expect((await task(admin)).prompt).not.toContain(TASK_RULE);
        const after = await detail(candidate.task);
        expect(after.candidate.status).toBe('expired');
        expect(after.gate).toMatchObject({ verdict: 'pass' });
        expect(after.promotion.history.at(-1)).toMatchObject({ step: 'demoted', by: 'system:retention', reasons: ['evidence_withdrawn'] });
        expect((await get('/api/admin/rsi/metrics')).canary.demotions[0]).toMatchObject({ candidate_id: candidate.task, from: 'active', reasons: ['evidence_withdrawn'] });
        expect((await get(EVERY_EVENT)).events[0]).toMatchObject({ candidate_id: candidate.task, kind: 'evidence_lost', step: 'active' });
        expect((await server.pool.query(`SELECT 1 FROM audit_logs WHERE action = 'rsi.candidate_demoted' AND resource_id = $1`, [candidate.task])).rows).toHaveLength(1);
        const { rows: [{ people }] } = await server.pool.query(`SELECT jsonb_agg(DISTINCT by) AS people FROM (SELECT approved_by AS by FROM rsi_promotions UNION SELECT h->>'by' FROM rsi_promotions p, jsonb_array_elements(p.history) h) t`);
        for (const user of [ann, ben, cat, approver]) expect(people).not.toContain(user.id);
    }, 30_000);
});
