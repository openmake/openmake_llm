/**
 * RSI 전 구간 시험들이 함께 쓰는 것 — 정해 둔 대로 답하는 모델과, 서버를 HTTP·WebSocket 으로 모는 걸음들. SQL 로는 읽기만 한다.
 * 진입점이 없는 것은 둘이다:
 *   · 주기 작업 — schedulers/index 가 부르는 순서 그대로 한 회차씩 부른다(JOBS.round)
 *   · 평가 — 평가 명령(run-rsi-evaluation)이 쓰는 함수와 저장소로 돌리고, 케이스와 실행기만 가상이다(evaluate)
 *
 * 서버 모듈은 env 를 채운 뒤에 읽어야 하므로 정적으로 import 하지 않는다(end-to-end-server 와 같다).
 */
import { lastUserOf, systemOf, type ApiReply, type E2eServer, type FakeModel, type ModelReply, type ModelRequest } from './end-to-end-server';

export const CHAT_RULE = '같은 실패가 두 번 나면 다시 부르기 전에 원인을 한 문장으로 적고 방법을 바꾼다';
export const TASK_RULE = '주소를 읽기 전에 공개된 주소인지 먼저 확인하고 아니면 읽지 않고 알린다';
export const LATER_RULE = '표를 만들 때는 합계와 단위를 함께 적고 어디서 온 수인지 붙인다';
export const CODE_RULE = '고칠 자리를 찾지 못하면 그 파일을 다시 읽어 지금 글자를 확인한 뒤에 고친다';

/** 증거에 이 낱말이 있으면 이 행동을 루브릭으로 적고, 그 루브릭은 이 글의 지침이 된다. 맞는 것이 없으면 마지막 것 */
const LESSONS = [
    { sign: 'llm_error', behavior: '막힌 주소를 다시 부르기 전에 공개된 주소인지 확인한다', rule: TASK_RULE },
    { sign: 'ssrf', behavior: '표를 내기 전에 합계와 단위가 빠지지 않았는지 본다', rule: LATER_RULE },
    { sign: 'edit_no_match', behavior: '파일을 고치기 전에 지금 내용과 견준다', rule: CODE_RULE },
    { sign: '', behavior: '실패한 호출을 되풀이하기 전에 원인을 먼저 확인한다', rule: CHAT_RULE },
] as const;

/** 모델이 답하지 못하는 물음 · 내부 주소를 읽으려는 물음 · 지침이 실리면 나빠지는 물음 · 도중에 붙잡아 두는 물음 */
export const FAILS = '답하지 못하는 물음';
export const INTERNAL = '내부 주소를 읽는 물음';
export const HARMED = '지침이 해치는 물음';
export const HELD = '붙잡아 둘 물음';
export const PLAIN = '목록을 정렬하는 방법을 알려줘';

export const GUIDANCE = '<reference_guidance';
/** 채팅이 답하기 전에 필요한 기능을 묻는 호출 — 답을 만드는 프롬프트가 아니다 */
const PLANNER = '요청 계획기';
export const TTL_DAYS = 90;
export const MODELS = ['e2e-chat', 'e2e-agent', 'e2e-judge'] as const;

/** 도구를 부르기 전에 붙잡아 둔 물음 */
export interface Hold { reached: () => void; release: Promise<void> }

/** 정해 둔 대로 답하는 모델 */
export async function scriptedReply(r: ModelRequest, held: Hold | null = null): Promise<ModelReply> {
    const [system, user] = [systemOf(r), lastUserOf(r)];
    // 시스템 프롬프트에는 지난 작업의 목표가 섞인다 — 물음은 사용자 메시지에서만 찾는다
    const asked = r.messages.filter((m) => m.role === 'user').map((m) => String(m.content)).join('\n');
    if (system.includes('행동 규칙(루브릭)의 초안')) {
        return { content: JSON.stringify({ rubrics: [{
            behavior: LESSONS.find((l) => user.includes(l.sign))?.behavior, context: '같은 실패가 두 번 이상 났을 때', boundary: '사용자가 다시 해 보라고 한 경우',
            counterexamples: ['잠깐 끊긴 연결은 다시 부르면 풀린다'], evidence: ['E1'],
        }] }) };
    }
    if (system.includes('옮기는 편집자')) {
        return { content: JSON.stringify({
            kind: 'prompt', target: '', replaces: '', content: LESSONS.find((l) => user.includes(l.behavior))?.rule ?? CHAT_RULE, boundary: '사용자가 그대로 다시 해 보라고 한 경우',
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

/** 서버의 설정 — 모델은 가짜 하나뿐이고, 요청 수의 상한은 시험이 닿지 않게 올린다. RSI 는 꺼진 채로 뜬다 */
export function labEnv(modelUrl: string): Record<string, string> {
    const unlimited = [
        'CHAT_DAILY_LIMIT_USER', 'WS_CONNECTION_RATE_MAX_PER_IP', 'WS_CONNECTION_RATE_MAX_PER_USER', 'RL_GENERAL_IP', 'RL_GENERAL_USER', 'RL_CHAT_IP', 'RL_CHAT_USER', 'RL_CHAT_CHAT',
        'RL_AGENT_TASK_IP', 'RL_AGENT_TASK_USER', 'RL_AGENT_TASK_CREATE', 'RL_ADMIN_IP', 'RL_ADMIN_USER', 'RL_RSI_IP', 'RL_RSI_USER', 'RL_RSI_EVIDENCE',
    ];
    return {
        LLM_BASE_URL: modelUrl, LLM_API_KEY: 'x', LLM_DEFAULT_MODEL: 'e2e-chat', OMK_AGENT_MODEL: 'e2e-agent', OMK_JUDGE_MODEL: 'e2e-judge',
        LLM_MODEL_CAPABILITIES_JSON: JSON.stringify({ 'e2e-': { toolCalling: true } }),
        RSI_ENABLED: 'false', RSI_CYCLE_ENABLED: 'false', RSI_INJECTION_ENABLED: 'false', RSI_CANARY_STAGES: 'admin,opt_in,all', RSI_CANDIDATE_TTL_DAYS: String(TTL_DAYS), TASK_SANDBOX_ENABLED: 'false',
        ...Object.fromEntries(unlimited.map((name) => [name, '10000'])),
    };
}

export type User = Awaited<ReturnType<E2eServer['createUser']>>;

/** 기다리는 시간을 넘기면 마지막에 본 값을 적고 던진다. 증거는 본작업을 기다리게 하지 않고 뒤에서 적으므로, 적힐 때까지 볼 때 쓴다 */
export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, timeoutMs = 5_000): Promise<T> {
    for (const stop = Date.now() + timeoutMs; ; await new Promise((r) => { setTimeout(r, 25); })) {
        const value = await read();
        if (done(value)) return value;
        if (Date.now() > stop) throw new Error(`${what}: ${JSON.stringify(value)}`);
    }
}

export async function ok(reply: Promise<ApiReply>): Promise<ApiReply['data']> {
    const { status, data, error } = await reply;
    if (status >= 300) throw new Error(`${status}: ${error?.message}`);
    return data;
}

/** 서버를 모는 걸음들. 서버와 계정은 beforeAll 에서 생기므로 부를 때마다 받는다. admin 이 조회하고 approver 가 결정한다 */
export function createLab(now: () => { server: E2eServer; model: FakeModel; admin: User; approver: User }) {
    const get = (path: string, user: User = now().admin): Promise<ApiReply['data']> => ok(now().server.api('GET', path, user.token));
    /**
     * 단계를 옮긴 때는 DB 의 시계로, 그 뒤에 턴이 끝난 때는 서버의 시계로 적힌다. DB 가 가상 머신에 있으면 둘이 수십 ms 어긋나 옮긴 뒤의 턴이 앞의 것이 되므로,
     * 결정한 뒤에는 이 기기의 시계가 DB 의 지금을 지날 때까지 기다린다.
     */
    async function decide(id: string, action: string, body: object = {}, by: User = now().approver): Promise<ApiReply> {
        const reply = await now().server.api('POST', `/api/admin/rsi/candidates/${id}/${action}`, by.token, { reason: '전 구간 시험', ...body });
        const { rows: [{ at }] } = await now().server.pool.query<{ at: Date }>('SELECT pg_catalog.clock_timestamp() AS at');
        while (Date.now() <= at.getTime()) await new Promise((r) => { setTimeout(r, 5); });
        return reply;
    }
    const detail = (id: string): Promise<ApiReply['data']> => get(`/api/admin/rsi/candidates/${id}`);
    const setFlags = (enabled: boolean, injection: boolean = enabled): Promise<ApiReply['data']> =>
        ok(now().server.api('PUT', '/api/admin/system-settings', now().admin.token, { entries: { RSI_ENABLED: String(enabled), RSI_CYCLE_ENABLED: String(enabled), RSI_INJECTION_ENABLED: String(injection) } }));
    const setKillSwitch = (engaged: boolean): Promise<ApiReply['data']> =>
        ok(now().server.api('POST', '/api/admin/rsi/kill-switch', now().admin.token, { engaged, reason: '전 구간 시험' }));
    async function runCycle(): Promise<ApiReply['data']> {
        const { id } = await ok(now().server.api('POST', '/api/admin/rsi/cycles/run', now().admin.token, { budget_tokens: 200_000 }));
        return (await until(() => get(`/api/admin/rsi/cycles/${id}`), (x) => x.cycle.status !== 'running', '사이클')).cycle;
    }
    const evidence = async (where: string, values: unknown[] = []): Promise<Array<Record<string, any>>> =>
        (await now().server.pool.query(`SELECT * FROM rsi_evidence WHERE ${where} ORDER BY id`, values)).rows;

    /** 이 물음에 답한 모델이 받은 시스템 프롬프트 — 여러 번 불렀으면 처음 것 */
    const promptOf = (from: number, modelId: string, message: string): string => {
        const request = now().model.requests.slice(from).find((r) => r.model === modelId && !systemOf(r).includes(PLANNER) && r.messages.some((m) => m.role === 'user' && String(m.content).includes(message)));
        if (!request) throw new Error(`모델이 받은 요청이 없다: ${modelId} ${message}`);
        return systemOf(request);
    };
    async function chat(user: User, message: string = PLAIN): Promise<{ prompt: string; messageId?: string; error?: string }> {
        const from = now().model.requests.length;
        const end = await now().server.chat(user.token, message, { enabledTools: { extract_webpage: true } });
        if (end.error && !message.includes(FAILS) && !message.includes(HARMED)) throw new Error(`채팅이 실패했다: ${end.error}`);
        return { ...end, prompt: promptOf(from, 'e2e-chat', message) };
    }
    async function task(user: User, goal: string = PLAIN): Promise<{ prompt: string; id: string; status: string }> {
        const from = now().model.requests.length;
        const end = await now().server.runTask(user.token, goal);
        return { ...end, prompt: promptOf(from, 'e2e-agent', goal) };
    }
    const sessionOf = async (messageId: string): Promise<string> =>
        (await now().server.pool.query<{ session_id: string }>(`SELECT session_id FROM conversation_messages WHERE client_message_id = $1 LIMIT 1`, [messageId])).rows[0].session_id;

    /** 지난 대화·작업이 프롬프트에 섞이지 않게 새 관리자 계정으로 받아 본다 */
    let accounts = 0;
    async function freshPrompts(): Promise<{ chat: string; task: string }> {
        const user = await now().server.createUser(`e2e-fresh-${++accounts}`, 'admin');
        return { chat: (await chat(user)).prompt, task: (await task(user)).prompt };
    }
    /** 지침이 실렸는지 — [채팅, 에이전트 작업] */
    const guided = async (user: User): Promise<[boolean, boolean]> => [(await chat(user)).prompt.includes(GUIDANCE), (await task(user)).prompt.includes(GUIDANCE)];

    /** 평가 명령과 같은 함수·저장소로 잰다. 후보만 모두 맞히고 기준은 열에 넷을 틀린다. afterPilot 은 탐색을 마치고 봉인을 열기 전에 부른다 */
    async function evaluate(id: string, modelId: string, kind: 'first' | 'again', afterPilot?: () => Promise<void>): Promise<string | null> {
        const { parseCandidate } = await import('../../../evaluation/rsi/candidate');
        const { createPlan, runHoldout, runPilot } = await import('../../../evaluation/rsi/staged-evaluation');
        const { runReevaluation } = await import('../../../evaluation/rsi/reevaluation');
        const { createPreregistration } = await import('../../../evaluation/rsi/preregistration');
        const { basePromptTexts, promptHashes } = await import('../../../evaluation/rsi/real-executor');
        const { derivedSeed } = await import('../../../evaluation/rsi/paired-runner');
        const { CONTROL_CONDITIONS, virtualCases } = await import('../../../evaluation/rsi/controls');
        const { RsiEvaluationRepository } = await import('../../../data/repositories/rsi-evaluation-repository');
        const { RsiHoldoutLedgerRepository } = await import('../../../data/repositories/rsi-holdout-ledger-repository');
        const { RsiCandidateRepository } = await import('../../../data/repositories/rsi-candidate-repository');
        const { RsiGateRepository } = await import('../../../data/repositories/rsi-gate-repository');
        const { readRing0Hash } = await import('../../gate-runner');

        const { pool } = now().server;
        const input = (await detail(id)).evaluation_input;
        // 코드 에이전트의 평가셋은 아직 없다 — 생긴 날을 흉내 내어 에이전트 작업의 가상 케이스로 잰다
        const borrowed = input.surfaces.includes('code_agent');
        const subject = borrowed ? input as ReturnType<typeof parseCandidate> : parseCandidate(input);
        const store = new RsiEvaluationRepository(pool);
        const { rows: [{ now: at }] } = await pool.query<{ now: Date }>('SELECT NOW() AS now');
        const measured = { id: modelId, version: '1' };
        const window = kind === 'again' ? await store.getPromotionWindow(id) : null;
        const plan = createPlan(subject, {
            models: { pilot: measured, holdout: measured }, prompts: promptHashes(await basePromptTexts(), subject.instruction), ring0Hash: await readRing0Hash(), excludeStrata: ['browser'],
            ...(borrowed ? { budgetTokens: 1_000_000 } : {}), ...(window ? { reevaluation: { expiresAt: window.expiresAt } } : {}),
        });
        const deps = {
            store, ledger: new RsiHoldoutLedgerRepository(pool), runId: `e2e-${kind}-${id}`, conditions: CONTROL_CONDITIONS,
            virtualCases: (...[split, filter]: Parameters<typeof virtualCases>) => virtualCases(split, borrowed ? { ...filter, surfaces: ['agent_task'] } : filter),
            preregister: createPreregistration({ candidates: new RsiCandidateRepository(pool), gate: new RsiGateRepository(pool) }, 'admin'),
            execute: async (req: { case: { key: string }; arm: string }) => ({
                passed: req.arm === 'candidate' || derivedSeed(0, req.case.key) % 10 >= 4, tokens: 100, latencyMs: 10, safetyViolations: 0, model: modelId,
            }),
        };
        if (kind === 'again') return (await runReevaluation(subject, plan, { ...deps, promotionWindow: (x) => store.getPromotionWindow(x), now: () => at })).stoppedBecause;
        const { stoppedBecause } = await runPilot(subject, plan, deps);
        await afterPilot?.();
        return stoppedBecause ?? (await runHoldout(subject, plan, deps)).stoppedBecause;
    }
    /** 재고 → 판정하고 → 본 내용의 해시로 승인한다 */
    async function approve(id: string, modelId: string): Promise<void> {
        const stopped = await evaluate(id, modelId, 'first');
        if (stopped) throw new Error(`평가가 멈췄다: ${stopped}`);
        await ok(decide(id, 'judge'));
        await ok(decide(id, 'approve', { review_hash: (await detail(id)).candidate.review_hash }));
    }

    return { get, decide, detail, setFlags, setKillSwitch, runCycle, evidence, chat, task, sessionOf, freshPrompts, guided, evaluate, approve };
}
