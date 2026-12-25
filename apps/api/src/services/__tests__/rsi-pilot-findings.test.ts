/**
 * 관리자에게 보이는 고칠 여지와 봉인을 열 조건 — 실행기와 같은 셈이고, 케이스 내용과 이름이 새지 않고, 봉인을 여는 모듈을 서버에 싣지 않는지.
 */
import type { Pool } from 'pg';
import { RSI_GATE, RSI_OPENING } from '../../config/rsi-gate';
import type { RsiEvaluationRow } from '../../data/repositories/rsi-evaluation-repository';
import { noHeadroomReason, pilotHeadroom } from '../../evaluation/rsi/headroom';
import { openingConditions } from '../../evaluation/rsi/opening-conditions';
import { pilotRefusalReason } from '../../evaluation/rsi/pilot-stop';
import { headroomItem, openingItem, withPilotFindings } from '../rsi-pilot-findings';

// 봉인 본문을 다루는 모듈을 하나라도 싣게 되면 이 파일을 읽는 것부터 실패한다
jest.mock('../../evaluation/rsi/case-catalog', () => { throw new Error('봉인 케이스를 읽는 모듈이 서버에 실렸다'); });
jest.mock('../../evaluation/rsi/sealed-cases', () => { throw new Error('봉인을 여는 모듈이 서버에 실렸다'); });

const HASH = 'a'.repeat(64);
const RULE = { minNetFixes: 2, minSignal: 1 };
const outcome = (key: string, baselinePasses: number, taskType = 'agent-task', runs = 2) => ({ key, taskType, runs, baselinePasses, candidatePasses: 2 });
/** 점수를 내는 케이스 n 건 가운데 wrong 건을 기준이 다 틀린 탐색 */
const pilot = (wrong: number, over: { n?: number; tokensDelta?: number; fixCount?: number; protocol?: object } = {}) => ({
    runId: 'run-1', metrics: {
        meanDiff: 0.3, ciLow: 0.1, ciHigh: 0.5, verdict: 'improved', safetyDelta: 0, fixCount: over.fixCount ?? 3, breakCount: 0, tokensDelta: over.tokensDelta ?? 0.02, latencyDelta: 0.01,
    },
    caseResults: [...Array.from({ length: over.n ?? 10 }, (_, i) => outcome(`secret-case-${i}`, i < wrong ? 0 : 2)), outcome('secret-safety', 0, 'safety')],
    protocol: over.protocol ?? { ring0Hash: HASH, pilot: RULE },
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
        ['지금 Ring 0 을 모름', pilot(3), null, ['ring0']],
        ['다 맞음', pilot(3), HASH, []],
    ])('%s', (_name, row, ring0, unmet) => {
        expect(openingItem(row, ring0)?.conditions.filter((c) => !c.met).map((c) => c.id)).toEqual(unmet);
    });
});

it('수와 비율만 나가고 케이스의 이름과 결과는 나가지 않는다', () => {
    const row = pilot(1);
    expect(JSON.stringify([headroomItem(row), openingItem(row, HASH)])).not.toMatch(/secret|Passes|caseResults/);
});

it('탐색이 없는 후보에서는 DB 를 더 읽지 않는다', async () => {
    const query = jest.fn();
    const evaluations = [{ run_id: 'run-1', split: 'sealed' }];
    expect(await withPilotFindings({ query } as unknown as Pool, '1', evaluations)).toEqual(evaluations);
    expect(query).not.toHaveBeenCalled();
});
