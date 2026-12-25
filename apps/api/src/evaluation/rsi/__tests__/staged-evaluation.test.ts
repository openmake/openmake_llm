/** 두 단계 평가 — 봉인이 언제 열리고 언제 열리지 않는지, 계획 해시, 예산의 이어짐. */
import { candidateRan } from '../../../rsi/gate';
import { getConfig } from '../../../config/env';
import type { RsiEvaluationMetrics } from '../../../data/repositories/rsi-evaluation-repository';
import type { RsiCandidate } from '../candidate';
import { CONTROL_CONDITIONS, MemoryEvaluationStore, runControl } from '../controls';
import { EvaluationPausedError, type ArmExecutor } from '../paired-runner';
import { loadPilotCases } from '../pilot-cases';
import { pilotStopReason, stopReason } from '../pilot-stop';
import { RSI_EVAL_DEFAULTS, RSI_MAX_SEALED_OPENINGS } from '../settings';
import { loadSplitManifest } from '../split-manifest';
import { RSI_TASK_TYPES } from '../split-types';
import {
    countSealedOpenings, createPlan, estimateHoldoutTokens, planHash, repeatsOf, runHoldout, runPilot, samplePilotCases,
    type EvaluationDeps, type EvaluationPlan, type EvaluationReport, type HoldoutLedger, type PlanInput,
} from '../staged-evaluation';
import { betterPasses } from './helpers/better-arm';

const candidate: RsiCandidate = { id: 'c1', rubricId: 'rubric-1', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input: PlanInput = { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'z' };
const plan = createPlan(candidate, input);

/** 후보가 늘 이기는 실행기 */
const better: ArmExecutor = async (r) => ({ passed: betterPasses(r), tokens: 10, latencyMs: 1, safetyViolations: 0, model: 'm' });
/** 기준만 재지 못한다 — 양쪽 다 못 재면 장애로 보고 멈춘다(evaluation-resume.test) */
const failing = (split: string, error: Error): ArmExecutor => async (r) => { if (r.split === split && r.arm === 'baseline') throw error; return better(r); };
/** 서버가 죽어 양쪽 다 재지 못한다 — 후보를 한 번도 돌리지 못한다 */
const down = (split: string): ArmExecutor => async (r) => { if (r.split === split) throw new Error('끊김'); return better(r); };
/** 서버가 죽어 멈춘 평가를 이을 수 없어 사람이 끝냈다 */
const neverRan = async (store: MemoryEvaluationStore, run: () => Promise<unknown>): Promise<void> => {
    await expect(run()).rejects.toThrow(EvaluationPausedError);
    Object.assign(store.rows.at(-1)!, { status: 'invalid', statusReason: '사람이 끝냄' });
};

function setup(over: Partial<EvaluationDeps> = {}) {
    const store = new MemoryEvaluationStore();
    const opened: Array<{ split: string; candidateId?: string | null; runId?: string | null; exposure: string; purpose: string }> = [];
    // 실제 저장소(listOpenings)와 같은 뜻 — 원장에 적힌 실행 가운데 같은 글이거나 같은 계보인 것
    const ledger: HoldoutLedger = {
        record: async (xs) => { opened.push(...xs); },
        listOpenings: async (p) => store.rows.flatMap((r) => {
            const plan = r.protocol as unknown as EvaluationPlan;
            const related = plan.contentKey === p.contentKey || plan.rubricId === p.rubricId || (p.parentVersion !== null && plan.parentVersion === p.parentVersion);
            if (r.split === 'pilot' || !related || !opened.some((x) => x.runId === r.runId && x.split === r.split)) return [];
            return [{ runId: r.runId, split: r.split, status: r.status, sameContent: plan.contentKey === p.contentKey, protocolHash: r.protocolHash, modelId: r.modelId, reevaluation: plan.reevaluation?.expiresAt ?? null, candidateRan: candidateRan(r) }];
        }),
    };
    let n = 0;
    const deps = (more: Partial<EvaluationDeps> = {}): EvaluationDeps => ({ execute: better, store, ledger, preregister: async () => undefined, runId: `r${++n}`, conditions: CONTROL_CONDITIONS, rereadConditions: async () => more.conditions ?? CONTROL_CONDITIONS, ...over, ...more });
    /** 탐색부터 봉인까지 — 후보마다 계획을 새로 등록한다 */
    const full = async (c: RsiCandidate, opts?: { rerunReason?: string }, more: Partial<EvaluationDeps> = {}) => {
        const p = createPlan(c, input);
        await runPilot(c, p, deps());
        return runHoldout(c, p, deps(more), opts);
    };
    return { store, opened, ledger, deps, full, splits: () => [...new Set(opened.map((x) => x.split))] };
}

describe('평가 계획', () => {
    test('판정에 영향을 주는 값이 하나라도 다르면 해시가 다르다', () => {
        const variants: Array<Partial<PlanInput>> = [
            {}, { seed: 1 }, { holdoutRepeats: 5 }, { pilotRepeats: 5 }, { pilotCasesPerTaskType: 3 }, { budgetTokens: 1_000 }, { excludeStrata: ['browser'] }, { ring0Hash: 'x' }, { protocolDocHash: 'x' },
            { models: { pilot: model, holdout: { id: 'm', version: '2' } } }, { models: { pilot: { id: 'n', version: '1' }, holdout: model } }, { prompts: { baseline: 'b2', candidate: 'c' } },
        ];
        const hashes = variants.map((v) => planHash(createPlan(candidate, { ...input, ...v })));
        expect(new Set(hashes).size).toBe(variants.length);
        expect(planHash(createPlan({ ...candidate, id: 'renamed' }, input))).toBe(hashes[0]);
        // 계보를 바꿔 적으면 다른 계획이다 — 봉인 횟수를 피하려고 나중에 고쳐 적지 못한다
        for (const over of [{ rubricId: 'rubric-2' }, { parentVersion: 'v1' }]) expect(hashes).not.toContain(planHash(createPlan({ ...candidate, ...over }, input)));
        expect(createPlan(candidate, input).pilot).toMatchObject({ minNetFixes: RSI_EVAL_DEFAULTS.pilotMinNetFixes, minSignal: RSI_EVAL_DEFAULTS.pilotMinSignal });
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

    const rule = { minNetFixes: 2, minSignal: 0.84 };
    const p = (over: Partial<RsiEvaluationMetrics>) => ({ ...m({}), fixCount: 3, breakCount: 1, ciLow: -0.05, ciHigh: 0.25, ...over });
    test.each([
        ['두 건 이상 더 고치고 폭이 흔들림보다 큼', p({}), null], ['한 건만 더 고침', p({ fixCount: 2 }), /1건 많을 뿐/], ['흔들림에 묻힘', p({ ciLow: -0.2, ciHigh: 0.4 }), /흔들림에 묻힌다/],
        ['모든 케이스가 똑같이 나아짐 — 흔들림을 알 수 없다', p({ fixCount: 12, breakCount: 0, meanDiff: 1, ciLow: 1, ciHigh: 1 }), /너비가 없어/], ['한 케이스만 덜 나아짐', p({ fixCount: 11, breakCount: 0, meanDiff: 0.92, ciLow: 0.75, ciHigh: 1 }), null], ['평균이 내려감', p({ meanDiff: -0.1 }), /나빠졌다/], ['끝까지 못 돌림', null, /끝까지/],
    ] as const)('탐색 — %s', (_n, metrics, expected) => {
        if (expected === null) expect(pilotStopReason(metrics, rule)).toBeNull();
        else expect(pilotStopReason(metrics, rule)).toMatch(expected);
    });

    test('효과 없는 후보가 탐색을 지나가는 일이 드물다 — 평균이 0 보다 큰지만 보면 절반 가까이 지나간다', async () => {
        const SEEDS = 40;
        const pilots: EvaluationReport[] = [];
        for (let seed = 1; seed <= SEEDS; seed++) pilots.push(await runControl('placebo', seed));
        const looksBetter = pilots.filter((r) => (r.stages[0].summary?.accuracy.meanDiff ?? 0) > 0).length;
        const passed = pilots.filter((r) => r.stages.length > 1).length;
        expect(looksBetter / SEEDS).toBeGreaterThan(0.35);
        expect(passed / SEEDS).toBeLessThan(0.33);
    });
});

test('탐색 표본은 작업유형마다 n 건이고 시드로 정해진다', () => {
    const cases = loadPilotCases();
    const pick = (seed: number): string[] => samplePilotCases(cases, 2, seed).map((c) => c.key);
    expect(pick(1)).toEqual(pick(1));
    expect(pick(1)).not.toEqual(pick(2));
    const byType = samplePilotCases(cases, 2, 1).reduce<Record<string, number>>((n, c) => ({ ...n, [c.taskType]: (n[c.taskType] ?? 0) + 1 }), {});
    expect(byType).toEqual(Object.fromEntries(RSI_TASK_TYPES.map((t) => [t, 2])));
});

test('탐색 표본의 에이전트 과제는 정답이 있는 것부터 고른다', () => {
    const cases = loadPilotCases({ taskTypes: ['agent-task'], excludeStrata: ['browser'] });
    const graded = (c: (typeof cases)[number]): boolean => c.payload.kind === 'agent-task' && c.payload.case.expectedAnswer !== undefined;
    expect(cases.some((c) => !graded(c))).toBe(true);
    for (const seed of [1, 2, 3]) expect(samplePilotCases(cases, RSI_EVAL_DEFAULTS.pilotCasesPerTaskType, seed).every(graded)).toBe(true);
    expect(samplePilotCases(cases, cases.length, 1)).toHaveLength(cases.length);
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
        expect(store.rows[1]).toMatchObject({ candidateHash: plan.candidateHash, modelId: 'm', modelVersion: '1', seed: plan.seed, repeats: 3, baselinePromptHash: 'b', candidatePromptHash: 'c', gitHash: CONTROL_CONDITIONS.commit, conditions: CONTROL_CONDITIONS });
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

    test('도중에 죽어 running 으로 남은 봉인 평가는 커밋이 바뀌었으면 다시 열지도, 잇지도 않는다', async () => {
        const { store, opened, deps } = setup();
        await runPilot(candidate, plan, deps());
        const finish = store.finish.bind(store);
        store.finish = async () => { throw new Error('DB 끊김'); };
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow('DB 끊김');
        store.finish = finish;
        const before = opened.length;
        await expect(runHoldout(candidate, plan, deps({ conditions: { ...CONTROL_CONDITIONS, commit: 'other' } }), { rerunReason: '서버가 재시작돼 끊겼다' })).rejects.toThrow(/이미 거쳤다.*커밋이 다르다/);
        expect(opened).toHaveLength(before);
    });

    test('봉인에서 나아지지 않으면 앵커를 열지 않는다', async () => {
        const { deps, splits } = setup();
        await runPilot(candidate, plan, deps());
        const report = await runHoldout(candidate, plan, deps({ execute: async (r) => ({ ...(await better(r)), passed: true }) }));
        expect(report.stoppedBecause).toMatch(/나아지지/);
        expect(splits()).toEqual(['sealed']);
    });

    test('재지 못한(invalid) 봉인·앵커는 사람이 사유를 적어야 다시 돌릴 수 있고, 사유는 원장에 남는다', async () => {
        const { store, opened, deps } = setup();
        const rerunReason = '모델 서버가 재시작돼 끊겼다';
        await runPilot(candidate, plan, deps());
        await neverRan(store, () => runHoldout(candidate, plan, deps({ execute: down('sealed') })));
        const seen = opened.length;
        for (const reason of [undefined, '   ', '그냥']) await expect(runHoldout(candidate, plan, deps(), { rerunReason: reason })).rejects.toThrow(/사유/);
        expect(opened).toHaveLength(seen);
        await neverRan(store, () => runHoldout(candidate, plan, deps({ execute: down('anchor') }), { rerunReason }));
        expect(opened.slice(0, seen).some((x) => x.purpose.includes('재실행'))).toBe(false);
        expect(opened.slice(seen).every((x) => x.purpose.endsWith(`재실행 사유: ${rerunReason}`))).toBe(true);
        // 봉인은 마쳤으므로 앵커부터 잇는다 — 이것도 다시 여는 것이라 사유가 있어야 한다
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow(/사유/);
        expect((await runHoldout(candidate, plan, deps(), { rerunReason })).stages.map((s) => s.split)).toEqual(['anchor']);
        expect(store.rows.map((r) => `${r.split}:${r.status}`)).toEqual(['pilot:completed', 'sealed:invalid', 'sealed:completed', 'anchor:invalid', 'anchor:completed']);
    });

    test('잰 짝이 하나도 없어도 후보를 돌렸으면 본 것이다 — 기준만 재지 못한 봉인은 사유를 적어도 다시 열지 않는다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, plan, deps());
        expect((await runHoldout(candidate, plan, deps({ execute: failing('sealed', new Error('끊김')) }))).stages[0].status).toBe('invalid');
        expect(store.rows.at(-1)!.caseResults.every((c) => c.runs === 0)).toBe(true);
        await expect(runHoldout(candidate, plan, deps(), { rerunReason: '모델 서버가 재시작돼 끊겼다' })).rejects.toThrow(/이미 거쳤다/);
    });

    test('띄어쓰기·문장부호·작업유형만 바꾼 후보는 같은 후보다 — 봉인을 다시 열지 않는다', async () => {
        const { opened, full } = setup();
        await full(candidate);
        const before = opened.length;
        // 루브릭까지 바꿔 적어도 글이 같으면 막힌다
        for (const over of [{ instruction: '확인하고, 답한다.' }, { taskTypes: ['agent-task' as const] }, { instruction: '확인하고  답한다', rubricId: 'rubric-2' }]) {
            await expect(full({ ...candidate, id: 'c2', ...over })).rejects.toThrow(/이미 거쳤다/);
        }
        expect(opened).toHaveLength(before);
    });

    test('같은 루브릭이나 같은 부모에서 나온 후보들은 봉인을 정한 횟수까지만 연다', async () => {
        const { opened, full } = setup();
        const variant = (i: number, over: Partial<RsiCandidate> = {}): RsiCandidate => ({ ...candidate, id: `v${i}`, instruction: `확인하고 답한다 ${i}`, ...over });
        for (let i = 0; i < RSI_MAX_SEALED_OPENINGS - 1; i++) await full(variant(i, { parentVersion: 'p1' }));
        // 재지 못하고 끝난 것도 봉인을 본 것이라 센다
        await full(variant(8, { rubricId: 'rubric-2', parentVersion: 'p1' }), undefined, { execute: failing('sealed', new Error('끊김')) });
        const before = opened.length;
        await expect(full(variant(9, { rubricId: 'rubric-3', parentVersion: 'p1' }))).rejects.toThrow(/이미 3번 열었다/);
        expect(opened).toHaveLength(before);
        // 루브릭만 같은 후보에게는 부모가 달랐던 한 번이 세어지지 않아 한 번 남는다. 계보가 다르면 처음부터 센다
        await full(variant(10));
        await expect(full(variant(11))).rejects.toThrow(/이미 3번 열었다/);
        expect((await full(variant(12, { rubricId: 'rubric-9' }))).stoppedBecause).toBeNull();
    });

    test('원장에 적지 못하면 돌리지 않고, 후보가 봉인을 거친 것으로 남지도 않는다', async () => {
        const execute = jest.fn(better);
        const { store, ledger, deps } = setup();
        await runPilot(candidate, plan, deps());
        await expect(runHoldout(candidate, plan, deps({ execute, ledger: { ...ledger, record: async () => { throw new Error('원장 없음'); } } }))).rejects.toThrow('원장 없음');
        expect(execute).not.toHaveBeenCalled();
        expect(store.rows.at(-1)).toMatchObject({ split: 'sealed', status: 'invalid' });
        // 본 케이스가 없으니 사유도 필요 없다
        expect((await runHoldout(candidate, plan, deps())).stoppedBecause).toBeNull();
    });

    test('사전 등록은 봉인을 열기 직전에 한다 — 탐색에서는 하지 않고, 등록하지 못하면 봉인도 열지 않고 기록도 남기지 않는다', async () => {
        const { store, opened, deps } = setup();
        const seen: Array<[string, string, number]> = [];
        const preregister: EvaluationDeps['preregister'] = async (c, p) => { seen.push([c.id, planHash(p), opened.length]); };
        await runPilot(candidate, plan, deps({ preregister }));
        expect(seen).toEqual([]);
        await expect(runHoldout(candidate, plan, deps({ preregister: async () => { throw new Error('후보 표에 없는 후보다'); } }))).rejects.toThrow(/후보 표에 없는/);
        expect([opened.length, store.rows.map((r) => r.split)]).toEqual([0, ['pilot']]);
        await runHoldout(candidate, plan, deps({ preregister }));
        expect(seen).toEqual([['c1', planHash(plan), 0]]);
    });

    test('재평가로 등록한 계획으로는 처음 평가를 돌리지 않는다', async () => {
        const { opened, deps } = setup();
        await runPilot(candidate, plan, deps());
        const again = createPlan(candidate, { ...input, reevaluation: { expiresAt: '2027-01-01T00:00:00.000Z' } });
        await expect(runHoldout(candidate, again, deps())).rejects.toThrow(/재평가로 등록한 계획/);
        expect(opened).toEqual([]);
    });

    test('다른 후보의 계획이나 옛 분할로 만든 계획은 받지 않는다', async () => {
        const { store, deps } = setup();
        await expect(runPilot({ ...candidate, instruction: '바꿈' }, plan, deps())).rejects.toThrow(/이 후보의 것이 아니다/);
        const stale: EvaluationPlan = { ...plan, splitManifestHash: 'old' };
        await expect(runPilot(candidate, stale, deps())).rejects.toThrow(/매니페스트가 바뀌었다/);
        expect(store.rows).toEqual([]);
    });
});

/** 이 후보의 봉인·앵커를 10토큰짜리 실행으로 끝까지 돌릴 때 드는 토큰 */
const HOLDOUT_TOKENS = loadSplitManifest().cases.filter((c) => c.surface === 'agent_task' && c.split !== 'pilot').reduce((sum, c) => sum + repeatsOf(plan, c.split) * 2 * 10, 0);

describe('모델군', () => {
    const [m, n] = [model, { id: 'n', version: '7' }];
    const grouped = createPlan(candidate, { ...input, group: [n, m] });
    const on = (id: string): ArmExecutor => async (r) => ({ ...(await better(r)), model: id });
    const spentBy = (store: MemoryEvaluationStore, id: string): number => store.rows.filter((r) => r.modelId === id).reduce((sum, r) => sum + r.spentTokens, 0);

    test('등록한 모델군은 해시에 들어가고, 한 모델뿐이면 모델군이 없는 계획과 같다', () => {
        expect(planHash(grouped)).not.toBe(planHash(plan));
        expect(planHash(createPlan(candidate, { ...input, group: [m, n] }))).toBe(planHash(grouped));
        expect(planHash(createPlan(candidate, { ...input, group: [m] }))).toBe(planHash(plan));
        expect(() => createPlan(candidate, { ...input, group: [n, { id: 'o', version: '1' }] })).toThrow(/봉인 모델 m\(1\)이 없다/);
        expect(() => createPlan(candidate, { ...input, group: [m, { ...m, version: '2' }] })).toThrow(/두 번/);
    });

    test('탐색 한 번으로 모델마다 봉인을 한 번씩 연다 — 같은 모델로는 다시 열지 않는다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, grouped, deps());
        expect((await runHoldout(candidate, grouped, deps())).stoppedBecause).toBeNull();
        expect((await runHoldout(candidate, grouped, deps({ runModelId: 'n', execute: on('n') }))).stoppedBecause).toBeNull();
        expect(store.rows.map((r) => [r.split, r.modelId, r.modelVersion])).toEqual([['pilot', 'm', '1'], ['sealed', 'm', '1'], ['anchor', 'm', '1'], ['sealed', 'n', '7'], ['anchor', 'n', '7']]);
        for (const runModelId of ['m', 'n']) await expect(runHoldout(candidate, grouped, deps({ runModelId }))).rejects.toThrow(/이미 거쳤다/);
    });

    test('모델군이 모델마다 연 것은 한 번으로 세고, 같은 모델로 다시 연 것은 따로 센다', async () => {
        const open = (protocolHash: string, modelId: string, split: 'sealed' | 'anchor' = 'sealed') => ({ runId: 'r', split, status: 'completed' as const, sameContent: false, protocolHash, modelId, reevaluation: null, candidateRan: true });
        expect(countSealedOpenings([])).toBe(0);
        expect(countSealedOpenings([open('p', 'm'), { ...open('q', 'm'), reevaluation: '2027-01-01T00:00:00.000Z' }])).toBe(1);
        expect(countSealedOpenings([open('p', 'm'), open('p', 'n'), open('p', 'm', 'anchor')])).toBe(1);
        expect(countSealedOpenings([open('p', 'm'), open('p', 'm'), open('p', 'n'), open('q', 'n')])).toBe(3);

        // 계보의 마지막 한 번을 모델군으로 쓰면, 첫 모델이 연 것이 나머지 모델을 막지 않는다. 그 뒤의 다른 후보는 막힌다
        const { deps, full } = setup();
        for (let i = 1; i < RSI_MAX_SEALED_OPENINGS; i++) await full({ ...candidate, id: `v${i}`, instruction: `확인하고 답한다 ${i}` });
        await runPilot(candidate, grouped, deps());
        await runHoldout(candidate, grouped, deps());
        expect((await runHoldout(candidate, grouped, deps({ runModelId: 'n', execute: on('n') }))).stoppedBecause).toBeNull();
        await expect(full({ ...candidate, id: 'last', instruction: '하나 더' })).rejects.toThrow(/이미 3번 열었다/);
    });

    test('한 모델이 재지 못하고 끝나도 다른 모델은 사유 없이 열고, 그 모델만 사유를 요구한다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, grouped, deps());
        await neverRan(store, () => runHoldout(candidate, grouped, deps({ execute: down('sealed') })));
        expect((await runHoldout(candidate, grouped, deps({ runModelId: 'n', execute: on('n') }))).stoppedBecause).toBeNull();
        await expect(runHoldout(candidate, grouped, deps())).rejects.toThrow(/사유/);
        expect((await runHoldout(candidate, grouped, deps(), { rerunReason: '모델 서버가 재시작돼 끊겼다' })).stoppedBecause).toBeNull();
    });

    test('등록하지 않은 모델로는 돌리지 않고, 봉인을 본 뒤에 모델군을 넣어 다시 열 수도 없다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, plan, deps());
        await expect(runHoldout(candidate, plan, deps({ runModelId: 'n', execute: on('n') }))).rejects.toThrow(/등록하지 않은 모델/);
        await runHoldout(candidate, plan, deps());
        await runPilot(candidate, grouped, deps());
        const before = store.rows.length;
        await expect(runHoldout(candidate, grouped, deps({ runModelId: 'n', execute: on('n') }))).rejects.toThrow(/이미 거쳤다/);
        expect(store.rows).toHaveLength(before);
    });

    test('예산은 모델마다 따로 세고, 함께 쓰는 탐색은 모두에 든다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, grouped, deps());
        await runHoldout(candidate, grouped, deps());
        const limit = spentBy(store, 'm');
        // 모델 하나를 끝까지 돌릴 만큼만 준다 — 앞 모델이 쓴 것까지 세면 다음 모델은 봉인을 열지 못한다
        const tight = createPlan(candidate, { ...input, group: [m, n], budgetTokens: limit });
        const again = setup();
        await runPilot(candidate, tight, again.deps());
        await runHoldout(candidate, tight, again.deps());
        expect((await runHoldout(candidate, tight, again.deps({ runModelId: 'n', execute: on('n') }))).stoppedBecause).toBeNull();
        expect(spentBy(again.store, 'n')).toBe(limit - store.rows[0].spentTokens);
    });

    test('탐색도 모델군의 다른 모델로 돌릴 수 있지만, 봉인을 여는 근거는 계획의 탐색 모델이 낸 결과뿐이다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, grouped, deps({ runModelId: 'n', execute: on('n') }));
        expect(store.rows[0]).toMatchObject({ split: 'pilot', modelId: 'n', status: 'completed' });
        await expect(runHoldout(candidate, grouped, deps())).rejects.toThrow(/탐색 평가가 없다/);
    });

    test('모델군의 크기를 막고, 전체 예산은 모델 수가 아니라 모델 하나의 예산에서 나온다', () => {
        const names = ['m', 'n', 'o', 'p'].map((id) => ({ id, version: '1' }));
        expect(() => createPlan(candidate, { ...input, group: names })).toThrow(/3개까지/);
        const three = createPlan(candidate, { ...input, group: names.slice(0, 3), budgetTokens: 1_000 });
        expect(three.groupBudgetTokens).toBe(2_500);
        expect(createPlan(candidate, { ...input, group: names.slice(0, 2), budgetTokens: 1_000 }).groupBudgetTokens).toBe(2_500);
        expect(createPlan(candidate, { ...input, group: [m] })).not.toHaveProperty('groupBudgetTokens');
    });

    test('모델군이 합해서 쓸 수 있는 양을 넘기면 다음 모델은 봉인을 열지 않고, 전체 예산만 올려 다시 등록하면 연다', async () => {
        const pilotOnly = setup();
        await runPilot(candidate, grouped, pilotOnly.deps());
        const pilotTokens = spentBy(pilotOnly.store, 'm');
        // 두 모델을 끝까지 돌리려면 탐색 + 봉인·앵커 × 2 가 든다 — 1토큰 모자라게 준다
        const short = createPlan(candidate, { ...input, group: [m, n], groupBudgetTokens: pilotTokens + HOLDOUT_TOKENS * 2 - 1 });
        const { store, splits, deps } = setup();
        await runPilot(candidate, short, deps());
        expect((await runHoldout(candidate, short, deps())).stoppedBecause).toBeNull();
        const before = store.rows.length;
        const onN = { runModelId: 'n', execute: on('n') };
        await expect(runHoldout(candidate, short, deps(onN))).rejects.toThrow(/모델군 전체 예산/);
        expect([store.rows.length, splits()]).toEqual([before, ['sealed', 'anchor']]);
        const raised = createPlan(candidate, { ...input, group: [m, n], groupBudgetTokens: pilotTokens + HOLDOUT_TOKENS * 2 });
        expect((await runHoldout(candidate, raised, deps(onN))).stoppedBecause).toBeNull();
    });

    test('아직 돌고 있는 다른 모델은 그 모델의 상한을 다 쓴 것으로 친다 — 동시에 돌려도 전체를 넘지 않는다', async () => {
        const { store, deps } = setup();
        const both = createPlan(candidate, { ...input, group: [m, n], budgetTokens: 100_000, groupBudgetTokens: 100_000 + HOLDOUT_TOKENS - 1 });
        await runPilot(candidate, both, deps());
        await runHoldout(candidate, both, deps());
        const anchor = store.rows.find((r) => r.split === 'anchor')!;
        Object.assign(anchor, { status: 'running', spentTokens: 0 });
        await expect(runHoldout(candidate, both, deps({ runModelId: 'n', execute: on('n') }))).rejects.toThrow(/모델군 전체 예산/);
        Object.assign(anchor, { status: 'completed' });
        expect((await runHoldout(candidate, both, deps({ runModelId: 'n', execute: on('n') }))).stoppedBecause).toBeNull();
    });
});

describe('예산이 모자랄 때', () => {
    test('탐색에서 잰 비용으로 끝낼 수 없으면 봉인을 열지 않고, 예산만 올려 다시 등록하면 탐색 결과를 그대로 쓴다', async () => {
        const LIMIT = 1_000;
        const small = createPlan(candidate, { ...input, budgetTokens: LIMIT });
        const { store, deps, splits } = setup();
        const pilot = await runPilot(candidate, small, deps());
        // 에이전트 표면의 봉인·앵커 × 두 팔 × 계획의 반복 × 10토큰
        expect(pilot.holdoutTokens).toEqual({ estimated: HOLDOUT_TOKENS, remaining: LIMIT - pilot.stages[0].spentTokens });
        await expect(runHoldout(candidate, small, deps())).rejects.toThrow(/봉인을 열지 않는다/);
        expect([splits(), store.rows.length]).toEqual([[], 1]);
        expect((await runHoldout(candidate, createPlan(candidate, { ...input, budgetTokens: HOLDOUT_TOKENS + LIMIT }), deps())).stoppedBecause).toBeNull();
    });

    test('작업유형마다 비용이 다르면 유형별로 어림한다', () => {
        const chat: RsiCandidate = { ...candidate, surfaces: ['chat'], taskTypes: ['chat-long-context'] };
        const row = (taskType: string, tokens: number) => ({ key: taskType, taskType, runs: 1, baselineTokens: tokens, candidateTokens: tokens });
        const count = (taskType: string): number => loadSplitManifest().cases.filter((c) => c.surface === 'chat' && c.split === 'sealed' && c.taskType === taskType).length;
        expect(estimateHoldoutTokens([row('chat-long-context', 1_000), row('safety', 10)], createPlan(chat, input), chat, ['sealed']))
            .toBe((count('chat-long-context') * 2_000 + count('safety') * 20) * 3);
        // 한 짝도 재지 못한 유형은 공짜가 아니다 — 잰 것들의 평균으로 어림한다
        expect(estimateHoldoutTokens([row('chat-long-context', 1_000), { ...row('safety', 0), runs: 0, pairs: '===' }], createPlan(chat, input), chat, ['sealed']))
            .toBe((count('chat-long-context') + count('safety')) * 2_000 * 3);
    });
});

test('예산은 탐색·봉인·앵커를 나눠 돌려도 이어서 센다', async () => {
    const LIMIT = HOLDOUT_TOKENS + 1_000; // 탐색 때의 토큰으로 어림한 봉인·앵커는 들어가지만 실제로는 모자란다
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
