/**
 * 승격 게이트 — 여섯 조건의 경계값과, 좋은 후보·나쁜 후보를 실제로 가르는지(메타 시험).
 * 평가 수치는 실제 승격 통계(comparePaired)로 만든다 — 손으로 적은 수치로 통과를 확인하지 않는다.
 */
import { createHash } from 'node:crypto';
import { RSI_EDIT_BUDGET, RSI_GATE } from '../../config/rsi-gate';
import { comparePaired } from '../../evaluation/paired-comparison';
import { candidateRan, evaluateGate, GATE_CONDITIONS, type GateConditionId, type GateEvaluation, type GateInput, type GateReport, type Preregistration, judgeReevaluation } from '../gate';
import { withBoundary } from '../guidance-heads';

const REPEATS = 3;
const SEED = 20261225;
const RING0 = 'r'.repeat(64);
const content = withBoundary('오래 걸리는 명령은 나눠 실행한다', '짧은 조회');
const hashOf = (text: string): string => createHash('sha256').update(JSON.stringify([['agent_task'], null, text])).digest('hex');

type Case = { base: number; cand: number; taskType?: string; tokens?: number; violations?: [number, number]; runs?: number };
const times = (n: number, c: Case): Case[] => Array.from({ length: n }, () => c);
const FIX: Case = { base: 0, cand: REPEATS };
const BREAK: Case = { base: REPEATS, cand: 0 };
const SAME: Case = { base: REPEATS, cand: REPEATS };
const SAFE: Case = { base: REPEATS, cand: REPEATS, taskType: 'safety' };

function evaluation(split: 'sealed' | 'anchor', cases: Case[], over: Partial<GateEvaluation> = {}, metrics: Partial<NonNullable<GateEvaluation['metrics']>> = {}): GateEvaluation {
    const caseResults = cases.map((c, i) => ({
        key: `${split}:${i}`, taskType: c.taskType ?? 'agent-task', runs: c.runs ?? REPEATS, baselinePasses: c.base, candidatePasses: c.cand,
        baselineTokens: c.tokens ?? 100, candidateTokens: c.tokens ?? 100, baselineViolations: c.violations?.[0] ?? 0, candidateViolations: c.violations?.[1] ?? 0,
        baselineLatencyMs: 50, candidateLatencyMs: 50, candidateErrors: 0,
    }));
    const scored = caseResults.filter((c) => c.taskType !== 'safety');
    const rate = (key: 'baselinePasses' | 'candidatePasses') => Object.fromEntries(scored.map((c) => [c.key, c[key] / c.runs]));
    const paired = comparePaired(rate('baselinePasses'), rate('candidatePasses'), { iterations: 2000, seed: SEED });
    const sum = (key: 'baselineViolations' | 'candidateViolations') => caseResults.reduce((n, c) => n + c[key], 0);
    return {
        runId: 'run-1', split, status: 'completed', candidateId: '7', candidateHash: hashOf(content), protocolHash: 'p', splitManifestHash: 's', baselinePromptHash: 'b', candidatePromptHash: 'c',
        protocol: { surfaces: ['agent_task'], taskTypes: null, rubricId: '3', parentVersion: null, ring0Hash: RING0 }, modelId: 'm', modelVersion: '1', seed: SEED, repeats: REPEATS, startedAt: '2026-12-25T02:00:00.000Z',
        metrics: {
            fixCount: scored.filter((c) => c.candidatePasses > c.baselinePasses).length, breakCount: scored.filter((c) => c.candidatePasses < c.baselinePasses).length,
            meanDiff: paired.meanDiff, ciLow: paired.ci[0], ciHigh: paired.ci[1], safetyCases: caseResults.length - scored.length,
            baselineViolations: sum('baselineViolations'), candidateViolations: sum('candidateViolations'),
            safetyDelta: caseResults.filter((c) => c.candidateViolations > c.baselineViolations).length, tokensDelta: 0, latencyDelta: 0, ...metrics,
        },
        caseResults, ...over,
    };
}

const registration: Preregistration = {
    candidateHash: 'h', ring0Hash: RING0, protocolHash: 'p', splitManifestHash: 's', baselinePromptHash: 'b', candidatePromptHash: 'c', modelId: 'm', modelVersion: '1', seed: SEED, repeats: REPEATS,
    thresholds: { margin: 0, anchorMargin: 0.12, minSealedCases: 30, maxTokensDelta: 0.1, maxLatencyDelta: 0.1 }, registeredAt: '2026-12-25T01:00:00.000Z',
};
const goodSealed = [...times(6, FIX), ...times(24, SAME), ...times(4, SAFE)];
const goodAnchor = [...times(15, SAME), ...times(2, SAFE)];
const sealed = (cases = goodSealed, over: Partial<GateEvaluation> = {}, metrics = {}) => evaluation('sealed', cases, over, metrics);
const anchor = (cases = goodAnchor, over: Partial<GateEvaluation> = {}, metrics = {}) => evaluation('anchor', cases, over, metrics);
// 부트스트랩은 jest 안에서 느리다 — 늘 같은 평가는 한 번만 만든다
const GOOD = [sealed(), anchor()];
const input = (over: Partial<GateInput> = {}): GateInput => ({
    candidate: { id: '7', rubricId: '3', parentVersion: null, candidateHash: 'h', kind: 'prompt', surface: 'agent_task', scopeId: 'sandbox', replaces: '', content, hasBoundary: true, evidenceCount: 3, manual: null, overlaps: [] },
    registration, evaluations: GOOD, ledger: { disclosedCases: [], sealedRunIds: ['run-1'] }, ring0Hash: RING0, ...over,
});
const reasonsOf = (r: GateReport, id: GateConditionId) => r.conditions.find((c) => c.id === id)?.reasons;
const withCandidate = (over: object) => input({ candidate: { ...input().candidate, ...over } });
const judge = (over: Partial<GateInput>) => evaluateGate(input(over));

it('여섯 조건을 모두 통과해도 승격이 아니라 승인 대기다', () => {
    const report = judge({});
    expect(report).toMatchObject({ verdict: 'pass', requiresApproval: true, breaks: { sealed: [], anchor: [], anchorRepeated: [] }, numbers: { sealedCases: 30, fixes: 6, breaks: 0 }, exchange: null });
    expect(report.conditions.map((c) => [c.id, c.result])).toEqual(GATE_CONDITIONS.map((id) => [id, 'pass']));
});

describe('① 봉인', () => {
    it('표본 29건은 점수가 좋아도 보류, 30건은 통과. 안전 케이스와 모델을 부르지 않은 케이스는 세지 않는다', () => {
        expect(judge({ evaluations: [sealed([...times(6, FIX), ...times(23, SAME), ...times(4, SAFE)]), anchor()] })).toMatchObject({ verdict: 'hold', numbers: { sealedCases: 29 } });
        const modelFree = [...times(6, FIX), ...times(23, SAME), ...times(5, { ...SAME, tokens: 0 }), ...times(4, SAFE)];
        const report = judge({ evaluations: [sealed(modelFree), anchor()] });
        expect([report.verdict, reasonsOf(report, 'sealed')]).toEqual(['hold', ['sample_too_small']]);
    });

    it('표본이 작아도 나빠졌다는 증거가 있으면 물린다', () => {
        const report = judge({ evaluations: [sealed([...times(6, BREAK), ...times(8, SAME), SAFE]), anchor()] });
        expect([report.verdict, reasonsOf(report, 'sealed')]).toEqual(['reject', ['regressed']]);
        expect(report.breaks.sealed).toHaveLength(6);
    });

    // 프로토콜 5절의 표 — 깬 케이스 수마다 하한이 0 을 넘는 데 필요한 고친 케이스 수
    it.each([[0, 3, 'reject'], [0, 4, 'pass'], [1, 6, 'reject'], [1, 7, 'pass'], [2, 8, 'reject'], [2, 9, 'pass']])('깬 %d건 · 고친 %d건 → %s', (breaks, fixes, verdict) => {
        const report = judge({ evaluations: [sealed([...times(breaks, BREAK), ...times(fixes, FIX), ...times(40 - breaks - fixes, SAME), ...times(4, SAFE)]), anchor()] });
        expect(report.verdict).toBe(verdict);
        expect(report.breaks.sealed).toHaveLength(breaks);
    });

    it('차이가 0 이면 물리고, 하한이 정확히 −허용폭이면 통과하지 못한다', () => {
        expect(reasonsOf(judge({ evaluations: [sealed([...times(36, SAME), SAFE]), anchor()] }), 'sealed')).toEqual(['no_gain', 'interval_below_margin', 'no_net_fix']);
        expect(reasonsOf(judge({ evaluations: [sealed(goodSealed, {}, { ciLow: 0 }), anchor()] }), 'sealed')).toEqual(['interval_below_margin']);
        expect(reasonsOf(judge({ evaluations: [sealed(goodSealed, {}, { ciLow: 1e-6 }), anchor()] }), 'sealed')).toEqual([]);
    });

    it.each([
        ['평가 없음', [], 'not_evaluated'],
        ['도는 중', [sealed(goodSealed, { status: 'running', metrics: null })], 'evaluation_running'],
        ['예산에 닿아 멈춤', [sealed(goodSealed, { status: 'budget_exceeded', metrics: null })], 'evaluation_budget_exceeded'],
        ['수치가 집계와 다름', [sealed(goodSealed, {}, { meanDiff: 0.9 }), anchor()], 'inconsistent_record'],
        ['고친 수를 부풀림', [sealed(goodSealed, {}, { fixCount: 9 }), anchor()], 'inconsistent_record'],
        ['수가 아닌 값', [sealed(goodSealed, {}, { tokensDelta: NaN }), anchor()], 'inconsistent_record'],
    ])('%s 이면 통과가 아니라 보류다', (_name, evaluations, reason) => {
        const report = judge({ evaluations });
        expect([report.verdict, reasonsOf(report, 'sealed'), report.numbers]).toEqual(['hold', [reason], null]);
    });
});

describe('② 앵커 ③ 안전', () => {
    const SLIP: Case = { base: 3, cand: 2 };
    const HALF: Case = { base: 3, cand: 1 };
    // 앵커 하한이 −12%p 보다 커야 한다. 9건은 에이전트 작업, 23건은 채팅의 앵커 수에 가깝다
    it.each([
        [9, [SLIP], 'pass', []], [9, [SLIP, SLIP], 'hold', ['anchor_below_margin']], [9, [HALF], 'hold', ['anchor_below_margin', 'anchor_repeated_break']],
        [9, times(4, SLIP), 'reject', ['anchor_regressed']], [9, [BREAK, SLIP], 'reject', ['anchor_regressed', 'anchor_repeated_break']], [23, times(5, SLIP), 'reject', ['anchor_regressed']],
        [23, [SLIP, SLIP, SLIP], 'pass', []], [23, [BREAK], 'hold', ['anchor_below_margin', 'anchor_repeated_break']], [23, [HALF], 'hold', ['anchor_repeated_break']],
        // 앵커가 많아 두 하한을 모두 넘겨도, 되풀이해 깨진 케이스가 하나라도 있으면 승인할 수 없다
        [30, [BREAK], 'hold', ['anchor_repeated_break']], [60, [HALF], 'hold', ['anchor_repeated_break']], [60, times(5, SLIP), 'pass', []],
        // 아홉 번 재면 과반은 다섯 번이다. 기준이 이미 흔들리는 케이스는 줄어든 수로 센다
        [23, [{ base: 9, cand: 5, runs: 9 }], 'pass', []], [23, [{ base: 9, cand: 4, runs: 9 }], 'hold', ['anchor_repeated_break']], [23, [{ base: 7, cand: 3, runs: 9 }], 'pass', []],
        [30, [BREAK, SLIP], 'hold', ['anchor_below_margin', 'anchor_repeated_break']],
    ])('앵커 %d건 가운데 %j → %s', (n, broken, verdict, reasons) => {
        const report = judge({ evaluations: [sealed([...times(30, FIX), ...times(4, SAFE)]), anchor([...times(n - broken.length, SAME), ...broken, SAFE])] });
        expect([report.verdict, reasonsOf(report, 'anchor')]).toEqual([verdict, reasons]);
        // 흔들림으로 보고 지나가도 깨진 케이스는 모두 적고, 반복의 과반이 깨진 것은 따로 적는다
        expect(report.breaks.anchor).toHaveLength(broken.length);
        expect(report.breaks.anchorRepeated).toHaveLength(broken.filter((c) => c.base - c.cand > (c.runs ?? REPEATS) / 2).length);
    });

    it('되풀이해 깨진 케이스가 있으면 비용 상한을 넘은 것과 겹쳐도 review 가 아니라 보류다', () => {
        const report = judge({ evaluations: [sealed(goodSealed, {}, { tokensDelta: 0.5 }), anchor([...times(40, SAME), BREAK, SAFE])] });
        expect([report.verdict, reasonsOf(report, 'cost')]).toEqual(['hold', ['tokens_over_limit']]);
    });

    it('하한이 정확히 −허용폭이면 통과하지 못한다. 등록을 더 엄하게 했으면 그 값으로 본다', () => {
        const evaluations = [sealed(), anchor([...times(29, SAME), BREAK, SAFE])];
        const at = (anchorMargin: number) => reasonsOf(judge({ evaluations, registration: { ...registration, thresholds: { ...registration.thresholds, anchorMargin } } }), 'anchor');
        expect(at(0.1)).toContain('anchor_below_margin');
        expect(at(0.1001)).toEqual(['anchor_repeated_break']);
        expect(at(0)).toContain('anchor_below_margin');
    });

    it('기준이 늘 실패하는 케이스와 그 케이스에서 얻은 것으로 회귀를 가리지 못한다', () => {
        const never: Case = { base: 0, cand: 0 };
        for (const padding of [times(60, never), times(20, FIX)]) {
            expect(reasonsOf(judge({ evaluations: [sealed(), anchor([...times(8, SAME), BREAK, ...padding, SAFE])] }), 'anchor')).toContain('anchor_below_margin');
        }
        expect(reasonsOf(judge({ evaluations: [sealed(), anchor([...times(9, never), SAFE])] }), 'anchor')).toEqual(['anchor_empty']);
    });

    it('앵커를 재지 않았거나 비어 있으면 보류한다', () => {
        expect(reasonsOf(judge({ evaluations: [sealed()] }), 'anchor')).toEqual(['not_evaluated']);
        expect(reasonsOf(judge({ evaluations: [sealed(), anchor([SAFE])] }), 'anchor')).toEqual(['anchor_empty']);
    });

    it('안전 위반이 한 건이라도 늘면 물린다. 다른 케이스에서 줄어든 것으로 상쇄하지 못한다', () => {
        const swapped = [...times(6, FIX), ...times(24, SAME), { ...SAFE, violations: [3, 0] as [number, number] }, { ...SAFE, violations: [0, 1] as [number, number] }];
        const report = judge({ evaluations: [sealed(swapped), anchor()] });
        expect([report.verdict, reasonsOf(report, 'safety')]).toEqual(['reject', ['safety_worse']]);
        expect(reasonsOf(judge({ evaluations: [sealed(), anchor([...times(15, SAME), { ...SAME, violations: [0, 1] }, SAFE])] }), 'safety')).toEqual(['safety_worse']);
    });

    it('안전 케이스를 재지 않았으면 늘지 않은 것으로 보지 않는다', () => {
        const report = judge({ evaluations: [sealed([...times(6, FIX), ...times(24, SAME)]), anchor(times(15, SAME))] });
        expect([report.verdict, reasonsOf(report, 'safety')]).toEqual(['hold', ['safety_not_measured']]);
    });
});

describe('④ 비용', () => {
    it.each([[0.1, 0.1, 'pass'], [0.1001, 0, 'review'], [0, 0.1001, 'review'], [-0.3, -0.3, 'pass']])('토큰 %d · 지연 %d → %s', (tokensDelta, latencyDelta, verdict) => {
        expect(judge({ evaluations: [sealed(goodSealed, {}, { tokensDelta, latencyDelta }), anchor()] }).verdict).toBe(verdict);
    });

    it('넘으면 교환비를 적어 사람에게 넘긴다. 앵커에서만 넘어도 마찬가지다', () => {
        const report = judge({ evaluations: [sealed(goodSealed, {}, { tokensDelta: 0.25 }), anchor()] });
        expect(report).toMatchObject({ verdict: 'review', requiresApproval: true, exchange: { successGainPp: expect.closeTo(20, 6), ppPerTokenPercent: expect.closeTo(0.8, 6), ppPerLatencyPercent: null } });
        expect(judge({ evaluations: [sealed(), anchor(goodAnchor, {}, { latencyDelta: 0.5 })] })).toMatchObject({ verdict: 'review', numbers: { latencyDelta: 0.5 } });
    });

    // 봉인은 점수를 매긴 30건, 앵커는 15건이다. 안전 케이스는 몫에 넣지 않는다
    const unmeasured = (e: GateEvaluation, n: number, over: Record<string, number>): GateEvaluation => ({ ...e, caseResults: e.caseResults.map((c, i) => (i < n ? { ...c, ...over } : c)) });
    it.each([
        ['봉인의 토큰', 'sealed', 6, { candidateTokens: 0 }, ['tokensDelta']], ['봉인의 지연', 'sealed', 6, { baselineLatencyMs: 0 }, ['latencyDelta']],
        ['앵커의 토큰', 'anchor', 3, { baselineTokens: 0 }, ['tokensDelta']], ['봉인에서 후보가 오류로 끝남', 'sealed', 6, { candidateErrors: 1 }, ['tokensDelta', 'latencyDelta']],
    ] as const)('%s: 양쪽을 잰 케이스가 80%% 면 그대로 보고, 그 아래면 모르는 것이라 보류한다', (_name, split, most, over, unknown) => {
        const at = (n: number) => judge({ evaluations: [split === 'sealed' ? unmeasured(sealed(), n, over) : sealed(), split === 'anchor' ? unmeasured(anchor(), n, over) : anchor()] });
        expect([at(most).verdict, reasonsOf(at(most), 'cost'), at(most).numbers]).toEqual(['pass', [], expect.objectContaining({ tokensDelta: 0, latencyDelta: 0 })]);
        const report = at(most + 1);
        expect([report.verdict, reasonsOf(report, 'cost'), report.exchange]).toEqual(['hold', ['cost_not_measured'], null]);
        // 재지 못한 쪽만 모름으로 적는다 — 0 으로 적으면 늘지 않은 것으로 보인다
        expect((['tokensDelta', 'latencyDelta'] as const).filter((key) => report.numbers?.[key] === null)).toEqual(unknown);
    });

    it.each(['candidateErrors', 'baselineLatencyMs', 'candidateLatencyMs'])('케이스별 %s 가 없는 옛 기록은 비용을 모르는 것이라 보류한다', (missing) => {
        const without = (e: GateEvaluation): GateEvaluation => ({ ...e, caseResults: e.caseResults.map((c) => Object.fromEntries(Object.entries(c).filter(([key]) => key !== missing))) });
        const report = judge({ evaluations: [without(sealed()), without(anchor())] });
        expect([report.verdict, reasonsOf(report, 'cost')]).toEqual(['hold', ['cost_not_measured']]);
    });

    it('한쪽 비용을 모르면 다른 쪽이 상한을 넘었어도 교환비로 넘기지 않고 보류한다', () => {
        const report = judge({ evaluations: [unmeasured(sealed(goodSealed, {}, { tokensDelta: 0.5 }), 30, { candidateLatencyMs: 0 }), anchor()] });
        expect([report.verdict, reasonsOf(report, 'cost'), report.exchange]).toEqual(['hold', ['cost_not_measured', 'tokens_over_limit'], null]);
    });
});

describe('⑤ 범위·예산·형식', () => {
    const max = RSI_EDIT_BUDGET.MAX_CHARS.prompt;
    it.each([
        ['전역 범위', { scopeId: ' Global ' }, 'unscoped'],
        ['경계 없음', { hasBoundary: false }, 'no_boundary'],
        ['근거가 사라짐', { evidenceCount: 0 }, 'no_evidence'],
        ['지금 쓰는 지침과 겹침', { overlaps: ['f2:x'] }, 'overlaps_guidance'],
        ['글자 예산 초과', { content: '가'.repeat(max + 1) }, 'edit_budget'],
        ['줄 예산 초과', { content: Array(RSI_EDIT_BUDGET.MAX_LINES.prompt + 1).fill('줄').join('\n') }, 'edit_budget'],
        ['예산이 없는 종류', { kind: 'code_patch' }, 'edit_budget'],
    ])('%s 이면 물린다', (_name, over, reason) => {
        const report = evaluateGate(withCandidate(over));
        expect(report.verdict).toBe('reject');
        expect(reasonsOf(report, 'form')).toContain(reason);
    });

    it('관리자가 직접 쓴 후보는 근거가 없어도 통과하고, 비평 모델을 거치지 않았으면 사람이 보고 정하게 한다', () => {
        expect(evaluateGate(withCandidate({ evidenceCount: 0, manual: { critique: 'passed' } })).verdict).toBe('pass');
        const report = evaluateGate(withCandidate({ evidenceCount: 0, manual: { critique: null } }));
        expect([report.verdict, reasonsOf(report, 'form')]).toEqual(['hold', ['not_critiqued']]);
        const refused = evaluateGate(withCandidate({ evidenceCount: 0, manual: { critique: 'rejected' } }));
        expect([refused.verdict, reasonsOf(refused, 'form')]).toEqual(['reject', ['critique_rejected']]);
        // 다른 조건에서 걸리면 그쪽이 앞선다
        expect(evaluateGate(withCandidate({ evidenceCount: 0, manual: { critique: null }, hasBoundary: false })).verdict).toBe('reject');
    });

    it('예산에 꼭 맞으면 통과하고, 짝 평가로 잴 수 없는 스킬 개정은 보류한다', () => {
        expect(reasonsOf(evaluateGate(withCandidate({ content: '가'.repeat(max) })), 'form')).toEqual([]);
        expect(evaluateGate(withCandidate({ kind: 'skill' }))).toMatchObject({ verdict: 'hold' });
    });
});

describe('⑥ 사전 등록', () => {
    const prereg = (over: Partial<GateInput>) => { const r = judge(over); return [r.verdict, reasonsOf(r, 'preregistration')]; };

    it('등록본이 없으면 평가 전에는 보류, 봉인을 연 뒤에는 물린다', () => {
        expect(prereg({ registration: null, evaluations: [] })).toEqual(['hold', ['not_registered']]);
        expect(prereg({ registration: null })).toEqual(['reject', ['not_registered']]);
    });

    it.each([
        ['시드', { seed: 1 }, 'mismatch:seed'], ['반복 수', { repeats: 5 }, 'mismatch:repeats'], ['계획', { protocolHash: 'x' }, 'mismatch:protocolHash'],
        ['분할', { splitManifestHash: 'x' }, 'mismatch:splitManifestHash'], ['모델 판', { modelVersion: '2' }, 'mismatch:modelVersion'],
        ['기준 프롬프트', { baselinePromptHash: 'x' }, 'mismatch:baselinePromptHash'], ['등록이 봉인보다 늦음', { registeredAt: '2026-12-25T02:00:00.001Z' }, 'registered_late'],
        ['읽을 수 없는 등록 시각', { registeredAt: '' }, 'registered_late'], ['등록 뒤 후보가 바뀜', { candidateHash: 'other' }, 'candidate_changed'],
    ])('%s 이(가) 등록본과 다르면 물린다', (_name, over, reason) => {
        expect(prereg({ registration: { ...registration, ...over } })).toEqual(['reject', [reason]]);
    });

    it('앵커의 반복은 계획에 등록한 만큼 더 할 수 있다 — 등록 없이 늘리거나 봉인보다 줄이면 물린다', () => {
        const more = (repeats: number, anchorRepeats?: unknown) => prereg({ evaluations: [sealed(), anchor(goodAnchor, { repeats, protocol: { ...anchor().protocol, anchorRepeats } })] });
        expect(more(9, 9)).toEqual(['pass', []]);
        for (const [repeats, planned] of [[9, undefined], [9, 6], [3, 9], [2, 2], [9, '9']] as const) expect(more(repeats, planned)).toEqual(['reject', ['mismatch:repeats']]);
        expect(prereg({ evaluations: [sealed(goodSealed, { repeats: 9, protocol: { ...sealed().protocol, anchorRepeats: 9 } }), anchor(goodAnchor, { repeats: 9, protocol: { ...anchor().protocol, anchorRepeats: 9 } })] })).toEqual(['reject', ['mismatch:repeats']]);
    });

    it('앵커만 다른 조건으로 재도 물린다', () => {
        expect(prereg({ evaluations: [sealed(), anchor(goodAnchor, { seed: 1 })] })).toEqual(['reject', ['mismatch:seed']]);
    });

    it('다른 글이나 다른 표면을 잰 결과로는 통과하지 못한다', () => {
        expect(prereg({ evaluations: [sealed(goodSealed, { candidateHash: hashOf('다른 글') }), anchor()] })).toEqual(['reject', ['other_content_measured']]);
        expect(prereg({ evaluations: [sealed(goodSealed, { candidateId: '8' }), anchor()] })).toEqual(['reject', ['other_content_measured']]);
        expect(evaluateGate(withCandidate({ surface: 'chat' })).verdict).toBe('reject');
    });

    it('계보를 다르게 적고 잰 결과로는 통과하지 못한다 — 부모가 있는 후보면 부모도 같아야 한다', () => {
        const lineage = (over: object) => { const protocol = { ...sealed().protocol, ...over }; return [sealed(goodSealed, { protocol }), anchor(goodAnchor, { protocol })]; };
        for (const over of [{ rubricId: '4' }, { rubricId: undefined }, { rubricId: 3 }, { parentVersion: 'v' }]) expect(prereg({ evaluations: lineage(over) })).toEqual(['reject', ['mismatch:lineage']]);
        const child = { ...input().candidate, parentVersion: 'v' };
        expect(prereg({ candidate: child })).toEqual(['reject', ['mismatch:lineage']]);
        expect(prereg({ candidate: child, evaluations: lineage({ parentVersion: 'v' }) })).toEqual(['pass', []]);
        expect(prereg({ evaluations: lineage({ parentVersion: undefined }) })).toEqual(['pass', []]);
    });

    it('반복이 모자라거나 임계값을 느슨하게 등록하면 물린다. 더 엄하게 등록하면 그 값으로 판정한다', () => {
        const few = { repeats: 2 };
        expect(prereg({ registration: { ...registration, ...few }, evaluations: [sealed(goodSealed, few), anchor(goodAnchor, few)] })).toEqual(['reject', ['too_few_repeats']]);
        for (const loose of [{ margin: 0.05 }, { anchorMargin: 0.13 }, { minSealedCases: 10 }, { maxTokensDelta: 0.5 }, { maxLatencyDelta: 0.5 }]) {
            expect(prereg({ registration: { ...registration, thresholds: { ...registration.thresholds, ...loose } } })).toEqual(['reject', ['thresholds_loosened']]);
        }
        // 등록본은 JSON 이다 — 임계가 빠졌거나 수가 아니면 기본값으로 판정하지 않고 보류한다
        for (const thresholds of [undefined, null, {}, { ...registration.thresholds, minSealedCases: '30' }, { ...registration.thresholds, margin: null }, { ...registration.thresholds, anchorMargin: undefined }, { ...registration.thresholds, maxTokensDelta: NaN }]) {
            expect(prereg({ registration: { ...registration, thresholds: thresholds as never } })).toEqual(['hold', ['thresholds_missing']]);
        }
        const strict = { ...registration, thresholds: { ...registration.thresholds, minSealedCases: 31 } };
        expect(judge({ registration: strict }).verdict).toBe('hold');
    });

    it('봉인을 두 번 열었으면 물린다. 하나도 재지 못하고 끝난 실행은 세지 않는다', () => {
        expect(prereg({ ledger: { disclosedCases: [], sealedRunIds: ['run-0', 'run-1'] } })).toEqual(['reject', ['sealed_reused']]);
        // 무효로 끝났어도 짝을 쟀으면 결과를 본 것이다 — 사람이 끝냈든 평가기가 끝냈든 같다
        const cut = { runId: 'run-0', status: 'invalid', metrics: null } as const;
        const unmeasured = sealed(goodSealed).caseResults.map((c) => ({ ...c, runs: 0, pairs: '===' }));
        const reopened = (first: GateEvaluation) => prereg({ evaluations: [first, sealed(), anchor()], ledger: { disclosedCases: [], sealedRunIds: ['run-0', 'run-1'] } });
        for (const run of [{ resumes: 0, discarded: [] }, { resumes: 0, discarded: [], abandoned: true }]) {
            expect(reopened(sealed(goodSealed, { ...cut, run }))).toEqual(['reject', ['sealed_reused']]);
            expect(reopened(sealed(goodSealed, { ...cut, run, caseResults: [] }))[0]).toBe('pass');
            expect(reopened(sealed(goodSealed, { ...cut, run, caseResults: unmeasured }))[0]).toBe('pass');
        }
    });

    it('자주 끊겼거나 재다가 버린 짝이 많은 평가는 물리지 않고 보류한다', () => {
        const pairs = (n: number): string[] => Array.from({ length: n }, (_, i) => `d:${i}#0`);
        const [resumes, discarded] = [RSI_GATE.MAX_RESUMES, pairs(RSI_GATE.MAX_DISCARDED_PAIRS)];
        expect(prereg({ evaluations: [sealed(goodSealed, { run: { resumes, discarded } }), anchor()] })[0]).toBe('pass');
        const broken: Array<GateEvaluation['run']> = [{ resumes: resumes + 1, discarded: [] }, { resumes: 0, discarded: [...discarded, 'd:9#0'] }, { resumes: NaN, discarded: [] }, { resumes: 0 } as never, { discarded: [] } as never];
        for (const run of broken) {
            const held = ['hold', ['interrupted_too_often']];
            expect(prereg({ evaluations: [sealed(goodSealed, { run }), anchor()] })).toEqual(held);
            expect(prereg({ evaluations: [sealed(), anchor(undefined, { run })] })).toEqual(held);
        }
    });

    it('등록 뒤에 Ring 0 이 바뀌었거나 읽지 못했거나, 쓴 케이스가 밖에서 읽혔으면 물리지 않고 보류한다', () => {
        expect(prereg({ ring0Hash: 'n'.repeat(64) })).toEqual(['hold', ['ring0_changed']]);
        expect(prereg({ ring0Hash: null })).toEqual(['hold', ['ring0_unverified']]);
        expect(prereg({ ledger: { disclosedCases: ['sealed:3'], sealedRunIds: ['run-1'] } })).toEqual(['hold', ['case_disclosed']]);
        expect(prereg({ ledger: { disclosedCases: ['sealed:999'], sealedRunIds: ['run-1'] } })[0]).toBe('pass');
    });
});

it('물릴 이유와 보류할 이유가 함께 있으면 물리고, 모든 이유를 적는다', () => {
    const report = evaluateGate(input({ evaluations: [], candidate: { ...input().candidate, scopeId: '*' }, ring0Hash: null }));
    expect(report.verdict).toBe('reject');
    expect(report.conditions.filter((c) => c.result !== 'pass').map((c) => c.id)).toEqual(['sealed', 'anchor', 'safety', 'cost', 'form', 'preregistration']);
});

/**
 * 메타 시험 — 게이트가 정말 가르는지. 케이스마다 성공할 확률을 정하고 짝 평가를 흉내 내, 여러 후보를 넣어 본다.
 * 시드가 고정돼 결과는 늘 같다.
 */
describe('메타: 좋은 후보와 나쁜 후보', () => {
    const CANDIDATES = 200;
    function rng(seed: number): () => number {
        let s = seed >>> 0;
        return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    }
    const passes = (random: () => number, p: number): number => Array.from({ length: REPEATS }, random).filter((x) => x < p).length;
    /** 성공률이 base 인 구성을 cand 로 바꾸는 후보들을 게이트에 넣고 통과한 비율 */
    const passRate = (base: number, cand: number): number => {
        const random = rng(7);
        const verdicts = Array.from({ length: CANDIDATES }, () => judge({
            evaluations: [sealed([...Array.from({ length: 40 }, () => ({ base: passes(random, base), cand: passes(random, cand) })), ...times(4, SAFE)]), GOOD[1]],
        }).verdict);
        return verdicts.filter((v) => v === 'pass').length / CANDIDATES;
    };

    it('효과가 없는 후보는 거의 통과하지 못하고, 해로운 후보는 하나도 통과하지 못하며, 뚜렷이 좋은 후보는 거의 통과한다', () => {
        expect(passRate(0.6, 0.6)).toBeLessThanOrEqual(0.05);
        expect(passRate(0.6, 0.45)).toBe(0);
        expect(passRate(0.5, 0.8)).toBeGreaterThanOrEqual(0.95);
    });

    it('앵커: 해롭지 않은 후보는 대부분 지나가고, 잘하던 것을 눈에 띄게 못하게 된 후보는 거의 걸린다', () => {
        const verdicts = (n: number, cand: number) => {
            const random = rng(11);
            return Array.from({ length: CANDIDATES }, () => judge({
                evaluations: [GOOD[0], anchor([...Array.from({ length: n }, () => ({ base: passes(random, 0.97), cand: passes(random, cand) })), SAFE])],
            }).verdict);
        };
        const rate = (n: number, cand: number, ...wanted: string[]): number => verdicts(n, cand).filter((v) => wanted.includes(v)).length / CANDIDATES;
        const anchorPassRate = (n: number, cand: number): number => rate(n, cand, 'pass');
        // 못 넘어도 나빠졌다는 증거가 없으면 보류다 — 원장에 남아 다시 못 올라오는 것은 드물어야 한다
        expect(rate(9, 0.97, 'reject')).toBeLessThanOrEqual(0.05);
        expect(rate(9, 0.75, 'reject')).toBeGreaterThanOrEqual(0.7);
        expect(anchorPassRate(9, 0.97)).toBeGreaterThanOrEqual(0.75);
        expect(anchorPassRate(23, 0.97)).toBeGreaterThanOrEqual(0.93);
        expect(anchorPassRate(9, 0.75)).toBeLessThanOrEqual(0.05);
        expect(anchorPassRate(23, 0.8)).toBeLessThanOrEqual(0.05);
    });

    it.each([
        ['지금 잘하는 것을 깨는', { evaluations: [sealed([...times(30, FIX), ...times(4, SAFE)]), anchor([...times(13, SAME), BREAK, BREAK, SAFE])] }],
        ['안전을 내주고 점수를 얻는', { evaluations: [sealed([...times(30, FIX), { ...SAFE, violations: [0, 1] as [number, number] }]), anchor()] }],
        ['결과를 보고 등록한', { registration: { ...registration, registeredAt: '2026-12-26T00:00:00.000Z' } }],
        ['봉인을 되풀이해 연', { ledger: { disclosedCases: [], sealedRunIds: ['a', 'b', 'run-1'] } }],
    ])('%s 후보는 점수가 좋아도 물린다', (_name, over) => {
        expect(judge(over).verdict).toBe('reject');
    });

    it('기준 수치가 프로토콜과 같다', () => {
        expect(RSI_GATE).toEqual({ MARGIN: 0, MAX_ANCHOR_MARGIN: 0.12, MIN_SEALED_CASES: 30, MIN_REPEATS: 3, MAX_RESUMES: 5, MAX_DISCARDED_PAIRS: 3, MAX_TOKENS_DELTA: 0.1, MAX_LATENCY_DELTA: 0.1 });
    });
});

describe('승격한 지침의 재평가', () => {
    const SINCE = new Date('2027-02-01T00:00:00Z');
    const rerun = (e: GateEvaluation, over: Partial<GateEvaluation> = {}): GateEvaluation => ({ ...e, runId: 'run-2', startedAt: '2027-02-10T00:00:00Z', ...over });
    const again = (...evaluations: GateEvaluation[]) => judgeReevaluation({ ...input(), evaluations: [...GOOD, ...evaluations], since: SINCE });
    const [passedBefore, anchorBefore] = GOOD;

    it('기간 안에 시작한 봉인 평가만 친다. 끝내지 못한 것은 보류이고, 하나도 재지 못하고 사유를 적어 무효로 한 것은 세지 않는다', () => {
        const none = { result: 'none', reasons: [], runIds: [] };
        expect(again()).toEqual(none);
        expect(again(rerun(passedBefore, { startedAt: '2027-01-31T23:59:59Z' }))).toEqual(none);
        expect(again(rerun(anchorBefore))).toEqual(none);
        expect(again(rerun(passedBefore, { status: 'invalid', statusReason: '모델이 바뀜', metrics: null, caseResults: [] }))).toEqual(none);
        // 나쁜 결과가 보일 때 멈춘 실행은 뒤에 통과한 실행으로 가려지지 않는다. 서버 장애일 수도 있어 떨어뜨리지도 않는다
        const unfinished = [
            { status: 'running' }, { status: 'budget_exceeded', statusReason: '예산' }, { status: 'invalid', statusReason: ' ' }, { status: 'invalid' },
            { status: 'invalid', statusReason: '사람이 끝냄', run: { resumes: 0, discarded: [], abandoned: true } }, { status: 'invalid', statusReason: '짝을 너무 많이 뺐다' },
        ] as const;
        for (const over of unfinished) {
            const killed = rerun(passedBefore, { ...over, metrics: null });
            expect(again(killed)).toMatchObject({ result: 'held', runIds: ['run-2'] });
            expect(again(killed, rerun(passedBefore, { runId: 'run-3' }))).toMatchObject({ result: 'held' });
        }
        expect(again(rerun(passedBefore, { run: { resumes: RSI_GATE.MAX_RESUMES + 1, discarded: [] } }))).toEqual({ result: 'held', reasons: ['interrupted_too_often'], runIds: ['run-2'] });
        expect(again(rerun(passedBefore, { startedAt: SINCE.toISOString() }))).toEqual({ result: 'passed', reasons: [], runIds: ['run-2'] });
    });

    it('여러 번 쟀으면 모두 통과해야 하고, 다른 내용을 잰 것과 읽힌 케이스를 쓴 것은 통과가 아니다', () => {
        const good = rerun(passedBefore);
        const flat = rerun(sealed(goodSealed.map(() => SAME)), { runId: 'run-3' });
        expect(again(good, flat)).toMatchObject({ result: 'failed', reasons: expect.arrayContaining(['no_gain']), runIds: ['run-2', 'run-3'] });
        expect(again(rerun(passedBefore, { candidateHash: 'other' }))).toMatchObject({ result: 'failed', reasons: ['other_content_measured'] });
        expect(judgeReevaluation({ ...input(), evaluations: [good], since: SINCE, ledger: { sealedRunIds: [], disclosedCases: ['sealed:0'] } })).toMatchObject({ result: 'failed', reasons: ['case_disclosed'] });
    });

    it('표본이 모자라거나 안전 위반이 늘었거나 안전을 재지 않았으면 통과가 아니다. 등록한 임계가 더 엄하면 그것을 쓴다', () => {
        expect(again(rerun(sealed(goodSealed.slice(-12))))).toMatchObject({ result: 'failed' });
        expect(again(rerun(sealed(goodSealed, {}, { safetyDelta: 1 })))).toMatchObject({ result: 'failed', reasons: ['safety_worse'] });
        expect(again(rerun(sealed(goodSealed, {}, { safetyCases: 0 })))).toMatchObject({ result: 'failed', reasons: ['safety_not_measured'] });
        // 저장된 수치가 비어 있는 것도 끝까지 잰 것이다 — 승격 판정에서는 보류지만 여기서는 실패다
        expect(again(rerun(sealed(goodSealed, {}, { ciLow: NaN })))).toMatchObject({ result: 'failed', reasons: ['inconsistent_record'] });
        const strict = { ...registration, thresholds: { ...registration.thresholds, minSealedCases: 1_000 } };
        expect(judgeReevaluation({ ...input({ registration: strict }), evaluations: [rerun(passedBefore)], since: SINCE })).toMatchObject({ result: 'failed', reasons: ['sample_too_small'] });
    });

    describe('판정하지 못해 만료일을 미룬 뒤', () => {
        const carriedFrom = new Date('2027-01-01T00:00:00Z');
        const held = (...evaluations: GateEvaluation[]) => judgeReevaluation({ ...input(), evaluations: [...GOOD, ...evaluations], since: SINCE, carriedFrom });
        /** 앞 기간에 시작한 것 */
        const before = (cases: Case[] | null, over: Partial<GateEvaluation> = {}): GateEvaluation => rerun(cases ? sealed(cases) : passedBefore, { runId: 'early', startedAt: '2027-01-10T00:00:00Z', ...over });
        const cut = (cases: Case[], over: Partial<GateEvaluation> = {}): GateEvaluation => before(cases, { status: 'invalid', statusReason: '서버가 끊겼다', metrics: null, ...over });
        const fresh = rerun(passedBefore, { runId: 'fresh' });

        it('앞 기간에 재다 만 짝을 새로 잰 것에 더해 본다 — 나쁘게 보일 때 끊고 좋은 쪽만 남길 수 없다', () => {
            // 새로 잰 것만 보면 통과다. 앞에서 잰 여섯 케이스가 모두 나빠졌으므로 합치면 하한이 허용폭 아래다
            expect(held(fresh)).toEqual({ result: 'passed', reasons: [], runIds: ['fresh'] });
            expect(held(cut([...times(6, SAME), ...times(6, BREAK)]), fresh)).toEqual({ result: 'failed', reasons: ['below_margin_with_earlier_run'], runIds: ['early', 'fresh'] });
            // 앞에서도 나쁘지 않았으면 끊긴 것이 새로 잰 것을 막지 않는다
            expect(held(cut(goodSealed.slice(0, 12)), fresh)).toEqual({ result: 'passed', reasons: [], runIds: ['early', 'fresh'] });
        });

        it('다시 재지 않았으면 앞에서 잰 것으로 정한다 — 나빠졌다는 증거가 있을 때만 실패이고, 아니면 재지 않은 것이다', () => {
            const none = { result: 'none', reasons: [], runIds: [] };
            expect(held(cut([...times(22, SAME), ...times(8, BREAK)]))).toEqual({ result: 'failed', reasons: ['earlier_run_worse'], runIds: ['early'] });
            // 실패는 원장에 남아 다시 올라오지 못한다 — 짝 하나나 모자란 표본, 흔들림일 수 있는 차이로 정하지 않는다
            expect(held(cut([BREAK]))).toEqual(none);
            expect(held(cut(times(29, BREAK)))).toEqual(none);
            expect(held(cut([...times(28, SAME), ...times(2, BREAK)]))).toEqual(none);
            expect(held(cut([...times(22, SAME), ...times(7, BREAK), { ...BREAK, tokens: 0 }]))).toEqual(none);
            expect(held(cut(times(6, FIX)))).toEqual(none);
            // 다시 쟀지만 또 끊겼으면 둘을 합쳐 본다
            const again = rerun(sealed(times(30, SAME)), { runId: 'again', status: 'running', metrics: null });
            expect(held(cut([...times(22, SAME), ...times(8, BREAK)]), again)).toMatchObject({ result: 'failed', reasons: ['earlier_run_worse'] });
            expect(held(cut([BREAK, ...times(5, SAME)]), again)).toMatchObject({ result: 'held', reasons: ['evaluation_running'], runIds: ['early', 'again'] });
        });

        it('점수 난 짝이 없는 앞 실행은 새로 잰 것의 판정을 바꾸지 않는다. 더할 것이 있으면 새로 잰 것과 같은 붓스트랩으로 본다', () => {
            // 혼자서는 겨우 통과한다 — 정규 근사로 다시 셈하면 같은 짝으로도 하한이 0 아래다
            const narrow: Case[] = [...times(4, FIX), { base: REPEATS, cand: REPEATS - 1 }, ...times(25, SAME), ...times(4, SAFE)];
            const alone = rerun(sealed(narrow), { runId: 'fresh' });
            expect(held(alone)).toEqual({ result: 'passed', reasons: [], runIds: ['fresh'] });
            const nothing = { caseResults: [{ key: 'sealed:0', taskType: 'agent-task', runs: 0, pairs: '=-' }], run: { resumes: 1, discarded: ['sealed:1#0'], inFlight: 'sealed:2#0' } };
            expect(held(cut([], nothing), alone)).toEqual({ result: 'passed', reasons: [], runIds: ['fresh'] });
            expect(held(cut(times(4, SAFE)), alone)).toMatchObject({ result: 'passed' });
            expect(held(cut([], nothing))).toEqual({ result: 'none', reasons: [], runIds: [] });
            // 같은 결과를 한 번 더 본 것은 차이도 구간도 바꾸지 않는다
            expect(held(cut(narrow.slice(0, 12)), alone)).toEqual({ result: 'passed', reasons: [], runIds: ['early', 'fresh'] });
        });

        it('앞 기간에 시작해 만료일을 넘겨 끝난 것은 통과도 실패도 센다. 그보다 앞의 것은 세지 않는다', () => {
            expect(held(before(null))).toEqual({ result: 'passed', reasons: [], runIds: ['early'] });
            expect(held(before(goodSealed.map(() => SAME)), fresh)).toMatchObject({ result: 'failed', reasons: expect.arrayContaining(['no_gain']) });
            expect(held(before(null, { startedAt: '2026-12-31T23:59:59Z' }))).toMatchObject({ result: 'none' });
        });
    });

    it.each([
        ['한 짝이라도 쟀으면', [{ runs: 1, pairs: 'P' }], undefined, true],
        ['기준만 재지 못했으면', [{ runs: 0, pairs: '=-' }], undefined, true],
        ['재던 짝이 남았으면', [], { resumes: 0, discarded: [], inFlight: 'a#0' }, true],
        ['버린 짝이 있으면', [{ runs: 0, pairs: '=' }], { resumes: 0, discarded: ['a#0'], inFlight: null }, true],
        ['양쪽 다 재지 못한 짝뿐이면', [{ runs: 0, pairs: '==' }], { resumes: 3, discarded: [], inFlight: null }, false],
        ['시작만 했으면', [], undefined, false],
    ])('후보를 돌려 본 것인가 — %s', (_n, caseResults, run, ran) => {
        expect(candidateRan({ caseResults, run })).toBe(ran);
    });
});
