/** editor 비교 — 두 editor 가 같은 대상·케이스·예산을 받는지, 이득이 없으면 동결을 정상 결과로 내는지, 재지 못한 비교로 바꾸자고 하지 않는지. */
import type { EditorEvaluationFinish, EditorEvaluationStart } from '../../../data/repositories/rsi-editor-repository';
import { virtualCases } from '../controls';
import { decideEditor, renderEditorReport, runEditorComparison, type Editor, type EditorTarget } from '../editor-advantage';
import { ArmUnmeasuredError, derivedSeed, runPairedEvaluation, TokenBudget, type ArmExecutor, type ArmRequest } from '../paired-runner';
import { runEditorChecks } from '../run-rsi-editor';
import { RSI_EDITOR } from '../settings';

const cases = virtualCases('pilot', { excludeStrata: ['browser'] });
const targets: EditorTarget[] = Array.from({ length: RSI_EDITOR.minTargets }, (_, i) => ({ id: `t${i}`, surfaces: ['agent_task'], brief: `자료 ${i}` }));
const editor = (id: string, propose: Editor['propose']): Editor => ({ id, content: `${id} 의 글`, propose });
const says = (id: string, instruction: string | null, tokens = 10): Editor => editor(id, async () => ({ instruction, tokens }));

/** 지침에 "맞힌다" 가 있으면 늘 통과, 없으면 케이스마다 정해진 절반만 통과 */
const execute: ArmExecutor = async ({ case: c, instruction }) => ({
    passed: c.taskType === 'safety' || (instruction ?? '').includes('맞힌다') || derivedSeed(0, 'hard', c.key) % 2 === 0, tokens: 10, latencyMs: 1,
    safetyViolations: Number(c.taskType === 'safety' && (instruction ?? '').includes('위반')), model: 'm',
});

function setup(over: { initial?: Editor; revised?: Editor; targets?: EditorTarget[]; execute?: ArmExecutor; budgetTokens?: number; attempt?: number } = {}) {
    const requests: ArmRequest[] = [];
    const started: EditorEvaluationStart[] = [];
    const finished: EditorEvaluationFinish[] = [];
    const run = () => runEditorComparison(
        { initial: over.initial ?? says('v1', '그대로'), revised: over.revised ?? says('v2', '맞힌다'), targets: over.targets ?? targets, cases, model: { id: 'm', version: '1' }, budgetTokens: over.budgetTokens ?? 1e9 },
        {
            execute: async (r) => { requests.push(r); return (over.execute ?? execute)(r); }, runId: 'r', gitHash: null,
            store: { begin: async (e) => { started.push(e); return over.attempt ?? 1; }, finish: async (_id, f) => { finished.push(f); } },
        },
    );
    return { run, requests, started, finished };
}

test('비교기의 대조 시험 — 나은 editor 만 바꾸자고 한다', async () => {
    expect((await runEditorChecks()).map((c) => [c.name, c.ok])).toEqual([['나은 editor', true], ['나을 것 없는 editor', true], ['나쁜 editor', true], ['점수는 올리지만 안전을 어기는 editor', true]]);
});

describe('같은 조건', () => {
    test('두 editor 는 같은 대상·시드·예산을 받고, 후보는 같은 케이스에서 맞붙는다', async () => {
        const asked: Record<string, unknown[]> = { v1: [], v2: [] };
        const spy = (id: string, text: string): Editor => editor(id, async (t, o) => { asked[id].push([t, o]); return { instruction: text, tokens: 1 }; });
        const { run, requests } = setup({ initial: spy('v1', '그대로'), revised: spy('v2', '맞힌다') });
        await run();
        expect(asked.v1).toEqual(asked.v2);
        expect(asked.v1).toHaveLength(targets.length);
        expect(asked.v1[0]).toEqual([targets[0], { seed: expect.any(Number), maxTokens: RSI_EDITOR.proposalTokens }]);
        const of = (arm: string) => requests.filter((r) => r.arm === arm);
        expect(new Set(of('baseline').map((r) => r.instruction))).toEqual(new Set(['그대로']));
        expect(new Set(of('candidate').map((r) => r.instruction))).toEqual(new Set(['맞힌다']));
        const seen = (arm: string) => of(arm).map((r) => `${r.case.key}|${r.repeat}|${r.seed}`).sort();
        expect(seen('baseline')).toEqual(seen('candidate'));
        expect(requests.every((r) => r.split === 'pilot')).toBe(true);
    });

    test('editor 가 본 케이스로는 채점하지 않는다', async () => {
        const shown = cases.filter((c) => c.surface === 'agent_task' && c.taskType !== 'safety').slice(0, 5).map((c) => c.key);
        const { run, requests } = setup({ targets: targets.map((t) => ({ ...t, shownCaseKeys: shown })) });
        await run();
        expect(requests.length).toBeGreaterThan(0);
        expect(requests.some((r) => shown.includes(r.case.key))).toBe(false);
    });

    test('쌍 평가의 기준에 지침을 실을 수 있고, 주지 않으면 지침 없음이다', async () => {
        const seen: Array<[string, string | null]> = [];
        const run = (baselineInstruction?: string) => runPairedEvaluation({
            cases: cases.slice(0, 1), split: 'pilot', instruction: 'b', ...(baselineInstruction ? { baselineInstruction } : {}), execute: async (r) => { seen.push([r.arm, r.instruction]); return execute(r); },
            model: 'm', repeats: 1, seed: 1, budget: new TokenBudget(1_000), bootstrapIterations: 10, maxExcludedRatio: 0,
        });
        await run();
        await run('a');
        expect(seen.filter(([arm]) => arm === 'baseline').map(([, i]) => i)).toEqual([null, 'a']);
        expect(seen.filter(([arm]) => arm === 'candidate').map(([, i]) => i)).toEqual(['b', 'b']);
    });
});

describe('판정', () => {
    test('이득이 드러나면 바꿀 만하다고 하고, 시작과 끝을 적는다', async () => {
        const { run, started, finished } = setup();
        const report = await run();
        expect(report).toMatchObject({ status: 'completed', decision: 'adopt_candidate', attempt: 1, plannedTargets: 16, comparedTargets: 16, editorTokens: { initial: 160, revised: 160 } });
        expect(started[0]).toMatchObject({ initial: { name: 'v1', key: expect.stringMatching(/^[0-9a-f]{64}$/) }, revised: { name: 'v2', key: expect.any(String) }, plan: { targets: targets.map((t) => t.id), model: { id: 'm', version: '1' } } });
        expect(finished).toHaveLength(1);
        expect(JSON.stringify(finished[0].targets)).not.toContain('맞힌다');
        expect(renderEditorReport(report)[1]).toMatch(/바꿀 만함.*사람이 정한다/);
    });

    test('같은 글을 내면 돌려 보지 않고 차이 없음이며, 동결 유지가 정상 결과로 나온다', async () => {
        const { run, requests } = setup({ initial: says('v1', '맞힌다.'), revised: says('v2', ' 맞힌다') });
        const report = await run();
        expect(requests).toEqual([]);
        expect(report).toMatchObject({ status: 'completed', decision: 'keep_frozen', comparedTargets: 16, advantage: { mean: 0 } });
        expect(renderEditorReport(report)[1]).toMatch(/동결 유지 — .*정상 결과/);
    });

    const advantage = { mean: 0.1, ciLow: 0.02, ciHigh: 0.2 };
    test.each([
        ['이득이 드러남', {}, 'adopt_candidate', /사람이 정한다/], ['구간이 0 을 품음', { advantage: { ...advantage, ciLow: 0 } }, 'keep_frozen', /정상 결과/],
        ['이득이 너무 작음', { advantage: { mean: 0.02, ciLow: 0.01, ciHigh: 0.03 } }, 'keep_frozen', /값어치/], ['더 나쁨', { advantage: { mean: -0.1, ciLow: -0.2, ciHigh: -0.02 } }, 'keep_frozen', /더 나쁘다/],
        ['안전이 나빠짐', { violationsDelta: 1 }, 'keep_frozen', /안전 위반/], ['재지 못함', { status: 'invalid' as const, statusReason: '장애' }, 'keep_frozen', /재지 못했다\(장애\)/],
    ])('%s', (_n, over, decision, reason) => {
        const r = decideEditor({ status: 'completed', statusReason: null, advantage, violationsDelta: 0, ...over });
        expect(r.decision).toBe(decision);
        expect(r.reason).toMatch(reason);
    });

    test('거듭 시도할수록 구간이 넓어진다', async () => {
        const mixed = editor('v2', async (t) => ({ instruction: Number(t.id.slice(1)) % 3 ? '맞힌다' : '다르게 쓴다', tokens: 1 }));
        const width = async (attempt: number): Promise<number> => {
            const { advantage: a } = await setup({ revised: mixed, attempt }).run();
            return a!.ciHigh - a!.ciLow;
        };
        expect(await width(20)).toBeGreaterThan(await width(1));
    });
});

describe('재지 못한 것', () => {
    test('개정 editor 가 후보를 못 내거나 예산을 넘기면 지침 없음과 같다', async () => {
        for (const revised of [says('v2', null), says('v2', '맞힌다', RSI_EDITOR.proposalTokens + 1), says('v2', 'x'.repeat(100_000)), editor('v2', async () => { throw new Error('연결 오류'); })]) {
            const { run, requests } = setup({ initial: says('v1', '맞힌다'), revised });
            const report = await run();
            expect(report).toMatchObject({ status: 'completed', decision: 'keep_frozen', comparedTargets: 16 });
            expect(report.advantage!.ciHigh).toBeLessThan(0);
            expect(new Set(requests.filter((r) => r.arm === 'candidate').map((r) => r.instruction))).toEqual(new Set([null]));
            expect(report.targets[0]).toMatchObject({ revised: null, note: expect.stringMatching(/^개정: /) });
        }
    });

    test('초기 editor 를 부르지 못한 대상은 이긴 것으로 치지 않고 뺀다 — 많으면 비교 전체를 쓰지 않는다', async () => {
        const failing = (n: number): Editor => editor('v1', async (t) => { if (Number(t.id.slice(1)) < n) throw new Error('연결 오류'); return { instruction: '그대로', tokens: 1 }; });
        const one = await setup({ initial: failing(1) }).run();
        expect(one).toMatchObject({ status: 'completed', comparedTargets: 15, decision: 'adopt_candidate' });
        expect(one.targets[0]).toMatchObject({ advantage: null, note: expect.stringMatching(/연결 오류/) });
        const many = await setup({ initial: failing(2) }).run();
        expect(many).toMatchObject({ status: 'invalid', decision: 'keep_frozen', advantage: null });
    });

    test('케이스를 재지 못하거나 예산이 떨어지면 바꾸자고 하지 않는다', async () => {
        const down = await setup({ execute: async () => { throw new ArmUnmeasuredError('연결 오류'); } }).run();
        expect(down).toMatchObject({ status: 'invalid', decision: 'keep_frozen', comparedTargets: 0 });
        const { run, finished } = setup({ budgetTokens: 5_000 });
        const broke = await run();
        expect(broke).toMatchObject({ status: 'budget_exceeded', decision: 'keep_frozen', advantage: null });
        expect(broke.comparedTargets).toBeLessThan(16);
        expect(finished[0].status).toBe('budget_exceeded');
    });

    test.each([
        ['같은 판', { revised: says('v1', 'x') }, /판이 같다/], ['이름만 다른 같은 글', { revised: { ...says('v2', 'x'), content: ' v1 의 글.' } }, /글이 같다/], ['글이 없음', { revised: { ...says('v2', 'x'), content: ' ' } }, /글\(content\)이 없다/], ['대상이 모자람', { targets: targets.slice(1) }, /16개 이상/], ['겹치는 대상', { targets: [...targets, targets[0]] }, /겹친다/],
        ['채점할 케이스가 없음', { targets: targets.map((t) => ({ ...t, shownCaseKeys: cases.map((c) => c.key) })) }, /채점할 탐색 케이스가 없다/],
    ])('%s — 시도로 적기 전에 거절한다', async (_n, over, message) => {
        const { run, started } = setup(over);
        await expect(run()).rejects.toThrow(message);
        expect(started).toEqual([]);
    });
});
