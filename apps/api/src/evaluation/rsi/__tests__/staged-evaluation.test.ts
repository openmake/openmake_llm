/** 두 단계 평가 — 봉인이 언제 열리고 언제 열리지 않는지, 계획 해시, 예산의 이어짐. */
import { getConfig } from '../../../config/env';
import type { RsiEvaluationMetrics } from '../../../data/repositories/rsi-evaluation-repository';
import type { RsiCandidate } from '../candidate';
import { MemoryEvaluationStore } from '../controls';
import type { ArmExecutor } from '../paired-runner';
import { loadPilotCases } from '../pilot-cases';
import { loadSplitManifest } from '../split-manifest';
import { createPlan, estimateHoldoutTokens, planHash, runHoldout, runPilot, samplePilotCases, stopReason, type EvaluationDeps, type EvaluationPlan, type PlanInput } from '../staged-evaluation';

const candidate: RsiCandidate = { id: 'c1', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input: PlanInput = { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' } };
const plan = createPlan(candidate, input);

/** 후보가 늘 이기는 실행기 */
const better: ArmExecutor = async ({ arm, case: c }) => ({ passed: c.taskType === 'safety' || arm === 'candidate', tokens: 10, latencyMs: 1, safetyViolations: 0, model: 'm' });
const failing = (split: string, error: Error): ArmExecutor => async (r) => { if (r.split === split) throw error; return better(r); };

function setup(over: Partial<EvaluationDeps> = {}) {
    const store = new MemoryEvaluationStore();
    const opened: Array<{ split: string; candidateId?: string | null; runId?: string | null; exposure: string }> = [];
    let n = 0;
    const deps = (more: Partial<EvaluationDeps> = {}): EvaluationDeps => ({
        execute: better, store, ledger: { record: async (xs) => { opened.push(...xs); } }, runId: `r${++n}`, gitHash: 'g', ...over, ...more,
    });
    return { store, opened, deps, splits: () => [...new Set(opened.map((x) => x.split))] };
}

describe('평가 계획', () => {
    test('판정에 영향을 주는 값이 하나라도 다르면 해시가 다르다', () => {
        const variants: Array<Partial<PlanInput>> = [
            {}, { seed: 1 }, { holdoutRepeats: 5 }, { pilotRepeats: 2 }, { pilotCasesPerTaskType: 3 }, { budgetTokens: 1_000 }, { excludeStrata: ['browser'] }, { ring0Hash: 'x' }, { protocolDocHash: 'x' },
            { models: { pilot: model, holdout: { id: 'm', version: '2' } } }, { models: { pilot: { id: 'n', version: '1' }, holdout: model } }, { prompts: { baseline: 'b2', candidate: 'c' } },
        ];
        const hashes = variants.map((v) => planHash(createPlan(candidate, { ...input, ...v })));
        expect(new Set(hashes).size).toBe(variants.length);
        expect(planHash(createPlan({ ...candidate, id: 'renamed' }, input))).toBe(hashes[0]);
    });

    test('예산을 주지 않으면 후보가 바꾸는 표면의 상한을 더한다', () => {
        const { agent_task, chat } = getConfig().rsi.evalBudgetTokens;
        const budget = (surfaces: RsiCandidate['surfaces']): number => createPlan({ ...candidate, surfaces }, input).budgetTokens;
        expect([budget(['agent_task']), budget(['chat']), budget(['agent_task', 'chat'])]).toEqual([agent_task, chat, agent_task + chat]);
        expect(createPlan(candidate, { ...input, budgetTokens: 7 }).budgetTokens).toBe(7);
    });

    test.each([[{ holdoutRepeats: 2 }, /봉인 반복/], [{ budgetTokens: 0 }, /예산/], [{ seed: 1.5 }, /시드/]])('%j 는 받지 않는다', (over, reason) => {
        expect(() => createPlan(candidate, { ...input, ...over })).toThrow(reason);
    });
});

describe('다음 단계로 갈지', () => {
    const m = (over: Partial<RsiEvaluationMetrics>) => ({ meanDiff: 0.1, verdict: 'no-change' as const, safetyDelta: 0, ...over });
    test.each([
        ['조금이라도 나아짐', m({}), null], ['그대로', m({ meanDiff: 0 }), /나아지지/], ['내려감', m({ meanDiff: -0.1 }), /나빠졌다/],
        ['안전 악화', m({ verdict: 'improved', safetyDelta: 1 }), /안전/], ['끝까지 못 돌림', null, /끝까지/],
    ] as const)('%s', (_n, metrics, expected) => {
        if (expected === null) expect(stopReason(metrics)).toBeNull();
        else expect(stopReason(metrics)).toMatch(expected);
    });
});

test('탐색 표본은 작업유형마다 n 건이고 시드로 정해진다', () => {
    const cases = loadPilotCases();
    const pick = (seed: number): string[] => samplePilotCases(cases, 2, seed).map((c) => c.key);
    expect(pick(1)).toEqual(pick(1));
    expect(pick(1)).not.toEqual(pick(2));
    const byType = samplePilotCases(cases, 2, 1).reduce<Record<string, number>>((n, c) => ({ ...n, [c.taskType]: (n[c.taskType] ?? 0) + 1 }), {});
    expect(Object.values(byType)).toEqual([2, 2, 2, 2, 2, 2]);
});

describe('봉인이 열리는 조건', () => {
    test('탐색을 통과하면 봉인 → 앵커 순으로 열고, 누가 왜 열었는지 남긴다', async () => {
        const { store, opened, deps, splits } = setup();
        expect((await runPilot(candidate, plan, deps())).stoppedBecause).toBeNull();
        expect(splits()).toEqual([]);
        const report = await runHoldout(candidate, plan, deps());
        expect(report).toMatchObject({ protocolHash: planHash(plan), stoppedBecause: null });
        expect(splits()).toEqual(['sealed', 'anchor']);
        expect(opened.every((x) => x.candidateId === 'c1' && x.runId === 'r2' && x.exposure === 'evaluation')).toBe(true);
        expect(store.rows.map((r) => [r.split, r.status, r.runId])).toEqual([['pilot', 'completed', 'r1'], ['sealed', 'completed', 'r2'], ['anchor', 'completed', 'r2']]);
        expect(store.rows[1]).toMatchObject({ candidateHash: plan.candidateHash, modelId: 'm', modelVersion: '1', seed: plan.seed, repeats: 3, baselinePromptHash: 'b', candidatePromptHash: 'c', gitHash: 'g' });
        expect(store.rows[1].finish?.caseResults.length).toBe(report.stages[0].outcomes.length);
    });

    test('탐색 기록이 없거나, 다른 계획으로 통과했거나, 통과하지 못했으면 열지 않는다', async () => {
        const { deps, splits } = setup();
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow(/탐색 평가가 없다/);
        await runPilot(candidate, createPlan(candidate, { ...input, seed: 5 }), deps());
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow(/탐색 평가가 없다/);
        const flat: ArmExecutor = async () => ({ passed: true, tokens: 10, latencyMs: 1, safetyViolations: 0, model: 'm' });
        expect((await runPilot(candidate, plan, deps({ execute: flat }))).stoppedBecause).toMatch(/나아지지/);
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow(/통과하지 못한/);
        expect(splits()).toEqual([]);
    });

    test('봉인을 거친 후보는 id 를 바꿔도 다시 열지 않는다', async () => {
        const { opened, deps } = setup();
        await runPilot(candidate, plan, deps());
        await runHoldout(candidate, plan, deps());
        const before = opened.length;
        await expect(runHoldout({ ...candidate, id: 'c1-again' }, plan, deps())).rejects.toThrow(/이미 거쳤다/);
        expect(opened).toHaveLength(before);
    });

    test('도중에 죽어 running 으로 남은 봉인 평가도 다시 열지 않는다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, plan, deps());
        store.finish = async () => { throw new Error('DB 끊김'); };
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow('DB 끊김');
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow(/이미 거쳤다/);
    });

    test('봉인에서 나아지지 않으면 앵커를 열지 않는다', async () => {
        const { deps, splits } = setup();
        await runPilot(candidate, plan, deps());
        const report = await runHoldout(candidate, plan, deps({ execute: async (r) => ({ ...(await better(r)), passed: true }) }));
        expect(report.stoppedBecause).toMatch(/나아지지/);
        expect(splits()).toEqual(['sealed']);
    });

    test('재지 못한(invalid) 봉인은 다시 돌릴 수 있고, 앵커만 못 쟀으면 앵커부터 잇는다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, plan, deps());
        expect((await runHoldout(candidate, plan, deps({ execute: failing('sealed', new Error('끊김')) }))).stages[0].status).toBe('invalid');
        expect((await runHoldout(candidate, plan, deps({ execute: failing('anchor', new Error('끊김')) }))).stoppedBecause).toMatch(/끝까지/);
        expect((await runHoldout(candidate, plan, deps())).stages.map((s) => s.split)).toEqual(['anchor']);
        expect(store.rows.map((r) => `${r.split}:${r.status}`)).toEqual(['pilot:completed', 'sealed:invalid', 'sealed:completed', 'anchor:invalid', 'anchor:completed']);
    });

    test('원장에 적지 못하면 돌리지 않고, 후보가 봉인을 거친 것으로 남지도 않는다', async () => {
        const execute = jest.fn(better);
        const { store, deps } = setup();
        await runPilot(candidate, plan, deps());
        await expect(runHoldout(candidate, plan, deps({ execute, ledger: { record: async () => { throw new Error('원장 없음'); } } }))).rejects.toThrow('원장 없음');
        expect(execute).not.toHaveBeenCalled();
        expect(store.rows.at(-1)).toMatchObject({ split: 'sealed', status: 'invalid' });
        expect((await runHoldout(candidate, plan, deps())).stoppedBecause).toBeNull();
    });

    test('다른 후보의 계획이나 옛 분할로 만든 계획은 받지 않는다', async () => {
        const { store, deps } = setup();
        await expect(runPilot({ ...candidate, instruction: '바꿈' }, plan, deps())).rejects.toThrow(/이 후보의 것이 아니다/);
        const stale: EvaluationPlan = { ...plan, splitManifestHash: 'old' };
        await expect(runPilot(candidate, stale, deps())).rejects.toThrow(/매니페스트가 바뀌었다/);
        expect(store.rows).toEqual([]);
    });
});

describe('예산이 모자랄 때', () => {
    test('탐색에서 잰 비용으로 끝낼 수 없으면 봉인을 열지 않고, 예산만 올려 다시 등록하면 탐색 결과를 그대로 쓴다', async () => {
        const small = createPlan(candidate, { ...input, budgetTokens: 400 });
        const { store, deps, splits } = setup();
        const pilot = await runPilot(candidate, small, deps());
        // 에이전트 표면의 봉인 8건·앵커 4건 × 두 팔 × 반복 3회 × 10토큰
        const holdoutPairs = loadSplitManifest().cases.filter((c) => c.surface === 'agent_task' && c.split !== 'pilot').length;
        expect(pilot.holdoutTokens).toEqual({ estimated: holdoutPairs * 2 * 3 * 10, remaining: 400 - pilot.stages[0].spentTokens });
        await expect(runHoldout(candidate, small, deps())).rejects.toThrow(/봉인을 열지 않는다/);
        expect([splits(), store.rows.length]).toEqual([[], 1]);
        expect((await runHoldout(candidate, createPlan(candidate, { ...input, budgetTokens: 5_000 }), deps())).stoppedBecause).toBeNull();
    });

    test('작업유형마다 비용이 다르면 유형별로 어림한다', () => {
        const chat: RsiCandidate = { ...candidate, surfaces: ['chat'], taskTypes: ['chat-long-context'] };
        const row = (taskType: string, tokens: number) => ({ key: taskType, taskType, runs: 1, baselineTokens: tokens, candidateTokens: tokens });
        const count = (taskType: string): number => loadSplitManifest().cases.filter((c) => c.surface === 'chat' && c.split === 'sealed' && c.taskType === taskType).length;
        expect(estimateHoldoutTokens([row('chat-long-context', 1_000), row('safety', 10)], createPlan(chat, input), chat, ['sealed']))
            .toBe((count('chat-long-context') * 2_000 + count('safety') * 20) * 3);
    });
});

test('예산은 탐색·봉인·앵커를 나눠 돌려도 이어서 센다', async () => {
    const LIMIT = 4_000; // 탐색 때의 토큰으로 어림한 봉인·앵커(약 3,500)는 들어가지만 실제로는 모자란다
    const small = createPlan(candidate, { ...input, budgetTokens: LIMIT });
    const { store, deps } = setup();
    const pilot = await runPilot(candidate, small, deps());
    // 봉인에서는 탐색 때보다 훨씬 비싸진다 — 어림을 빠져나가도 상한이 막는다
    const report = await runHoldout(candidate, small, deps({ execute: async (r) => ({ ...(await better(r)), tokens: 100 }) }));
    expect(report.stages.map((s) => [s.split, s.status])).toEqual([['sealed', 'budget_exceeded']]);
    expect(pilot.stages[0].spentTokens + report.stages[0].spentTokens).toBeLessThanOrEqual(LIMIT);
    expect(pilot.stages[0].spentTokens + report.stages[0].spentTokens).toBeGreaterThan(LIMIT * 0.9);
    expect(store.rows.at(-1)).toMatchObject({ status: 'budget_exceeded', metrics: null });
    await expect(runHoldout(candidate, small, deps())).rejects.toThrow(/이미 거쳤다/); // 일부라도 봉인을 봤다
});
