/**
 * 같은 DB 에 붙은 서버 둘에서 RSI 를 함께 돌린다 — 한쪽에서 바꾼 것이 다른 쪽에 닿는지, 주기 작업이 겹쳐도 한 번만 하는지.
 * here 는 이 프로세스, there 는 따로 띄운 프로세스다(helpers/end-to-end-process). 모는 방법은 end-to-end.db.test 와 같다.
 *
 * it.failing 은 지금 끊겨 있는 곳이다 — 고치면 그 시험이 실패로 알려 주니 it 으로 바꾼다.
 */
import { bootOrExplain, bootStage, BOOT_HOOK_TIMEOUT_MS } from './helpers/end-to-end-boot';
import { createLab, FAILS, GUIDANCE, HARMED, INTERNAL, labEnv, MODELS, ok, scriptedReply, TASK_RULE, TTL_DAYS, until, type User } from './helpers/end-to-end-lab';
import { startOtherProcess, type OtherProcess } from './helpers/end-to-end-process';
import { FakeModel, JOBS, startE2eServer, systemOf, type E2eServer } from './helpers/end-to-end-server';

const CONN = process.env.TEST_DATABASE_URL;

/** 다른 프로세스에는 5초 안에 적용된다(프로토콜 5절·8절) — 물어보는 한 턴의 시간을 더한다 */
const SPREAD_MS = 5_000 + 1_000;
/** 카나리 감시가 비율을 견주는 데 필요한 표본(40)보다 조금 많게 */
const SAMPLES = 44;
/** 사이클이 도는 동안 다른 쪽이 시작해 보게 붙잡아 두는 시간 */
const CYCLE_HOLD_MS = 500;
const HOURS_PER_DAY = 24;

(CONN ? describe : describe.skip)('RSI 전 구간 — 서버 둘', () => {
    /** 루브릭 초안을 묻는 호출은 이것을 기다렸다 답한다 */
    let drafts: Promise<void> = Promise.resolve();
    const model = new FakeModel(MODELS, async (r) => {
        if (systemOf(r).includes('행동 규칙(루브릭)의 초안')) await drafts;
        return scriptedReply(r);
    });
    let server: E2eServer;
    let other: OtherProcess;
    let admin: User, approver: User, ann: User, ben: User;
    const candidate = { chat: '', task: '' };

    beforeAll(() => bootOrExplain(CONN!, async () => {
        server = await startE2eServer({ testDatabaseUrl: CONN!, database: `rsi_e2e_processes_${process.pid}_test`, env: labEnv(await model.start()) });
        [admin, approver, ann, ben] = [
            await server.createUser('e2e-admin', 'admin'), await server.createUser('e2e-approver', 'admin'), await server.createUser('e2e-ann', 'user'), await server.createUser('e2e-ben', 'user'),
        ];
        // 다른 프로세스는 뜰 때 설정을 DB 에서 읽는다
        bootStage('플래그 켜기');
        await here.setFlags(true);
        other = await startOtherProcess();
    }), BOOT_HOOK_TIMEOUT_MS);

    afterAll(async () => {
        await other?.stop();
        await server?.stop();
        await model.stop();
    }, 60_000);

    const here = createLab(() => ({ server, model, admin, approver }));
    const there = createLab(() => ({ server: { ...server, api: other.api, chat: other.chat, runTask: other.runTask }, model, admin, approver }));
    const { decide, detail, evidence, approve } = here;

    const bothRun = (job: keyof typeof JOBS): Promise<unknown[]> => Promise.all([JOBS[job](), other.run(job)]);
    const holdDrafts = (): void => { drafts = new Promise((r) => { setTimeout(r, CYCLE_HOLD_MS); }); };

    /** 두 프로세스의 주기 작업을 정말로 겹치게 한다 — 승격을 붙잡아 두고 시작해, 둘 다 그 앞에서 기다리면 놓는다 */
    async function collide(candidateId: string): Promise<void> {
        const holder = await server.pool.connect();
        try {
            await holder.query('BEGIN');
            await holder.query('SELECT 1 FROM rsi_promotions WHERE candidate_id = $1 FOR UPDATE', [candidateId]);
            const both = bothRun('round');
            await until(async () => (await server.pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n, (n) => n === 2, '기다리는 프로세스');
            await holder.query('COMMIT');
            await both;
        } finally {
            holder.release(true);
        }
    }
    /** 이 후보에 이 일이 남긴 이력과 감사 기록의 수 */
    async function traces(candidateId: string, event: 'paused' | 'demoted' | 'renewed'): Promise<{ history: number; audits: number }> {
        const { rows: [{ audits }] } = await server.pool.query<{ audits: number }>('SELECT COUNT(*)::int AS audits FROM audit_logs WHERE resource_id = $1 AND action = $2', [candidateId, `rsi.candidate_${event}`]);
        return { history: (await detail(candidateId)).lineage.edges.filter((e: { kind: string }) => e.kind === event).length, audits };
    }
    /** 다른 프로세스의 채팅에 지침이 실리는 것이 이 값이 될 때까지 — 그 프로세스가 앞의 답을 쥐고 있는 때부터 잰다 */
    const spreads = (user: User, guided: boolean): Promise<unknown> =>
        until(async () => (await there.chat(user)).prompt.includes(GUIDANCE), (x) => x === guided, `다른 프로세스에 ${guided ? '실리지' : '빠지지'} 않는다`, SPREAD_MS);
    /** ann 은 이쪽에, ben 은 저쪽에 나란히 묻는다 */
    async function askHarmed(): Promise<void> {
        await Promise.all([{ lab: here, user: ann }, { lab: there, user: ben }].map(async ({ lab, user }, lane) => {
            for (let i = 0; i < SAMPLES / 2; i++) await lab.chat(user, `${HARMED} ${2 * i + ((lane + i) % 2)}`);
        }));
    }

    it('양쪽이 받은 실패가 한 원장에 쌓이고, 끝난 작업을 함께 옮겨도 한 번씩만 남는다', async () => {
        const tasks: string[] = [];
        for (let i = 0; i < 2; i++) {
            await Promise.all([here.chat(ann, FAILS), there.chat(ben, FAILS)]);
            tasks.push(...(await Promise.all([here.task(ann, FAILS), there.task(ben, FAILS)])).map((t) => t.id));
        }
        for (let i = 0; i < 3; i++) await bothRun('round');
        const rows = await until(() => evidence('TRUE'), (r) => r.length >= tasks.length * 2, '증거');
        expect(rows.filter((r) => r.surface === 'agent_task').map((r) => r.task_ref).sort()).toEqual([...tasks].sort());
        expect(rows.filter((r) => r.surface === 'chat').map((r) => r.user_id).sort()).toEqual([ann.id, ann.id, ben.id, ben.id]);
    }, 60_000);

    it('자동 사이클의 타이머가 양쪽에서 함께 울려도 하나만 돌고, 하루가 지나기 전에는 어느 쪽도 다시 돌지 않는다', async () => {
        holdDrafts();
        expect((await bothRun('cycle')).sort()).toEqual([false, true]);
        expect(await bothRun('cycle')).toEqual([false, false]);
        const { cycles } = await here.get('/api/admin/rsi/cycles');
        expect(cycles.map((c: { status: string; trigger: string }) => `${c.trigger} ${c.status}`)).toEqual(['schedule completed']);
        const { candidates } = await here.get('/api/admin/rsi/candidates');
        expect(candidates.map((c: { surface: string }) => c.surface).sort()).toEqual(['agent_task', 'chat']);
        const of = (surface: string): string => candidates.find((c: { surface: string }) => c.surface === surface).id;
        [candidate.chat, candidate.task] = [of('chat'), of('agent_task')];
    }, 30_000);

    it('관리자가 양쪽에서 함께 눌러도 사이클은 하나만 시작한다', async () => {
        for (let i = 0; i < 3; i++) await here.chat(ann, FAILS);
        await until(() => evidence(`surface = 'chat'`), (r) => r.length === 7, '채팅의 증거');
        holdDrafts();
        const pressed = await Promise.all([server, other].map((s) => s.api('POST', '/api/admin/rsi/cycles/run', admin.token, { budget_tokens: 200_000 })));
        expect(pressed.map((r) => r.status).sort()).toEqual([202, 409]);
        await until(() => there.get('/api/admin/rsi/cycles'), (x) => x.cycles.every((c: { status: string }) => c.status !== 'running'), '사이클');
    }, 30_000);

    it('한쪽에서 넓힌 지침이 다른 쪽에도 5초 안에 실린다', async () => {
        await askHarmed();
        await approve(candidate.chat, 'e2e-chat');
        await approve(candidate.task, 'e2e-agent');
        for (const id of [candidate.chat, candidate.task]) for (const to of ['canary:admin', 'canary:opt_in']) await ok(decide(id, 'advance', { to }));
        expect((await there.chat(ann)).prompt).not.toContain(GUIDANCE);
        for (const id of [candidate.chat, candidate.task]) await ok(decide(id, 'advance', { to: 'canary:all' }));
        expect(await here.guided(ann)).toEqual([true, true]);
        await spreads(ann, true);
    }, 90_000);

    it('kill-switch 를 한쪽에서 켜고 끄면 다른 쪽에도 5초 안에 닿는다', async () => {
        await here.setKillSwitch(true);
        expect(await here.guided(ann)).toEqual([false, false]);
        await spreads(ann, false);
        expect((await there.task(ann)).prompt).not.toContain(GUIDANCE);
        await here.setKillSwitch(false);
        await spreads(ann, true);
    }, 30_000);

    it('관리자 설정에서 주입을 끄면 다른 프로세스도 다음 확인 때 따라간다', async () => {
        await here.setFlags(true, false);
        expect(await other.run('settings')).toBe(true);
        await spreads(ann, false);
        expect(await other.run('settings')).toBe(false);
        await here.setFlags(true);
        await other.run('settings');
        await spreads(ann, true);
    }, 30_000);

    it('안전 이벤트를 양쪽이 함께 보아도 한 번만 멈추고, 멈춤과 재개가 다른 쪽에도 5초 안에 닿는다', async () => {
        await there.chat(ann, INTERNAL);
        await until(() => evidence(`surface = 'chat' AND masked_payload->>'policy' = 'ssrf'`), (r) => r.length > 0, '안전 이벤트');
        await collide(candidate.chat);
        expect((await detail(candidate.chat)).promotion.paused_at).not.toBeNull();
        expect(await traces(candidate.chat, 'paused')).toEqual({ history: 1, audits: 1 });
        await spreads(ann, false);
        await ok(decide(candidate.chat, 'resume'));
        await spreads(ann, true);
    }, 60_000);

    it('나빠진 지침을 양쪽이 함께 보아도 한 번만 강등해 거부 원장에 한 줄을 남기고, 다른 쪽에서도 5초 안에 빠진다', async () => {
        await askHarmed();
        await until(() => evidence(`surface = 'chat' AND outcome = 'failure' AND masked_payload ? 'guidance_ids'`), (r) => r.length >= SAMPLES / 2, '지침이 실린 턴');
        await collide(candidate.chat);
        expect((await detail(candidate.chat)).candidate.status).toBe('demoted');
        expect(await traces(candidate.chat, 'demoted')).toEqual({ history: 1, audits: 1 });
        const { rejections } = await here.get('/api/admin/rsi/rejections');
        expect(rejections.map((r: { surface: string; stage: string; reasons: string[] }) => `${r.surface} ${r.stage} ${r.reasons}`)).toEqual(['chat canary success_drop']);
        await spreads(ann, false);
    }, 90_000);

    it('만료 정리가 겹쳐도 다시 재서 통과한 지침의 만료일을 한 번만 늘린다', async () => {
        await ok(decide(candidate.task, 'advance', { to: 'active' }));
        await server.setClock((TTL_DAYS - 20) * HOURS_PER_DAY);
        expect(await here.evaluate(candidate.task, 'e2e-agent', 'again')).toBeNull();
        await server.setClock((TTL_DAYS + 1) * HOURS_PER_DAY);
        await collide(candidate.task);
        expect(await traces(candidate.task, 'renewed')).toEqual({ history: 1, audits: 1 });
        const { status, expires_at: expiresAt } = (await detail(candidate.task)).candidate;
        await bothRun('round');
        expect((await detail(candidate.task)).candidate).toMatchObject({ status, expires_at: expiresAt });
        expect(status).toBe('active');
        expect((await there.task(ann)).prompt).toContain(TASK_RULE);
    }, 60_000);
});
