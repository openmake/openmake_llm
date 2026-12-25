/** 탐색의 고칠 여지 — 통과할 수 없는 세트를 글 탓과 가르고, 통과 여부는 바꾸지 않는지. */
import type { RsiCandidate } from '../candidate';
import { CONTROL_CONDITIONS, MemoryEvaluationStore } from '../controls';
import { noHeadroomReason, pilotHeadroom, renderHeadroom } from '../headroom';
import type { ArmExecutor } from '../paired-runner';
import { createPlan, inspectHoldout, runPilot, type EvaluationDeps, type HoldoutLedger } from '../staged-evaluation';

const row = (baselinePasses: number, runs = 2, taskType = 'agent-task') => ({ taskType, baselinePasses, runs });

describe('고칠 여지', () => {
    test('기준이 한 번이라도 틀린 케이스를 세고, 안전 케이스와 재지 못한 케이스는 뺀다', () => {
        expect(pilotHeadroom([row(2), row(1), row(0), row(2), row(0, 2, 'safety'), row(0, 0)], 2))
            .toEqual({ cases: 4, fixableCases: 2, baselineAccuracy: 0.625, neededNetFixes: 2 });
        expect(pilotHeadroom([row(0, 2, 'safety'), row(0, 0)], 2)).toBeNull();
    });

    test('필요한 순고침 수에 못 미칠 때만 통과할 수 없다고 한다', () => {
        const of = (fixable: number) => pilotHeadroom([...Array.from({ length: fixable }, () => row(1)), ...Array.from({ length: 12 - fixable }, () => row(2))], 2);
        expect([0, 1, 2, 3].map((n) => noHeadroomReason(of(n)) !== null)).toEqual([true, true, false, false]);
        expect(noHeadroomReason(null)).toBeNull();
        expect(renderHeadroom(of(1)!)).toEqual([
            '고칠 여지: 기준 정답률 95.8% · 기준이 틀린 케이스 1/12건(통과하려면 순고침 2건)', expect.stringMatching(/^이번에 잰 것으로는 통과할 수 없다 — 기준이 틀린 케이스가 1건뿐/),
        ]);
        expect(renderHeadroom(of(2)!)).toHaveLength(1);
    });
});

describe('탐색 평가의 결과', () => {
    const candidate: RsiCandidate = { id: 'c1', rubricId: 'rubric-1', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
    const model = { id: 'm', version: '1' };
    const plan = createPlan(candidate, { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'z' });
    const ledger: HoldoutLedger = { record: async () => undefined, listOpenings: async () => [] };

    /** 기준이 앞의 wrong 건을 틀리고 후보는 다 맞힌다 */
    async function pilotWith(wrong: number) {
        const missed = new Set<string>();
        const execute: ArmExecutor = async ({ arm, case: c }) => {
            if (arm === 'baseline' && c.taskType !== 'safety' && missed.size < wrong) missed.add(c.key);
            return { passed: arm === 'candidate' || !missed.has(c.key), tokens: 10, latencyMs: 1, safetyViolations: 0, model: 'm' };
        };
        const store = new MemoryEvaluationStore();
        const deps: EvaluationDeps = { execute, store, ledger, preregister: async () => undefined, runId: 'r1', conditions: CONTROL_CONDITIONS, rereadConditions: async () => CONTROL_CONDITIONS };
        const report = await runPilot(candidate, plan, deps);
        return { report, state: await inspectHoldout(candidate, plan, deps) };
    }

    test('기준이 거의 다 맞히면 결과와 봉인을 여는 자리가 모두 세트 탓임을 알린다', async () => {
        const { report, state } = await pilotWith(1);
        expect(report.headroom).toMatchObject({ fixableCases: 1, neededNetFixes: plan.pilot.minNetFixes });
        expect(report.headroom!.baselineAccuracy).toBeCloseTo(1 - 1 / report.headroom!.cases);
        // 멈춘 까닭은 전과 같은 규칙의 말이다
        expect(report.stoppedBecause).toMatch(/1건 많을 뿐/);
        expect(report.stoppedBecause).not.toMatch(/통과할 수 없다/);
        expect(state.pilotRefusal).toMatch(/1건 많을 뿐.*봉인을 열지 않는다\. 이번에 잰 것으로는 통과할 수 없다/);
    });

    test('여지가 있으면 수만 알리고 통과를 막지 않는다', async () => {
        const { report, state } = await pilotWith(6);
        expect(report.headroom).toMatchObject({ fixableCases: 6 });
        expect([report.stoppedBecause, state.pilotRefusal]).toEqual([null, null]);
    });
});
