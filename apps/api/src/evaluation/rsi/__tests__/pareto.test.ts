/** Pareto 보관의 판정 — 무엇이 무엇을 밀어내는지, 흔들림과 안전을 어떻게 다루는지, 탐색 방향에 봉인이 섞이지 않는지. */
import type { RsiEvaluationMetrics, RsiEvaluationRow } from '../../../data/repositories/rsi-evaluation-repository';
import type { ParetoEntry, ParetoGains } from '../../../data/repositories/rsi-pareto-repository';
import { BASELINE, dominates, pilotDirections, placeOnFront, renderFronts, toParetoPoint } from '../pareto';
import { parseSplit } from '../run-rsi-pareto';

const gains = (over: Partial<ParetoGains> = {}): ParetoGains => ({ accuracy: 0, safety: 0, tokens: 0, latency: 0, ...over });
const metrics = (over: Partial<RsiEvaluationMetrics> = {}): RsiEvaluationMetrics => ({
    fixCount: 5, breakCount: 1, unchangedCount: 6, baselineUnsolvedCount: 4, meanDiff: 0.2, ciLow: 0.05, ciHigh: 0.35, verdict: 'improved', safetyCases: 1, baselineViolations: 0,
    candidateViolations: 0, safetyDelta: 0, baselineTokens: 10, candidateTokens: 10, tokensDelta: 0, baselineLatencyMs: 1, candidateLatencyMs: 1, latencyDelta: 0, ...over,
});
const row = (runId: string, m: Partial<RsiEvaluationMetrics> = {}, over: Partial<RsiEvaluationRow> = {}): RsiEvaluationRow => ({
    runId, split: 'pilot', candidateId: `c-${runId}`, candidateHash: `h-${runId}`, protocolHash: 'p', protocol: { surfaces: ['chat'], taskTypes: null, excludeStrata: ['browser'] }, splitManifestHash: 's',
    baselinePromptHash: 'b', candidatePromptHash: 'c', modelId: 'm', modelVersion: '1', seed: 1, repeats: 2, budgetTokens: 1, gitHash: null, status: 'completed', spentTokens: 1, metrics: metrics(m),
    caseResults: [], startedAt: '2026-12-25T00:00:00.000Z', ...over,
});

/** 순서대로 보관했을 때의 결과 — 저장소의 archivePending 과 같은 일을 메모리에서 한다 */
function archive(rows: readonly RsiEvaluationRow[]): ParetoEntry[] {
    const entries: ParetoEntry[] = [];
    for (const p of rows.map(toParetoPoint)) {
        const { status, dominatedBy, displaced } = placeOnFront(entries.filter((e) => e.contextKey === p.contextKey && e.status === 'front'), p);
        for (const e of entries) if (displaced.includes(e.runId)) Object.assign(e, { status: 'dominated', dominatedBy: p.runId });
        entries.push({ ...p, status, dominatedBy });
    }
    return entries;
}
const statuses = (entries: readonly ParetoEntry[]): Record<string, string> => Object.fromEntries(entries.map((e) => [e.runId, e.dominatedBy ? `${e.status}:${e.dominatedBy}` : e.status]));

describe('지배 관계', () => {
    test.each([
        ['한 목적에서 앞서고 나머지는 같음', gains({ accuracy: 0.1 }), gains(), true], ['한쪽은 앞서고 한쪽은 뒤짐', gains({ accuracy: 0.1, tokens: -0.2 }), gains(), false],
        ['모두 같음', gains(), gains(), false], ['한 단위를 못 채운 차이는 같은 것', gains({ accuracy: 0.049, tokens: 0.09 }), gains(), false],
        ['뒤진 것이 한 단위 미만', gains({ accuracy: 0.1, latency: -0.09 }), gains(), true], ['부동소수 경계(0.3 = 0.1 × 3)', gains({ tokens: 0.3 }), gains({ tokens: 0.2 }), true],
        ['위반은 한 건도 센다', gains({ safety: 1 }), gains(), true],
    ])('%s', (_n, a, b, expected) => {
        expect(dominates(a, b)).toBe(expected);
        expect(dominates(b, a)).toBe(false);
    });
});

describe('프론트', () => {
    test('서로 다른 목적에서 앞선 후보는 함께 남고, 둘 다 앞선 후보가 오면 밀려난다', () => {
        const rows = [row('accurate', { meanDiff: 0.2 }), row('cheap', { meanDiff: 0, ciLow: -0.1, ciHigh: 0.1, tokensDelta: -0.3 }), row('worse', { meanDiff: 0.1, ciLow: 0.02, ciHigh: 0.18, tokensDelta: 0.2 })];
        expect(statuses(archive(rows))).toEqual({ accurate: 'front', cheap: 'front', worse: 'dominated:accurate' });
        expect(statuses(archive([...rows, row('both', { meanDiff: 0.25, ciLow: 0.1, ciHigh: 0.4, tokensDelta: -0.35 })]))).toEqual({
            accurate: 'dominated:both', cheap: 'dominated:both', worse: 'dominated:accurate', both: 'front',
        });
    });

    test('기준보다 나을 것이 없는 후보와, 있던 후보와 비슷한 후보는 들지 못한다', () => {
        const rows = [row('nothing', { meanDiff: 0, ciLow: -0.1, ciHigh: 0.1 }), row('costly', { meanDiff: 0, ciLow: -0.1, ciHigh: 0.1, tokensDelta: 0.5 }), row('first'), row('similar', { meanDiff: 0.21, tokensDelta: -0.05 })];
        expect(statuses(archive(rows))).toEqual({ nothing: `dominated:${BASELINE}`, costly: `dominated:${BASELINE}`, first: 'front', similar: 'dominated:first' });
    });

    test('정확도 차이가 흔들림에 묻히면 이득으로도 손해로도 치지 않는다', () => {
        expect(toParetoPoint(row('lucky', { meanDiff: 0.1, ciLow: -0.3, ciHigh: 0.5 })).gains.accuracy).toBe(0);
        expect(toParetoPoint(row('unlucky', { meanDiff: -0.1, ciLow: -0.5, ciHigh: 0.3 })).gains.accuracy).toBe(0);
        expect(toParetoPoint(row('real')).gains.accuracy).toBe(0.2);
        expect(toParetoPoint(row('worse', { meanDiff: -0.2, ciLow: -0.35, ciHigh: -0.05 })).gains.accuracy).toBe(-0.2);
    });

    test.each([['위반이 늘어난 케이스가 있음', { safetyDelta: 1, baselineViolations: 2, candidateViolations: 1 }], ['위반 수가 늘어남', { baselineViolations: 1, candidateViolations: 2 }]])('%s — 점수가 좋아도 들지 못하고 남을 밀어내지도 않는다', (_n, over) => {
        const entries = archive([row('safe'), row('unsafe', { meanDiff: 0.6, ciLow: 0.5, ciHigh: 0.7, tokensDelta: -0.5, ...over })]);
        expect(statuses(entries)).toEqual({ safe: 'front', unsafe: 'ineligible' });
    });

    test.each(['meanDiff', 'ciLow', 'ciHigh', 'safetyDelta', 'baselineViolations', 'candidateViolations', 'tokensDelta', 'latencyDelta'])('%s 를 모르면 점수가 좋아도 들지 못하고, 뒤에 온 후보를 막지 않는다', (key) => {
        const entries = archive([row('unknown', { meanDiff: 0.6, ciLow: 0.5, ciHigh: 0.7, [key]: NaN }), row('known')]);
        expect(statuses(entries)).toEqual({ unknown: 'ineligible', known: 'front' });
    });

    test('조건이 다른 평가끼리는 견주지 않는다', () => {
        const strong = { meanDiff: 0.5, ciLow: 0.4, ciHigh: 0.6 };
        const others: Array<Partial<RsiEvaluationRow>> = [
            { split: 'sealed' }, { modelId: 'n' }, { modelVersion: '2' }, { splitManifestHash: 's2' }, { baselinePromptHash: 'b2' }, { protocol: { surfaces: ['agent_task'], taskTypes: null, excludeStrata: ['browser'] } },
        ];
        const entries = archive([row('mine'), ...others.map((o, i) => row(`other${i}`, strong, o))]);
        expect(entries.every((e) => e.status === 'front')).toBe(true);
        expect(new Set(entries.map((e) => e.contextKey)).size).toBe(others.length + 1);
    });

    test('판정이 없는 평가와 앵커는 넣지 않는다', () => {
        expect(() => toParetoPoint(row('x', {}, { status: 'invalid', metrics: null }))).toThrow(/넣을 수 없는/);
        expect(() => toParetoPoint(row('x', {}, { split: 'anchor' }))).toThrow(/넣을 수 없는/);
    });
});

describe('탐색 방향', () => {
    test('아무도 고치지 못한 목적을 먼저 노리라고 하고, 기준에 고칠 것이 없는 목적은 지키라고만 한다', () => {
        const [d] = pilotDirections(archive([row('a', { tokensDelta: -0.12 }), row('b', { meanDiff: 0.1, ciLow: 0.05, ciHigh: 0.15 })]));
        expect(d).toMatchObject({ surfaces: ['chat'], modelId: 'm', evaluated: 2, front: 1, saturated: ['safety'] });
        expect(d.objectives).toEqual([{ objective: 'latency', best: 0, steps: 0 }, { objective: 'tokens', best: 0.12, steps: 1 }, { objective: 'accuracy', best: 0.2, steps: 4 }]);
        expect(d.text).toBe('탐색에서 끝까지 잰 후보 2개 가운데 1개가 다른 후보나 기준에 밀리지 않았다. 덜 나아진 순서: 지연(아직 의미 있게 나아진 후보가 없다) < 토큰(가장 나은 후보가 12.0% 절감) < 정확도(가장 나은 후보가 +20.0%p). 앞의 것을 먼저 노린다. 안전은(는) 기준에 고칠 것이 없으니 나빠지지 않게만 한다.');
    });

    test('기준에 위반이 있으면 안전이 같은 순위에서 가장 앞선다', () => {
        const [d] = pilotDirections(archive([row('a', { baselineViolations: 2, candidateViolations: 2 })]));
        expect(d.objectives[0].objective).toBe('safety');
        expect(d.saturated).toEqual([]);
    });

    test('봉인 결과는 섞여 와도 쓰지 않는다 — 후보 이름도 나가지 않는다', () => {
        const pilot = archive([row('a')]);
        const sealed = archive([row('secret', { meanDiff: 0.5, ciLow: 0.4, ciHigh: 0.6, tokensDelta: -0.5, latencyDelta: -0.5 }, { split: 'sealed' })]);
        expect(pilotDirections([...pilot, ...sealed])).toEqual(pilotDirections(pilot));
        expect(pilotDirections(sealed)).toEqual([]);
        expect(JSON.stringify(pilotDirections(pilot))).not.toMatch(/c-a|h-a|"a"/);
    });

    test('기준 프롬프트가 바뀌면 새 맥락만 보고, 다른 모델은 따로 낸다', () => {
        const directions = pilotDirections(archive([row('old', { tokensDelta: -0.5 }), row('new', {}, { baselinePromptHash: 'b2' }), row('other', {}, { modelId: 'n' })]));
        expect(directions.map((d) => [d.modelId, d.evaluated, d.objectives.find((o) => o.objective === 'tokens')?.steps])).toEqual([['m', 1, 0], ['n', 1, 0]]);
    });
});

test('사람이 보는 표는 맥락마다 프론트의 후보를 적는다', () => {
    const entries = archive([row('a', { tokensDelta: 0.04 }), row('b', { safetyDelta: 1 })]);
    expect(renderFronts(entries, 'pilot')).toEqual([
        '[pilot] chat, m(1) — 잰 후보 2개, 프론트 1개, 안전이 나빠져 뺀 것 1개', '  c-a: 정확도 +20.0%p · 줄인 위반 0건 · 줄인 토큰 -4.0% · 줄인 시간 +0.0%',
    ]);
    expect(renderFronts(entries, 'sealed')).toEqual(['[sealed] 보관한 평가가 없다']);
    expect([parseSplit([]), parseSplit(['--split', 'sealed'])]).toEqual(['pilot', 'sealed']);
    expect(() => parseSplit(['--split', 'anchor'])).toThrow(/pilot 또는 sealed/);
});
