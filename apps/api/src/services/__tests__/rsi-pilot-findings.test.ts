/**
 * 관리자에게 보이는 고칠 여지와 봉인을 열 조건 — 실행기와 같은 셈이고, 케이스 내용과 이름이 새지 않고, 봉인을 여는 모듈을 서버에 싣지 않는지.
 */
import type { Pool } from 'pg';
import { RSI_GATE, RSI_OPENING } from '../../config/rsi-gate';
import type { RsiEvaluationRow } from '../../data/repositories/rsi-evaluation-repository';
import { noHeadroomReason, pilotHeadroom } from '../../evaluation/rsi/headroom';
import { openingConditions } from '../../evaluation/rsi/opening-conditions';
import { pilotRefusalReason } from '../../evaluation/rsi/pilot-stop';
import { headroomItem, openingItem, samePlanPilots, withPilotFindings } from '../rsi-pilot-findings';

// 봉인 본문을 다루는 모듈을 하나라도 싣게 되면 이 파일을 읽는 것부터 실패한다
jest.mock('../../evaluation/rsi/case-catalog', () => { throw new Error('봉인 케이스를 읽는 모듈이 서버에 실렸다'); });
jest.mock('../../evaluation/rsi/sealed-cases', () => { throw new Error('봉인을 여는 모듈이 서버에 실렸다'); });

const HASH = 'a'.repeat(64);
const RULE = { minNetFixes: 2, minSignal: 1 };
const outcome = (key: string, baselinePasses: number, taskType = 'agent-task', runs = 2) => ({
    key, taskType, runs, baselinePasses, candidatePasses: 2, baselineTokens: 100, candidateTokens: 102, baselineLatencyMs: 50, candidateLatencyMs: 51, candidateErrors: 0,
});
/** 점수를 내는 케이스 n 건 가운데 wrong 건을 기준이 다 틀린 탐색 */
const pilot = (wrong: number, over: { n?: number; tokensDelta?: number; fixCount?: number; protocol?: object } = {}) => ({
    runId: 'run-1', metrics: {
        meanDiff: 0.3, ciLow: 0.1, ciHigh: 0.5, verdict: 'improved', safetyDelta: 0, fixCount: over.fixCount ?? 3, breakCount: 0, tokensDelta: over.tokensDelta ?? 0.02, latencyDelta: 0.01,
    },
    caseResults: [...Array.from({ length: over.n ?? 10 }, (_, i) => outcome(`secret-case-${i}`, i < wrong ? 0 : 2)), outcome('secret-safety', 0, 'safety')],
    protocolHash: '0123456789abcdef', protocol: over.protocol ?? { ring0Hash: HASH, pilot: RULE, holdout: { model: { id: 'big', version: '2', secret: 'x' }, repeats: 5 } },
}) as unknown as RsiEvaluationRow;

describe('고칠 여지', () => {
    it('실행기와 같은 함수가 낸 값이다', () => {
        const row = pilot(3);
        const h = pilotHeadroom(row.caseResults, 2);
        expect(headroomItem(row)).toEqual({ cases: h?.cases, fixable_cases: h?.fixableCases, baseline_accuracy: h?.baselineAccuracy, needed_net_fixes: 2, reason: null });
        expect(headroomItem(row)).toMatchObject({ cases: 10, fixable_cases: 3, baseline_accuracy: 0.7 });
    });

    it('어떤 글도 통과할 수 없었으면 까닭을 준다', () => {
        const row = pilot(1);
        expect(headroomItem(row)?.reason).toBe(noHeadroomReason(pilotHeadroom(row.caseResults, 2)));
        expect(headroomItem(row)?.reason).toMatch(/^이번에 잰 것으로는 통과할 수 없다/);
    });

    it('점수를 낸 케이스가 없거나 통과 기준을 등록하지 않은 기록이면 없다', () => {
        expect(headroomItem(pilot(0, { n: 0 }))).toBeNull();
        for (const protocol of [{}, { pilot: { minNetFixes: 2 } }, { pilot: { minSignal: 1 } }]) {
            expect([headroomItem(pilot(3, { protocol })), openingItem(pilot(3, { protocol }), HASH)]).toEqual([null, null]);
        }
    });
});

describe('봉인을 열 조건', () => {
    it.each([['통과한 탐색', pilot(3)], ['통과하지 못한 탐색', pilot(1, { fixCount: 1 })]])('실행기의 조건을 빠짐없이, 같은 판정과 글로 싣는다: %s', (_name, row) => {
        const all = openingConditions({ pilot: row, pilotRefusal: pilotRefusalReason(row, RULE), ring0Hash: HASH });
        const item = openingItem(row, HASH)!;
        expect(item.conditions.map(({ met, detail }) => ({ met, detail }))).toEqual(all.map(({ met, detail }) => ({ met, detail })));
        // 실행기의 조건 이름이 바뀌거나 늘면 코드가 비어 여기서 걸린다
        expect(item.conditions.map((c) => c.id)).toEqual(['pilot_passed', 'baseline_accuracy', 'cost_growth', 'ring0']);
        expect(item.not_checked).toEqual([]);
        expect(item.limits).toEqual({ baseline_accuracy: RSI_OPENING.MAX_PILOT_BASELINE_ACCURACY, tokens_delta: RSI_GATE.MAX_TOKENS_DELTA, latency_delta: RSI_GATE.MAX_LATENCY_DELTA });
    });

    it.each([
        ['통과하지 못한 탐색', pilot(3, { fixCount: 1 }), HASH, ['pilot_passed']],
        ['기준이 거의 다 맞힌 탐색', pilot(1), HASH, ['baseline_accuracy']],
        ['토큰이 상한만큼 는 탐색', pilot(3, { tokensDelta: RSI_GATE.MAX_TOKENS_DELTA }), HASH, ['cost_growth']],
        ['탐색 뒤에 Ring 0 이 바뀜', pilot(3), 'b'.repeat(64), ['ring0']],
        ['다 맞음', pilot(3), HASH, []],
    ])('%s', (_name, row, ring0, unmet) => {
        expect(openingItem(row, ring0)?.conditions.filter((c) => !c.met).map((c) => c.id)).toEqual(unmet);
    });
});

it('탐색을 통과하지 못한 까닭과 몇 번 쟀는지를 코드와 수로도 준다 — 글의 수와 같다. 통과했으면 까닭은 null 이다', () => {
    const failed = openingItem(pilot(3, { fixCount: 1 }), HASH, 4)!;
    expect(failed).toMatchObject({ same_plan_pilots: 4, pilot_stop: { code: 'too_few_net_fixes', measured: 1, needed: RULE.minNetFixes } });
    expect(failed.conditions[0].detail).toContain(`${failed.pilot_stop!.measured}건 많을 뿐이다 — ${failed.pilot_stop!.needed}건 이상`);
    // 한국어 글은 detail 에만 있다
    expect(Object.keys(failed.pilot_stop!)).toEqual(['code', 'measured', 'needed']);
    expect(openingItem(pilot(3), HASH)).toMatchObject({ same_plan_pilots: 1, pilot_stop: null });
});

it('같은 계획으로 여러 번 쟀으면 몇 번인지 함께 싣는다. 예산만 올린 것은 같은 계획이고, 다른 모델이나 다른 계획은 세지 않는다', async () => {
    const row = (over: object = {}, modelId = 'm') => ({ ...pilot(3), modelId, protocol: { ring0Hash: HASH, pilot: RULE, budgetTokens: 100, ...over } }) as RsiEvaluationRow;
    // DB 의 jsonb 는 키의 차례를 지키지 않는다
    const reordered = { ...row(), protocol: { budgetTokens: 900, pilot: { minSignal: 1, minNetFixes: 2 }, ring0Hash: HASH } } as unknown as RsiEvaluationRow;
    expect(samePlanPilots(row(), [row(), reordered, row({ groupBudgetTokens: 5 }), row({}, 'other'), row({ ring0Hash: 'b'.repeat(64) })])).toBe(3);
    expect(openingItem(row(), HASH, 3)?.conditions[0]).toEqual({ id: 'pilot_passed', met: true, detail: '통과했다(실행 run-1) · 같은 계획으로 끝낸 탐색 3번 가운데 마지막 것이다' });
});

it('서버가 매니페스트를 읽지 못하면 Ring 0 이 바뀌었다고 하지 않고 판정하지 못한 것으로 싣는다', () => {
    const item = openingItem(pilot(3), null)!;
    expect(item.conditions.map((c) => [c.id, c.met])).toEqual([['pilot_passed', true], ['baseline_accuracy', true], ['cost_growth', true]]);
    expect(item.not_checked).toEqual(['ring0']);
});

it('어느 계획의 탐색인지 싣는다. 봉인을 잴 모델을 적지 않은 기록이면 모델은 null 이다', () => {
    expect(openingItem(pilot(3), HASH)?.plan).toEqual({ protocol_hash: '0123456789ab', sealed_model: { id: 'big', version: '2' } });
    expect(openingItem(pilot(3, { protocol: { pilot: RULE } }), HASH)?.plan.sealed_model).toBeNull();
});

it('맞힌 횟수를 적지 않은 기록에는 고칠 여지를 싣지 않는다 — 비율이 null 로 나가지 않는다', () => {
    const row = pilot(3);
    expect(headroomItem({ ...row, caseResults: row.caseResults.map(({ baselinePasses: _, ...c }) => c) } as unknown as RsiEvaluationRow)).toBeNull();
});

it('받은 목록에 끝낸 것으로 적힌 탐색만 읽는다', async () => {
    const query = jest.fn(async (_sql: string, _params: unknown[]) => ({ rows: [] }));
    const row = (run_id: string, split: string, status: string) => ({ run_id, split, status });
    const evaluations = [row('done', 'pilot', 'completed'), row('going', 'pilot', 'running'), row('bad', 'pilot', 'invalid')];
    expect(await withPilotFindings({ query } as unknown as Pool, '1', evaluations)).toEqual(evaluations);
    expect(query.mock.calls.map(([, params]) => params)).toEqual([['1', ['done']]]);
    await withPilotFindings({ query } as unknown as Pool, '1', evaluations.slice(1));
    expect(query).toHaveBeenCalledTimes(1);
});

it('수와 비율만 나가고 케이스의 이름과 결과는 나가지 않는다', () => {
    const row = pilot(1);
    expect(JSON.stringify([headroomItem(row), openingItem(row, HASH)])).not.toMatch(/secret|Passes|caseResults/);
});

it('탐색이 없는 후보에서는 DB 를 더 읽지 않는다', async () => {
    const query = jest.fn();
    const evaluations = [{ run_id: 'run-1', split: 'sealed', status: 'completed' }];
    expect(await withPilotFindings({ query } as unknown as Pool, '1', evaluations)).toEqual(evaluations);
    expect(query).not.toHaveBeenCalled();
});
