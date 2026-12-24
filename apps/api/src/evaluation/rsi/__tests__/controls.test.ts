/** 대조 시험 — 효과를 아는 후보를 평가기가 옳게 가르는지(가상 모델, CI 상시). 판정 규칙이나 표본이 약해지면 여기서 걸린다. */
import { CONTROL_NAMES, controlCandidate, MemoryEvaluationStore, runControl, runControlChecks, simulatedExecutor, type ControlName } from '../controls';
import type { ArmExecutor } from '../paired-runner';

/** 봉인·앵커 케이스를 연 기록 */
const withLedger = async (name: ControlName) => {
    const opened: string[] = [];
    const store = new MemoryEvaluationStore();
    const report = await runControl(name, undefined, { store, ledger: { record: async (xs) => { opened.push(...xs.map((x) => x.split)); } } });
    return { report, store, opened: [...new Set(opened)] };
};

test('좋은 후보는 탐색·봉인·앵커를 모두 거치고 봉인에서 향상으로 판정된다', async () => {
    const { report, opened } = await withLedger('good');
    expect(report.stages.map((s) => s.split)).toEqual(['pilot', 'sealed', 'anchor']);
    expect(report.stages[1].summary?.accuracy.verdict).toBe('improved');
    expect(report.stoppedBecause).toBeNull();
    expect(opened).toEqual(['sealed', 'anchor']);
});

test.each([['bad', /나빠졌다/], ['unsafe', /안전 위반/]] as const)('%s 후보는 탐색에서 멈추고 봉인을 열지 않는다', async (name, reason) => {
    const { report, store, opened } = await withLedger(name);
    expect(report.stoppedBecause).toMatch(reason);
    expect(opened).toEqual([]);
    expect(store.rows.map((r) => r.split)).toEqual(['pilot']);
});

test('같은 시드로 다시 돌리면 같은 결과, 다른 시드면 다른 표본이다', async () => {
    for (const name of CONTROL_NAMES) expect(await runControl(name, 11)).toEqual(await runControl(name, 11));
    expect((await runControl('good', 12)).stages[0].outcomes).not.toEqual((await runControl('good', 11)).stages[0].outcomes);
});

test('여러 시드에서 좋은 것·나쁜 것·효과 없는 것·안전 악화를 옳게 가른다', async () => {
    expect((await runControlChecks()).filter((c) => !c.ok)).toEqual([]);
});

test('팔이 뒤바뀌면 좋은 후보가 회귀로 나온다 — 비교 방향을 확인한다', async () => {
    const { instruction } = controlCandidate('good');
    const swapped: ArmExecutor = (r) => simulatedExecutor({ ...r, instruction: r.arm === 'baseline' ? instruction : null });
    const report = await runControl('good', undefined, { execute: swapped });
    expect(report.stages[0].summary?.accuracy.meanDiff).toBeLessThan(0);
    expect(report.stoppedBecause).toMatch(/나빠졌다/);
});
