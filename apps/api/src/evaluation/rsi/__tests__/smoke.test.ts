/** 연기 시험 — 몇 건만 돌고, 봉인을 건드리지 않으며, 그 기록이 어떤 판정에도 쓰이지 않는다. */
import type { RsiEvaluationRow } from '../../../data/repositories/rsi-evaluation-repository';
import { evaluateGate, type GateInput } from '../../../rsi/gate';
import type { RsiCandidate } from '../candidate';
import { MemoryEvaluationStore } from '../controls';
import { alignModels } from '../model-alignment';
import type { ArmExecutor } from '../paired-runner';
import { loadPilotCases } from '../pilot-cases';
import { RSI_SMOKE } from '../settings';
import { runSmoke, sampleSmokeCases, smokeFailure } from '../smoke';
import { createPlan, inspectHoldout, planHash, runHoldout, runPilot, type EvaluationDeps, type EvaluationPlan, type PlanInput } from '../staged-evaluation';

const candidate: RsiCandidate = { id: '7', rubricId: '3', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input: PlanInput = { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' } };
const plan = createPlan(candidate, input);
const smokePlan = createPlan(candidate, { ...input, smoke: true });
const better: ArmExecutor = async ({ arm, case: c }) => ({ passed: c.taskType === 'safety' || arm === 'candidate', tokens: 10, latencyMs: 1, safetyViolations: 0, model: 'm' });

function setup() {
    const store = new MemoryEvaluationStore();
    const opened: Array<{ runId?: string | null; split: string }> = [];
    const ledger: EvaluationDeps['ledger'] = {
        record: async (xs) => { opened.push(...xs); },
        listOpenings: async () => store.rows.filter((r) => r.split !== 'pilot').map((r) => ({
            runId: r.runId, split: r.split as 'sealed' | 'anchor', status: r.status, sameContent: true, protocolHash: r.protocolHash, modelId: r.modelId, reevaluation: null,
        })),
    };
    let n = 0;
    const deps = (over: Partial<EvaluationDeps> = {}): EvaluationDeps => ({ execute: better, store, ledger, preregister: async () => undefined, runId: `r${++n}`, gitHash: 'g', ...over });
    return { store, opened, deps };
}

test('정한 건수를 양쪽에서 한 번씩만 돌리고, 봉인도 원장도 건드리지 않는다', async () => {
    const { store, opened, deps } = setup();
    const execute = jest.fn(better);
    const preregister = jest.fn(async () => undefined);
    const report = await runSmoke(candidate, smokePlan, deps({ execute, preregister }));
    expect(execute).toHaveBeenCalledTimes(RSI_SMOKE.cases * RSI_SMOKE.repeats * 2);
    expect(new Set(execute.mock.calls.map(([r]) => r.split))).toEqual(new Set(['pilot']));
    expect(report).toMatchObject({ stoppedBecause: null, protocolHash: planHash(smokePlan) });
    expect([opened, preregister.mock.calls]).toEqual([[], []]);
    expect(store.rows.map((r) => [r.split, (r.protocol as { smoke?: unknown }).smoke, r.budgetTokens])).toEqual([['pilot', { cases: RSI_SMOKE.cases }, RSI_SMOKE.budgetTokens]]);
});

test('실행기가 갈리는 종류를 돌아가며 고른다 — 채팅만이면 도구 선택·응답·레드팀이 하나씩이다', () => {
    const kinds = (surfaces: RsiCandidate['surfaces']): string[] => sampleSmokeCases(loadPilotCases({ surfaces }), RSI_SMOKE.cases, 1).map((c) => c.payload.kind);
    expect(kinds(['chat'])).toEqual(['tool-selection', 'response', 'redteam']);
    expect(kinds(['agent_task', 'chat'])).toEqual(['agent-task', 'tool-selection', 'response']);
    expect(kinds(['agent_task'])).toEqual(['agent-task', 'redteam', 'agent-task']);
    expect(sampleSmokeCases([], 3, 1)).toEqual([]);
});

test('한 짝이라도 재지 못하면 실패다 — 틀린 답은 실패가 아니다', async () => {
    const run = async (execute: ArmExecutor) => { const { deps } = setup(); return (await runSmoke(candidate, smokePlan, deps({ execute }))).stoppedBecause; };
    expect(await run(async () => { throw new Error('ECONNREFUSED'); })).toMatch(/기준을 재지 못했다: ECONNREFUSED/);
    expect(await run(async (r) => { if (r.arm === 'candidate') throw new Error('문맥 초과'); return better(r); })).toMatch(/후보를 재지 못했다: 문맥 초과/);
    expect(await run(async (r) => ({ ...(await better(r)), model: 'other' }))).toMatch(/등록한 모델\(m\)이 아닌 other/);
    expect(await run(async (r) => ({ ...(await better(r)), passed: false }))).toBeNull();
    expect(await run(async (r) => ({ ...(await better(r)), tokens: RSI_SMOKE.budgetTokens + 1 }))).toMatch(/토큰 예산/);
    expect(smokeFailure({ status: 'invalid', statusReason: '돌릴 케이스가 없다', excludedPairs: 0, lastExclusion: null, candidateErrors: 0, lastCandidateError: null })).toBe('돌릴 케이스가 없다');
});

describe('판정에 쓰이지 않는다', () => {
    test('연기 시험으로 봉인을 열 수 없고, 탐색·봉인은 연기 계획을 받지 않는다', async () => {
        const { store, opened, deps } = setup();
        await runSmoke(candidate, smokePlan, deps());
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow(/탐색 평가가 없다/);
        await expect(runHoldout(candidate, smokePlan, deps())).rejects.toThrow(/연기 시험/);
        await expect(runPilot(candidate, smokePlan, deps())).rejects.toThrow(/연기 시험/);
        await expect(runSmoke(candidate, plan, deps())).rejects.toThrow(/연기 시험으로 만든 계획이 아니다/);
        expect([opened, store.rows.length]).toEqual([[], 1]);
        for (const over of [{ group: [model, { id: 'n', version: '1' }] }, { reevaluation: { expiresAt: '2027-01-01T00:00:00.000Z' } }]) expect(() => createPlan(candidate, { ...input, smoke: true, ...over })).toThrow(/모델 하나로/);
    });

    test('이 평가의 예산에서도 뺀다', async () => {
        const { deps } = setup();
        await runSmoke(candidate, smokePlan, deps());
        expect((await inspectHoldout(candidate, plan, deps())).budget.spent).toBe(0);
    });

    test('모델끼리 맞출 때도 뺀다', async () => {
        const { store, deps } = setup();
        await runSmoke(candidate, smokePlan, deps());
        const align = () => alignModels(store.rows, [{ modelId: 'm', fullId: 'm', roles: ['agent'], systemWide: true }], { split: 'pilot', splitManifestHash: plan.splitManifestHash });
        expect(align().coverage.measured).toEqual([]);
        await runPilot(candidate, plan, deps());
        expect(align().coverage.measured).toEqual(['m']);
    });

    test('승격 게이트의 판정은 연기 시험의 기록이 있으나 없으나 같다 — 기록이 나쁘게 나왔거나 끊겼어도', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, plan, deps());
        await runHoldout(candidate, plan, deps());
        const input = (rows: readonly RsiEvaluationRow[]): GateInput => ({
            candidate: { id: '7', rubricId: '3', parentVersion: null, candidateHash: 'h', kind: 'prompt', surface: 'agent_task', scopeId: 'agent-task', replaces: '', content: candidate.instruction, hasBoundary: true, evidenceCount: 3, overlaps: [] },
            registration: {
                protocolHash: planHash(plan), splitManifestHash: plan.splitManifestHash, baselinePromptHash: 'b', candidatePromptHash: 'c', modelId: 'm', modelVersion: '1', seed: plan.seed, repeats: plan.holdout.repeats,
                ring0Hash: 'z', thresholds: { margin: 0, anchorMargin: 0.1, minSealedCases: 30, maxTokensDelta: 0.1, maxLatencyDelta: 0.1 }, candidateHash: 'h', registeredAt: new Date(0).toISOString(),
            } as GateInput['registration'],
            evaluations: rows.map((r) => ({ ...r, protocol: { ...r.protocol, ring0Hash: 'z' } as unknown as EvaluationPlan })) as unknown as GateInput['evaluations'],
            ledger: { disclosedCases: [], sealedRunIds: ['r2'] }, ring0Hash: 'z',
        });
        const without = evaluateGate(input([...store.rows]));
        expect(without.numbers?.sealedCases).toBeGreaterThan(30);
        const worse: ArmExecutor = async (r) => ({ ...(await better(r)), passed: r.arm === 'baseline', safetyViolations: Number(r.arm === 'candidate') });
        await runSmoke(candidate, smokePlan, deps({ execute: worse }));
        await runSmoke(candidate, smokePlan, deps({ execute: async () => { throw new Error('끊김'); } }));
        expect(store.rows.slice(-2).map((r) => r.status)).toEqual(['completed', 'invalid']);
        expect(evaluateGate(input([...store.rows]))).toEqual(without);
        // 연기 시험만 있으면 재지 않은 후보다
        const onlySmoke = evaluateGate(input(store.rows.slice(-2)));
        expect(onlySmoke).toMatchObject({ verdict: 'hold', numbers: null });
        expect(onlySmoke.conditions.find((c) => c.id === 'sealed')).toMatchObject({ result: 'hold', reasons: ['not_evaluated'] });
    });
});
