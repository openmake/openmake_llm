/** 앵커만 반복을 늘리기 — 앵커 반복을 따로 받는 게이트(2판)에서만 켜지고, 계획·실행·기록·예산 어림이 같은 수를 쓰는지. */
import { CONTROL_RUN, runControl, MemoryEvaluationStore } from '../controls';
import type { RsiCandidate } from '../candidate';
import type { ArmExecutor } from '../paired-runner';
import { RSI_EVAL_DEFAULTS } from '../settings';
import { loadSplitManifest } from '../split-manifest';
import { createPlan, planHash, repeatsOf, runHoldout, runPilot, type EvaluationDeps, type PlanInput } from '../staged-evaluation';
import { betterPasses } from './helpers/better-arm';

const gate = { version: 2 };
jest.mock('../../../config/rsi-gate', () => {
    const actual = jest.requireActual<object>('../../../config/rsi-gate');
    return Object.defineProperty({ ...actual }, 'RSI_GATE_VERSION', { get: () => gate.version, enumerable: true });
});
beforeEach(() => { gate.version = 2; });

const candidate: RsiCandidate = { id: 'c1', rubricId: 'rubric-1', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input: PlanInput = { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'z' };
const better: ArmExecutor = async (r) => ({ passed: betterPasses(r), tokens: 10, latencyMs: 1, safetyViolations: 0, model: 'm' });
const count = (split: string): number => loadSplitManifest().cases.filter((c) => c.surface === 'agent_task' && c.split === split).length;

function setup() {
    const store = new MemoryEvaluationStore();
    let n = 0;
    const deps = (): EvaluationDeps => ({
        execute: better, store, ledger: { record: async () => undefined, listOpenings: async () => [] }, preregister: async () => undefined, runId: `r${++n}`, ...CONTROL_RUN,
    });
    return { store, deps };
}

test('앵커 반복은 계획의 최상위에 적힌다 — 게이트가 그 이름으로 읽고, 봉인보다 적게는 안 된다', () => {
    const plan = createPlan(candidate, input);
    expect(plan.anchorRepeats).toBe(9);
    expect((['pilot', 'sealed', 'anchor'] as const).map((s) => repeatsOf(plan, s))).toEqual([RSI_EVAL_DEFAULTS.pilotRepeats, 3, 9]);
    expect(planHash(createPlan(candidate, { ...input, anchorRepeats: 5 }))).not.toBe(planHash(plan));
    expect(createPlan(candidate, { ...input, holdoutRepeats: 11 }).anchorRepeats).toBe(11);
    expect(() => createPlan(candidate, { ...input, holdoutRepeats: 5, anchorRepeats: 4 })).toThrow(/앵커 반복/);
});

test('앵커 반복을 따로 받지 않는 게이트에서는 계획에 넣지 않고 봉인과 같은 수로 돈다 — 넣으면 등록과 다르다며 물린다', async () => {
    gate.version = 1;
    const plan = createPlan(candidate, { ...input, anchorRepeats: 9 });
    expect(plan).not.toHaveProperty('anchorRepeats');
    const { store, deps } = setup();
    await runPilot(candidate, plan, deps());
    await runHoldout(candidate, plan, deps());
    expect(store.rows.map((r) => [r.split, r.repeats])).toEqual([['pilot', 2], ['sealed', 3], ['anchor', 3]]);
});

test('앵커만 9번 돌고 그 수를 기록하며, 봉인을 열기 전의 어림도 같은 수로 한다', async () => {
    const { store, deps } = setup();
    const plan = createPlan(candidate, input);
    const pilot = await runPilot(candidate, plan, deps());
    const report = await runHoldout(candidate, plan, deps());
    expect(report.stages.map((s) => [s.split, [...new Set(s.outcomes.map((o) => o.runs))]])).toEqual([['sealed', [3]], ['anchor', [9]]]);
    expect(store.rows.map((r) => r.repeats)).toEqual([2, 3, 9]);
    const spent = report.stages.reduce((sum, s) => sum + s.spentTokens, 0);
    expect(spent).toBe((count('sealed') * 3 + count('anchor') * 9) * 2 * 10);
    expect(pilot.holdoutTokens?.estimated).toBe(spent);
});

test('앵커 9번을 끝낼 만큼 남지 않았으면 봉인부터 열지 않는다', async () => {
    const { store, deps } = setup();
    const three = (count('sealed') + count('anchor')) * 3 * 2 * 10;
    const plan = createPlan(candidate, { ...input, budgetTokens: three + 1_000 });
    await runPilot(candidate, plan, deps());
    await expect(runHoldout(candidate, plan, deps())).rejects.toThrow(/봉인을 열지 않는다/);
    expect(store.rows.map((r) => r.split)).toEqual(['pilot']);
});

test('기본 예산은 한 번에 4만 토큰이 드는 에이전트 작업을 앵커 9번까지 끝낼 수 있다', () => {
    const plan = createPlan(candidate, { ...input, excludeStrata: ['browser'] });
    const tasks = (split: string): number => loadSplitManifest().cases.filter((c) => c.surface === 'agent_task' && c.split === split && c.taskType === 'agent-task' && c.stratum !== 'browser').length;
    const needed = (tasks('sealed') * 3 + tasks('anchor') * 9 + 12 * 2) * 2 * 40_000;
    expect(needed).toBeGreaterThan(18_000_000);
    expect(needed).toBeLessThan(plan.budgetTokens * 0.9);
});

test('대조 시험도 같은 조건으로 돈다', async () => {
    const report = await runControl('good');
    expect(report.stages.at(-1)).toMatchObject({ split: 'anchor', status: 'completed' });
    expect(report.stages.at(-1)!.outcomes[0].runs).toBe(9);
});
