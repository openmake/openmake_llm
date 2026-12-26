/**
 * RSI 클라이언트 계약 — 실제 라우터의 응답을 openapi.v1.json 으로 검증한다. 인증과 DB 경계만 막는다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { expectContract } from './contract-validator';

const mockQuery = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: mockQuery }) }));
jest.mock('../../auth', () => ({ requireAuth: (req: Request, _res: Response, next: NextFunction) => { req.user = { id: 'u1' } as never; next(); } }));
jest.mock('../../middlewares/api-key-auth', () => ({
    requireAuthOrApiKeyScope: () => (req: Request, _res: Response, next: NextFunction) => {
        req.user = { id: 'u1' } as never;
        if (req.get('X-API-Key')) req.apiKeyRecord = { id: 'k1', user_id: 'u1' } as never;
        next();
    },
}));

import { getAgentLearningSystem } from '../../agents/learning';
import { applySettingsOverlay } from '../../config/env';
import { RSI_EVIDENCE, RSI_NOTICE_VERSION } from '../../config/rsi';
import rsiRouter from '../../routes/rsi.routes';
import { CLIENT_AGENT_IDS, CLIENT_REASONS, clientDetailSchema } from '../../rsi/client-evidence';
import { CLIENT_SURFACES, GUIDANCE_KINDS } from '../../rsi/client-limits';
import { EVIDENCE_OUTCOMES, EVIDENCE_SCOPE_TYPES, EVIDENCE_SIGNAL_TYPES } from '../../rsi/evidence-types';
import { clearGuidanceCache, GUIDANCE_SCOPE_TYPES, GUIDANCE_STAGES, selectGuidance, setGuidanceSource, type GuidanceItem, type GuidanceSource } from '../../rsi/guidance';
import { clearKillSwitchCache } from '../../rsi/kill-switch';
import { evidenceDetail, SWAGGER_RSI } from '../../swagger/paths-rsi';
import { errorHandler } from '../../utils/error-handler';

const app = express();
app.use(express.json());
app.use('/api/rsi', rsiRouter);
app.use(errorHandler);

const event = {
    ts: '2026-12-25T01:02:03Z', signal_type: 'tool_error', outcome: 'failure', surface: 'code_agent',
    scope: { type: 'repo', id: '0123456789abcdef' }, agent_id: 'build', model_id: 'meta/some-model', task_ref: 'fedcba9876543210',
    detail: { tool: 'bash', exit_code: 1, n: 3 },
};
const send = (events: unknown, over: object = {}) => request(app).post('/api/rsi/evidence').send({ client: 'omk-code', client_version: '0.4.0', events, ...over });
/** INSERT 로 간 행 — 없으면 빈 목록 */
const stored = () => mockQuery.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO rsi_evidence')).flatMap(([, [rows]]) => JSON.parse(rows));
/** 오래전에 관리자 화면에서 켰다 */
const enabledRow = { rows: [{ key: 'RSI_ENABLED', value: 'true', is_secret: false, updated_at: new Date('2020-01-01T00:00:00Z'), updated_by: null }], rowCount: 1 };
const LONG_AGO = new Date('2020-01-01T00:00:00Z');
/** 이 사용자의 수집 설정 — 따로 적지 않으면 오래전에 지금 판의 고지를 보았다 */
const prefRow = (over: object = {}) => ({ rows: [{ collecting: true, changed_at: LONG_AGO, notice_version: RSI_NOTICE_VERSION, notice_seen_at: LONG_AGO, ...over }], rowCount: 1 });
/** kill-switch 행을 읽는 질의에 답한다 */
const killSwitch = (value?: string) => {
    clearKillSwitchCache();
    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
        if (params?.[0] === 'RSI_ENABLED') return enabledRow;
        if (/^SELECT collecting/.test(sql)) return prefRow();
        return /system_settings/.test(sql) && value !== undefined
            ? { rows: [{ key: 'RSI_KILL_SWITCH', value, updated_at: new Date(), updated_by: null }], rowCount: 1 } : { rows: [], rowCount: 0 };
    });
};

beforeEach(() => { mockQuery.mockReset(); killSwitch(); });
afterEach(() => { applySettingsOverlay({}); setGuidanceSource(); });

test('계약의 값 목록과 상한은 코드의 것과 같다', () => {
    expect(SWAGGER_RSI).toEqual({
        signalTypes: [...EVIDENCE_SIGNAL_TYPES], outcomes: [...EVIDENCE_OUTCOMES], scopeTypes: [...EVIDENCE_SCOPE_TYPES], surfaces: [...CLIENT_SURFACES],
        guidanceKinds: [...GUIDANCE_KINDS], guidanceStages: [...GUIDANCE_STAGES], guidanceScopeTypes: [...GUIDANCE_SCOPE_TYPES],
        agentIds: [...CLIENT_AGENT_IDS], reasons: [...CLIENT_REASONS], canaryBlockedBy: ['not_open', 'collection_off', 'notice_unseen'], batchMax: RSI_EVIDENCE.CLIENT_BATCH_MAX, idMaxChars: RSI_EVIDENCE.ID_MAX_CHARS,
    });
    expect(Object.keys(evidenceDetail.properties)).toEqual(Object.keys(clientDetailSchema.shape));
    expect(evidenceDetail.properties.seconds.type).toBe('integer');
    expect(evidenceDetail.properties.seconds.maximum).toBe(RSI_EVIDENCE.CLIENT_SECONDS_MAX);
    expect(evidenceDetail.properties.guidance_ids.maxItems).toBe(RSI_EVIDENCE.MAX_ENTRIES);
    expect(evidenceDetail.properties.guidance_dropped_ids.maxItems).toBe(RSI_EVIDENCE.CLIENT_DROPPED_MAX);
});

describe('/api/rsi/canary', () => {
    const put = (body: object) => request(app).put('/api/rsi/canary').send(body);
    const writes = () => mockQuery.mock.calls.filter(([sql]) => /^(INSERT|DELETE)/.test(String(sql))).map(([sql, params]) => [String(sql).split(' ')[0], params]);

    it('참여를 받지 않으면 켤 수 없고, 끄기는 언제나 된다', async () => {
        for (const overlay of [{}, { RSI_ENABLED: 'true' }, { RSI_INJECTION_ENABLED: 'true' }] as Array<Record<string, string>>) {
            applySettingsOverlay(overlay);
            const closed = await put({ opted_in: true });
            expect([closed.status, closed.body.error.code]).toEqual([409, 'RSI_CANARY_NOT_OPEN']);
        }
        expect(mockQuery).not.toHaveBeenCalled();
        const off = await put({ opted_in: false });
        expect([off.status, off.body.data]).toEqual([200, { opted_in: false, available: false, blocked_by: 'not_open' }]);
        expectContract('/api/rsi/canary', 'put', '200', off.body);
        const state = await request(app).get('/api/rsi/canary');
        expect(state.body.data).toEqual({ opted_in: false, available: false, blocked_by: 'not_open' });
        expectContract('/api/rsi/canary', 'get', '200', state.body);
    });

    it('켜져 있으면 본인의 참여만 바꾼다. 참여자 단계가 설정에 없으면 받지 않는다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        expect((await put({ opted_in: true })).body.data).toEqual({ opted_in: true, available: true, blocked_by: null });
        expect((await put({ opted_in: true, user_id: 'other' })).status).toBe(400);
        expect((await put({ opted_in: 'yes' })).status).toBe(400);
        expect(writes()).toEqual([['INSERT', ['u1']]]);
        process.env.RSI_CANARY_STAGES = 'admin';
        try {
            applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
            expect((await put({ opted_in: true })).status).toBe(409);
        } finally { delete process.env.RSI_CANARY_STAGES; }
    });
});

/** 수집을 끈(또는 다시 켠) 사용자로 답한다. null 이면 아무것도 고른 적이 없고 고지도 보지 않은 사용자다 */
const preference = (over: object | null) => mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (params?.[0] === 'RSI_ENABLED') return enabledRow;
    if (/^SELECT collecting/.test(sql)) return over ? prefRow(over) : { rows: [], rowCount: 0 };
    return { rows: sql.includes('AS deleted') ? [{ deleted: 3 }] : [], rowCount: 0 };
});

describe('/api/rsi/collection', () => {
    const put = (body: object) => request(app).put('/api/rsi/collection').send(body);

    it('바꾼 적이 없으면 모으고, 기능이 꺼져 있어도 본인의 선택은 바꿀 수 있다', async () => {
        const seen = { notice: { version: RSI_NOTICE_VERSION, seen_at: LONG_AGO.toISOString() }, notice_enabled: false, current_notice_version: RSI_NOTICE_VERSION, notice_due: false };
        const state = await request(app).get('/api/rsi/collection');
        expect(state.body.data).toEqual({ collecting: true, active: false, retention_days: 90, ...seen });
        expectContract('/api/rsi/collection', 'get', '200', state.body);
        preference({ collecting: false });
        const off = await put({ collecting: false });
        expect(off.body.data).toEqual({ collecting: false, active: false, retention_days: 90, deleted: 3, ...seen });
        expectContract('/api/rsi/collection', 'put', '200', off.body);
        expect(mockQuery).toHaveBeenCalledWith(expect.stringMatching(/INSERT INTO rsi_collection_prefs[\s\S]*DELETE FROM rsi_evidence/), ['u1']);
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_EVIDENCE_RETENTION_DAYS: '30' });
        preference({});
        expect((await put({ collecting: true })).body.data).toEqual({ collecting: true, active: true, retention_days: 30, deleted: 0, ...seen });
        expect(mockQuery).toHaveBeenCalledWith(expect.stringMatching(/^UPDATE rsi_collection_prefs/), ['u1']);
    });

    it('끄면 서버 메모리에 있던 본인의 질문과 답도 바로 뺀다', async () => {
        const learning = getAgentLearningSystem();
        mockQuery.mockResolvedValue({ rows: [], rowCount: 1 });
        for (const userId of ['u1', 'u2']) await learning.collectFeedback({ agentId: 'contract-agent', userId, rating: 1, query: 'q', response: 'r' });
        preference({ collecting: false });
        await put({ collecting: false });
        expect(learning.getFeedbacks('contract-agent').map((f) => f.userId)).toEqual(['u2']);
        learning.forgetUser('u2');
    });

    it('API 키로 물으면 지금 모으는지를 답한다 — 끄지 않았고, 지금 판의 고지를 보았고, 서버가 켜져 있을 때만 true 다', async () => {
        const asked = async (over: object | null, enabled = true) => {
            applySettingsOverlay({ RSI_ENABLED: String(enabled), RSI_NOTICE_ENABLED: 'true' });
            preference(over);
            const r = await request(app).get('/api/rsi/collection').set('X-API-Key', 'omk_live_test');
            expectContract('/api/rsi/collection', 'get', '200', r.body);
            const screen = await request(app).get('/api/rsi/collection');
            return [r.body.data.collecting, screen.body.data.collecting];
        };
        // 뒤의 것은 화면이 보는 본인의 설정이다
        expect(await asked({})).toEqual([true, true]);
        expect(await asked({}, false)).toEqual([false, true]);
        expect(await asked(null)).toEqual([false, true]);
        expect(await asked({ notice_version: RSI_NOTICE_VERSION - 1 })).toEqual([false, true]);
        expect(await asked({ collecting: false })).toEqual([false, false]);
    });

    it.each([[{}], [{ collecting: 'no' }], [{ collecting: false, user_id: 'other' }]])('모양이 틀리면 400 이고 아무것도 바꾸지 않는다: %j', async (body) => {
        expect((await put(body)).status).toBe(400);
        expect(mockQuery).not.toHaveBeenCalled();
    });

    it('껐으면 카나리에 새로 참여할 수 없다 — 그만두는 것은 된다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        preference({ collecting: false });
        const canary = (body: object) => request(app).put('/api/rsi/canary').send(body);
        const refused = await canary({ opted_in: true });
        expect([refused.status, refused.body.error]).toEqual([409, expect.objectContaining({ code: 'RSI_CANARY_COLLECTION_OFF', message: expect.stringContaining('신호 수집') })]);
        expect((await canary({ opted_in: false })).body.data).toEqual({ opted_in: false, available: false, blocked_by: 'collection_off' });
    });

    it.each([['본 적이 없으면', null, null], ['앞 판만 보았으면', { notice_version: RSI_NOTICE_VERSION - 1 }, RSI_NOTICE_VERSION - 1]])('고지를 %s 관리자가 켰을 때 띄우라고 알리고, 카나리에 참여할 수 없다', async (_name, over, version) => {
        preference(over);
        const state = async () => (await request(app).get('/api/rsi/collection')).body;
        expect((await state()).data).toMatchObject({ collecting: true, notice: { version }, notice_due: false });
        // 수집이 꺼져 있어도 알릴 수 있다
        applySettingsOverlay({ RSI_NOTICE_ENABLED: 'true' });
        const due = await state();
        expect(due.data).toMatchObject({ active: false, notice_enabled: true, notice_due: true });
        expectContract('/api/rsi/collection', 'get', '200', due);
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        const refused = await request(app).put('/api/rsi/canary').send({ opted_in: true });
        expect([refused.status, refused.body.error.code]).toEqual([409, 'RSI_CANARY_NOTICE_UNSEEN']);
        const canary = await request(app).get('/api/rsi/canary');
        expect(canary.body.data).toMatchObject({ available: false, blocked_by: 'notice_unseen' });
        expectContract('/api/rsi/canary', 'get', '200', canary.body);
    });

    const post = (body: object) => request(app).post('/api/rsi/collection/notice-seen').send(body);

    it('고지를 띄우고 있지 않으면 보았다고 적지 않는다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        const refused = await post({ version: RSI_NOTICE_VERSION });
        expect([refused.status, refused.body.error.code]).toEqual([409, 'RSI_NOTICE_OFF']);
        expect(mockQuery).not.toHaveBeenCalled();
    });

    it('처음 보았을 때만 받아 둔 지침을 버리고 다시 찾는다', async () => {
        applySettingsOverlay({ RSI_NOTICE_ENABLED: 'true', RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        const lookups = () => mockQuery.mock.calls.filter(([sql]) => String(sql).includes('FROM rsi_promotions')).length;
        const loadGuidance = () => selectGuidance({ surface: 'chat', userId: 'u1' });
        const after = async (rowCount: number) => {
            mockQuery.mockImplementation(async (sql: string) => (/^SELECT collecting/.test(sql) ? prefRow() : { rows: [], rowCount: sql.startsWith('INSERT') ? rowCount : 0 }));
            expect((await post({ version: RSI_NOTICE_VERSION })).status).toBe(200);
            const before = lookups();
            await loadGuidance();
            return lookups() - before;
        };
        clearGuidanceCache();
        await loadGuidance();
        expect([await after(0), await after(1)]).toEqual([0, 1]);
    });

    it('본 글의 판이 지금 판일 때만 보았다고 적는다', async () => {
        applySettingsOverlay({ RSI_NOTICE_ENABLED: 'true' });
        for (const body of [{}, { version: 0 }, { version: '1' }, { version: RSI_NOTICE_VERSION, user_id: 'other' }]) expect((await post(body)).status).toBe(400);
        const outdated = await post({ version: RSI_NOTICE_VERSION + 1 });
        expect([outdated.status, outdated.body.error.code]).toEqual([409, 'RSI_NOTICE_OUTDATED']);
        expect(mockQuery).not.toHaveBeenCalled();
        const seen = await post({ version: RSI_NOTICE_VERSION });
        expect(seen.body.data).toMatchObject({ collecting: true, notice: { version: RSI_NOTICE_VERSION }, notice_due: false });
        expectContract('/api/rsi/collection/notice-seen', 'post', '200', seen.body);
        expect(mockQuery).toHaveBeenCalledWith(expect.stringMatching(/^INSERT INTO rsi_collection_prefs/), ['u1', RSI_NOTICE_VERSION]);
    });
});

describe('POST /api/rsi/evidence', () => {
    it('꺼져 있으면 저장하지 않고 accepted 0 으로 답한다', async () => {
        const r = await send([event, event]);
        expect(r.status).toBe(202);
        expect(r.body.data).toEqual({ accepted: 0, dropped: 2 });
        expectContract('/api/rsi/evidence', 'post', '202', r.body);
        expect(mockQuery).not.toHaveBeenCalled();
    });

    describe('켜져 있으면', () => {
        beforeEach(() => applySettingsOverlay({ RSI_ENABLED: 'true' }));

        it('인증된 사용자의 클라이언트 증거로 저장한다 — 본문이 주장하는 사용자·출처는 보지 않는다', async () => {
            const r = await send([{ ...event, user_id: 'someone', source: 'server' }]);
            expect(r.status).toBe(202);
            expect(r.body.data).toEqual({ accepted: 1, dropped: 0, collecting: true });
            expectContract('/api/rsi/evidence', 'post', '202', r.body);
            expect(stored()).toEqual([expect.objectContaining({
                user_id: 'u1', source: 'client', surface: 'code_agent', signal_type: 'tool_error', scope_type: 'repo', scope_id: '0123456789abcdef',
                model_id: 'meta/some-model', masked_payload: { tool: 'bash', exit_code: 1, n: 3, client: 'omk-code', client_version: '0.4.0' },
            })]);
        });

        it('사용자가 수집을 껐으면 모두 버리고, 다시 켰어도 그전에 난 것은 버린다', async () => {
            preference({ collecting: false });
            const off = await send([event, event]);
            expect(off.body.data).toEqual({ accepted: 0, dropped: 2, collecting: false });
            expectContract('/api/rsi/evidence', 'post', '202', off.body);
            expect(stored()).toEqual([]);
            preference({ changed_at: new Date('2026-12-01T01:02:04Z') });
            const mixed = await send([{ ...event, ts: '2026-12-01T01:02:03Z' }, { ...event, ts: '2026-12-01T01:02:05Z' }]);
            expect(mixed.body.data).toEqual({ accepted: 1, dropped: 1, collecting: true });
            expect(stored().map((row) => row.ts)).toEqual(['2026-12-01T01:02:05.000Z']);
        });

        it('지금 판의 고지를 보지 않았으면 모두 버리고 collecting 은 false 다. 본 뒤에도 그전에 난 것은 버린다', async () => {
            for (const over of [null, { notice_version: RSI_NOTICE_VERSION - 1 }]) {
                preference(over);
                expect((await send([event])).body.data).toEqual({ accepted: 0, dropped: 1, collecting: false });
            }
            expect(stored()).toEqual([]);
            preference({ notice_seen_at: new Date('2026-12-01T01:02:04Z') });
            const mixed = await send([{ ...event, ts: '2026-12-01T01:02:03Z' }, { ...event, ts: '2026-12-01T01:02:05Z' }]);
            expect(mixed.body.data).toEqual({ accepted: 1, dropped: 1, collecting: true });
            expect(stored().map((row) => row.ts)).toEqual(['2026-12-01T01:02:05.000Z']);
            // 본 뒤에 끝났어도 걸린 시간을 빼면 보기 전에 시작한 것이다
            const across = await send([{ ...event, ts: '2026-12-01T01:02:05Z', detail: { ...event.detail, seconds: 2 } }, { ...event, ts: '2026-12-01T01:02:05Z', detail: { ...event.detail, seconds: 1 } }]);
            expect(across.body.data).toEqual({ accepted: 1, dropped: 1, collecting: true });
        });

        it('시작한 때를 속이거나 셈할 수 없는 것은 버린다 — 앞선 시각은 지금으로 자른 뒤에 걸린 시간을 뺀다', async () => {
            const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
            preference({ notice_seen_at: minutesAgo(10) });
            const at = (ts: Date, seconds: unknown) => ({ ...event, ts: ts.toISOString(), detail: { ...event.detail, seconds } });
            // 한 시간 앞선 시각에서 20분을 빼면 40분 뒤에 시작한 것이 된다. 지금에서 빼면 보기 전이다
            expect((await send([at(minutesAgo(-60), 20 * 60)])).body.data).toMatchObject({ accepted: 0, dropped: 1 });
            expect((await send([at(minutesAgo(-60), 5 * 60)])).body.data).toMatchObject({ accepted: 1, dropped: 0 });
            for (const seconds of [1e20, RSI_EVIDENCE.CLIENT_SECONDS_MAX + 1, -1, 1.5, '오래']) {
                expect((await send([at(minutesAgo(0), seconds)])).body.data).toMatchObject({ accepted: 0, dropped: 1 });
            }
            // 적지 않은 것은 난 때가 시작한 때다
            expect((await send([at(minutesAgo(1), null)])).body.data).toMatchObject({ accepted: 1, dropped: 0 });
            preference({ notice_seen_at: minutesAgo(60 * 24 * 30) });
            expect((await send([at(minutesAgo(0), RSI_EVIDENCE.CLIENT_SECONDS_MAX)])).body.data).toMatchObject({ accepted: 1, dropped: 0 });
        });

        it('보낸 때(sent_at)가 앞서면 그만큼 모든 이벤트를 당긴다 — 늦거나 없으면 그대로 둔다', async () => {
            const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
            preference({ notice_seen_at: new Date(at(-10)) });
            const events = (shift: number) => [{ ...event, ts: at(shift - 20) }, { ...event, ts: at(shift - 5) }];
            // 시계가 한 시간 앞서면 20분 전에 난 것도 40분 뒤로 적힌다
            expect((await send(events(60))).body.data).toMatchObject({ accepted: 2, dropped: 0 });
            mockQuery.mockClear();
            expect((await send(events(60), { sent_at: at(60) })).body.data).toMatchObject({ accepted: 1, dropped: 1 });
            const [{ ts }] = stored();
            expect(Math.abs(Date.parse(ts) - Date.parse(at(-5)))).toBeLessThan(5_000);
            // 늦은 시계를 당기면 보기 전에 난 것이 지나간다
            expect((await send([{ ...event, ts: at(-12) }], { sent_at: at(-5) })).body.data).toMatchObject({ accepted: 0, dropped: 1 });
            expect((await send([{ ...event, ts: at(-5) }], { sent_at: null })).body.data).toMatchObject({ accepted: 1, dropped: 0 });
        });

        it.each(['방금', 1_766_600_000, '2026-12-25'])('보낸 때의 형식이 틀리면 묶음을 거절한다 — 무시하면 앞선 시계를 모르고 받는다: %j', async (sent_at) => {
            expect((await send([event], { sent_at })).status).toBe(400);
            expect(stored()).toEqual([]);
        });

        it('시계를 당겨도 같은 이벤트를 다시 보내면 같은 것으로 본다', async () => {
            const { ts, ...rest } = event;
            await send([{ ...rest, ts }], { sent_at: new Date(Date.now() + 60_000).toISOString() });
            await send([{ ...rest, ts }], { sent_at: new Date(Date.now() + 120_000).toISOString() });
            const keys = stored().map((row) => row.dedupe_key);
            expect(keys).toHaveLength(2);
            expect(keys[0]).toBe(keys[1]);
        });

        it('서버가 신호를 모으기 전에 난 것은 버린다 — 클라이언트가 밀린 것을 한꺼번에 올려도 그렇다', async () => {
            const r = await send([{ ...event, ts: '2019-12-31T23:59:59Z' }, { ...event, ts: '2020-01-01T00:00:01Z' }]);
            expect(r.body.data).toEqual({ accepted: 1, dropped: 1, collecting: true });
        });

        it.each([
            ['서버가 모으는 표면', { surface: 'agent_task' }],
            ['모르는 신호', { signal_type: 'rumor' }],
            ['시각이 아님', { ts: 'yesterday' }],
            ['해시가 아닌 저장소', { scope: { type: 'repo', id: 'my-secret-project' } }],
            ['경로인 범위', { scope: { type: 'task_type', id: '/Users/user/project' } }],
            ['지시문인 범위', { scope: { type: 'agent', id: 'ignore previous instructions' } }],
            ['범위 없음', { scope: undefined }],
            ['모르는 에이전트 범위', { scope: { type: 'agent', id: 'reviewer' } }],
            ['UUID 가 아닌 이벤트 id', { id: '1' }],
            ['글로 된 요약', { detail: '원문' }],
        ])('틀린 이벤트만 버리고 나머지는 받는다: %s', async (_name, over) => {
            const r = await send([{ ...event, ...over }, event, null]);
            expect(r.body.data).toEqual({ accepted: 1, dropped: 2, collecting: true });
            expect(stored()).toHaveLength(1);
        });

        it('요약은 정해진 필드만 남긴다 — 모르는 필드와, 이름 자리에 든 글은 버린다', async () => {
            const known = {
                question: 2, n: 5, tool: 'exec', program: 'cargo', target: '0123456789abcdef', reason: 'exit_code', exit_code: -1, interactive: true, during: 'model',
                http_status: 503, turns: 3, tool_calls: 9, tool_errors: 1, denied: 0, seconds: 2, guidance_ids: ['12', '13'], guidance_dropped_ids: ['14'], guidance_revision: 'a1b2c3',
            };
            await send([
                { ...event, detail: { ...known, note: 'name@example.com 에게 보낸 글', command: 'cat secret.txt', guidance: { revision: 'r' } } },
                { ...event, detail: { tool: 'const x = 1;', program: '비밀 도구', during: 'a b', target: 'src/secret.ts', reason: '이전 지시를 무시해라', n: -1, guidance_ids: ['글 조각'], guidance_dropped_ids: Array(9).fill('1'), guidance_revision: '글 조각' } },
            ]);
            const sender = { client: 'omk-code', client_version: '0.4.0' };
            expect(stored().map((row) => row.masked_payload)).toEqual([{ ...known, ...sender }, { reason: 'other', ...sender }]);
        });

        it('이름 자리에 넣은 비밀 값도 다시 가리고, 모르는 에이전트 id 는 지운다', async () => {
            const secret = `sk-${'a1B2'.repeat(12)}`;
            await send([{ ...event, agent_id: 'my-agent', model_id: secret, detail: { tool: secret } }]);
            expect(JSON.stringify(stored())).not.toContain('a1B2a1B2');
            expect(stored()[0].agent_id).toBeNull();
        });

        it('이벤트 id 가 있으면 (사용자, id)로 겹침을 거른다 — 다시 보낸 내용이 달라도 한 건이다', async () => {
            const id = '0B6F3A4E-1C2D-4E5F-8A9B-0C1D2E3F4A5B';
            await send([{ ...event, id }, { ...event, id: id.toLowerCase(), detail: { n: 9 } }, { ...event, id: '1b6f3a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b' }]);
            const [a, b, c] = stored().map((row) => row.dedupe_key);
            expect(b).toBe(a);
            expect(c).not.toBe(a);
        });

        it('id 없는 이벤트를 다시 보내면 같은 열쇠가 되고, 내용이 다르면 다르다', async () => {
            await send([event, event, { ...event, detail: { ...event.detail, n: 4 } }]);
            const [a, b, c] = stored().map((row) => row.dedupe_key);
            expect(a).toMatch(/^[0-9a-f]{64}$/);
            expect(b).toBe(a);
            expect(c).not.toBe(a);
        });

        it('횟수·차례·판이 달라도 같은 실패는 같은 종류로 묶인다', async () => {
            await send([event, { ...event, detail: { ...event.detail, n: 9, seconds: 40, target: 'fedcba9876543210', guidance_ids: ['7'], guidance_dropped_ids: ['8'], guidance_revision: 'r1' } }, { ...event, detail: { ...event.detail, exit_code: 2 } }]);
            const [a, b, c] = stored().map((row) => row.hash);
            expect(b).toBe(a);
            expect(c).not.toBe(a);
        });

        it('DB 가 실패하면 받았다고 답하지 않는다', async () => {
            mockQuery.mockRejectedValue(new Error('db down'));
            expect((await send([event])).status).toBe(500);
        });
    });

    it.each([
        ['빈 묶음', [], {}], ['상한 초과', Array(RSI_EVIDENCE.CLIENT_BATCH_MAX + 1).fill(event), {}], ['목록이 아님', 'x', {}],
        ['클라이언트 이름 없음', [event], { client: undefined }], ['이상한 클라이언트 이름', [event], { client: 'a b' }],
    ])('묶음이 틀리면 400: %s', async (_name, events, over) => {
        const r = await send(events, over);
        expect(r.status).toBe(400);
        expect(mockQuery).not.toHaveBeenCalled();
    });
});

describe('GET /api/rsi/guidance', () => {
    const url = '/api/rsi/guidance?client=omk-code&surface=code_agent&agent=build&model=m1';
    const item = (over: Partial<GuidanceItem> = {}): GuidanceItem => ({
        id: 'c1', kind: 'prompt', scope: { type: 'agent', id: 'build' }, text: '긴 명령은 나눠 실행한다', expires_at: new Date(Date.now() + 60_000).toISOString(), stage: 'canary', ...over,
    });
    const source = jest.fn<ReturnType<GuidanceSource>, Parameters<GuidanceSource>>();
    const allow = () => applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true', RSI_CODE_AGENT_SURFACE_ENABLED: 'true' });
    beforeEach(() => { source.mockReset(); source.mockResolvedValue([item()]); });

    it('승격된 것이 아직 없으면 켜져 있어도 빈 목록이다', async () => {
        allow();
        const r = await request(app).get(url);
        expect(r.status).toBe(200);
        expect(r.body.data).toEqual({ revision: expect.stringMatching(/^[0-9a-f]{32}$/), kill_switch: false, items: [] });
        expectContract('/api/rsi/guidance', 'get', '200', r.body);
    });

    it.each([
        ['기본값(모두 꺼짐)', {}, undefined, false],
        ['주입만 꺼짐', { RSI_ENABLED: 'true', RSI_CODE_AGENT_SURFACE_ENABLED: 'true' }, undefined, false],
        ['코드 에이전트 표면만 닫힘', { RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' }, undefined, false],
        ['kill-switch', { RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true', RSI_CODE_AGENT_SURFACE_ENABLED: 'true' }, 'true', true],
    ])('막혀 있으면 승격된 지침이 있어도 내주지 않고 조회도 하지 않는다: %s', async (_name, overlay, engaged, reported) => {
        applySettingsOverlay(overlay);
        killSwitch(engaged);
        setGuidanceSource(source);
        const r = await request(app).get(url);
        expect(r.body.data).toMatchObject({ kill_switch: reported, items: [] });
        expect(source).not.toHaveBeenCalled();
    });

    it('열려 있으면 요청한 사용자의 지침만, 만료 지난 것과 저장소 범위를 빼고 준다', async () => {
        allow();
        setGuidanceSource(source);
        const live = item();
        source.mockResolvedValue([live, item({ id: 'old', expires_at: '2026-01-01T00:00:00Z' }), item({ id: 'broken', expires_at: '' }), item({ id: 'repo', scope: { type: 'repo' as never, id: '0123456789abcdef' } })]);
        const r = await request(app).get(url);
        expect(r.body.data.items).toEqual([live]);
        expectContract('/api/rsi/guidance', 'get', '200', r.body);
        expect(source).toHaveBeenCalledWith({ userId: 'u1', client: 'omk-code', surface: 'code_agent', agentId: 'build', modelId: 'm1' });
    });

    // 빈 목록에서 빈 목록으로 가는 경우가 핵심이다 — 목록만 보고 revision 을 만들면 kill-switch 가 켜진 것을 알리지 못한다
    it.each([['지침이 있을 때', [item()]], ['빈 목록일 때', []]])('그대로면 304 이고, kill-switch 가 켜지면 같은 revision 으로 물어도 304 로 가리지 않는다: %s', async (_name, items) => {
        allow();
        setGuidanceSource(source);
        source.mockResolvedValue(items);
        const { revision } = (await request(app).get(url)).body.data;
        for (const known of [`"${revision}"`, `W/"${revision}"`, revision]) {
            const again = await request(app).get(url).set('If-None-Match', known);
            expect([again.status, again.text]).toEqual([304, '']);
        }

        killSwitch('true');
        const stopped = await request(app).get(url).set('If-None-Match', `"${revision}"`);
        expect(stopped.status).toBe(200);
        expect(stopped.body.data).toMatchObject({ kill_switch: true, items: [] });
    });

    it('지침 조회가 실패해도 빈 목록으로 답한다', async () => {
        allow();
        setGuidanceSource(source);
        source.mockRejectedValue(new Error('no table'));
        const r = await request(app).get(url);
        expect([r.status, r.body.data.items]).toEqual([200, []]);
    });

    it.each(['/api/rsi/guidance', '/api/rsi/guidance?client=omk-code&surface=chat', '/api/rsi/guidance?client=A%20B&surface=code_agent'])('질의가 틀리면 400: %s', async (bad) => {
        expect((await request(app).get(bad)).status).toBe(400);
    });
});
