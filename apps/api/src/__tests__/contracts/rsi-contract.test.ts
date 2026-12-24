/**
 * RSI 클라이언트 계약 — 실제 라우터의 응답을 openapi.v1.json 으로 검증한다. 인증과 DB 경계만 막는다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { expectContract } from './contract-validator';

const mockQuery = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: mockQuery }) }));
jest.mock('../../middlewares/api-key-auth', () => ({
    requireAuthOrApiKeyScope: () => (req: Request, _res: Response, next: NextFunction) => { req.user = { id: 'u1' } as never; next(); },
}));

import { applySettingsOverlay } from '../../config/env';
import { RSI_EVIDENCE } from '../../config/rsi';
import rsiRouter from '../../routes/rsi.routes';
import { CLIENT_SURFACES } from '../../rsi/client-evidence';
import { EVIDENCE_OUTCOMES, EVIDENCE_SCOPE_TYPES, EVIDENCE_SIGNAL_TYPES } from '../../rsi/evidence-types';
import { GUIDANCE_KINDS, GUIDANCE_STAGES, setGuidanceSource, type GuidanceItem, type GuidanceSource } from '../../rsi/guidance';
import { clearKillSwitchCache } from '../../rsi/kill-switch';
import { SWAGGER_RSI } from '../../swagger/paths-rsi';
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
/** kill-switch 행을 읽는 질의에 답한다 */
const killSwitch = (value?: string) => {
    clearKillSwitchCache();
    mockQuery.mockImplementation(async (sql: string) => (/system_settings/.test(sql) && value !== undefined
        ? { rows: [{ key: 'RSI_KILL_SWITCH', value, updated_at: new Date(), updated_by: null }], rowCount: 1 } : { rows: [], rowCount: 0 }));
};

beforeEach(() => { mockQuery.mockReset(); killSwitch(); });
afterEach(() => { applySettingsOverlay({}); setGuidanceSource(); });

test('계약의 값 목록과 상한은 코드의 것과 같다', () => {
    expect(SWAGGER_RSI).toEqual({
        signalTypes: [...EVIDENCE_SIGNAL_TYPES], outcomes: [...EVIDENCE_OUTCOMES], scopeTypes: [...EVIDENCE_SCOPE_TYPES], surfaces: [...CLIENT_SURFACES],
        guidanceKinds: [...GUIDANCE_KINDS], guidanceStages: [...GUIDANCE_STAGES], batchMax: RSI_EVIDENCE.CLIENT_BATCH_MAX, idMaxChars: RSI_EVIDENCE.ID_MAX_CHARS,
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
            expect(r.body.data).toEqual({ accepted: 1, dropped: 0 });
            expectContract('/api/rsi/evidence', 'post', '202', r.body);
            expect(stored()).toEqual([expect.objectContaining({
                user_id: 'u1', source: 'client', surface: 'code_agent', signal_type: 'tool_error', scope_type: 'repo', scope_id: '0123456789abcdef',
                model_id: 'meta/some-model', masked_payload: { tool: 'bash', exit_code: 1, n: 3, client: 'omk-code', client_version: '0.4.0' },
            })]);
        });

        it.each([
            ['서버가 모으는 표면', { surface: 'agent_task' }],
            ['모르는 신호', { signal_type: 'rumor' }],
            ['시각이 아님', { ts: 'yesterday' }],
            ['해시가 아닌 저장소', { scope: { type: 'repo', id: 'my-secret-project' } }],
            ['경로인 범위', { scope: { type: 'task_type', id: '/Users/user/project' } }],
            ['지시문인 범위', { scope: { type: 'agent', id: 'ignore previous instructions' } }],
            ['범위 없음', { scope: undefined }],
            ['글로 된 요약', { detail: '원문' }],
        ])('틀린 이벤트만 버리고 나머지는 받는다: %s', async (_name, over) => {
            const r = await send([{ ...event, ...over }, event, null]);
            expect(r.body.data).toEqual({ accepted: 1, dropped: 2 });
            expect(stored()).toHaveLength(1);
        });

        it('클라이언트가 가리지 않은 비밀 값과 개인정보를 다시 가리고, 큰 요약은 버린다', async () => {
            const secret = `sk-${'a1B2'.repeat(12)}`;
            await send([
                { ...event, detail: { note: `키 ${secret} 로 name@example.com 에게`, password: 'hunter2' } },
                { ...event, detail: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, '가'.repeat(200)])) },
            ]);
            const [first, second] = stored();
            expect(JSON.stringify(first)).not.toMatch(/a1B2a1B2|name@example|hunter2/);
            expect(second.masked_payload).toEqual({ oversized: true, bytes: expect.any(Number) });
        });

        it('같은 이벤트를 다시 보내면 같은 열쇠가 되고, 사용자·내용이 다르면 다르다', async () => {
            await send([event, event, { ...event, detail: { ...event.detail, n: 4 } }]);
            const [a, b, c] = stored().map((row) => row.dedupe_key);
            expect(a).toMatch(/^[0-9a-f]{64}$/);
            expect(b).toBe(a);
            expect(c).not.toBe(a);
        });

        it('횟수·차례·판이 달라도 같은 실패는 같은 종류로 묶인다', async () => {
            await send([event, { ...event, detail: { ...event.detail, n: 9, seconds: 40, target: 'abc', guidance: { revision: 'r' } } }, { ...event, detail: { ...event.detail, exit_code: 2 } }]);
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
    const allow = () => applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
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
        ['주입만 꺼짐', { RSI_ENABLED: 'true' }, undefined, false],
        ['kill-switch', { RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' }, 'true', true],
    ])('막혀 있으면 승격된 지침이 있어도 내주지 않고 조회도 하지 않는다: %s', async (_name, overlay, engaged, reported) => {
        applySettingsOverlay(overlay);
        killSwitch(engaged);
        setGuidanceSource(source);
        const r = await request(app).get(url);
        expect(r.body.data).toMatchObject({ kill_switch: reported, items: [] });
        expect(source).not.toHaveBeenCalled();
    });

    it('열려 있으면 요청한 사용자의 지침만, 만료 지난 것을 빼고 준다', async () => {
        allow();
        setGuidanceSource(source);
        const live = item();
        source.mockResolvedValue([live, item({ id: 'old', expires_at: '2026-01-01T00:00:00Z' }), item({ id: 'broken', expires_at: '' })]);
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
        const again = await request(app).get(url).set('If-None-Match', `"${revision}"`);
        expect([again.status, again.text]).toEqual([304, '']);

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
