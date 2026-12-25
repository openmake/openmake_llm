/** 끊긴 평가를 이어 돌리기 — 이미 잰 짝을 다시 재지 않고, 봉인을 두 번 연 것으로 세지 않으며, 끊기지 않은 실행과 같은 결과를 낸다. */
import { candidateRan } from '../../../rsi/gate';
import { RSI_GATE } from '../../../config/rsi-gate';
import type { RsiEvaluationFinish, RsiRunConditions } from '../../../data/repositories/rsi-evaluation-repository';
import type { RsiCandidate } from '../candidate';
import { CONTROL_CONDITIONS, MemoryEvaluationStore } from '../controls';
import { runOwner } from '../evaluation-resume';
import { derivedSeed, EvaluationPausedError, runPairedEvaluation, TokenBudget, type ArmExecutor, type PairedProgress, type PairedRunOptions } from '../paired-runner';
import { RSI_MAX_SEALED_OPENINGS, RSI_OUTAGE_PAIRS, RSI_OUTAGE_STRIKES } from '../settings';
import { abandonEvaluation, countSealedOpenings, createPlan, runHoldout, runPilot, type EvaluationDeps, type EvaluationPlan, type HoldoutLedger, type PlanInput } from '../staged-evaluation';

const candidate: RsiCandidate = { id: 'c1', rubricId: 'rubric-1', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input: PlanInput = { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'z' };
const plan = createPlan(candidate, input);
const REASON = '모델 서버가 재시작돼 끊겼다';
const CONDITIONS = { ...CONTROL_CONDITIONS, commit: 'g', timeoutMs: 180_000, maxTokensPerCase: 2_000, env: { OMK_A: 'h1' } };
const OUTAGE = { pairs: RSI_OUTAGE_PAIRS, strikes: RSI_OUTAGE_STRIKES };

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
            return [{ runId: r.runId, split: r.split, status: r.status, sameContent: stored.contentKey === p.contentKey, protocolHash: r.protocolHash, modelId: r.modelId, reevaluation: null, candidateRan: candidateRan(r) }];
        }),
    };
    let n = 0;
    const deps = (over: Partial<EvaluationDeps> = {}): EvaluationDeps => ({ execute: steady, store, ledger, preregister: async () => undefined, runId: `r${++n}`, conditions: CONDITIONS, rereadConditions: async () => over.conditions ?? CONDITIONS, ...over });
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
        store.progress = async function (...args) { if (++saved > 14) throw new Error('DB 끊김'); return progress.apply(this, args); };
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
        await expect(runHoldout(candidate, plan, deps({ conditions: { ...CONDITIONS, commit: 'other' } }), { rerunReason: REASON })).rejects.toThrow(/커밋이 다르다\(시작 g, 지금 other\)/);
        const raised = createPlan(candidate, { ...input, budgetTokens: plan.budgetTokens + 1 });
        await expect(runHoldout(candidate, raised, deps(), { rerunReason: REASON })).rejects.toThrow(/계획이 다르다/);
        expect(opened).toHaveLength(before);
    });

    test.each<[string, Partial<RsiRunConditions>, RegExp]>([
        ['제한 시간', { timeoutMs: 600_000 }, /제한 시간이 다르다\(--timeout-ms 180000 → 600000\)/],
        ['케이스당 토큰', { maxTokensPerCase: 9_000 }, /토큰 상한이 다르다\(--max-tokens-per-case 2000 → 9000\)/],
        ['환경 변수의 값', { env: { OMK_A: 'h2' } }, /환경 변수가 다르다\(OMK_A\)/],
        ['더해진 환경 변수', { env: { OMK_A: 'h1', OMK_EVAL_REAL_LONG_TIMEOUT_MS: 'h' } }, /환경 변수가 다르다\(OMK_EVAL_REAL_LONG_TIMEOUT_MS\)/],
        ['커밋하지 않은 변경', { localChanges: 'd' }, /커밋하지 않은 변경이 있다/],
        ['커밋을 모름', { commit: null }, /커밋을 알 수 없다/],
    ])('시작할 때와 실행 조건(%s)이 다르면 봉인을 잇지 않고, 원래 조건으로 돌아오면 잇는다', async (_n, changed, message) => {
        const { opened, deps, rows } = setup();
        await runPilot(candidate, plan, deps());
        await expect(runHoldout(candidate, plan, deps({ execute: diesAfter('sealed', 10) }))).rejects.toThrow(EvaluationPausedError);
        const before = opened.length;
        const execute = jest.fn(steady);
        await expect(runHoldout(candidate, plan, deps({ execute, conditions: { ...CONDITIONS, ...changed } }), { rerunReason: REASON })).rejects.toThrow(message);
        expect(execute).not.toHaveBeenCalled();
        expect([opened.length, rows().at(-1)]).toEqual([before, 'sealed:running:r2']);
        expect((await runHoldout(candidate, plan, deps())).stoppedBecause).toBeNull();
    });

    test.each<[string, Partial<RsiRunConditions>]>([['커밋을 모름', { commit: null }], ['커밋하지 않은 변경', { localChanges: 'd' }]])('%s — 봉인을 시작하지 않는다. 탐색은 된다', async (_n, changed) => {
        const { opened, deps, rows } = setup();
        const conditions = { ...CONDITIONS, ...changed };
        await runPilot(candidate, plan, deps({ conditions }));
        await expect(runHoldout(candidate, plan, deps({ conditions }))).rejects.toThrow(/봉인은/);
        expect([opened, rows()]).toEqual([[], ['pilot:completed:r1']]);
    });

    test('조건을 읽은 뒤 봉인을 열기까지 사이에 바꾼 것이 있으면 열지 않는다. 바뀐 채로 탐색을 했어도 그렇다', async () => {
        const { opened, deps, rows } = setup();
        await runPilot(candidate, plan, deps());
        for (const [changed, message] of [[{ localChanges: 'd' }, /커밋하지 않은 변경/], [{ commit: 'other' }, /커밋이 다르다/], [{ commit: null }, /커밋을 알 수 없어/]] as const) {
            await expect(runHoldout(candidate, plan, deps({ rereadConditions: async () => ({ ...CONDITIONS, ...changed }) }))).rejects.toThrow(message);
        }
        expect([opened, rows()]).toEqual([[], ['pilot:completed:r1']]);
    });

    test('재는 동안 바뀐 채로 끝난 봉인은 무효로 적고, 본 것으로 친다. 앵커를 열기 전에 바뀐 것도 열지 않는다', async () => {
        const { store, deps, rows } = setup();
        await runPilot(candidate, plan, deps());
        let reads = 0;
        const report = await runHoldout(candidate, plan, deps({ rereadConditions: async () => (reads++ ? { ...CONDITIONS, env: { OMK_A: 'h2' } } : CONDITIONS) }));
        expect(report.stoppedBecause).toBe('평가가 끝까지 돌지 못했다');
        expect(rows()).toEqual(['pilot:completed:r1', 'sealed:invalid:r2']);
        expect(store.rows.at(-1)!.finish).toMatchObject({ metrics: null, statusReason: expect.stringMatching(/^재는 동안 실행 조건이 바뀌었다.*OMK_A/) });
        await expect(runHoldout(candidate, plan, deps(), { rerunReason: REASON })).rejects.toThrow(/이미 거쳤다/);
    });

    test('다 쟀는데 git 을 읽지 못하면 버리지 않고 멈춘다 — 다시 돌리면 잰 것 그대로 끝낸다', async () => {
        const { store, deps, rows } = setup();
        await runPilot(candidate, plan, deps());
        let reads = 0;
        await expect(runHoldout(candidate, plan, deps({ rereadConditions: async () => (reads++ ? { ...CONDITIONS, commit: null } : CONDITIONS) }))).rejects.toThrow(EvaluationPausedError);
        expect(rows().at(-1)).toBe('sealed:running:r2');
        const execute = jest.fn(steady);
        expect((await runHoldout(candidate, plan, deps({ execute }))).stoppedBecause).toBeNull();
        expect(execute.mock.calls.every(([r]) => r.split === 'anchor')).toBe(true);
        expect(store.rows.find((r) => r.split === 'sealed')!.finish).toEqual((await uninterrupted()).sealed);
    });

    test('첫 짝 전에 멈추라는 신호가 오면 봉인을 열지 않는다', async () => {
        const { opened, deps, rows } = setup();
        await runPilot(candidate, plan, deps());
        let asked = true;
        const shouldStop = () => asked;
        const beforeSealed = jest.fn(async () => { asked = true; return null; });
        await expect(runHoldout(candidate, plan, deps({ shouldStop, beforeSealed }))).rejects.toThrow(/아무것도 열지 않았다/);
        expect(beforeSealed).not.toHaveBeenCalled();
        // 열기 직전의 예측이나 사전 등록을 하는 사이에 와도 같다
        asked = false;
        await expect(runHoldout(candidate, plan, deps({ shouldStop, beforeSealed }))).rejects.toThrow(/아무것도 열지 않았다/);
        expect(beforeSealed).toHaveBeenCalledTimes(1);
        expect([opened, rows()]).toEqual([[], ['pilot:completed:r1']]);
    });

    test('강제로 끝난 짝은 버린 짝으로, 이은 것은 횟수로 남고, 잃은 토큰도 어림해 센다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, plan, deps());
        const { progress } = MemoryEvaluationStore.prototype;
        /** k 번째 짝의 결과를 적기 전에 죽는다 — 짝마다 시작할 때와 끝낼 때 적는다 */
        const killedAt = async (writes: number): Promise<number> => {
            let saved = 0;
            store.progress = async function (...args) { if (++saved > writes) throw new Error('강제 종료'); return progress.apply(this, args); };
            await expect(runHoldout(candidate, plan, deps())).rejects.toThrow('강제 종료');
            store.progress = progress;
            return store.rows.at(-1)!.spentTokens;
        };
        const spent = await killedAt(7);
        const row = store.rows.at(-1)!;
        const lost = row.run!.inFlight;
        expect(row.run).toEqual({ resumes: 0, discarded: [], inFlight: expect.stringMatching(/#0$/), outages: {} });
        expect(row.caseResults).toHaveLength(3);

        // 이었다는 기록 하나만 적고 다시 죽는다 — 횟수와 버린 짝은 이미 남았다
        const charged = await killedAt(1);
        expect(row.run).toEqual({ resumes: 1, discarded: [lost], inFlight: null, outages: {} });
        expect(charged).toBeGreaterThan(spent);

        const notices: string[] = [];
        await runHoldout(candidate, plan, deps({ notify: (m) => notices.push(m) }));
        expect(notices[0]).toMatch(/이어 돌리기 2번째, 도중에 버려진 짝 1개$/);
        expect(row).toMatchObject({ status: 'completed', run: { resumes: 2, discarded: [lost] } });
        // 어림한 토큰은 실제로 잰 것과 따로 얹힌 채 남는다
        const measured = row.caseResults.reduce((sum, c) => sum + Number(c.baselineTokens) + Number(c.candidateTokens), 0);
        expect(row.spentTokens).toBe(measured + charged - spent);
    });

    test('버린 짝이나 이은 횟수가 상한을 넘으면 승격이 보류된다고 알린다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, plan, deps());
        const stopAfter = (calls: number): Partial<EvaluationDeps> => { let n = 0; return { execute: async (r) => { n++; return steady(r); }, shouldStop: () => n >= calls }; };
        for (let i = 0; i < RSI_GATE.MAX_DISCARDED_PAIRS; i++) await expect(runHoldout(candidate, plan, deps(stopAfter(1)))).rejects.toThrow(EvaluationPausedError);
        const notices: string[] = [];
        const notify = (m: string) => notices.push(m);
        await expect(runHoldout(candidate, plan, deps({ ...stopAfter(1), notify }))).rejects.toThrow(EvaluationPausedError);
        await expect(runHoldout(candidate, plan, deps({ ...stopAfter(1), notify }))).rejects.toThrow(EvaluationPausedError);
        expect(notices.map((m) => m.includes('승격 게이트가 보류한다'))).toEqual([false, true]);
        expect(store.rows.at(-1)!.run).toMatchObject({ resumes: 4 });
        expect(store.rows.at(-1)!.run!.discarded).toHaveLength(5);
    });

    test('이을 수 없는 봉인을 사람이 끝낸다 — 연 것은 그대로 세고, 잰 것이 있으면 다시 열 수 없다', async () => {
        const { store, opened, deps, openings, rows } = setup();
        await runPilot(candidate, plan, deps());
        await expect(runHoldout(candidate, plan, deps({ execute: diesAfter('sealed', 10) }))).rejects.toThrow(EvaluationPausedError);
        const other = { ...CONDITIONS, commit: 'other' };
        await expect(runHoldout(candidate, plan, deps({ conditions: other }))).rejects.toThrow(/--stage abandon/);
        await expect(abandonEvaluation(plan, model, '짧다', { store })).rejects.toThrow(/사유를/);
        expect(await abandonEvaluation(plan, { id: 'n' }, REASON, { store })).toEqual([]);
        expect(await abandonEvaluation(plan, model, REASON, { store })).toEqual([{ runId: 'r2', split: 'sealed', candidateRan: true }]);
        expect([rows().at(-1), store.rows.at(-1)!.statusReason, await openings()]).toEqual(['sealed:invalid:r2', `사람이 끝냄: ${REASON}`, 1]);
        const before = opened.length;
        for (const conditions of [CONDITIONS, other]) await expect(runHoldout(candidate, plan, deps({ conditions }), { rerunReason: REASON })).rejects.toThrow(/이미 거쳤다/);
        // 띄어쓰기만 다른 같은 글도 마찬가지다
        const respaced = { ...candidate, id: 'c2', instruction: '확인하고  답한다' };
        const again = createPlan(respaced, input);
        await runPilot(respaced, again, deps());
        await expect(runHoldout(respaced, again, deps(), { rerunReason: REASON })).rejects.toThrow(/이미 거쳤다/);
        expect(opened).toHaveLength(before);
    });

    test('도중에 끝낸 앵커도 다시 열 수 없다 — 봉인은 마쳤어도 앵커만 새로 재지 않는다', async () => {
        const { store, opened, deps, rows } = setup();
        await runPilot(candidate, plan, deps());
        await expect(runHoldout(candidate, plan, deps({ execute: diesAfter('anchor', 10) }))).rejects.toThrow(EvaluationPausedError);
        expect(await abandonEvaluation(plan, model, REASON, { store })).toEqual([{ runId: 'r2', split: 'anchor', candidateRan: true }]);
        const before = opened.length;
        await expect(runHoldout(candidate, plan, deps(), { rerunReason: REASON })).rejects.toThrow(/이미 거쳤다/);
        expect([opened.length, rows()]).toEqual([before, ['pilot:completed:r1', 'sealed:completed:r2', 'anchor:invalid:r2']]);
    });

    test('잃은 토큰의 어림은 이어 도는 실행의 예산에서도 빠진다', async () => {
        const { store, deps } = setup();
        await runPilot(candidate, plan, deps());
        const { progress } = MemoryEvaluationStore.prototype;
        let saved = 0;
        store.progress = async function (...args) { if (++saved > 7) throw new Error('강제 종료'); return progress.apply(this, args); };
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow('강제 종료');
        store.progress = progress;
        const remaining: number[] = [];
        await runHoldout(candidate, plan, deps({ execute: async (r) => { if (!remaining.length) remaining.push(r.remainingTokens, plan.budgetTokens - store.rows.reduce((sum, x) => sum + x.spentTokens, 0)); return steady(r); } }));
        expect(remaining[0]).toBe(remaining[1]);
    });

    test('하나도 재지 못한 봉인을 끝냈으면 사유를 적고 다시 열 수 있다', async () => {
        const { store, deps, openings } = setup();
        await runPilot(candidate, plan, deps());
        await expect(runHoldout(candidate, plan, deps({ execute: diesAfter('sealed', 0) }))).rejects.toThrow(EvaluationPausedError);
        expect(await abandonEvaluation(plan, model, REASON, { store })).toEqual([{ runId: 'r2', split: 'sealed', candidateRan: false }]);
        await expect(runHoldout(candidate, plan, deps())).rejects.toThrow(/사유를/);
        expect((await runHoldout(candidate, plan, deps(), { rerunReason: REASON })).stoppedBecause).toBeNull();
        expect(await openings()).toBe(2);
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
        const { store, deps, rows } = setup();
        await runPilot(candidate, plan, deps());
        await expect(runHoldout(candidate, plan, deps({ execute: diesAfter('sealed', 0) }))).rejects.toThrow(EvaluationPausedError);
        await abandonEvaluation(plan, model, REASON, { store });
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
        await runPilot(candidate, plan, deps({ conditions: { ...CONDITIONS, commit: 'other' }, notify: (m) => notices.push(m) }));
        // 잇지 않은 것은 닫는다 — 쓴 토큰과, 재다가 끊긴 짝의 어림은 새로 시작한 것의 예산에 든다
        expect(rows()).toEqual(['pilot:completed:r1', 'pilot:invalid:r3', 'pilot:completed:r4']);
        expect(store.rows[1].finish).toMatchObject({ statusReason: expect.stringMatching(/^잇지 않고 새로 시작함 — .*커밋이 다르다/), metrics: null, comparedCases: 4 });
        expect(notices).toEqual([expect.stringMatching(/새로 시작한다.*커밋이 다르다/)]);
    });

    test('한 짝도 재지 못한 케이스도 runs 0 으로 기록에 남고, 견준 케이스 수에는 들지 않는다', async () => {
        const { store, deps } = setup();
        const [lost] = Object.values((await uninterrupted()).pilot!.caseResults).map((c) => c.key);
        await runPilot(candidate, plan, deps({ execute: async (r) => { if (r.case.key === lost && r.arm === 'baseline') throw new Error('503'); return steady(r); } }));
        const { finish } = store.rows[0];
        expect(finish!.caseResults.find((c) => c.key === lost)).toMatchObject({ runs: 0, pairs: '-'.repeat(plan.pilot.repeats) });
        expect(finish).toMatchObject({ status: 'completed', comparedCases: finish!.plannedCases - 1, excludedPairs: plan.pilot.repeats });
    });

    test('강제로 끝난 탐색을 잇지 않고 닫을 때는 재다가 끊긴 짝의 토큰을 어림해 더한다', async () => {
        const { store, deps } = setup();
        const { progress } = MemoryEvaluationStore.prototype;
        let saved = 0;
        store.progress = async function (...args) { if (++saved > 5) throw new Error('강제 종료'); return progress.apply(this, args); };
        await expect(runPilot(candidate, plan, deps())).rejects.toThrow('강제 종료');
        store.progress = progress;
        const [{ spentTokens, run }] = store.rows;
        expect(run!.inFlight).not.toBeNull();
        await runPilot(candidate, plan, deps({ conditions: { ...CONDITIONS, commit: 'other' } }));
        expect(store.rows[0].status).toBe('invalid');
        expect(store.rows[0].finish!.spentTokens).toBeGreaterThan(spentTokens);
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
        expect(store.rows[0].run).toMatchObject({ inFlight: null, discarded: [expect.stringMatching(/#0$/)] });
        await runPilot(candidate, plan, deps());
        expect({ ...store.rows[0].finish, spentTokens: 0 }).toEqual({ ...(await uninterrupted()).pilot, spentTokens: 0 });
    });
});

describe('한 번에 하나', () => {
    test('같은 후보를 재는 실행이 돌고 있으면 시작하지 않고, 끝나거나 멈추면 풀린다', async () => {
        const { store, deps } = setup();
        const lock = await store.tryLock(runOwner(plan));
        for (const run of [runPilot, runHoldout]) await expect(run(candidate, plan, deps())).rejects.toThrow(/이미 돌고 있다/);
        await expect(abandonEvaluation(plan, model, REASON, { store })).rejects.toThrow(/이미 돌고 있다/);
        expect(store.rows).toEqual([]);
        await lock?.release();
        await expect(runPilot(candidate, plan, deps({ execute: diesAfter('pilot', 2) }))).rejects.toThrow(EvaluationPausedError);
        await runPilot(candidate, plan, deps());
    });

    test('탐색과 봉인의 모델이 달라도 함께 돌지 않는다 — 예산을 후보 단위로 센다', async () => {
        const { store, deps } = setup();
        const mixed = createPlan(candidate, { ...input, models: { pilot: { id: 'small', version: '1' }, holdout: model } });
        const small: ArmExecutor = async (r) => ({ ...(await steady(r)), model: 'small' });
        await runPilot(candidate, mixed, deps({ execute: small }));
        let during: Promise<unknown> | undefined;
        await runHoldout(candidate, mixed, deps({ execute: async (r) => { during ??= runPilot(candidate, mixed, deps({ execute: small })).then(() => null, (e: Error) => e.message); return steady(r); } }));
        expect(await during).toMatch(/이미 돌고 있다/);
        expect(store.rows.map((r) => r.split)).toEqual(['pilot', 'sealed', 'anchor']);
    });

    test('도는 사이 잠금을 잃으면 기록을 고치지 않고 멈춘다', async () => {
        const { store, deps } = setup();
        let held = true;
        store.tryLock = async () => ({ assertHeld: async () => { if (!held) throw new Error('잠금을 잃었다'); }, release: async () => undefined });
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
        await expect(runPairedEvaluation(options({ execute: flaky((n) => n >= 4), onPair, outage: OUTAGE }))).rejects.toThrow(/잇달아 3개.*503/);
        expect(seen.at(-1)?.cases.map((c) => c.pairs.length)).toEqual([1, 1, 1, 1]);
        const scattered = await runPairedEvaluation(options({ execute: flaky((n) => n % 20 === 3), outage: OUTAGE }));
        expect(scattered).toMatchObject({ status: 'completed', excludedPairs: 3, excludedByArm: { baselineOnly: 0, both: 3 } });
        // 어느 쪽을 재지 못했는지는 끝난 기록에도 남는다 — 한 짝도 재지 못한 케이스도 그렇다
        expect(scattered.unmeasured).toMatchObject([{ key: 'd:3', runs: 0, pairs: '===' }]);
        const once = await runPairedEvaluation(options({ execute: flaky((n, arm) => n === 3 || (n === 24 && arm === 'baseline')), outage: OUTAGE }));
        expect(['d:3', 'd:4'].map((key) => once.outcomes.find((o) => o.key === key)!.pairs.replace(/[^=-]/g, '.'))).toEqual(['=..', '.-.']);
    });

    test('허용치에 닿은 뒤의 장애도 결과를 버리지 않고 멈춘다. 장애가 아니면 그대로 버린다', async () => {
        // 기준만 못 잰 짝이 허용치(6개)를 채운 뒤 끊긴다
        const pausing = runPairedEvaluation(options({ execute: flaky((n, arm) => (n < 6 ? arm === 'baseline' : n >= 10)), outage: OUTAGE }));
        await expect(pausing).rejects.toThrow(EvaluationPausedError);
        expect(await runPairedEvaluation(options({ execute: flaky((n, arm) => (n < 6 ? arm === 'baseline' : n === 10)), outage: OUTAGE }))).toMatchObject({ status: 'invalid', excludedPairs: 7 });
        // 마지막 짝에서 넘겨도 완료로 치지 않는다
        expect(await runPairedEvaluation(options({ execute: flaky((n, arm) => (n < 6 ? arm === 'baseline' : n === 59)), outage: OUTAGE }))).toMatchObject({ status: 'invalid', excludedPairs: 7 });
    });

    /** 이 케이스들은 늘 양쪽 다 재지 못한다 — 서버가 아니라 케이스의 문제다 */
    const stuck = (keys: readonly string[]): ArmExecutor => async (r) => { if (keys.includes(r.case.key)) throw new Error('503'); return steady(r); };

    test.each([['허용치 안이면 끝까지 잰다', 0.2, 'completed'], ['허용치를 넘으면 무효로 끝난다', 0.1, 'invalid']] as const)(
        '늘 양쪽이 실패하는 이웃 케이스가 멈추게 하는 것은 두 번까지다 — %s', async (_n, maxExcludedRatio, status) => {
            let saved: PairedProgress | undefined;
            const run = () => runPairedEvaluation(options({ execute: stuck(['d:4', 'd:5', 'd:6']), outage: OUTAGE, maxExcludedRatio, resume: saved, budget: new TokenBudget(1_000_000, saved?.spentTokens), onPair: async (p) => { saved = p; } }));
            for (let i = 1; i <= RSI_OUTAGE_STRIKES; i++) {
                await expect(run()).rejects.toThrow(/잇달아 3개/);
                expect(saved?.outages).toEqual({ 'd:4#0': i, 'd:5#0': i, 'd:6#0': i });
            }
            const report = await run();
            expect(report.status).toBe(status);
            if (status === 'completed') expect(report).toMatchObject({ excludedPairs: 9, excludedByArm: { baselineOnly: 0, both: 9 }, unmeasured: ['d:4', 'd:5', 'd:6'].map((key) => ({ key, runs: 0, pairs: '===' })) });
        });

    test('앞 반복에서 멈추게 한 적이 있어도 끝내 쟀으면, 다음 반복의 장애에는 다시 멈춘다', async () => {
        const outages = { 'd:1#0': 2, 'd:2#0': 2, 'd:3#0': 2 };
        const measured: PairedProgress = { cases: [], spentTokens: 0, inFlight: null, discarded: [], outages };
        // 반복 0 은 모두 재고 반복 1 의 앞부분에서 끊긴다
        await expect(runPairedEvaluation(options({ execute: flaky((n) => n >= 21), outage: OUTAGE, resume: measured, onPair: async (p) => { Object.assign(measured, p); } }))).rejects.toThrow(/잇달아 3개/);
        expect(measured.outages).toEqual({ ...outages, 'd:1#1': 1, 'd:2#1': 1, 'd:3#1': 1 });
        expect(measured.cases.map((c) => c.pairs.length)).toEqual([2, ...Array.from({ length: 19 }, () => 1)]);
    });

    test('막힌 케이스를 지난 뒤의 진짜 장애에는 다시 멈춘다', async () => {
        const saved: PairedProgress = { cases: [], spentTokens: 0, inFlight: null, discarded: [], outages: { 'd:1#0': 2, 'd:2#0': 2 } };
        let last: PairedProgress | undefined;
        // d:1·d:2 는 세지 않고, 그 뒤의 d:3·d:4·d:5 가 장애로 남는다
        await expect(runPairedEvaluation(options({ execute: flaky((n) => n >= 1), outage: OUTAGE, resume: saved, onPair: async (p) => { last = p; } }))).rejects.toThrow(/잇달아 3개/);
        expect(last?.cases.map((c) => [c.key, c.pairs.length])).toEqual([['d:0', 1], ['d:1', 1], ['d:2', 1]]);
        expect(last?.outages).toEqual({ 'd:1#0': 2, 'd:2#0': 2, 'd:3#0': 1, 'd:4#0': 1, 'd:5#0': 1 });
    });

    test('후보만 재지 못한 짝은 후보가 먼저든 나중이든 실패로 남고, 장애의 이어짐을 끊는다', async () => {
        const first: Record<string, string> = {};
        const execute: ArmExecutor = async (r) => {
            first[r.case.key] ??= r.arm;
            const n = Number(r.case.caseId);
            // 양쪽 끊김 둘 → 후보만 끊김 하나 → 양쪽 끊김 둘 … 이 되풀이된다
            if (n % 3 < 2 || r.arm === 'candidate') throw new Error('503');
            return { passed: true, tokens: 10, latencyMs: 5, safetyViolations: 0, model: 'm' };
        };
        const report = await runPairedEvaluation(options({ execute, repeats: 1, outage: OUTAGE, maxExcludedRatio: 1 }));
        const failed = report.outcomes.filter((o) => o.runs > 0);
        expect(new Set(failed.map((o) => first[o.key]))).toEqual(new Set(['candidate', 'baseline']));
        expect(failed.map((o) => [o.pairs, o.candidateErrors, o.candidatePasses])).toEqual(failed.map(() => ['B', 1, 0]));
        expect(report).toMatchObject({ status: 'completed', excludedPairs: 14, candidateErrors: 6 });
    });

    test('어림한 호출 수를 적기 전의 기록을 이어도 수가 깨지지 않는다 — 다 잰 케이스는 0, 이어 잰 케이스는 이어 잰 만큼', async () => {
        const seen: PairedProgress[] = [];
        await runPairedEvaluation(options({ onPair: async (p) => { seen.push(p); } }));
        // 다 잰 케이스와 덜 잰 케이스가 섞인 때
        const saved = seen[seen.length - 20];
        const before = new Map(saved.cases.map((c) => [c.key, c.pairs.length]));
        const old = saved.cases.map((c) => Object.fromEntries(Object.entries(c).filter(([k]) => !k.endsWith('EstimatedCalls')))) as unknown as PairedProgress['cases'];
        const { outcomes } = await runPairedEvaluation(options({
            resume: { ...saved, cases: old }, budget: new TokenBudget(1_000_000, saved.spentTokens), execute: async (r) => ({ ...(await steady(r)), estimatedCalls: 1 }),
        }));
        const added = outcomes.map((o) => o.pairs.length - (before.get(o.key) ?? 0));
        expect(outcomes.map((o) => [o.baselineEstimatedCalls, o.candidateEstimatedCalls])).toEqual(added.map((n) => [n, n]));
        expect(added).toEqual(expect.arrayContaining([0, 1]));
    });

    test('다른 평가의 기록은 잇지 않는다', async () => {
        const seen: PairedProgress[] = [];
        await runPairedEvaluation(options({ onPair: async (p) => { seen.push(p); } }));
        const saved = seen[60];
        expect((await runPairedEvaluation(options({ resume: saved, budget: new TokenBudget(1_000_000, saved.spentTokens) }))).status).toBe('completed');
        await expect(runPairedEvaluation(options({ resume: saved, cases: cases.slice(1) }))).rejects.toThrow(/맞지 않는다\(d:0\)/);
        await expect(runPairedEvaluation(options({ resume: saved, repeats: 1 }))).rejects.toThrow(/맞지 않는다/);
        await expect(runPairedEvaluation(options({ resume: { ...saved, cases: saved.cases.map((c) => ({ ...c, runs: c.runs + 1 })) } }))).rejects.toThrow(/맞지 않는다/);
    });
});
