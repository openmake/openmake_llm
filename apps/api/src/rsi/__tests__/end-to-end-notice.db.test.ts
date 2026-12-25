/**
 * 고지를 본 사용자의 신호만 모으는가 — 진짜 서버에 채팅·에이전트 작업·클라이언트 올리기로 실패를 내고, SQL 로는 읽기만 한다(helpers/end-to-end-lab).
 */
import { RSI_NOTICE_VERSION } from '../../config/rsi';
import { createLab, FAILS, labEnv, MODELS, ok, scriptedReply, until, type User } from './helpers/end-to-end-lab';
import { FakeModel, JOBS, startE2eServer, type E2eServer } from './helpers/end-to-end-server';

const CONN = process.env.TEST_DATABASE_URL;
/** 쓰지 않았는지 볼 때 기다리는 시간 — 증거는 본작업 뒤에 따로 적는다 */
const SETTLE_MS = 300;

(CONN ? describe : describe.skip)('RSI 고지 전 구간', () => {
    const model = new FakeModel(MODELS, (r) => scriptedReply(r, null));
    let server: E2eServer;
    let admin: User, dan: User;

    beforeAll(async () => {
        server = await startE2eServer({ testDatabaseUrl: CONN!, database: `rsi_e2e_notice_${process.pid}_test`, env: labEnv(await model.start()) });
        admin = await server.createUser('e2e-admin', 'admin');
        dan = await server.createUser('e2e-dan', 'user', false);
    }, 180_000);

    afterAll(async () => {
        await server?.stop();
        await model.stop();
    }, 60_000);

    const { setFlags, evidence, chat, task } = createLab(() => ({ server, model, admin, approver: admin }));
    const state = () => ok(server.api('GET', '/api/rsi/collection', dan.token));
    const seen = (version: number) => server.api('POST', '/api/rsi/collection/notice-seen', dan.token, { version });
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

    it('고지는 관리자가 켜야 뜨고, 수집을 켜기 전에도 뜬다', async () => {
        expect(await state()).toMatchObject({ collecting: true, active: false, notice: { version: null, seen_at: null }, current_notice_version: RSI_NOTICE_VERSION, notice_due: false });
        await ok(server.api('PUT', '/api/admin/system-settings', admin.token, { entries: { RSI_NOTICE_ENABLED: 'true' } }));
        expect(await state()).toMatchObject({ active: false, notice_due: true });
    });

    it('수집을 켜도 고지를 보지 않은 사용자의 신호는 세 길 모두에서 저장하지 않고, 카나리에 참여할 수 없다', async () => {
        await setFlags(true);
        expect(await failEverywhere()).toEqual({ accepted: 0, dropped: 1, collecting: false });
        await new Promise((r) => { setTimeout(r, SETTLE_MS); });
        expect(await surfaces()).toEqual([]);
        expect(await server.api('PUT', '/api/rsi/canary', dan.token, { opted_in: true })).toMatchObject({ status: 409 });
    }, 60_000);

    it('지금 판을 보았다고 적은 뒤에 난 것부터 세 길 모두에서 모은다', async () => {
        expect((await seen(RSI_NOTICE_VERSION + 1)).status).toBe(409);
        expect(await state()).toMatchObject({ notice_due: true });
        expect(await ok(seen(RSI_NOTICE_VERSION))).toMatchObject({ collecting: true, notice: { version: RSI_NOTICE_VERSION, seen_at: expect.any(String) }, notice_due: false });
        // 본 때는 DB 의 시계로, 턴이 끝난 때는 서버의 시계로 적힌다 — 이 기기의 시계가 그때를 지날 때까지 기다린다
        const seenAt = Date.parse((await state()).notice.seen_at);
        await until(async () => Date.now(), (now) => now > seenAt, '시계');
        await JOBS.round();
        expect(await surfaces()).toEqual([]);

        expect(await failEverywhere()).toEqual({ accepted: 1, dropped: 0, collecting: true });
        expect(await until(surfaces, (s) => s.length === 3, '세 길의 증거')).toEqual(['agent_task', 'chat', 'code_agent']);
        expect((await evidence('user_id = $1 AND ts < $2', [dan.id, new Date(seenAt)]))).toEqual([]);
    }, 60_000);
});
