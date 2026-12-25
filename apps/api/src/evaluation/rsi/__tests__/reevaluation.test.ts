/** 승격된 후보의 만료 전 재평가 — 언제 봉인이 다시 열리고 언제 안 열리는지, 처음 평가의 횟수·예산과 섞이지 않는지. */
import { candidateRan } from '../../../rsi/gate';
import { RSI_REEVALUATION_DAYS } from '../../../config/rsi-gate';
import type { HoldoutExposure } from '../../../data/repositories/rsi-holdout-ledger-repository';
import type { RsiCandidate } from '../candidate';
import { CONTROL_CONDITIONS, CONTROL_RUN, MemoryEvaluationStore } from '../controls';
import { ArmUnmeasuredError, EvaluationPausedError, type ArmExecutor } from '../paired-runner';
import { inspectReevaluation, reevaluationRefusal, runReevaluation, type ReevaluationDeps } from '../reevaluation';
import { countSealedOpenings, createPlan, planHash, runHoldout, runPilot, type EvaluationDeps, type EvaluationPlan, type HoldoutLedger, type PlanInput } from '../staged-evaluation';
import { betterPasses } from './helpers/better-arm';

const DAY = 86_400_000;
const EXPIRES = '2027-03-25T00:00:00.000Z';
const daysBefore = (days: number, expiresAt = EXPIRES): Date => new Date(Date.parse(expiresAt) - days * DAY);

const candidate: RsiCandidate = { id: '7', rubricId: '3', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input: PlanInput = { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'z' };
const first = createPlan(candidate, input);
const again = createPlan(candidate, { ...input, reevaluation: { expiresAt: EXPIRES } });
const live = { content: candidate.instruction, surface: 'agent_task', rubricId: '3', expiresAt: EXPIRES };
const better: ArmExecutor = async (r) => ({ passed: betterPasses(r), tokens: 10, latencyMs: 1, safetyViolations: 0, model: 'm' });
/** 기준만 재지 못한다 — 양쪽 다 못 재면 장애로 보고 멈춘다 */
const broken: ArmExecutor = async (r) => { if (r.arm === 'baseline') throw new ArmUnmeasuredError('끊김'); return better(r); };
const down: ArmExecutor = async () => { throw new ArmUnmeasuredError('끊김'); };

/** 처음 평가를 마치고 승격된 후보 */
async function promoted() {
    const store = new MemoryEvaluationStore();
    const opened: HoldoutExposure[] = [];
    const ledger: HoldoutLedger = {
        record: async (xs) => { opened.push(...xs); },
        listOpenings: async (p) => store.rows.flatMap((r) => {
            const plan = r.protocol as unknown as EvaluationPlan;
            if (r.split === 'pilot' || !opened.some((x) => x.runId === r.runId && x.split === r.split)) return [];
            return [{ runId: r.runId, split: r.split, status: r.status, sameContent: plan.contentKey === p.contentKey, protocolHash: r.protocolHash, modelId: r.modelId, reevaluation: plan.reevaluation?.expiresAt ?? null, candidateRan: candidateRan(r) }];
        }),
    };
    let n = 0;
    const common = () => ({ execute: better, store, ledger, runId: `r${++n}`, ...CONTROL_RUN });
    const initial = (): EvaluationDeps => ({ ...common(), preregister: async () => undefined });
    const deps = (over: Partial<ReevaluationDeps> = {}): ReevaluationDeps => ({ ...common(), promotionWindow: async () => live, now: () => daysBefore(10), rereadConditions: async () => over.conditions ?? CONTROL_CONDITIONS, ...over });
    await runPilot(candidate, first, initial());
    await runHoldout(candidate, first, initial());
    opened.length = 0;
    // 원장에는 처음 평가도 남아 있다
    opened.push(...store.rows.filter((r) => r.split !== 'pilot').map((r) => ({ split: r.split, runId: r.runId, exposure: 'evaluation' }) as HoldoutExposure));
    const already = opened.length;
    return { store, ledger, initial, deps, added: () => opened.slice(already) };
}

describe('언제 열 수 있나', () => {
    test.each([
        ['승격돼 있지 않음', null, 10, /적용 중인 후보가 아니다/], ['아직 이름', live, RSI_REEVALUATION_DAYS + 0.01, /만료 30일 전/], ['이미 만료됨', live, 0, /이미 만료됐다/],
        ['기간이 시작되는 때', live, RSI_REEVALUATION_DAYS, null], ['만료 직전', live, 0.01, null],
    ])('%s', (_n, window, days, message) => {
        const refusal = reevaluationRefusal(window, daysBefore(days));
        if (message) expect(refusal).toMatch(message); else expect(refusal).toBeNull();
    });

    test('기간 밖이거나 적용 중인 글과 다르면 봉인을 열지도, 기록을 남기지도 않는다', async () => {
        const { store, deps, added } = await promoted();
        const before = store.rows.length;
        const refused: Array<[Partial<ReevaluationDeps>, RegExp]> = [
            [{ now: () => daysBefore(60) }, /만료 30일 전/], [{ promotionWindow: async () => null }, /적용 중인 후보가 아니다/],
            [{ promotionWindow: async () => ({ ...live, content: '다른 글' }) }, /글이 다르다/], [{ promotionWindow: async () => ({ ...live, rubricId: '4' }) }, /루브릭/],
            [{ promotionWindow: async () => ({ ...live, expiresAt: daysBefore(-1).toISOString() }) }, /만료일이 바뀌었다/], [{ runModelId: 'm' }, /모델 하나로만/],
        ];
        for (const [over, message] of refused) await expect(runReevaluation(candidate, again, deps(over))).rejects.toThrow(message);
        await expect(runReevaluation(candidate, first, deps())).rejects.toThrow(/재평가로 등록한 계획이 아니다/);
        const group = createPlan(candidate, { ...input, reevaluation: { expiresAt: EXPIRES }, group: [model, { id: 'n', version: '1' }] });
        await expect(runReevaluation(candidate, group, deps())).rejects.toThrow(/모델 하나로만/);
        expect([store.rows.length, added()]).toEqual([before, []]);
    });

    test('처음 평가한 봉인 기록이 없으면 재평가가 아니다', async () => {
        const { deps } = await promoted();
        await expect(runReevaluation(candidate, again, deps({ store: new MemoryEvaluationStore() }))).rejects.toThrow(/처음 평가한 봉인 기록이 없다/);
    });
});

describe('봉인만 한 번 더', () => {
    test('봉인만 재고, 계획을 열기 전에 남기고, 원장에는 재평가라고 적는다', async () => {
        const { store, deps, added } = await promoted();
        const seen: string[] = [];
        const spying: ArmExecutor = async (r) => { seen.push(store.rows.at(-1)!.status); return better(r); };
        const report = await runReevaluation(candidate, again, deps({ execute: spying }));
        expect(report).toMatchObject({ protocolHash: planHash(again), stoppedBecause: null, stages: [{ split: 'sealed', status: 'completed' }] });
        expect(new Set(seen)).toEqual(new Set(['running']));
        expect(store.rows.at(-1)).toMatchObject({ split: 'sealed', protocolHash: planHash(again), protocol: { reevaluation: { expiresAt: EXPIRES } }, candidateHash: first.candidateHash, repeats: 3 });
        expect(new Set(added().map((x) => [x.split, x.purpose, x.exposure].join('|')))).toEqual(new Set([`sealed|sealed 재평가(만료 ${EXPIRES})|evaluation`]));
    });

    test('만료일 하나에 한 번이다 — 결과가 나빠도 다시 열지 않고, 만료일이 늘면 그때 다시 연다', async () => {
        const { store, deps } = await promoted();
        const worse: ArmExecutor = async (r) => ({ ...(await better(r)), passed: r.arm === 'baseline' });
        await runReevaluation(candidate, again, deps({ execute: worse }));
        expect(store.rows.at(-1)?.metrics?.verdict).toBe('regressed');
        await expect(runReevaluation(candidate, again, deps())).rejects.toThrow(/이미 했다/);
        // 시드나 예산만 바꾼 계획도 같은 만료일이면 막힌다
        await expect(runReevaluation(candidate, createPlan(candidate, { ...input, seed: 7, reevaluation: { expiresAt: EXPIRES } }), deps())).rejects.toThrow(/이미 했다/);
        const later = '2027-06-23T00:00:00.000Z';
        const next = createPlan(candidate, { ...input, reevaluation: { expiresAt: later } });
        const report = await runReevaluation(candidate, next, deps({ promotionWindow: async () => ({ ...live, expiresAt: later }), now: () => daysBefore(10, later) }));
        expect(report.stoppedBecause).toBeNull();
    });

    test('끊긴 재평가는 같은 조건이면 사유 없이 잇는다 — 봉인을 연 실행은 하나로 남고, 잰 짝은 다시 재지 않는다', async () => {
        const { store, ledger, deps, added } = await promoted();
        let calls = 0;
        const dies: ArmExecutor = async (r) => { if (++calls > 20) throw new Error('끊김'); return better(r); };
        await expect(runReevaluation(candidate, again, deps({ execute: dies }))).rejects.toThrow(EvaluationPausedError);
        const started = store.rows.at(-1)!;
        expect(started.status).toBe('running');
        const rest = jest.fn(better);
        const report = await runReevaluation(candidate, again, deps({ execute: rest }));
        expect(report.stages[0]).toMatchObject({ status: 'completed', runId: started.runId });
        expect(rest).toHaveBeenCalledTimes(report.stages[0].outcomes.length * 3 * 2 - 20);
        expect(new Set(added().map((x) => x.runId))).toEqual(new Set([started.runId]));
        expect(added().at(-1)?.purpose).toContain('이어 돌림');
        const lineage = { contentKey: first.contentKey, rubricId: first.rubricId, parentVersion: null };
        expect((await ledger.listOpenings(lineage)).filter((o) => o.reevaluation !== null)).toHaveLength(1);
    });

    test.each([
        ['후보를 돌리지 못하고 끝남', { status: 'invalid' }], ['후보를 돌리지 못하고 끊겼는데 커밋이 바뀜', { status: 'running', conditions: { ...CONTROL_CONDITIONS, commit: 'old' } }], ['후보를 돌리지 못하고 예산에 걸림', { status: 'budget_exceeded' }],
    ] as const)('%s — 사유를 적어야 다시 열리고, 사유가 원장에 남고, 앞의 것은 무효가 된다', async (_n, left) => {
        const { status } = left;
        const { store, deps, added } = await promoted();
        await expect(runReevaluation(candidate, again, deps({ execute: down }))).rejects.toThrow(EvaluationPausedError);
        const cut = Object.assign(store.rows.at(-1)!, left);
        await expect(runReevaluation(candidate, again, deps())).rejects.toThrow(/사유를 10자 이상/);
        expect(cut.status).toBe(status);
        const rerunReason = '모델 서버가 재시작돼 끊겼다';
        expect((await runReevaluation(candidate, again, deps(), { rerunReason })).stoppedBecause).toBeNull();
        expect(added().at(-1)?.purpose).toContain(`재실행 사유: ${rerunReason}`);
        expect(cut.status).toBe('invalid');
        if (status !== 'invalid') expect(cut.statusReason).toBe(`다시 잼: ${rerunReason}`);
    });

    const RERUN = { rerunReason: '모델 서버가 재시작돼 끊겼다' };

    test('기준만 재지 못했으면 후보의 결과는 볼 수 있었다 — 사유를 적어도 그 만료일에는 다시 재지 않는다', async () => {
        const { store, deps } = await promoted();
        await runReevaluation(candidate, again, deps({ execute: broken }));
        expect(store.rows.at(-1)!.caseResults.every((c) => c.runs === 0)).toBe(true);
        await expect(runReevaluation(candidate, again, deps(), RERUN)).rejects.toThrow(/도중까지 쟀다/);
    });

    const planWith = (over: Partial<PlanInput>) => createPlan(candidate, { ...input, reevaluation: { expiresAt: EXPIRES }, ...over });
    const dyingAfter = (calls: number): ArmExecutor => { let n = 0; return async (r) => { if (++n > calls) throw new Error('끊김'); return better(r); }; };

    test('도중까지 잰 재평가를 멈추고 시드·예산·커밋을 바꿔 다시 재지 못한다 — 처음 조건으로 잇는 것만 된다', async () => {
        const { store, deps, added } = await promoted();
        await expect(runReevaluation(candidate, again, deps({ execute: dyingAfter(20) }))).rejects.toThrow(EvaluationPausedError);
        const [rows, opened] = [store.rows.length, added().length];
        const changed: Array<[EvaluationPlan, Partial<ReevaluationDeps>]> = [
            [planWith({ seed: 7 }), {}], [planWith({ budgetTokens: again.budgetTokens * 2 }), {}], [again, { conditions: { ...CONTROL_CONDITIONS, commit: 'other' } }],
        ];
        for (const [plan, over] of changed) await expect(runReevaluation(candidate, plan, deps(over), RERUN)).rejects.toThrow(/도중까지 쟀다.*시작할 때의 조건으로 이어야/);
        expect([store.rows.length, added().length, store.rows.at(-1)?.status]).toEqual([rows, opened, 'running']);
        expect((await runReevaluation(candidate, again, deps())).stoppedBecause).toBeNull();
    });

    test.each([['예산에 걸림', 'budget_exceeded', undefined], ['사람이 끝냄', 'invalid', true], ['서버가 끊겨 무효로 끝남', 'invalid', undefined]] as const)('도중까지 잰 재평가가 %s — 다시 열지 않는다', async (_n, status, abandoned) => {
        const { store, deps } = await promoted();
        await expect(runReevaluation(candidate, again, deps({ execute: dyingAfter(20) }))).rejects.toThrow(EvaluationPausedError);
        const row = store.rows.at(-1)!;
        Object.assign(row, { status, run: { ...row.run, ...(abandoned ? { abandoned } : {}) } });
        for (const plan of [again, planWith({ seed: 7 })]) await expect(runReevaluation(candidate, plan, deps(), RERUN)).rejects.toThrow(/도중까지 쟀다/);
        expect(row.status).toBe(status);
    });

    test('몇 짝을 재고 서버가 끊겨 무효로 끝난 재평가는 그 만료일에 다시 열지 않고, 만료일이 미뤄지면 연다', async () => {
        const { store, deps, added } = await promoted();
        // 몇 짝을 잰 뒤 기준만 끊긴다
        let n = 0;
        await runReevaluation(candidate, again, deps({ execute: async (r) => (++n > 20 ? broken(r) : better(r)) }));
        expect(store.rows.at(-1)).toMatchObject({ status: 'invalid' });
        const opened = added().length;
        for (const plan of [again, planWith({ seed: 7 })]) await expect(runReevaluation(candidate, plan, deps(), RERUN)).rejects.toThrow(/도중까지 쟀다.*만료일이 한 번 미뤄진 뒤에/);
        expect(added()).toHaveLength(opened);
        const later = new Date(Date.parse(EXPIRES) + 30 * DAY).toISOString();
        const window = { promotionWindow: async () => ({ ...live, expiresAt: later }), now: () => daysBefore(10, later) };
        expect((await runReevaluation(candidate, planWith({ reevaluation: { expiresAt: later } }), deps(window), RERUN)).stoppedBecause).toBeNull();
    });

    test('다 잰 뒤에 조건이 바뀌어 있으면 통과로 적지 않는다', async () => {
        const { store, deps } = await promoted();
        let reads = 0;
        const report = await runReevaluation(candidate, again, deps({ rereadConditions: async () => (reads++ ? { ...CONTROL_CONDITIONS, localChanges: 'd' } : CONTROL_CONDITIONS) }));
        expect([report.stoppedBecause, store.rows.at(-1)!.status, store.rows.at(-1)!.metrics]).toEqual(['평가가 끝까지 돌지 못했다', 'invalid', null]);
    });

    test('다시 여는 재평가의 예산은 그 만료일에 처음 등록한 것을 넘지 못한다', async () => {
        const { store, deps } = await promoted();
        await runReevaluation(candidate, again, deps({ execute: broken }));
        const spent = store.rows.at(-1)!.spentTokens;
        const { budget } = await inspectReevaluation(candidate, planWith({ budgetTokens: again.budgetTokens * 10 }), { expiresAt: EXPIRES }, deps());
        expect([budget.limit, budget.spent]).toEqual([again.budgetTokens, spent]);
    });

    test('커밋을 모르거나 커밋하지 않은 변경이 있거나, 열기 전에 멈추라는 신호가 오면 열지 않는다', async () => {
        const { store, deps, added } = await promoted();
        const before = store.rows.length;
        for (const over of [{ commit: null }, { localChanges: 'd' }]) await expect(runReevaluation(candidate, again, deps({ conditions: { ...CONTROL_CONDITIONS, ...over } }))).rejects.toThrow(/봉인은/);
        await expect(runReevaluation(candidate, again, deps({ shouldStop: () => true }))).rejects.toThrow(/아무것도 열지 않았다/);
        expect([store.rows.length, added()]).toEqual([before, []]);

        // 열지 못할 것이면 앞의 끊긴 실행을 무효로 돌리지도 않는다
        await expect(runReevaluation(candidate, again, deps({ execute: dyingAfter(0) }))).rejects.toThrow(EvaluationPausedError);
        const changed = { conditions: { ...CONTROL_CONDITIONS, commit: 'other', localChanges: 'd' } };
        await expect(runReevaluation(candidate, again, deps(changed), RERUN)).rejects.toThrow(/봉인은/);
        expect(store.rows.at(-1)?.status).toBe('running');
    });
});

describe('처음 평가와 따로 센다', () => {
    test('계보의 봉인 횟수에 들지 않고, 처음 평가의 길은 여전히 닫혀 있다', async () => {
        const { ledger, initial, deps } = await promoted();
        const lineage = { contentKey: first.contentKey, rubricId: first.rubricId, parentVersion: null };
        const before = countSealedOpenings(await ledger.listOpenings(lineage));
        await runReevaluation(candidate, again, deps());
        const openings = await ledger.listOpenings(lineage);
        expect(openings.filter((o) => o.reevaluation !== null)).toHaveLength(1);
        expect([before, countSealedOpenings(openings)]).toEqual([1, 1]);
        await expect(runHoldout(candidate, first, initial())).rejects.toThrow(/이미 거쳤다/);
    });

    test('예산은 새로 받고, 이 만료일의 재평가에 쓴 것만 이어서 센다', async () => {
        const { store, deps } = await promoted();
        const sealed = store.rows.find((r) => r.split === 'sealed')!.spentTokens;
        const spentBefore = store.rows.reduce((sum, r) => sum + r.spentTokens, 0);
        expect(spentBefore).toBeGreaterThan(sealed);
        const plan = (budgetTokens: number) => createPlan(candidate, { ...input, budgetTokens, reevaluation: { expiresAt: EXPIRES } });
        await expect(runReevaluation(candidate, plan(sealed - 1), deps())).rejects.toThrow(/봉인을 열지 않는다/);
        // 처음 평가가 쓴 것까지 세면 이 예산으로는 열리지 않는다
        await runReevaluation(candidate, plan(sealed), deps());
        Object.assign(store.rows.at(-1)!, { status: 'invalid', caseResults: [] });
        await expect(runReevaluation(candidate, plan(sealed), deps(), { rerunReason: '모델 서버가 재시작돼 끊겼다' })).rejects.toThrow(/남은 예산 0 토큰/);
    });
});
