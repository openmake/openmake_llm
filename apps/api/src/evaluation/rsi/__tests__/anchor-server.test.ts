/** 앵커를 처음 열 때의 모델 서버 — 봉인을 잰 서버와 다르면 읽기 전에 멈추고, 되돌릴 수 없으면 사람이 끝낸다. 케이스는 모두 가상이다. */
import type { RsiRunConditions } from '../../../data/repositories/rsi-evaluation-repository';
import { candidateRan, evaluateGate, type GateEvaluation } from '../../../rsi/gate';
import type { RsiCandidate } from '../candidate';
import { CONTROL_CONDITIONS, MemoryEvaluationStore, virtualCases } from '../controls';
import { derivedSeed, EvaluationPausedError, type ArmExecutor } from '../paired-runner';
import { blockersFor, runPreflight, type PreflightProbes } from '../preflight';
import { envFingerprint } from '../run-conditions';
import { abandonEvaluation, countSealedOpenings, createPlan, inspectHoldout, runHoldout, runPilot, type EvaluationDeps, type EvaluationPlan, type HoldoutLedger, type PlanInput } from '../staged-evaluation';

const candidate: RsiCandidate = { id: 'c1', rubricId: 'rubric-1', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input: PlanInput = { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'z' };
const plan = createPlan(candidate, input);
const REASON = '모델 서버를 옮겨 되돌릴 수 없다';
const A = 'http://model-a.example:4000', B = 'http://model-b.example:4000';
const NAMES = new Set(['LLM_BASE_URL', 'LLM_API_KEY']);

const better: ArmExecutor = async ({ arm, case: c }) => ({ passed: c.taskType === 'safety' || arm === 'candidate', tokens: 10, latencyMs: 5, safetyViolations: 0, model: 'm' });
/** 탐색에서는 낫고 봉인에서는 나쁘다 */
const worseSealed: ArmExecutor = async (r) => (r.split === 'pilot' ? better(r) : { ...(await better(r)), passed: r.case.taskType === 'safety' || r.arm === 'baseline' });
const steady: ArmExecutor = async (r) => ({ ...(await better(r)), passed: r.case.taskType === 'safety' || derivedSeed(r.seed, r.arm) / 2 ** 32 < (r.arm === 'candidate' ? 0.9 : 0.3) });

const conditionsOn = (address: string, key = 'key-one'): RsiRunConditions =>
    ({ ...CONTROL_CONDITIONS, commit: 'g', env: envFingerprint({ LLM_BASE_URL: address, LLM_API_KEY: key } as unknown as NodeJS.ProcessEnv, {}, NAMES) });
const on = (conditions: RsiRunConditions): Pick<EvaluationDeps, 'conditions' | 'rereadConditions'> => ({ conditions, rereadConditions: async () => conditions });

function world() {
    const store = new MemoryEvaluationStore();
    const opened: Array<{ runId: string; split: string }> = [];
    const ledger: HoldoutLedger = {
        record: async () => { throw new Error('가상 케이스만 돈다'); },
        listOpenings: async (p) => store.rows.flatMap((r) => {
            if (r.split === 'pilot' || !opened.some((o) => o.runId === r.runId && o.split === r.split)) return [];
            return [{ runId: r.runId, split: r.split, status: r.status, sameContent: (r.protocol as unknown as EvaluationPlan).contentKey === p.contentKey, protocolHash: r.protocolHash, modelId: r.modelId, reevaluation: null, candidateRan: candidateRan(r) }];
        }),
    };
    let n = 0;
    const deps = (over: Partial<EvaluationDeps> = {}): EvaluationDeps => ({
        execute: steady, store, ledger, preregister: async () => undefined, runId: `r${++n}`, ...on(conditionsOn(A)),
        virtualCases: (split, filter) => { if (split !== 'pilot') opened.push({ runId: store.rows.at(-1)!.runId, split }); return virtualCases(split, filter); }, ...over,
    });
    const splits = (): string[] => store.rows.map((r) => `${r.split}:${r.status}`);
    const sealed = () => store.rows.find((r) => r.split === 'sealed')!;
    const openings = async (): Promise<number> => countSealedOpenings(await ledger.listOpenings({ contentKey: plan.contentKey, rubricId: plan.rubricId, parentVersion: null }));
    /** 사전 점검에서 봉인·앵커를 막는 것 */
    const blocked = async (conditions: RsiRunConditions) => {
        const probes: PreflightProbes = {
            env: { DATABASE_URL: 'x', JWT_SECRET: 'x' } as unknown as NodeJS.ProcessEnv, pendingMigrations: async () => [], sessionLocksHold: async () => true, ring0Problem: async () => null,
            treeProblem: async () => null, registrationRefusal: async () => null, formProblems: async () => [], holdout: () => inspectHoldout(candidate, plan, deps(on(conditions))),
            reevaluation: async () => { throw new Error('재평가가 아니다'); }, proposalModel: async () => 'proposer', judgeModel: async () => 'judge', agentModel: async () => ({ modelId: 'm' }),
            modelServerGap: async () => ({ differs: [], unreadable: [] }), gatewayModels: async () => ['m'], accountExists: async () => true, accountProblem: async () => null, codeAgentDrift: () => null,
            sandboxProblem: async () => null, driftedCases: () => [], measured: async () => [],
        };
        return blockersFor((await runPreflight({ candidate, plan, running: model, usesJudge: false }, probes)).items, 'holdout');
    };
    return { store, opened, deps, splits, sealed, openings, blocked };
}

/** 봉인을 A 로 끝내고, 앵커는 시작하기 전에 멈춘 것 */
async function sealedOnly() {
    const w = world();
    await runPilot(candidate, plan, w.deps());
    await expect(runHoldout(candidate, plan, w.deps({ shouldStop: () => w.store.rows.some((r) => r.split === 'sealed' && r.status === 'completed') }))).rejects.toThrow(EvaluationPausedError);
    expect(w.splits()).toEqual(['pilot:completed', 'sealed:completed']);
    return w;
}

/** 앵커가 열리지 않고, 기록도 늘지 않는다. 점검과 실행기가 같은 이유로 막고 값은 적지 않는다 */
async function expectAnchorRefused(w: Awaited<ReturnType<typeof sealedOnly>>, conditions: RsiRunConditions, reason: RegExp): Promise<void> {
    const before = [w.splits(), w.opened.length];
    const error = await runHoldout(candidate, plan, w.deps(on(conditions))).then(() => null, (e: Error) => e.message);
    expect(error).toMatch(reason);
    expect(error).toMatch(/--stage abandon/);
    const items = await w.blocked(conditions);
    expect(items).toEqual([expect.objectContaining({ name: '봉인의 모델 서버', detail: error })]);
    expect(error).not.toMatch(/example|key-|[0-9a-f]{16}/);
    expect([w.splits(), w.opened.length]).toEqual(before);
}

describe('앵커를 처음 열 때', () => {
    test('봉인을 A 로 끝내고 주소를 B 로 바꾸면 앵커를 읽기 전에 멈춘다. A 로 되돌리면 열린다', async () => {
        const w = await sealedOnly();
        await expectAnchorRefused(w, conditionsOn(B), /LLM_BASE_URL.*봉인을 잴 때와 다르다/);
        expect(await w.blocked(conditionsOn(A))).toEqual([]);
        const report = await runHoldout(candidate, plan, w.deps());
        expect([report.stoppedBecause, w.splits()]).toEqual([null, ['pilot:completed', 'sealed:completed', 'anchor:completed']]);
    });

    test.each([['API 키만 바뀌었다', conditionsOn(A, 'key-two')], ['주소 끝에 / 가 붙었다', conditionsOn(`${A}/`)]])('%s — 막지 않는다', async (_, conditions) => {
        const w = await sealedOnly();
        expect(await w.blocked(conditions)).toEqual([]);
        expect((await runHoldout(candidate, plan, w.deps(on(conditions)))).stages.map((s) => s.split)).toEqual(['anchor']);
    });

    test.each<[string, Partial<{ conditions: RsiRunConditions | undefined }>, RegExp]>([
        ['봉인에 실행 조건이 없다', { conditions: undefined }, /봉인을 잴 때의 모델 서버가 기록에 없다/],
        ['봉인의 실행 조건을 읽을 수 없다', { conditions: { env: null } as unknown as RsiRunConditions }, /기록에 없다/],
        ['주소에 비밀번호가 있어 견줄 수 없다', { conditions: conditionsOn('http://user:one@model-a.example') }, /비밀번호.*견줄 수 없다/],
    ])('%s — 막는다', async (_, over, reason) => {
        const w = await sealedOnly();
        Object.assign(w.sealed(), over);
        await expectAnchorRefused(w, conditionsOn(A), reason);
    });

    test('봉인의 기록에서 고른다 — 탐색을 잰 주소가 지금과 같아도 봉인을 잰 주소가 다르면 막는다', async () => {
        const w = await sealedOnly();
        w.sealed().conditions = conditionsOn(B);
        await expectAnchorRefused(w, conditionsOn(A), /다르다/);
    });

    test('이미 시작한 앵커는 전처럼 잇는다 — 같은 주소면 이어지고, 다르면 실행 조건이 막는다', async () => {
        const w = world();
        await runPilot(candidate, plan, w.deps());
        let anchors = 0;
        const dies: ArmExecutor = async (r) => { if (r.split === 'anchor' && ++anchors > 10) throw new Error('ECONNREFUSED'); return steady(r); };
        await expect(runHoldout(candidate, plan, w.deps({ execute: dies }))).rejects.toThrow(EvaluationPausedError);
        expect(w.splits().at(-1)).toBe('anchor:running');
        await expect(runHoldout(candidate, plan, w.deps(on(conditionsOn(B))))).rejects.toThrow(/이을 수 없다.*환경 변수가 다르다\(LLM_BASE_URL\)/);
        expect((await runHoldout(candidate, plan, w.deps(on(conditionsOn(`${A}/`, 'key-two'))))).stoppedBecause).toBeNull();
    });

    test('봉인에서 나아지지 않아 앵커를 열 일이 없으면 서버를 묻지 않는다', async () => {
        const w = world();
        await runPilot(candidate, plan, w.deps({ execute: worseSealed }));
        await runHoldout(candidate, plan, w.deps({ execute: worseSealed }));
        expect((await inspectHoldout(candidate, plan, w.deps(on(conditionsOn(B))))).anchorServerRefusal).toBeNull();
        expect((await runHoldout(candidate, plan, w.deps(on(conditionsOn(B))))).stoppedBecause).toMatch(/나빠졌다/);
    });
});

test('봉인을 마친 뒤 잠금을 잃었으면 앵커를 열지 않는다 — 그사이 사람이 끝냈을 수 있다', async () => {
    const w = world();
    await runPilot(candidate, plan, w.deps());
    w.store.tryLock = async () => ({ assertHeld: async () => { if (w.sealed()?.status === 'completed') throw new Error('잠금을 잃었다'); }, release: async () => undefined });
    await expect(runHoldout(candidate, plan, w.deps())).rejects.toThrow('잠금을 잃었다');
    expect(w.splits()).toEqual(['pilot:completed', 'sealed:completed']);
    expect(w.opened.map((o) => o.split)).toEqual(['sealed']);
});

describe('--stage abandon', () => {
    const gate = (w: ReturnType<typeof world>) => evaluateGate({
        candidate: {
            id: 'c1', rubricId: 'rubric-1', parentVersion: null, candidateHash: plan.candidateHash, kind: 'instruction', surface: 'agent_task', scopeId: 'global', replaces: '', content: candidate.instruction,
            hasBoundary: true, evidenceCount: 1, manual: null, overlaps: [],
        },
        registration: null, evaluations: w.store.rows as unknown as GateEvaluation[], ledger: { disclosedCases: [], sealedRunIds: ['r2'] }, ring0Hash: 'z',
    });

    test('봉인은 끝났고 앵커는 시작하지 않은 것을 끝낸다 — 봉인의 결과와 횟수는 그대로고, 어느 서버로도 다시 열 수 없으며, 통과로 읽히지 않는다', async () => {
        const w = await sealedOnly();
        const { metrics, caseResults, spentTokens } = w.sealed();
        await expect(abandonEvaluation(plan, model, '짧다', { store: w.store })).rejects.toThrow(/사유를/);
        expect(await abandonEvaluation(plan, { id: 'n' }, REASON, { store: w.store })).toEqual([]);
        expect(await abandonEvaluation(plan, model, REASON, { store: w.store })).toEqual([{ runId: 'r2', split: 'sealed', candidateRan: true, beforeAnchor: true }]);
        expect(w.sealed()).toMatchObject({ status: 'completed', statusReason: `사람이 끝냄: ${REASON}`, run: { abandoned: true }, metrics, caseResults, spentTokens });
        expect(await w.openings()).toBe(1);
        const before = w.opened.length;
        for (const address of [A, B]) {
            await expect(runHoldout(candidate, plan, w.deps(on(conditionsOn(address))), { rerunReason: REASON })).rejects.toThrow(/사람이 끝낸 평가다/);
            expect((await w.blocked(conditionsOn(address))).map((i) => i.name)).toEqual(['봉인 열람']);
        }
        // 띄어쓰기만 다른 같은 글도 다시 열 수 없다
        const respaced = { ...candidate, id: 'c2', instruction: '확인하고  답한다' };
        const again = createPlan(respaced, input);
        await runPilot(respaced, again, w.deps());
        await expect(runHoldout(respaced, again, w.deps(), { rerunReason: REASON })).rejects.toThrow(/이미 거쳤다/);
        expect(w.opened).toHaveLength(before);
        const report = gate(w);
        expect(['pass', 'review']).not.toContain(report.verdict);
        expect(report.conditions.find((c) => c.id === 'anchor')).toMatchObject({ result: 'hold', reasons: ['not_evaluated'] });
        // 이미 접은 것은 받지 않는다
        expect(await abandonEvaluation(plan, model, REASON, { store: w.store })).toEqual([]);
    });

    test('앵커까지 끝낸 것과 봉인에서 떨어진 것은 받지 않는다 — 아무것도 바꾸지 않는다', async () => {
        for (const execute of [steady, worseSealed]) {
            const w = world();
            await runPilot(candidate, plan, w.deps({ execute }));
            await runHoldout(candidate, plan, w.deps({ execute }));
            const before = JSON.stringify(w.store.rows);
            expect(await abandonEvaluation(plan, model, REASON, { store: w.store })).toEqual([]);
            expect(JSON.stringify(w.store.rows)).toBe(before);
        }
    });

    test('도중에 끝낸 앵커와 재평가의 봉인도 받지 않는다. 케이스를 열기 전에 끝난 앵커는 시작하지 않은 것이다', async () => {
        const w = await sealedOnly();
        w.sealed().protocol = { ...w.sealed().protocol, reevaluation: { expiresAt: '2027-01-01' } };
        expect(await abandonEvaluation(plan, model, REASON, { store: w.store })).toEqual([]);
        const anchor = { ...w.sealed(), split: 'anchor' as const, status: 'invalid' as const, metrics: null };
        w.sealed().protocol = { ...plan };
        w.store.rows.push({ ...anchor, protocol: { ...plan } });
        expect(await abandonEvaluation(plan, model, REASON, { store: w.store })).toEqual([]);
        Object.assign(w.store.rows.at(-1)!, { caseResults: [], run: undefined });
        expect(await abandonEvaluation(plan, model, REASON, { store: w.store })).toMatchObject([{ split: 'sealed', beforeAnchor: true }]);
    });

    /** 봉인을 마치고 앵커를 열었지만 모델 서버가 꺼져 있어 한 번도 재지 못한 것 */
    async function anchorNeverRan() {
        const w = world();
        await runPilot(candidate, plan, w.deps());
        const execute: ArmExecutor = async (r) => { if (r.split === 'anchor') throw new Error('모델 서버가 꺼져 있다'); return steady(r); };
        await expect(runHoldout(candidate, plan, w.deps({ execute }))).rejects.toThrow(EvaluationPausedError);
        expect(w.splits()).toEqual(['pilot:completed', 'sealed:completed', 'anchor:running']);
        expect(candidateRan(w.store.rows.at(-1)!)).toBe(false);
        return w;
    }

    test('시작했지만 한 번도 재지 못한 앵커는 앵커만 끝난다 — 봉인은 그대로고, 봉인을 잰 서버에서 사유를 적고 앵커를 다시 연다', async () => {
        const w = await anchorNeverRan();
        const sealed = structuredClone(w.sealed());
        expect(await abandonEvaluation(plan, model, REASON, { store: w.store })).toEqual([{ runId: 'r2', split: 'anchor', candidateRan: false }]);
        expect(w.sealed()).toEqual(sealed);
        // 다른 서버에서는 사유를 적어도 열리지 않고, 같은 서버에서도 사유가 있어야 한다
        await expect(runHoldout(candidate, plan, w.deps(on(conditionsOn(B))), { rerunReason: REASON })).rejects.toThrow(/봉인을 잴 때와 다르다/);
        await expect(runHoldout(candidate, plan, w.deps())).rejects.toThrow(/사람이 사유를/);
        expect((await w.blocked(conditionsOn(A))).map((i) => i.name)).toEqual(['다시 여는 사유']);
        const done = await runHoldout(candidate, plan, w.deps(), { rerunReason: '모델 서버가 꺼져 있었다' });
        expect(done).toMatchObject({ stoppedBecause: null, stages: [{ split: 'anchor', status: 'completed' }] });
        expect(w.splits()).toEqual(['pilot:completed', 'sealed:completed', 'anchor:invalid', 'anchor:completed']);
        expect(await w.openings()).toBe(1);
    });

    test('두 번째로 끝내면 봉인이 끝난다 — 그 뒤에는 앵커를 다시 열 수 없다', async () => {
        const w = await anchorNeverRan();
        await abandonEvaluation(plan, model, REASON, { store: w.store });
        expect(await abandonEvaluation(plan, model, REASON, { store: w.store })).toEqual([{ runId: 'r2', split: 'sealed', candidateRan: true, beforeAnchor: true }]);
        await expect(runHoldout(candidate, plan, w.deps(), { rerunReason: REASON })).rejects.toThrow(/사람이 끝낸 평가다/);
        expect(await abandonEvaluation(plan, model, REASON, { store: w.store })).toEqual([]);
    });
});
