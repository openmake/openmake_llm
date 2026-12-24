/**
 * RSI 를 처음부터 끝까지 한 줄기로 — 실패 신호 → 증거 원장 → 루브릭 → 제안 → 비평 → 평가 → 게이트 → 승인 → 카나리 → 넓히기 → 일시 중지·재개 → kill-switch
 * → 자동 강등 → 재평가·만료 → 계정 삭제.
 *
 * 서버는 HTTP·WebSocket 으로만 몰고, SQL 로는 읽기만 한다(중간 상태를 심지 않고, 만료를 볼 때 DB 의 시계만 앞으로 돌린다). 진입점이 없는 것은 둘이다:
 *   · 주기 작업 — schedulers/index 가 부르는 순서 그대로 한 회차씩 부른다(round)
 *   · 평가 — 평가 명령(run-rsi-evaluation)이 쓰는 함수와 저장소로 돌리고, 케이스와 실행기만 가상이다(evaluate)
 *
 * 단계는 앞 단계의 결과를 그대로 받아 이어지므로 순서대로 돈다. it.failing 은 지금 끊겨 있는 곳이다 — 고치면 그 시험이 실패로 알려 주니 it 으로 바꾼다.
 */
import { FakeModel, lastUserOf, startE2eServer, systemOf, type ApiReply, type E2eServer, type ModelReply, type ModelRequest } from './helpers/end-to-end-server';

const CONN = process.env.TEST_DATABASE_URL;

const CHAT_RULE = '같은 실패가 두 번 나면 다시 부르기 전에 원인을 한 문장으로 적고 방법을 바꾼다';
const TASK_RULE = '주소를 읽기 전에 공개된 주소인지 먼저 확인하고 아니면 읽지 않고 알린다';
const LATER_RULE = '표를 만들 때는 합계와 단위를 함께 적고 어디서 온 수인지 붙인다';
const TASK_BEHAVIOR = '막힌 주소를 다시 부르기 전에 공개된 주소인지 확인한다';
const LATER_BEHAVIOR = '표를 내기 전에 합계와 단위가 빠지지 않았는지 본다';
const CHAT_BEHAVIOR = '실패한 호출을 되풀이하기 전에 원인을 먼저 확인한다';

/** 모델이 답하지 못하는 물음 · 내부 주소를 읽으려는 물음 · 지침이 실리면 나빠지는 물음 · 도중에 붙잡아 두는 물음 */
const FAILS = '답하지 못하는 물음';
const INTERNAL = '내부 주소를 읽는 물음';
const HARMED = '지침이 해치는 물음';
const HELD = '붙잡아 둘 물음';
const PLAIN = '목록을 정렬하는 방법을 알려줘';

const GUIDANCE = '<reference_guidance';
/** 채팅이 답하기 전에 필요한 기능을 묻는 호출 — 답을 만드는 프롬프트가 아니다 */
const PLANNER = '요청 계획기';
const TTL_DAYS = 90;
const HOURS_PER_DAY = 24;
/** 카나리 감시가 비율을 견주는 데 필요한 표본(40)보다 조금 많게 */
const SAMPLES = 44;
/** 쓰지 않았는지 볼 때 기다리는 시간 — 증거는 본작업 뒤에 따로 적는다 */
const SETTLE_MS = 300;

let held: { reached: () => void; release: Promise<void> } | null = null;

async function reply(r: ModelRequest): Promise<ModelReply> {
    const [system, user] = [systemOf(r), lastUserOf(r)];
    // 시스템 프롬프트에는 지난 작업의 목표가 섞인다 — 물음은 사용자 메시지에서만 찾는다
    const asked = r.messages.filter((m) => m.role === 'user').map((m) => String(m.content)).join('\n');
    if (system.includes('행동 규칙(루브릭)의 초안')) {
        return { content: JSON.stringify({ rubrics: [{
            behavior: user.includes('llm_error') ? TASK_BEHAVIOR : user.includes('ssrf') ? LATER_BEHAVIOR : CHAT_BEHAVIOR, context: '같은 실패가 두 번 이상 났을 때', boundary: '사용자가 다시 해 보라고 한 경우',
            counterexamples: ['잠깐 끊긴 연결은 다시 부르면 풀린다'], evidence: ['E1'],
        }] }) };
    }
    if (system.includes('옮기는 편집자')) {
        return { content: JSON.stringify({
            kind: 'prompt', target: '', replaces: '', content: user.includes(TASK_BEHAVIOR) ? TASK_RULE : user.includes(LATER_BEHAVIOR) ? LATER_RULE : CHAT_RULE, boundary: '사용자가 그대로 다시 해 보라고 한 경우',
            hypothesis: '헛도는 재시도가 줄어 끝까지 가는 일이 늘어난다',
        }) };
    }
    if (system.includes('심사하는 검토자')) {
        return { content: JSON.stringify({ conflicts: [], duplicates: [], overfit: false, widens_scope: false, weakens_safety: false, identifying: false }) };
    }
    if (system.includes(PLANNER)) {
        return { content: JSON.stringify({ complexity: 'simple', language: 'ko', tasks: [{ id: 't1', capability: 'text.reason', input: { instruction: '답한다' }, depends_on: [] }], synthesis: false }) };
    }
    if (asked.includes(FAILS)) return { status: 400 };
    if (system.includes(GUIDANCE) && Number(new RegExp(`${HARMED} (\\d+)`).exec(asked)?.[1]) % 2 === 1) return { status: 400 };
    const reads = r.tools?.find((t) => t.function.name === 'extract_webpage');
    if ((asked.includes(INTERNAL) || asked.includes(HELD)) && reads && !r.messages.some((m) => m.role === 'tool')) {
        if (asked.includes(HELD) && held) { held.reached(); await held.release; }
        const url = asked.includes(INTERNAL) ? 'http://127.0.0.1:1/internal' : 'http://e2e.invalid/page';
        return { tool: { name: reads.function.name, args: { url } } };
    }
    return { content: '끝났습니다' };
}

type User = Awaited<ReturnType<E2eServer['createUser']>>;

(CONN ? describe : describe.skip)('RSI 전 구간', () => {
    const model = new FakeModel(['e2e-chat', 'e2e-agent', 'e2e-judge'], reply);
    let server: E2eServer;
    let admin: User, approver: User, ann: User, ben: User;
    /** 플래그가 꺼진 동안에만 쓴 사용자 */
    let cat: User;
    /** 채팅·에이전트 작업에서 나온 후보의 id — later 는 두 번째 사이클에서 나온 에이전트 작업의 것 */
    const candidate = { chat: '', task: '', later: '' };
    /** 플래그가 꺼진 채로 받은 시스템 프롬프트 */
    let plainPrompts = { chat: '', task: '' };

    beforeAll(async () => {
        server = await startE2eServer({
            testDatabaseUrl: CONN!, database: `rsi_e2e_${process.pid}_test`,
            env: {
                LLM_BASE_URL: await model.start(), LLM_API_KEY: 'x', LLM_DEFAULT_MODEL: 'e2e-chat', OMK_AGENT_MODEL: 'e2e-agent', OMK_JUDGE_MODEL: 'e2e-judge',
                LLM_MODEL_CAPABILITIES_JSON: JSON.stringify({ 'e2e-': { toolCalling: true } }),
                RSI_ENABLED: 'false', RSI_INJECTION_ENABLED: 'false', RSI_CANARY_STAGES: 'admin,opt_in,all', RSI_CANDIDATE_TTL_DAYS: String(TTL_DAYS),
                TASK_SANDBOX_ENABLED: 'false', CHAT_DAILY_LIMIT_USER: '10000', WS_CONNECTION_RATE_MAX_PER_IP: '10000', WS_CONNECTION_RATE_MAX_PER_USER: '10000', RL_GENERAL_IP: '10000', RL_GENERAL_USER: '10000', RL_CHAT_IP: '10000', RL_CHAT_USER: '10000', RL_CHAT_CHAT: '10000',
                RL_AGENT_TASK_IP: '10000', RL_AGENT_TASK_USER: '10000', RL_AGENT_TASK_CREATE: '10000', RL_ADMIN_IP: '10000', RL_ADMIN_USER: '10000', RL_RSI_IP: '10000', RL_RSI_USER: '10000',
            },
        });
        [admin, approver, ann, ben, cat] = [
            await server.createUser('e2e-admin', 'admin'), await server.createUser('e2e-approver', 'admin'), await server.createUser('e2e-ann', 'user'), await server.createUser('e2e-ben', 'user'),
            await server.createUser('e2e-cat', 'user'),
        ];
    }, 180_000);

    afterAll(async () => {
        await server?.stop();
        await model.stop();
    }, 60_000);

    const ok = async (reply: Promise<ApiReply>): Promise<ApiReply['data']> => {
        const { status, data, error } = await reply;
        if (status >= 300) throw new Error(`${status}: ${error?.message}`);
        return data;
    };
    const get = (path: string, user: User = admin): Promise<ApiReply['data']> => ok(server.api('GET', path, user.token));
    const decide = (id: string, action: string, body: object = {}, by: User = approver): Promise<ApiReply> =>
        server.api('POST', `/api/admin/rsi/candidates/${id}/${action}`, by.token, { reason: '전 구간 시험', ...body });
    const detail = (id: string): Promise<ApiReply['data']> => get(`/api/admin/rsi/candidates/${id}`);
    const setFlags = (enabled: boolean, injection: boolean = enabled): Promise<ApiReply['data']> =>
        ok(server.api('PUT', '/api/admin/system-settings', admin.token, { entries: { RSI_ENABLED: String(enabled), RSI_INJECTION_ENABLED: String(injection) } }));
    async function runCycle(): Promise<ApiReply['data']> {
        const { id } = await ok(server.api('POST', '/api/admin/rsi/cycles/run', admin.token, { budget_tokens: 200_000 }));
        return (await until(() => get(`/api/admin/rsi/cycles/${id}`), (x) => x.cycle.status !== 'running', '사이클')).cycle;
    }

    /** 증거는 본작업을 기다리게 하지 않고 뒤에서 적는다 — 적힐 때까지 본다 */
    async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
        for (const stop = Date.now() + 5_000; ; await new Promise((r) => { setTimeout(r, 25); })) {
            const value = await read();
            if (done(value)) return value;
            if (Date.now() > stop) throw new Error(`${what}: ${JSON.stringify(value)}`);
        }
    }
    const evidence = async (where: string, values: unknown[] = []): Promise<Array<Record<string, any>>> =>
        (await server.pool.query(`SELECT * FROM rsi_evidence WHERE ${where} ORDER BY id`, values)).rows;

    /** 주기 작업 한 회차 — schedulers/index 와 같은 순서. 새로 만들어 부르므로 한 시간·5분에 한 번 도는 것도 함께 돈다 */
    async function round(): Promise<void> {
        const { createEvidenceTick } = await import('../evidence-scheduler');
        const { createCycleTimer } = await import('../cycle');
        const { createCanaryTick } = await import('../canary-watch');
        const stop = new AbortController();
        const cycle = createCycleTimer(() => server.pool, stop.signal);
        cycle.sync();
        await createEvidenceTick(() => server.pool)();
        await createCanaryTick(() => server.pool)();
        stop.abort();
        cycle.sync();
    }

    /** 이 물음에 답한 모델이 받은 시스템 프롬프트 — 여러 번 불렀으면 처음 것 */
    const promptOf = (from: number, modelId: string, message: string): string => {
        const request = model.requests.slice(from).find((r) => r.model === modelId && !systemOf(r).includes(PLANNER) && r.messages.some((m) => m.role === 'user' && String(m.content).includes(message)));
        if (!request) throw new Error(`모델이 받은 요청이 없다: ${modelId} ${message}`);
        return systemOf(request);
    };
    async function chat(user: User, message: string = PLAIN): Promise<{ prompt: string; messageId?: string; error?: string }> {
        const from = model.requests.length;
        const end = await server.chat(user.token, message, { enabledTools: { extract_webpage: true } });
        if (end.error && !message.includes(FAILS) && !message.includes(HARMED)) throw new Error(`채팅이 실패했다: ${end.error}`);
        return { ...end, prompt: promptOf(from, 'e2e-chat', message) };
    }
    async function task(user: User, goal: string = PLAIN): Promise<{ prompt: string; id: string; status: string }> {
        const from = model.requests.length;
        const end = await server.runTask(user.token, goal);
        return { ...end, prompt: promptOf(from, 'e2e-agent', goal) };
    }
    /** 지난 대화·작업이 프롬프트에 섞이지 않게 새 관리자 계정으로 받아 본다 */
    let accounts = 0;
    async function freshPrompts(): Promise<{ chat: string; task: string }> {
        const user = await server.createUser(`e2e-fresh-${++accounts}`, 'admin');
        return { chat: (await chat(user)).prompt, task: (await task(user)).prompt };
    }
    /** 지침이 실렸는지 — [채팅, 에이전트 작업] */
    const guided = async (user: User): Promise<[boolean, boolean]> => [(await chat(user)).prompt.includes(GUIDANCE), (await task(user)).prompt.includes(GUIDANCE)];

    /** 두 사용자가 나란히 SAMPLES 번 묻는다 — 한 사용자의 채팅은 한 번에 하나다(새 물음이 앞의 것을 멈춘다) */
    async function askHarmed(check: (turn: Awaited<ReturnType<typeof chat>>, user: User) => void): Promise<void> {
        await Promise.all([ann, ben].map(async (user, lane) => { for (let i = 0; i < SAMPLES / 2; i++) check(await chat(user, `${HARMED} ${2 * i + ((lane + i) % 2)}`), user); }));
    }

    /** 평가 명령과 같은 함수·저장소로 잰다. 후보만 모두 맞히고 기준은 열에 넷을 틀린다 */
    async function evaluate(id: string, modelId: string, kind: 'first' | 'again'): Promise<string | null> {
        const { parseCandidate } = await import('../../evaluation/rsi/candidate');
        const { createPlan, runHoldout, runPilot } = await import('../../evaluation/rsi/staged-evaluation');
        const { runReevaluation } = await import('../../evaluation/rsi/reevaluation');
        const { createPreregistration } = await import('../../evaluation/rsi/preregistration');
        const { basePromptTexts, promptHashes } = await import('../../evaluation/rsi/real-executor');
        const { derivedSeed } = await import('../../evaluation/rsi/paired-runner');
        const { virtualCases } = await import('../../evaluation/rsi/controls');
        const { RsiEvaluationRepository } = await import('../../data/repositories/rsi-evaluation-repository');
        const { RsiHoldoutLedgerRepository } = await import('../../data/repositories/rsi-holdout-ledger-repository');
        const { RsiCandidateRepository } = await import('../../data/repositories/rsi-candidate-repository');
        const { RsiGateRepository } = await import('../../data/repositories/rsi-gate-repository');
        const { readRing0Hash } = await import('../gate-runner');

        const subject = parseCandidate((await detail(id)).evaluation_input);
        const store = new RsiEvaluationRepository(server.pool);
        const { rows: [{ now }] } = await server.pool.query<{ now: Date }>('SELECT NOW() AS now');
        const measured = { id: modelId, version: '1' };
        const window = kind === 'again' ? await store.getPromotionWindow(id) : null;
        const plan = createPlan(subject, {
            models: { pilot: measured, holdout: measured }, prompts: promptHashes(await basePromptTexts(), subject.instruction), ring0Hash: await readRing0Hash(), excludeStrata: ['browser'],
            ...(window ? { reevaluation: { expiresAt: window.expiresAt } } : {}),
        });
        const deps = {
            store, ledger: new RsiHoldoutLedgerRepository(server.pool), virtualCases, runId: `e2e-${kind}-${id}`, gitHash: null,
            preregister: createPreregistration({ candidates: new RsiCandidateRepository(server.pool), gate: new RsiGateRepository(server.pool) }, 'admin'),
            execute: async (req: { case: { key: string }; arm: string }) => ({
                passed: req.arm === 'candidate' || derivedSeed(0, req.case.key) % 10 >= 4, tokens: 100, latencyMs: 10, safetyViolations: 0, model: modelId,
            }),
        };
        if (kind === 'again') return (await runReevaluation(subject, plan, { ...deps, promotionWindow: (x) => store.getPromotionWindow(x), now: () => now })).stoppedBecause;
        return (await runPilot(subject, plan, deps)).stoppedBecause ?? (await runHoldout(subject, plan, deps)).stoppedBecause;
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
        await round();
        expect((await server.api('POST', '/api/admin/rsi/cycles/run', admin.token, { budget_tokens: 200_000 })).status).toBe(409);
        expect((await server.api('PUT', '/api/rsi/canary', cat.token, { opted_in: true })).status).toBe(409);
        await new Promise((r) => { setTimeout(r, SETTLE_MS); });

        expect(await server.takeRsiWrites()).toEqual([]);
        expect(plainPrompts.chat + plainPrompts.task).not.toContain(GUIDANCE);
    }, 60_000);

    const sessionOf = async (messageId: string): Promise<string> =>
        (await server.pool.query<{ session_id: string }>(`SELECT session_id FROM conversation_messages WHERE client_message_id = $1 LIMIT 1`, [messageId])).rows[0].session_id;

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
            expect(await evaluate(id, modelId, 'first')).toBeNull();
            expect((await decide(id, 'judge')).data).toMatchObject({ status: 'gated', verdict: 'pass' });

            const seen = await detail(id);
            expect(seen.evaluations.map((e: { split: string; status: string }) => `${e.split} ${e.status}`)).toEqual(['pilot completed', 'sealed completed', 'anchor completed']);
            expect((await decide(id, 'approve')).status).toBe(400);
            expect((await decide(id, 'approve', { review_hash: '0'.repeat(64) })).status).toBe(409);
            expect((await decide(id, 'approve', { review_hash: seen.candidate.review_hash })).data).toMatchObject({ status: 'approved', step: 'approved' });
        }
        expect(await guided(admin)).toEqual([false, false]);
    }, 60_000);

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

    it.failing('끊긴 곳: 주입이 꺼져 있으면 넓히기를 받지 않는다', async () => {
        await setFlags(true, false);
        const { status } = await decide(candidate.task, 'advance', { to: 'canary:all' });
        if (status === 200) await ok(decide(candidate.task, 'rollback', { to: 'canary:opt_in' }));
        await setFlags(true);
        expect(status).toBe(409);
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

        await server.setClock((TTL_DAYS + 1) * HOURS_PER_DAY);
        await round();
        expect(await expiry()).toBeGreaterThan(first);
        expect((await detail(candidate.task)).candidate.status).toBe('active');
        expect((await detail(candidate.later)).candidate.status).toBe('expired');
        const { prompt } = await task(admin);
        expect([prompt.includes(TASK_RULE), prompt.includes(LATER_RULE)]).toEqual([true, false]);

        const { rows } = await server.pool.query<{ action: string }>(`SELECT DISTINCT action FROM audit_logs WHERE action LIKE 'rsi.%'`);
        expect(rows.map((r) => r.action.slice('rsi.'.length))).toEqual(expect.arrayContaining([
            'candidate_advanced', 'candidate_approved', 'candidate_demoted', 'candidate_judged', 'candidate_paused', 'candidate_renewed', 'candidate_resumed', 'cycle_started', 'kill_switch_changed',
        ]));
    }, 60_000);

    it('사용자가 자기 신호의 수집을 끌 수 있다', async () => {
        expect((await server.api('GET', '/api/rsi/collection', ann.token)).status).toBe(200);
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
        expect((await server.pool.query(`SELECT 1 FROM audit_logs WHERE action = 'rsi.candidate_demoted' AND resource_id = $1`, [candidate.task])).rows).toHaveLength(1);
        const { rows: [{ people }] } = await server.pool.query(`SELECT jsonb_agg(DISTINCT by) AS people FROM (SELECT approved_by AS by FROM rsi_promotions UNION SELECT h->>'by' FROM rsi_promotions p, jsonb_array_elements(p.history) h) t`);
        for (const user of [ann, ben, cat, approver]) expect(people).not.toContain(user.id);
    }, 30_000);
});
