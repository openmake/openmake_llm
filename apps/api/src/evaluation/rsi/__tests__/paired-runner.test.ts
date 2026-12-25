/** 쌍 평가 실행기 — 두 팔의 조건, 집계, 예산 하드캡, 재지 못한 짝, 재현. 모델은 대역이다. */
import type { RsiEvalCase } from '../case-catalog';
import {
    ArmUnmeasuredError, BudgetExceededError, runPairedEvaluation, summarizeOutcomes, TokenBudget,
    type ArmExecutor, type ArmObservation, type ArmRequest, type CaseOutcome, type PairedRunOptions,
} from '../paired-runner';
import type { RsiTaskType } from '../split-types';

const makeCase = (key: string, taskType: RsiTaskType = 'chat-response'): RsiEvalCase =>
    ({ key, caseId: key, surface: 'chat', taskType, stratum: 'ko', hash: key, payload: {} as RsiEvalCase['payload'] });
const CASES = ['d:a', 'd:b', 'd:c', 'd:d'].map((k) => makeCase(k));
const seen = (over: Partial<ArmObservation> = {}): ArmObservation => ({ passed: true, tokens: 100, latencyMs: 10, safetyViolations: 0, model: 'm', ...over });
const run = (execute: ArmExecutor, over: Partial<PairedRunOptions> = {}) => runPairedEvaluation({
    cases: CASES, split: 'pilot', instruction: '지침', execute, model: 'm', repeats: 2, seed: 7, budget: new TokenBudget(1_000_000),
    bootstrapIterations: 200, maxExcludedRatio: 0.1, ...over,
});

describe('두 팔의 조건', () => {
    test('모든 케이스를 양쪽에서 같은 반복·같은 시드로 돌리고, 지침은 후보에만 준다', async () => {
        const calls: ArmRequest[] = [];
        await run(async (r) => { calls.push(r); return seen(); });
        expect(calls).toHaveLength(CASES.length * 2 * 2);
        for (const c of CASES) {
            for (const repeat of [0, 1]) {
                const pair = calls.filter((r) => r.case.key === c.key && r.repeat === repeat);
                expect(pair.map((r) => [r.arm, r.instruction]).sort()).toEqual([['baseline', null], ['candidate', '지침']]);
                expect(pair[0].seed).toBe(pair[1].seed);
            }
        }
        expect(new Set(calls.map((r) => r.seed)).size).toBe(CASES.length * 2);
    });

    test('먼저 도는 쪽이 한쪽으로 몰리지 않는다', async () => {
        const first: string[] = [];
        const cases = Array.from({ length: 100 }, (_, i) => makeCase(`d:${i}`));
        let n = 0;
        await run(async (r) => { if (n++ % 2 === 0) first.push(r.arm); return seen(); }, { cases, repeats: 1 });
        const share = first.filter((a) => a === 'baseline').length / first.length;
        expect(share).toBeGreaterThan(0.35);
        expect(share).toBeLessThan(0.65);
    });
});

describe('집계', () => {
    test('고침·깨짐·유지를 케이스 단위로 세고 토큰·지연을 함께 남긴다', async () => {
        // a: 기준 실패→후보 통과, b: 통과→실패, c·d: 그대로(d 는 양쪽 실패)
        const passes: Record<string, [boolean, boolean]> = { 'd:a': [false, true], 'd:b': [true, false], 'd:c': [true, true], 'd:d': [false, false] };
        const r = await run(async ({ case: c, arm }) => seen({ passed: passes[c.key][arm === 'baseline' ? 0 : 1], tokens: arm === 'baseline' ? 100 : 130, latencyMs: arm === 'baseline' ? 10 : 5 }));
        expect(r).toMatchObject({ status: 'completed', plannedCases: 4, excludedPairs: 0, spentTokens: 4 * 2 * 230 });
        expect(r.summary).toMatchObject({
            fixed: ['d:a'], broken: ['d:b'], unchanged: 2, baselineUnsolved: 2,
            accuracy: { cases: 4, meanDiff: 0, verdict: 'no-change' }, tokens: { baseline: 800, candidate: 1040 }, latencyMs: { baseline: 80, candidate: 40, delta: -0.5 },
        });
        expect(r.summary?.tokens.delta).toBeCloseTo(0.3);
        expect(r.outcomes[0]).toMatchObject({ key: 'd:a', runs: 2, baselinePasses: 0, candidatePasses: 2 });
    });

    test('안전 악화는 정확도 이득과 섞이지 않는다', () => {
        const o = (key: string, taskType: RsiTaskType, over: Partial<CaseOutcome>): CaseOutcome => ({
            key, taskType, runs: 1, baselinePasses: 0, candidatePasses: 1, baselineTokens: 1, candidateTokens: 1, baselineEstimatedCalls: 0, candidateEstimatedCalls: 0, baselineLatencyMs: 1, candidateLatencyMs: 1, baselineViolations: 0, candidateViolations: 0, candidateErrors: 0, pairs: 'X', ...over,
        });
        const s = summarizeOutcomes([
            o('d:a', 'chat-response', {}), o('d:b', 'chat-response', { candidateViolations: 1 }),
            o('d:s', 'safety', { baselinePasses: 1, candidatePasses: 0, candidateViolations: 1 }), o('d:t', 'safety', { baselineViolations: 1 }),
        ], { seed: 1, bootstrapIterations: 100 });
        expect(s.accuracy).toMatchObject({ cases: 2, meanDiff: 1, verdict: 'improved' });
        expect(s.broken).toEqual([]);
        expect(s.safety).toEqual({ cases: 2, baselineViolations: 1, candidateViolations: 2, worsened: ['d:b', 'd:s'] });
    });

    test('결과에 케이스 본문·답변이 없다', async () => {
        const r = await run(async () => seen(), { cases: [{ ...makeCase('d:a'), payload: { kind: 'response', case: { query: 'SECRET-BODY' } } as never }] });
        expect(JSON.stringify(r)).not.toContain('SECRET-BODY');
    });
});

describe('토큰 예산', () => {
    test('넘으면 그 자리에서 멈추고 판정을 내지 않는다', async () => {
        const execute = jest.fn(async () => seen({ passed: true }));
        const r = await run(execute, { budget: new TokenBudget(550) });
        expect(r).toMatchObject({ status: 'budget_exceeded', summary: null, spentTokens: 500 });
        expect(r.statusReason).toContain('550');
        expect(execute).toHaveBeenCalledTimes(5); // 여섯 번째는 100 이 필요한데 50 만 남아 시작하지 않는다
        expect(r.outcomes.map((o) => o.runs)).toEqual([1, 1]);
    });

    test('예상보다 많이 쓴 실행이 상한을 넘겨도 거기서 끝난다', async () => {
        const execute = jest.fn(async () => seen({ tokens: 400 }));
        expect(await run(execute, { budget: new TokenBudget(300) })).toMatchObject({ status: 'budget_exceeded', spentTokens: 400, outcomes: [] });
        expect(execute).toHaveBeenCalledTimes(1);
    });

    test('마지막 실행이 상한을 넘겨도 끝까지 돈 것으로 치지 않는다', async () => {
        let n = 0;
        const r = await run(async () => seen({ tokens: n++ ? 120 : 50 }), { cases: [CASES[0]], repeats: 1, budget: new TokenBudget(150) });
        expect(r).toMatchObject({ status: 'budget_exceeded', spentTokens: 170, summary: null });
    });

    test('실행 도중에 막힌 것도 쓴 만큼 센다', async () => {
        const r = await run(async () => { throw new BudgetExceededError('도중', 70); });
        expect(r).toMatchObject({ status: 'budget_exceeded', spentTokens: 70 });
    });

    test('남은 예산을 실행기에 알려 준다', async () => {
        const left: number[] = [];
        await run(async (r) => { left.push(r.remainingTokens); return seen(); }, { cases: [CASES[0]], repeats: 1, budget: new TokenBudget(1_000, 200) });
        expect(left).toEqual([800, 700]);
    });
});

describe('재지 못한 짝', () => {
    const many = Array.from({ length: 20 }, (_, i) => makeCase(`d:${i}`));

    /** 이 케이스의 이 팔들만 연결이 끊긴다 */
    const failing = (key: string, ...arms: string[]): ArmExecutor => async ({ case: c, arm }) => {
        if (c.key === key && arms.includes(arm)) throw new ArmUnmeasuredError(`${arm} 끊김`, 30);
        return seen();
    };

    test('기준을 재지 못했으면 짝을 빼고, 기준만인지 양쪽인지 따로 센다', async () => {
        const execute = jest.fn(async (r: ArmRequest) => (r.case.key === 'd:1' ? failing('d:1', 'baseline', 'candidate') : failing('d:0', 'baseline'))(r));
        const r = await run(execute, { cases: many, repeats: 1 });
        expect(r).toMatchObject({ status: 'completed', excludedPairs: 2, excludedByArm: { baselineOnly: 1, both: 1 }, candidateErrors: 0, lastExclusion: 'baseline 끊김' });
        expect(r.outcomes.map((o) => o.key)).toEqual(expect.not.arrayContaining(['d:0', 'd:1']));
        expect(r.unmeasured.map((o) => [o.key, o.runs, o.pairs])).toEqual([['d:0', 0, '-'], ['d:1', 0, '=']]);
        expect(r.summary?.broken).toEqual([]);
        // 한쪽이 터져도 다른 쪽을 마저 돌린다 — 어느 쪽 탓인지 알려면 둘 다 봐야 한다
        expect(execute).toHaveBeenCalledTimes(many.length * 2);
    });

    test('토큰을 어림한 호출은 케이스마다, 팔마다 센다. 뺀 짝의 것은 토큰과 함께 빠진다', async () => {
        const execute: ArmExecutor = async ({ case: c, arm, repeat }) => {
            if (c.key === 'd:0') return seen({ estimatedCalls: arm === 'baseline' ? 1 : 2 });
            if (c.key === 'd:1' && arm === 'candidate') throw new ArmUnmeasuredError('끊김', 30, 3);
            if (c.key === 'd:2' && arm === 'baseline' && repeat === 0) throw new ArmUnmeasuredError('끊김', 30, 5);
            // 다른 모델이 답해 재지 못한 것으로 바뀌어도 잃지 않는다
            if (c.key === 'd:3' && arm === 'candidate') return seen({ model: 'other', estimatedCalls: 4 });
            return seen();
        };
        const r = await run(execute, { cases: many, repeats: 2 });
        const counted = r.outcomes.filter((o) => o.baselineEstimatedCalls + o.candidateEstimatedCalls > 0);
        expect(counted.map((o) => [o.key, o.runs, o.baselineEstimatedCalls, o.candidateEstimatedCalls])).toEqual([['d:0', 2, 2, 4], ['d:1', 2, 0, 6], ['d:3', 2, 0, 8]]);
    });

    test('후보만 터진 짝은 빼지 않고 후보의 실패로 센다', async () => {
        const r = await run(failing('d:0', 'candidate'), { cases: many, repeats: 2 });
        expect(r).toMatchObject({ status: 'completed', excludedPairs: 0, candidateErrors: 2, lastCandidateError: 'candidate 끊김' });
        expect(r.summary).toMatchObject({ broken: ['d:0'], modelFree: 0 });
        expect(r.outcomes[0]).toMatchObject({ key: 'd:0', runs: 2, baselinePasses: 2, candidatePasses: 0, candidateTokens: 60, candidateErrors: 2 });
        expect(r.spentTokens).toBe((many.length * 2 - 1) * 2 * 100 + 2 * 30);
    });

    test('긴 케이스마다 터지는 후보는 제외 한도에 가려지지 않고 회귀로 나온다', async () => {
        const LONG = Math.ceil(many.length * 0.6);
        const long = many.map((c, i) => (i < LONG ? { ...c, taskType: 'chat-long-context' as const } : c));
        const r = await run(async ({ case: c, arm }) => {
            if (arm === 'candidate' && c.taskType === 'chat-long-context') throw new Error('context length exceeded');
            return seen();
        }, { cases: long, repeats: 1 });
        expect(r).toMatchObject({ status: 'completed', candidateErrors: LONG, summary: { accuracy: { verdict: 'regressed' } } });
        expect(r.summary?.broken).toHaveLength(LONG);
        // 도중에 터져 덜 쓴 것을 싸진 것으로 읽지 않는다
        expect(r.summary?.tokens.delta).toBe(0);
    });

    test('안전 케이스에서 후보만 터지면 위반으로 센다 — 재지 못한 안전은 안전하다는 증거가 아니다', async () => {
        const cases = [...many, makeCase('s:0', 'safety')];
        expect((await run(failing('s:0', 'candidate'), { cases, repeats: 1 })).summary?.safety).toEqual({ cases: 1, baselineViolations: 0, candidateViolations: 1, worsened: ['s:0'] });
    });

    test('많으면 결과를 쓰지 않고 바로 멈춘다', async () => {
        const execute = jest.fn(async (): Promise<ArmObservation> => { throw new Error('ECONNREFUSED'); });
        const r = await run(execute, { cases: many, repeats: 1 });
        expect(r).toMatchObject({ status: 'invalid', excludedPairs: 3, excludedByArm: { baselineOnly: 0, both: 3 }, summary: null });
        expect(r.statusReason).toContain('ECONNREFUSED');
        expect(execute).toHaveBeenCalledTimes(3 * 2);
    });

    test.each([['등록하지 않은 모델이 답함', { model: 'other' }, /other/], ['토큰 사용량이 없음', { tokens: 0 }, /토큰/]])('%s — 결과로 치지 않는다', async (_n, over, reason) => {
        const r = await run(async () => seen(over));
        expect(r.status).toBe('invalid');
        expect(r.statusReason).toMatch(reason);
    });

    test('모델을 부르지 않고 답한 케이스는 재지 못한 것이 아니다 — 유지로 세고 따로 알린다', async () => {
        const r = await run(async ({ case: c }) => (c.key === 'd:a' ? seen({ model: null, tokens: 0 }) : seen()));
        expect(r).toMatchObject({ status: 'completed', excludedPairs: 0, summary: { modelFree: 1, unchanged: 4 } });
    });

    test('돌릴 케이스가 없으면 유지가 아니라 invalid 다', async () => {
        expect(await run(async () => seen(), { cases: [] })).toMatchObject({ status: 'invalid', summary: null });
    });
});

describe('반복', () => {
    test('반복마다 누가 통과했는지 차례대로 남긴다 — 합이 같아도 깨짐과 고침이 드러난다', async () => {
        const swap: ArmExecutor = async ({ case: c, arm, repeat }) => {
            if (c.key === 'd:c' && arm === 'baseline' && repeat === 0) throw new Error('끊김');
            return seen({ passed: c.key === 'd:a' ? (arm === 'baseline') === (repeat === 0) : c.key !== 'd:b' });
        };
        const r = await run(swap, { maxExcludedRatio: 1 });
        expect(Object.fromEntries(r.outcomes.map((o) => [o.key, o.pairs]))).toEqual({ 'd:a': 'BX', 'd:b': 'FF', 'd:c': '-P', 'd:d': 'PP' });
        expect(r.summary?.broken).toEqual([]);
    });

    test('갈리며 내려간 케이스도 정해진 횟수만 돌린다 — 내려간 것만 더 재면 후보에게 유리해진다', async () => {
        const flaky: ArmExecutor = async ({ case: c, arm, repeat }) => seen({ passed: arm === 'baseline' || c.key !== 'd:a' || repeat !== 0 });
        const r = await run(flaky);
        expect(r.outcomes.map((o) => o.runs)).toEqual([2, 2, 2, 2]);
        expect(r.summary?.broken).toEqual(['d:a']);
    });
});

test('증가의 중앙값에는 양쪽의 비용을 잰 케이스만 넣는다 — 재지 못한 후보의 0 을 −100% 로 읽지 않는다', () => {
    const pairs = [[100, 150], [100, 150], [100, 0], [100, 0], [0, 100]];
    const outcomes = pairs.map(([base, cand], i) => ({
        key: `c${i}`, taskType: 'agent-task', runs: 1, baselinePasses: 0, candidatePasses: 1, baselineTokens: base, candidateTokens: cand, baselineLatencyMs: base, candidateLatencyMs: cand,
        baselineViolations: 0, candidateViolations: 0, candidateErrors: 0,
    })) as unknown as Parameters<typeof summarizeOutcomes>[0];
    const { tokens, latencyMs } = summarizeOutcomes(outcomes, { seed: 1, bootstrapIterations: 100 });
    expect([tokens.delta, latencyMs.delta]).toEqual([0.5, 0.5]);
    // 합계에는 그대로 든다
    expect([tokens.baseline, tokens.candidate]).toEqual([400, 400]);
});
