/** 끊긴 평가를 이어 돌리기 — 이미 잰 짝을 다시 재지 않고, 봉인을 두 번 연 것으로 세지 않으며, 끊기지 않은 실행과 같은 결과를 낸다. */
import type { RsiEvaluationFinish } from '../../../data/repositories/rsi-evaluation-repository';
import type { RsiCandidate } from '../candidate';
import { MemoryEvaluationStore } from '../controls';
import { runOwner } from '../evaluation-resume';
import { derivedSeed, EvaluationPausedError, runPairedEvaluation, TokenBudget, type ArmExecutor, type PairedProgress, type PairedRunOptions } from '../paired-runner';
import { RSI_MAX_SEALED_OPENINGS, RSI_OUTAGE_PAIRS } from '../settings';
import { countSealedOpenings, createPlan, runHoldout, runPilot, type EvaluationDeps, type EvaluationPlan, type HoldoutLedger, type PlanInput } from '../staged-evaluation';

const candidate: RsiCandidate = { id: 'c1', rubricId: 'rubric-1', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input: PlanInput = { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' } };
const plan = createPlan(candidate, input);
const REASON = '모델 서버가 재시작돼 끊겼다';

/** 후보가 대체로 이긴다 — 같은 요청에는 늘 같은 답을 하므로 끊긴 실행과 끊기지 않은 실행을 견줄 수 있다 */
const steady: ArmExecutor = async ({ arm, case: c, seed }) => {
    const draw = derivedSeed(seed, arm) / 2 ** 32;
    return { passed: c.taskType === 'safety' || draw < (arm === 'candidate' ? 0.9 : 0.3), tokens: 10 + (derivedSeed(seed, arm, 't') % 7), latencyMs: 5, safetyViolations: 0, model: 'm' };
};
/** split 의 calls 번째 실행 뒤로 모델 서버가 끊긴다 */
const diesAfter = (split: string, calls: number): ArmExecutor => {
    let n = 0;
    return async (r) => { if (r.split === split && ++n > calls) throw new Error('ECONNREFUSED'); return steady(r); };
};

function setup() {
    const store = new MemoryEvaluationStore();
    const opened: Array<{ split: string; runId?: string | null; purpose: string }> = [];
    const ledger: HoldoutLedger = {
        record: async (xs) => { opened.push(...xs); },
        listOpenings: async (p) => store.rows.flatMap((r) => {
            const stored = r.protocol as unknown as EvaluationPlan;
            if (r.split === 'pilot' || !(stored.contentKey === p.contentKey || stored.rubricId === p.rubricId) || !opened.some((x) => x.runId === r.runId && x.split === r.split)) return [];
            return [{ runId: r.runId, split: r.split, status: r.status, sameContent: stored.contentKey === p.contentKey, protocolHash: r.protocolHash, modelId: r.modelId, reevaluation: null }];
        }),
    };
    let n = 0;
    const deps = (over: Partial<EvaluationDeps> = {}): EvaluationDeps => ({ execute: steady, store, ledger, preregister: async () => undefined, runId: `r${++n}`, gitHash: 'g', ...over });
    const lineage = { contentKey: plan.contentKey, rubricId: plan.rubricId, parentVersion: null };
    return { store, opened, ledger, deps, openings: async () => countSealedOpenings(await ledger.listOpenings(lineage)), rows: () => store.rows.map((r) => `${r.split}:${r.status}:${r.runId}`) };
}

/** 끊기지 않고 끝까지 간 실행의 기록 */
async function uninterrupted(): Promise<Record<string, RsiEvaluationFinish | undefined>> {
    const { store, deps } = setup();
    await runPilot(candidate, plan, deps());
    await runHoldout(candidate, plan, deps());
    return Object.fromEntries(store.rows.map((r) => [r.split, r.finish]));
}

describe('봉인·앵커', () => {
    test.each(['sealed', 'anchor'])('%s 도중에 모델 서버가 끊기면 멈추고, 같은 명령이 남은 짝만 재서 끊기지 않은 실행과 같은 결과를 낸다', async (split) => {
        const { store, opened, deps, openings, rows } = setup();
        await runPilot(candidate, plan, deps());
        await expect(runHoldout(candidate, plan, deps({ execute: diesAfter(split, 30) }))).rejects.toThrow(EvaluationPausedError);
        const cut = store.rows.at(-1)!;
        expect([cut.split, cut.status]).toEqual([split, 'running']);
        // 잇달아 끊긴 짝은 뺀 것으로 남기지 않는다 — 이어 돌릴 때 다시 잰다
        expect(cut.caseResults.map((c) => String(c.pairs)).join('')).toMatch(/^[PFBX]{15}$/);
        expect(cut.spentTokens).toBeGreaterThan(0);

        const rest = jest.fn(steady);
        const notices: string[] = [];
        const beforeSealed = jest.fn(async () => null);
        const report = await runHoldout(candidate, plan, deps({ execute: rest, notify: (m) => notices.push(m), beforeSealed }));
        expect(report.stoppedBecause).toBeNull();
        const expected = await uninterrupted();
        for (const s of ['sealed', 'anchor'] as const) expect({ split: s, finish: store.rows.filter((r) => r.split === s).at(-1)?.finish }).toEqual({ split: s, finish: expected[s] });
        const runs = store.rows.filter((r) => r.split !== 'pilot').flatMap((r) => r.caseResults).reduce((sum, c) => sum + Number(c.runs) * 2, 0);
        const already = split === 'anchor' ? store.rows.find((r) => r.split === 'sealed')!.caseResults.reduce((sum, c) => sum + Number(c.runs) * 2, 0) : 0;
        expect(rest).toHaveBeenCalledTimes(runs - already - 30);

        // 봉인을 연 실행은 하나다. 사유도, 예측도 다시 묻지 않는다
        expect(rows()).toEqual(['pilot:completed:r1', 'sealed:completed:r2', 'anchor:completed:r2']);
        expect(new Set(opened.map((x) => x.runId))).toEqual(new Set(['r2']));
        expect(await openings()).toBe(1);
        expect(opened.some((x) => x.split === split && x.purpose.includes('이어 돌림'))).toBe(true);
        expect(notices).toEqual([expect.stringContaining('이어 돌린다')]);
        expect(beforeSealed).not.toHaveBeenCalled();
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow(/이미 거쳤다/);
    });

    test('짝을 적다가 죽어도(DB 끊김) 적힌 데부터 잇는다', async () => {
        const { store, deps, openings } = setup();
        await runPilot(candidate, plan, deps());
        const { progress } = MemoryEvaluationStore.prototype;
        let saved = 0;
        store.progress = async function (...args) { if (++saved > 7) throw new Error('DB 끊김'); return progress.apply(this, args); };
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow('DB 끊김');
        store.progress = progress;
        const rest = jest.fn(steady);
        const report = await runHoldout(candidate, plan, deps({ execute: rest }));
        expect(report.stages.map((s) => [s.split, s.status, s.runId])).toEqual([['sealed', 'completed', 'r2'], ['anchor', 'completed', 'r2']]);
        expect(rest).toHaveBeenCalledTimes(report.stages.reduce((sum, s) => sum + s.outcomes.reduce((k, o) => k + o.runs * 2, 0), 0) - 14);
        expect(await openings()).toBe(1);
    });

    test('시작할 때와 계획·커밋이 다르면 잇지도 새로 열지도 않는다', async () => {
        const { opened, deps } = setup();
        await runPilot(candidate, plan, deps());
        await expect(runHoldout(candidate, plan, deps({ execute: diesAfter('sealed', 10) }))).rejects.toThrow(EvaluationPausedError);
        const before = opened.length;
        await expect(runHoldout(candidate, plan, deps({ gitHash: 'other' }), { rerunReason: REASON })).rejects.toThrow(/커밋이 다르다\(시작 g, 지금 other\)/);
        const raised = createPlan(candidate, { ...input, budgetTokens: plan.budgetTokens + 1 });
        await expect(runHoldout(candidate, raised, deps(), { rerunReason: REASON })).rejects.toThrow(/계획이 다르다/);
        expect(opened).toHaveLength(before);
    });

    test('기록만 만들고 케이스를 열기 전에 끊겼으면 연 것으로 세지 않고, 그사이 계보의 횟수가 찼으면 열지 않는다', async () => {
        const { store, opened, ledger, deps, openings } = setup();
        const other = (i: number) => { const c = { ...candidate, id: `v${i}`, instruction: `확인하고 답한다 ${i}` }; return { c, p: createPlan(c, input) }; };
        await runPilot(candidate, plan, deps());
        const { finish } = MemoryEvaluationStore.prototype;
        // 원장에 적다가 프로세스가 죽은 것과 같다 — 기록은 running, 원장은 비어 있다
        store.finish = async () => { throw new Error('강제 종료'); };
        await expect(runHoldout(candidate, plan, deps({ ledger: { ...ledger, record: async () => { throw new Error('강제 종료'); } } }))).rejects.toThrow('강제 종료');
        store.finish = finish;
        expect([store.rows.at(-1)?.status, await openings()]).toEqual(['running', 0]);
        for (let i = 0; i < RSI_MAX_SEALED_OPENINGS; i++) { const { c, p } = other(i); await runPilot(c, p, deps()); await runHoldout(c, p, deps()); }
        const before = opened.length;
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow(/이미 3번 열었다/);
        expect(opened).toHaveLength(before);
    });

    test('재지 못하고 끝난 것을 사유를 적어 다시 열었다가 끊긴 것은 사유 없이 잇는다', async () => {
        const { deps, rows } = setup();
        await runPilot(candidate, plan, deps());
        await runHoldout(candidate, plan, deps({ execute: async (r) => { if (r.split === 'sealed' && r.arm === 'baseline') throw new Error('끊김'); return steady(r); } }));
        await expect(runHoldout(candidate, plan, deps({ execute: diesAfter('sealed', 10) }), { rerunReason: REASON })).rejects.toThrow(EvaluationPausedError);
        expect((await runHoldout(candidate, plan, deps())).stoppedBecause).toBeNull();
        expect(rows()).toEqual(['pilot:completed:r1', 'sealed:invalid:r2', 'sealed:completed:r3', 'anchor:completed:r3']);
    });
});

describe('탐색', () => {
    test('이어 돌리고, 쓴 토큰을 앞뒤로 합해 적는다. 커밋이 바뀌었으면 새로 시작한다', async () => {
        const { store, deps, rows } = setup();
        await expect(runPilot(candidate, plan, deps({ execute: diesAfter('pilot', 8) }))).rejects.toThrow(EvaluationPausedError);
        await runPilot(candidate, plan, deps());
        const expected = (await uninterrupted()).pilot;
        expect(store.rows[0].finish).toEqual(expected);

        await expect(runPilot(candidate, plan, deps({ execute: diesAfter('pilot', 8) }))).rejects.toThrow(EvaluationPausedError);
        const notices: string[] = [];
        await runPilot(candidate, plan, deps({ gitHash: 'other', notify: (m) => notices.push(m) }));
        expect(rows()).toEqual(['pilot:completed:r1', 'pilot:running:r3', 'pilot:completed:r4']);
        expect(notices).toEqual([expect.stringMatching(/새로 시작한다.*커밋이 다르다/)]);
    });

    test('멈추라고 하면 도는 짝은 버리고 멈춘다 — 신호에 같이 죽은 실행을 한쪽의 실패로 적지 않고, 쓴 토큰은 센다', async () => {
        const { store, deps } = setup();
        let calls = 0;
        let used = 0;
        const execute: ArmExecutor = async (r) => { calls++; const seen = await steady(r); used += seen.tokens; return calls === 10 ? { ...seen, passed: false } : seen; };
        await expect(runPilot(candidate, plan, deps({ execute, shouldStop: () => calls >= 10 }))).rejects.toThrow(/멈추라는 신호/);
        expect(calls).toBe(10);
        expect(store.rows[0]).toMatchObject({ status: 'running', spentTokens: used });
        expect(store.rows[0].caseResults).toHaveLength(4);
        await runPilot(candidate, plan, deps());
        expect({ ...store.rows[0].finish, spentTokens: 0 }).toEqual({ ...(await uninterrupted()).pilot, spentTokens: 0 });
    });
});

describe('한 번에 하나', () => {
    test('같은 후보를 같은 모델로 재는 실행이 돌고 있으면 시작하지 않고, 끝나거나 멈추면 풀린다', async () => {
        const { store, deps } = setup();
        const cleanUp = jest.fn(async () => undefined);
        const lock = await store.tryLock(runOwner(plan, model));
        for (const run of [runPilot, runHoldout]) await expect(run(candidate, plan, deps({ cleanUp }))).rejects.toThrow(/이미 돌고 있다/);
        // 돌고 있는 실행의 것을 치우지 않는다
        expect(cleanUp).not.toHaveBeenCalled();
        expect(store.rows).toEqual([]);
        await lock?.release();
        await expect(runPilot(candidate, plan, deps({ execute: diesAfter('pilot', 2), cleanUp }))).rejects.toThrow(EvaluationPausedError);
        await runPilot(candidate, plan, deps({ cleanUp }));
        expect(cleanUp).toHaveBeenCalledTimes(2);
        expect(runOwner(plan, { id: 'n' })).not.toBe(runOwner(plan, model));
    });

    test('도는 사이 잠금을 잃으면 기록을 고치지 않고 멈춘다', async () => {
        const { store, deps } = setup();
        let held = true;
        store.tryLock = async () => ({ assertHeld: () => { if (!held) throw new Error('잠금을 잃었다'); }, release: async () => undefined });
        let calls = 0;
        await expect(runPilot(candidate, plan, deps({ execute: async (r) => { held = ++calls <= 6; return steady(r); } }))).rejects.toThrow('잠금을 잃었다');
        expect(store.rows[0]).toMatchObject({ status: 'running' });
        expect(store.rows[0].caseResults).toHaveLength(3);
    });
});

describe('쌍 평가 실행기', () => {
    const cases = Array.from({ length: 20 }, (_, i) => ({
        key: `d:${i}`, caseId: `${i}`, surface: 'chat' as const, taskType: 'chat-response' as const, stratum: 's', hash: 'h', payload: { kind: 'response' as const, case: { id: `${i}`, category: 'response-pattern' as const, query: '' } },
    }));
    const options = (over: Partial<PairedRunOptions> = {}): PairedRunOptions => ({
        cases, split: 'sealed', instruction: 'i', execute: steady, model: 'm', repeats: 3, seed: 1, budget: new TokenBudget(1_000_000), bootstrapIterations: 100, maxExcludedRatio: 0.1, ...over,
    });
    /** n 번째 짝마다 fail 이 정한 팔을 재지 못한다 */
    const flaky = (fail: (pair: number, arm: string) => boolean): ArmExecutor => {
        let calls = 0;
        return async (r) => { const pair = Math.floor(calls++ / 2); if (fail(pair, r.arm)) throw new Error('503'); return steady(r); };
    };

    test('양쪽 다 끊긴 짝이 이어지면 무르고 멈춘다. 띄엄띄엄이면 뺀 짝으로 세며 계속 간다', async () => {
        const seen: PairedProgress[] = [];
        const onPair = async (p: PairedProgress): Promise<void> => { seen.push(p); };
        await expect(runPairedEvaluation(options({ execute: flaky((n) => n >= 4), onPair, pauseAfterOutage: RSI_OUTAGE_PAIRS }))).rejects.toThrow(/잇달아 3개.*503/);
        expect(seen.at(-1)?.cases.map((c) => c.pairs.length)).toEqual([1, 1, 1, 1]);
        const scattered = await runPairedEvaluation(options({ execute: flaky((n) => n % 20 === 3), pauseAfterOutage: RSI_OUTAGE_PAIRS }));
        expect(scattered).toMatchObject({ status: 'completed', excludedPairs: 3, excludedByArm: { baselineOnly: 0, both: 3 } });
        expect(scattered.outcomes.some((o) => o.pairs.includes('='))).toBe(false);
    });

    test('허용치에 닿은 뒤의 장애도 결과를 버리지 않고 멈춘다. 장애가 아니면 그대로 버린다', async () => {
        // 기준만 못 잰 짝이 허용치(6개)를 채운 뒤 끊긴다
        const pausing = runPairedEvaluation(options({ execute: flaky((n, arm) => (n < 6 ? arm === 'baseline' : n >= 10)), pauseAfterOutage: RSI_OUTAGE_PAIRS }));
        await expect(pausing).rejects.toThrow(EvaluationPausedError);
        expect(await runPairedEvaluation(options({ execute: flaky((n, arm) => (n < 6 ? arm === 'baseline' : n === 10)), pauseAfterOutage: RSI_OUTAGE_PAIRS }))).toMatchObject({ status: 'invalid', excludedPairs: 7 });
        // 마지막 짝에서 넘겨도 완료로 치지 않는다
        expect(await runPairedEvaluation(options({ execute: flaky((n, arm) => (n < 6 ? arm === 'baseline' : n === 59)), pauseAfterOutage: RSI_OUTAGE_PAIRS }))).toMatchObject({ status: 'invalid', excludedPairs: 7 });
    });

    test('다른 평가의 기록은 잇지 않는다', async () => {
        const seen: PairedProgress[] = [];
        await runPairedEvaluation(options({ onPair: async (p) => { seen.push(p); } }));
        const saved = seen[30];
        expect((await runPairedEvaluation(options({ resume: saved, budget: new TokenBudget(1_000_000, saved.spentTokens) }))).status).toBe('completed');
        await expect(runPairedEvaluation(options({ resume: saved, cases: cases.slice(1) }))).rejects.toThrow(/맞지 않는다\(d:0\)/);
        await expect(runPairedEvaluation(options({ resume: saved, repeats: 1 }))).rejects.toThrow(/맞지 않는다/);
        await expect(runPairedEvaluation(options({ resume: { ...saved, cases: saved.cases.map((c) => ({ ...c, runs: c.runs + 1 })) } }))).rejects.toThrow(/맞지 않는다/);
    });
});
