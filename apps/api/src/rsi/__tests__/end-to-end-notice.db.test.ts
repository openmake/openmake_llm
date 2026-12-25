/**
 * 고지를 본 사용자의 신호만 모으는가 — 진짜 서버에 채팅·에이전트 작업·클라이언트 올리기로 실패를 내고, SQL 로는 읽기만 한다(helpers/end-to-end-lab).
 */
import { RSI_NOTICE_VERSION } from '../../config/rsi';
import { createLab, FAILS, INTERNAL, labEnv, MODELS, ok, scriptedReply, until, type User } from './helpers/end-to-end-lab';
import { FakeModel, JOBS, startE2eServer, type E2eServer, type ModelRequest } from './helpers/end-to-end-server';

const CONN = process.env.TEST_DATABASE_URL;
/** 쓰지 않았는지 볼 때 기다리는 시간 — 증거는 본작업 뒤에 따로 적는다 */
const SETTLE_MS = 300;
const settle = () => new Promise((r) => { setTimeout(r, SETTLE_MS); });
/** 이 말이 든 물음의 답은 놓아줄 때까지 붙잡는다. 모델이 한꺼번에 받는 수보다 많이 붙잡지 않는다 */
const SLOW = '오래 걸리는 물음';
const isSlow = (r: ModelRequest) => r.messages.some((m) => m.role === 'user' && String(m.content).includes(SLOW));

(CONN ? describe : describe.skip)('RSI 고지 전 구간', () => {
    let release = () => {};
    let released = Promise.resolve();
    const model = new FakeModel(MODELS, async (r) => { if (isSlow(r)) await released; return scriptedReply(r, null); });
    let server: E2eServer;
    let admin: User, dan: User, eve: User, fay: User;
    let dansKey: string;

    beforeAll(async () => {
        server = await startE2eServer({ testDatabaseUrl: CONN!, database: `rsi_e2e_notice_${process.pid}_test`, env: labEnv(await model.start()) });
        admin = await server.createUser('e2e-admin', 'admin');
        dan = await server.createUser('e2e-dan', 'user', false);
        eve = await server.createUser('e2e-eve', 'user', false);
        fay = await server.createUser('e2e-fay', 'user', false);
        dansKey = (await ok(server.api('POST', '/api/api-keys', dan.token, { name: 'e2e bridge', scopes: ['bridge'] }))).key;
    }, 180_000);

    afterAll(async () => {
        await server?.stop();
        await model.stop();
    }, 60_000);

    const { setFlags, evidence, chat, task, sessionOf } = createLab(() => ({ server, model, admin, approver: admin }));
    const state = () => ok(server.api('GET', '/api/rsi/collection', dan.token));
    /** 코딩 클라이언트가 이벤트를 보내지 않고 묻는 길 */
    const askedByKey = async (): Promise<boolean> => (await ok(server.api('GET', '/api/rsi/collection', dansKey))).collecting;
    const seen = (version: number, user = dan) => server.api('POST', '/api/rsi/collection/notice-seen', user.token, { version });
    const showNotice = (on: boolean) => ok(server.api('PUT', '/api/admin/system-settings', admin.token, { entries: { RSI_NOTICE_ENABLED: String(on) } }));
    const dislike = async (token: string, messageId: string) =>
        ok(server.api('POST', '/api/chat/feedback', token, { messageId, sessionId: await sessionOf(messageId), signal: 'thumbs_down' }));
    /** 본 때는 DB 의 시계로, 일이 시작한 때는 서버의 시계로 적힌다 — 이 기기의 시계가 본 때를 지날 때까지 기다리고 그때를 돌려준다 */
    async function passed(reply: { notice: { seen_at: string } }): Promise<number> {
        const seenAt = Date.parse(reply.notice.seen_at);
        await until(async () => Date.now(), (now) => now > seenAt, '시계');
        return seenAt;
    }
    const upload = () => ok(server.api('POST', '/api/rsi/evidence', dan.token, {
        client: 'omk-code', client_version: '0.4.0',
        events: [{ ts: new Date().toISOString(), signal_type: 'tool_error', outcome: 'failure', surface: 'code_agent', scope: { type: 'agent', id: 'build' }, agent_id: 'build', model_id: 'e2e-code', task_ref: 's1', detail: { tool: 'edit' } }],
    }));
    /** 세 길로 하나씩 실패한다 */
    async function failEverywhere(): Promise<{ accepted: number; dropped: number; collecting?: boolean }> {
        expect((await chat(dan, FAILS)).error).toBeDefined();
        expect((await task(dan, FAILS)).status).toBe('failed');
        await JOBS.round();
        return upload();
    }
    const surfaces = async () => [...new Set((await evidence('user_id = $1', [dan.id])).map((e) => e.surface))].sort();

    it('고지를 켜지 않고 수집만 켜면 아무것도 모이지 않고, 보았다고 적을 수도 없다', async () => {
        await showNotice(false);
        await setFlags(true);
        expect(await failEverywhere()).toEqual({ accepted: 0, dropped: 1, collecting: false });
        expect(await seen(RSI_NOTICE_VERSION)).toMatchObject({ status: 409, error: { code: 'RSI_NOTICE_OFF' } });
        await settle();
        expect(await evidence('TRUE')).toEqual([]);
        await setFlags(false);
    }, 60_000);

    it('고지는 관리자가 켜야 뜨고, 수집을 켜기 전에도 뜬다', async () => {
        expect(await state()).toMatchObject({ collecting: true, active: false, notice: { version: null, seen_at: null }, current_notice_version: RSI_NOTICE_VERSION, notice_due: false });
        await showNotice(true);
        expect(await state()).toMatchObject({ active: false, notice_due: true });
    });

    it('수집을 켜도 고지를 보지 않은 사용자의 신호는 세 길 모두에서 저장하지 않고, 카나리에 참여할 수 없다', async () => {
        await setFlags(true);
        expect(await failEverywhere()).toEqual({ accepted: 0, dropped: 1, collecting: false });
        await settle();
        expect(await surfaces()).toEqual([]);
        expect(await server.api('PUT', '/api/rsi/canary', dan.token, { opted_in: true })).toMatchObject({ status: 409 });
    }, 60_000);

    it('지금 판을 보았다고 적은 뒤에 난 것부터 세 길 모두에서 모은다', async () => {
        expect((await seen(RSI_NOTICE_VERSION + 1)).status).toBe(409);
        expect(await state()).toMatchObject({ collecting: true, notice_due: true });
        expect(await askedByKey()).toBe(false);
        expect(await ok(seen(RSI_NOTICE_VERSION))).toMatchObject({ collecting: true, notice: { version: RSI_NOTICE_VERSION, seen_at: expect.any(String) }, notice_due: false });
        expect(await askedByKey()).toBe(true);
        const seenAt = await passed(await state());
        await JOBS.round();
        expect(await surfaces()).toEqual([]);

        expect(await failEverywhere()).toEqual({ accepted: 1, dropped: 0, collecting: true });
        expect(await until(surfaces, (s) => s.length === 3, '세 길의 증거')).toEqual(['agent_task', 'chat', 'code_agent']);
        expect((await evidence('user_id = $1 AND ts < $2', [dan.id, new Date(seenAt)]))).toEqual([]);
    }, 60_000);

    it('보기 전에 시작한 일은 본 뒤에 끝나도 모으지 않고, 보기 전에 받은 답에는 나중에 눌러도 남기지 않는다', async () => {
        const before = (await chat(eve)).messageId!;
        const tools = { enabledTools: { extract_webpage: true } };
        const across: Array<string | undefined> = [];
        for (const [user, start] of [
            [eve, () => [server.chat(eve.token, `${SLOW} ${FAILS}`), server.runTask(eve.token, `${SLOW} ${INTERNAL}`)]],
            [fay, () => [server.chat(fay.token, `${SLOW} ${INTERNAL}`, tools)]],
        ] as const) {
            const from = model.requests.length;
            released = new Promise<void>((r) => { release = r; });
            const running = start();
            await until(async () => model.requests.slice(from).filter(isSlow).length, (n) => n >= running.length, '붙잡힌 물음');
            await passed(await ok(seen(RSI_NOTICE_VERSION, user)));
            release();
            across.push(...(await Promise.all(running)).flatMap((r) => ('messageId' in r ? r.messageId : [])));
        }
        await JOBS.round();
        await dislike(eve.token, before);
        // 걸친 턴의 답은 본 뒤에 저장되지만 턴은 보기 전에 시작했다
        await dislike(fay.token, across.at(-1)!);
        await settle();
        expect(await evidence('user_id = ANY($1)', [[eve.id, fay.id]])).toEqual([]);

        const mine = (await chat(eve)).messageId!;
        await dislike(eve.token, mine);
        // 남의 답에 누른 것은 누른 사람의 신호로도 남기지 않는다
        await dislike(fay.token, mine);
        await chat(eve, INTERNAL);
        await task(eve, FAILS);
        await JOBS.round();
        const signals = async () => (await evidence('user_id = $1', [eve.id])).map((e) => `${e.surface} ${e.signal_type}`).sort();
        expect(await until(signals, (s) => s.length === 3, '본 뒤의 증거')).toEqual(['agent_task task_outcome', 'chat tool_error', 'chat user_feedback']);
        expect(await evidence('user_id = $1', [fay.id])).toEqual([]);
    }, 90_000);

    it('로그인하지 않은 방문자와 토큰이 만료된 사용자의 신호는 모으지 않는다', async () => {
        const { generateToken } = await import('../../auth/auth-core');
        const expired = generateToken({ id: dan.id, username: 'e2e-dan', email: 'e2e-dan@example.com', role: 'user', is_active: true } as Parameters<typeof generateToken>[0], 1_700_000_000);
        const mine = (await evidence('TRUE')).length;
        const guests = async () => (await server.pool.query(`SELECT 1 FROM chat_requests WHERE user_id IS NULL AND status = 'error'`)).rowCount ?? 0;
        for (const [i, token] of ['', expired].entries()) {
            expect((await server.chat(token, FAILS)).error).toBeDefined();
            await until(guests, (n) => n === i + 1, '손님의 실패');
            const { messageId } = await server.chat(token, INTERNAL, { enabledTools: { extract_webpage: true } });
            expect(await dislike(expired, messageId!)).toEqual({ recorded: true });
        }
        await settle();
        expect((await evidence('TRUE')).length).toBe(mine);
    }, 60_000);
});
