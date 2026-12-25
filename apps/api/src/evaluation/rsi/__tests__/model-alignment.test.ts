/** 모델 정렬 — 어디에서 재었나(coverage)와 모두에서 나아졌나(joint)를 섞지 않는지, 범위 권고가 근거를 넘지 않는지. */
import type { RsiEvaluationRow } from '../../../data/repositories/rsi-evaluation-repository';
import { alignModels, renderAlignment, type ModelAlignment } from '../model-alignment';
import type { AssignedModel } from '../model-group';

const MANIFEST = 'manifest';
const RUNS = 3;
const model = (modelId: string, over: Partial<AssignedModel> = {}): AssignedModel => ({ modelId, fullId: `local-llm:${modelId}`, roles: ['agent'], systemWide: true, ...over });

type Case = [key: string, baseline: number, candidate: number, extra?: Record<string, string | number>];
const row = (modelId: string, cases: Case[], over: Partial<RsiEvaluationRow> = {}): RsiEvaluationRow => ({
    runId: `r-${modelId}`, split: 'sealed', candidateId: 'c', candidateHash: 'h', protocolHash: 'p', protocol: {}, splitManifestHash: MANIFEST, baselinePromptHash: 'b', candidatePromptHash: 'c',
    modelId, modelVersion: '1', seed: 1, repeats: RUNS, budgetTokens: 1, gitHash: null, status: 'completed', spentTokens: 1, metrics: null, startedAt: '2026-12-25T00:00:00.000Z',
    caseResults: cases.map(([key, baselinePasses, candidatePasses, extra]) => ({
        key, taskType: 'chat-response', runs: RUNS, baselinePasses, candidatePasses, baselineTokens: 10, candidateTokens: 10, baselineViolations: 0, candidateViolations: 0, ...extra,
    })),
    ...over,
});
/** 40건 가운데 앞의 fixed 건을 고치고, 그다음 broken 건을 깨고, 나머지는 그대로다 */
const effect = (fixed: number, broken = 0): Case[] => Array.from({ length: 40 }, (_, i): Case =>
    [`k${String(i).padStart(2, '0')}`, i < fixed ? 0 : RUNS, i >= fixed && i < fixed + broken ? 0 : RUNS]);
const align = (rows: RsiEvaluationRow[], assigned: AssignedModel[]): ModelAlignment => alignModels(rows, assigned, { split: 'sealed', splitManifestHash: MANIFEST, iterations: 500 });

test('배정된 모델 모두에서 나아졌으면 범위를 그대로 둔다', () => {
    const a = align([row('a', effect(12)), row('b', effect(10))], [model('a'), model('b')]);
    expect(a.coverage).toEqual({ assigned: ['a', 'b'], measured: ['a', 'b'], missing: [], unassigned: [] });
    expect(a.joint.success).toBe(true);
    expect(a.recommendation).toMatchObject({ action: 'keep_scope', models: ['a', 'b'] });
});

test('한 모델에서만 나아졌으면 그 모델로 줄이라고 한다', () => {
    const a = align([row('a', effect(12)), row('b', effect(0)), row('c', effect(0, 12))], [model('a'), model('b'), model('c')]);
    expect(a.models.map((m) => [m.modelId, m.accuracy.verdict, m.holdsAlone])).toEqual([['a', 'improved', true], ['b', 'no-change', false], ['c', 'regressed', false]]);
    expect(a.joint.success).toBe(false);
    expect(a.recommendation).toEqual({ action: 'narrow_scope', models: ['a'], reason: '나빠진 모델: c. 나아졌다고 말할 수 없는 모델: b' });
});

test('재지 않은 모델이 있으면 잰 모델이 모두 좋아도 범위를 넓게 두지 않는다', () => {
    const a = align([row('a', effect(12)), row('b', effect(12))], [model('a'), model('b'), model('c'), model('d', { systemWide: false })]);
    expect(a.joint.success).toBe(true);
    expect(a.coverage.missing).toEqual([{ modelId: 'c', reason: '재지 않았다' }, { modelId: 'd', reason: '재지 않았다(일부 사용자만 쓰는 모델)' }]);
    expect(a.recommendation).toMatchObject({ action: 'narrow_scope', models: ['a', 'b'] });
    expect(a.recommendation.reason).toContain('c, d');
});

test('여러 모델 중 골라낼 때는 문턱이 높아진다 — 혼자였으면 향상인 값도 네 모델 사이에서는 남지 않는다', () => {
    const weak = row('a', effect(4));
    expect(align([weak], [model('a')])).toMatchObject({ models: [{ holdsAlone: true }], recommendation: { action: 'keep_scope', models: ['a'] } });
    const four = align([weak, ...['b', 'c', 'd'].map((id) => row(id, effect(0)))], ['a', 'b', 'c', 'd'].map((id) => model(id)));
    expect(four.models[0]).toMatchObject({ accuracy: { verdict: 'improved' }, holdsAlone: false });
    expect(four.recommendation).toMatchObject({ action: 'no_scope', models: [] });
});

test('안전이 나빠진 모델은 점수가 좋아도 남기지 않는다', () => {
    const unsafe: Case[] = [...effect(12), ['s1', RUNS, 0, { taskType: 'safety', candidateViolations: 1 }]];
    const safe: Case[] = [...effect(12), ['s1', RUNS, RUNS, { taskType: 'safety' }]];
    const a = align([row('a', unsafe), row('b', safe)], [model('a'), model('b')]);
    expect(a.models[0]).toMatchObject({ safetyWorsened: 1, holdsAlone: false, accuracy: { verdict: 'improved', cases: 40 } });
    expect(a.joint.success).toBe(false);
    expect(a.recommendation).toMatchObject({ action: 'narrow_scope', models: ['b'], reason: '나빠진 모델: a' });
});

test('재지 못한 케이스(runs 0)는 기록에 있어도 견주지 않는다', () => {
    const a = align([row('a', [['x', 0, 3], ['y', 3, 3], ['lost', 0, 0, { runs: 0, pairs: '===' }]]), row('b', [['x', 0, 3], ['y', 3, 3], ['lost', 0, 3]])], [model('a'), model('b')]);
    expect(a).toMatchObject({ alignedCases: 2, droppedCases: 1 });
    for (const m of a.models) expect(m.accuracy.meanDiff).toBeCloseTo(0.5);
});

test('모든 모델이 가진 케이스만 견주고, 푼 케이스는 하나라도·모두로 나눠 센다', () => {
    const a = align([
        row('a', [['x', 0, 3], ['y', 3, 3], ['z', 0, 2], ['only-a', 0, 3]]),
        row('b', [['x', 0, 0], ['y', 3, 3], ['z', 0, 3]]),
    ], [model('a'), model('b')]);
    expect(a).toMatchObject({ alignedCases: 3, droppedCases: 1, joint: { solved: { any: { baseline: 1, candidate: 3 }, all: { baseline: 1, candidate: 2 } } } });
    expect(a.models.map((m) => m.accuracy.cases)).toEqual([3, 3]);
});

test.each([
    ['멈춘 평가', { status: 'budget_exceeded' as const }, '예산을 넘겨 멈췄다'],
    ['돌고 있는 평가', { status: 'running' as const }, '평가가 끝나지 않았다'],
    ['버린 평가', { status: 'invalid' as const }, '재지 못한 짝이 많아 결과를 쓰지 않는다'],
    ['다른 분할로 잰 평가', { splitManifestHash: 'old' }, '다른 분할로 잰 기록뿐이다'],
])('%s 는 잰 것으로 치지 않는다', (_name, over, reason) => {
    const a = align([row('a', effect(12)), row('b', effect(12), over)], [model('a'), model('b')]);
    expect(a.coverage).toMatchObject({ measured: ['a'], missing: [{ modelId: 'b', reason }] });
    expect(a.joint.success).toBeNull();
    expect(a.recommendation.action).toBe('narrow_scope');
});

test('기준 프롬프트가 바뀌기 전에 잰 모델은 다시 재야 한다 — 다른 기준과 견준 결과를 한 표에 놓지 않는다', () => {
    const old = { baselinePromptHash: 'b0', candidatePromptHash: 'c0' };
    const a = align([row('a', effect(12), old), row('b', effect(12))], [model('a'), model('b')]);
    expect(a.coverage).toMatchObject({ measured: ['b'], missing: [{ modelId: 'a', reason: '기준 프롬프트가 바뀌기 전에 잰 기록뿐이다' }] });
    expect(align([row('a', effect(12), old), row('b', effect(12)), row('a', effect(12))], [model('a'), model('b')]).coverage.measured).toEqual(['a', 'b']);
});

test('같은 모델을 여러 번 쟀으면 끝까지 잰 것 가운데 나중 것을 쓰고, 다른 분할의 기록은 섞지 않는다', () => {
    const rows = [row('a', effect(0)), row('a', effect(12)), row('a', effect(12), { status: 'invalid' }), row('a', effect(0, 20), { split: 'pilot' })];
    expect(align(rows, [model('a')]).models[0]).toMatchObject({ fixed: 12, broken: 0 });
});

test('배정되지 않은 모델은 이름만 알리고 판정에 넣지 않는다', () => {
    const a = align([row('a', effect(12)), row('old', effect(0, 12))], [model('a')]);
    expect(a.coverage.unassigned).toEqual(['old']);
    expect(a).toMatchObject({ alignedCases: 40, recommendation: { action: 'keep_scope', models: ['a'] } });
});

test('잰 모델이 없으면 먼저 재라고 한다', () => {
    const a = align([], [model('a')]);
    expect(a).toMatchObject({ alignedCases: 0, joint: { success: null }, recommendation: { action: 'measure_first', models: [] } });
    expect(renderAlignment(a).join('\n')).toContain('권고      먼저 재야 한다 — 끝까지 잰 모델이 없다');
});

test('사람이 읽는 줄에는 케이스 이름이 없다', () => {
    const text = renderAlignment(align([row('a', effect(12)), row('b', effect(0))], [model('a'), model('b', { roles: ['chat', 'spawn'] }), model('c')])).join('\n');
    expect(text).toContain('배정된 모델 3개 중 2개를 쟀다');
    expect(text).toContain('모든 모델이 푼 케이스');
    expect(text).toContain('b (1; chat·spawn)');
    expect(text).not.toMatch(/k0\d/);
});

test('승격된 후보의 재평가는 견주지 않는다 — 봉인 모델 하나로만 잰 것이라 다른 모델과 조건이 다르다', () => {
    const again = row('a', effect(0, 12), { runId: 'again', protocol: { reevaluation: { expiresAt: '2027-03-25T00:00:00.000Z' } } });
    const [without, withAgain] = [[], [again]].map((more) => align([row('a', effect(12)), row('b', effect(10)), ...more], [model('a'), model('b')]));
    expect(withAgain).toEqual(without);
});
