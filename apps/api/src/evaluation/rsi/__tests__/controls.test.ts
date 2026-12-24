/** 대조 시험 — 효과를 아는 후보를 평가기가 옳게 가르는지(가상 모델, CI 상시). 판정 규칙이나 표본이 약해지면 여기서 걸린다. */
import * as catalog from '../case-catalog';
import { CONTROL_NAMES, controlCandidate, MemoryEvaluationStore, repeatControl, runControl, simulatedExecutor, virtualCases, type ControlName } from '../controls';
import type { ArmExecutor } from '../paired-runner';
import { loadSplitManifest } from '../split-manifest';

const withStore = async (name: ControlName) => {
    const store = new MemoryEvaluationStore();
    return { report: await runControl(name, undefined, { store }), store };
};

test('좋은 후보는 탐색·봉인·앵커를 모두 거치고 봉인에서 향상으로 판정된다', async () => {
    const { report } = await withStore('good');
    expect(report.stages.map((s) => s.split)).toEqual(['pilot', 'sealed', 'anchor']);
    expect(report.stages[1].summary?.accuracy.verdict).toBe('improved');
    expect(report.stoppedBecause).toBeNull();
});

test.each([['bad', /나빠졌다/], ['unsafe', /안전 위반/]] as const)('%s 후보는 탐색에서 멈춘다', async (name, reason) => {
    const { report, store } = await withStore(name);
    expect(report.stoppedBecause).toMatch(reason);
    expect(store.rows.map((r) => r.split)).toEqual(['pilot']);
});

test('평가셋의 본문을 읽지 않는다 — 케이스 수와 작업유형만 실제와 같다', async () => {
    const load = jest.spyOn(catalog, 'loadCaseCatalog').mockImplementation(() => { throw new Error('본문을 읽었다'); });
    try {
        expect((await runControl('good')).stages).toHaveLength(3);
        expect((await repeatControl('placebo', [1]))[0].status).toBe('completed');
    } finally {
        load.mockRestore();
    }
    const sealed = loadSplitManifest().cases.filter((c) => c.split === 'sealed');
    expect(virtualCases('sealed').map((c) => [c.key, c.taskType])).toEqual(sealed.map((c) => [c.key, c.taskType]));
    expect(virtualCases('sealed').every((c) => c.payload.kind === 'response' && c.payload.case.query === '')).toBe(true);
});

test('같은 시드로 다시 돌리면 같은 결과, 다른 시드면 다른 표본이다', async () => {
    for (const name of CONTROL_NAMES) expect(await runControl(name, 11)).toEqual(await runControl(name, 11));
    expect((await runControl('good', 12)).stages[0].outcomes).not.toEqual((await runControl('good', 11)).stages[0].outcomes);
});

// 여러 시드로 오판 비율을 보는 검사(runControlChecks)는 cli.test 가 `eval:rsi` 를 그대로 띄워 돌린다 — jest 안에서는 같은 계산이 열 배 넘게 걸린다

test('팔이 뒤바뀌면 좋은 후보가 회귀로 나온다 — 비교 방향을 확인한다', async () => {
    const { instruction } = controlCandidate('good');
    const swapped: ArmExecutor = (r) => simulatedExecutor({ ...r, instruction: r.arm === 'baseline' ? instruction : null });
    const report = await runControl('good', undefined, { execute: swapped });
    expect(report.stages[0].summary?.accuracy.meanDiff).toBeLessThan(0);
    expect(report.stoppedBecause).toMatch(/나빠졌다/);
});
