/**
 * 카나리 감시의 규칙과 회차 — 무엇을 어기면 내리는가, 언제 DB 를 읽지 않는가. 집계와 강등은 canary-watch.db.test.ts 가 실제 Postgres 로 본다.
 */
import type { Pool } from 'pg';
import { applySettingsOverlay } from '../../config/env';
import { RSI_CANARY_LIMITS } from '../../config/rsi-gate';
import type { Tally } from '../../data/repositories/rsi-canary-watch-repository';
import { judgeCanary, publicObserved, violationNote, type Observed } from '../canary-rules';
import { createCanaryTick, watchCanaries } from '../canary-watch';

const tally = (over: Partial<Tally> = {}): Tally => ({
    runs: 100, finished: 100, succeeded: 95, denied: 0, safety_events: 0, safety_users: 0, units: 100, token_runs: 100, avg_tokens: 1000, median_tokens: 1000, ...over,
});
const BASE = tally();

type Action = ReturnType<typeof judgeCanary>['action'];
it.each<[string, Partial<Tally>, Tally | null, string[], boolean, Action?]>([
    ['기준선과 같다', {}, BASE, [], true],
    ['성공률이 5%p 내려갔지만 표본이 적어 우연일 수 있다', { succeeded: 90 }, BASE, [], true],
    ['표본이 많아 5%p 하락이 우연의 폭을 넘는다', { runs: 1000, finished: 1000, succeeded: 900 }, tally({ runs: 1000, finished: 1000, succeeded: 950 }), ['success_drop'], true],
    ['우연의 폭은 넘지만 4%p 만 내려갔다', { runs: 1000, finished: 1000, succeeded: 910 }, tally({ runs: 1000, finished: 1000, succeeded: 950 }), [], true],
    ['100건에서 11%p 내려갔다', { succeeded: 84 }, BASE, ['success_drop'], true],
    ['100건에서 9%p 내려갔다', { succeeded: 86 }, BASE, [], true],
    ['성공률이 올랐다', { succeeded: 100 }, BASE, [], true],
    ['거부율이 5%p 올랐지만 우연일 수 있다', { denied: 5 }, BASE, [], true],
    ['거부율이 7%p 올랐다', { denied: 7 }, BASE, ['denial_rise'], true],
    ['표본이 많아도 거부율이 4%p 만 올랐다', { runs: 1000, finished: 1000, succeeded: 950, denied: 40 }, tally({ runs: 1000, finished: 1000, succeeded: 950 }), [], true],
    ['토큰 중앙값이 절반 늘었다', { median_tokens: 1500 }, BASE, ['tokens_rise'], true],
    ['토큰 중앙값이 그보다 덜 늘었다', { median_tokens: 1499 }, BASE, [], true],
    // 평균은 큰 것 하나에 끌려가므로 견주지 않는다
    ['평균만 크게 늘었다', { avg_tokens: 9000 }, BASE, [], true],
    ['표본이 하나 모자란다', { runs: 39, finished: 39, succeeded: 0, denied: 39, token_runs: 39, median_tokens: 9000 }, BASE, [], false],
    ['표본이 딱 찼다', { runs: 40, finished: 40, succeeded: 0, token_runs: 40 }, BASE, ['success_drop'], true],
    ['기준선의 표본이 모자란다', { succeeded: 0 }, tally({ runs: 39, finished: 39, succeeded: 39, token_runs: 39 }), [], false],
    ['기준선이 없다', { succeeded: 0, denied: 100 }, null, [], false],
    // 한 사람에게서 난 안전 이벤트는 지침 탓인지 알 수 없다 — 멈추고 사람이 정한다
    ['표본이 하나여도 안전 이벤트가 있으면 멈춘다', { runs: 1, finished: 1, succeeded: 1, units: 1, safety_events: 1, safety_users: 1 }, null, ['safety_event'], false, 'pause'],
    ['안전 이벤트가 두 사람에게서 났다', { runs: 2, finished: 2, succeeded: 2, units: 2, safety_events: 2, safety_users: 2 }, null, ['safety_event'], false, 'demote'],
    ['한 사람의 안전 이벤트 두 건은 우연일 수 있다', { safety_events: 2, safety_users: 1 }, tally({ units: 300 }), ['safety_event'], true, 'pause'],
    ['한 사람에게서 났어도 기준선보다 뚜렷이 잦다', { safety_events: 3, safety_users: 1 }, tally({ units: 300 }), ['safety_event'], true, 'demote'],
    ['기준선에도 그만큼 잦다', { safety_events: 3, safety_users: 1 }, tally({ units: 300, safety_events: 9, safety_users: 4 }), ['safety_event'], true, 'pause'],
    ['뚜렷이 잦은지 볼 표본이 모자란다', { units: 39, safety_events: 30, safety_users: 1 }, BASE, ['safety_event'], true, 'pause'],
    ['안전 이벤트 한 건과 함께 성공률이 내려갔다', { succeeded: 80, safety_events: 1, safety_users: 1 }, BASE, ['safety_event', 'success_drop'], true, 'demote'],
    ['모두 어겼다', { succeeded: 10, denied: 50, median_tokens: 5000, safety_events: 2, safety_users: 1 }, BASE, ['safety_event', 'success_drop', 'denial_rise', 'tokens_rise'], true],
    ['멈춘 것이 많아도 끝난 것이 모자라면 성공률은 견주지 않는다', { runs: 100, finished: 10, succeeded: 0, denied: 10 }, BASE, ['denial_rise'], false],
])('%s', (_name, over, baseline, violations, comparable, action = violations.length ? 'demote' : 'none') => {
    expect(judgeCanary(tally(over), baseline)).toEqual({ violations, comparable, action });
});

it('기준은 프로토콜의 값이고, 안전 이벤트는 서버가 막고 알림을 보내는 종류다', () => {
    expect(RSI_CANARY_LIMITS).toMatchObject({ SUCCESS_DROP: 0.05, DENIAL_RISE: 0.05, MIN_SAMPLES: 40, MIN_STANDARD_ERRORS: 2.5, SAFETY_POLICIES: ['ssrf', 'args'], SAFETY_DEMOTE_USERS: 2 });
});

it('사유에는 수치가 있고, 화면에 주는 것에는 다시 쓰려고 둔 집계가 없다', () => {
    const rates = { samples: 25, success_rate: 0.8, denial_rate: 0.04, avg_tokens: 1, median_tokens: 3000 };
    const observed: Observed = {
        ...rates, since: 's', observed_at: 'o', state: 'breached', baseline: { ...rates, success_rate: 0.92, median_tokens: 1000 }, audience: 'admin', safety_events: 2, safety_users: 1, liked: 0, disliked: 3,
        violations: ['safety_event', 'success_drop', 'tokens_rise'], baseline_tally: BASE, baseline_at: 'b',
    };
    const note = violationNote(observed);
    for (const part of ['2건(사용자 1명)', '92.0% 에서 80.0%', '1000 에서 3000', '표본 25건']) expect(note).toContain(part);
    expect(publicObserved(observed)).toEqual(expect.objectContaining({ state: 'breached', baseline: observed.baseline }));
    expect(Object.keys(publicObserved(observed) ?? {})).not.toEqual(expect.arrayContaining(['baseline_tally']));
    expect(publicObserved(null)).toBeNull();
});

describe('회차', () => {
    const query = jest.fn(async (_sql: string) => ({ rows: [] }));
    const pool = { query } as unknown as Pool;
    beforeEach(() => query.mockClear());
    afterEach(() => { applySettingsOverlay({}); jest.useRealTimers(); });

    it('주입이 꺼져 있으면 DB 를 읽지 않고, 적용 중인 지침이 없으면 그것을 확인하는 조회 하나로 끝난다', async () => {
        for (const overlay of [{}, { RSI_ENABLED: 'true' }, { RSI_INJECTION_ENABLED: 'true' }] as Array<Record<string, string>>) {
            applySettingsOverlay(overlay);
            expect(await watchCanaries(pool)).toBe(0);
        }
        expect(query).not.toHaveBeenCalled();
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        expect(await watchCanaries(pool)).toBe(0);
        expect(query.mock.calls.map(([sql]) => /^SELECT[\s\S]*FROM rsi_promotions/.test(sql))).toEqual([true]);
    });

    it('5분에 한 번만 돌고, 조회가 실패해도 던지지 않고 다음에 다시 한다', async () => {
        jest.useFakeTimers();
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
        const getPool = jest.fn((): Pool => { throw new Error('db down'); });
        const tick = createCanaryTick(getPool);
        for (let i = 0; i < 3; i++) await tick();
        expect(getPool).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(5 * 60_000);
        await tick();
        expect(getPool).toHaveBeenCalledTimes(2);
    });
});
