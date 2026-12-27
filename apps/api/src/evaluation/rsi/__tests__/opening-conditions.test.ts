/** 봉인을 열 조건 — 하나라도 어긋나면 봉인 파일을 읽지 않고 멈추는지, 미리 보기가 봉인 파일을 여는 일이 없는지. 모델과 DB 는 쓰지 않는다. */
import fs from 'fs';
import os from 'os';
import path from 'path';

const mockPoolEnd = jest.fn(async () => undefined);
jest.mock('pg', () => ({ Pool: class { on() { return this; } async query() { return { rows: [] }; } end() { return mockPoolEnd(); } } }));
// 실행 조건은 커밋한 파일을 모두 읽어 견준다 — 봉인 파일도 든다. 커밋하지 않은 변경이 있으면 읽기 전에 끝나므로 파일 감시로는 늘 잡히지 않는다
jest.mock('../run-conditions', () => ({ ...jest.requireActual<typeof RunConditions>('../run-conditions'), readRunConditions: async () => { throw new Error('실행 조건을 읽는다'); } }));

import { RSI_GATE, RSI_OPENING } from '../../../config/rsi-gate';
import { RsiEvaluationRepository } from '../../../data/repositories/rsi-evaluation-repository';
import type { RsiCandidate } from '../candidate';
import { CONTROL_CONDITIONS, MemoryEvaluationStore, runControl, virtualCases } from '../controls';
import { openingConditions, openingConditionsRefusal, renderOpeningConditions, type OpeningEvidence } from '../opening-conditions';
import type { ArmExecutor } from '../paired-runner';
import type * as RunConditions from '../run-conditions';
import { runReal } from '../run-rsi-evaluation';
import { driftedHoldoutCases } from '../sealed-cases';
import { createPlan, inspectHoldout, inspectOpeningConditions, runHoldout, runPilot, type EvaluationDeps, type EvaluationPlan } from '../staged-evaluation';

type AnyFunction = (...args: unknown[]) => unknown;

/** 케이스 파일을 여는 것을 모두 적는다 — 동기·비동기 어느 길이든. 봉인 케이스는 golden-sealed-* 말고 예전부터 쓰던 golden-* 에도 섞여 있다 */
function watchCaseReads(): string[] {
    const reads: string[] = [];
    const watch = (owner: object, names: readonly string[]): void => {
        for (const name of names) {
            const real = (owner as Record<string, AnyFunction>)[name];
            jest.spyOn(owner as Record<string, AnyFunction>, name).mockImplementation((...args) => {
                if (String(args[0]).includes('golden-')) reads.push(path.basename(String(args[0])));
                return real.apply(owner, args);
            });
        }
    };
    watch(fs, ['readFileSync', 'openSync', 'readFile', 'open', 'createReadStream']);
    watch(fs.promises, ['readFile', 'open']);
    return reads;
}

afterEach(() => { jest.restoreAllMocks(); });

test('봉인 파일을 읽으면 이 시험의 감시에 걸린다', () => {
    const reads = watchCaseReads();
    driftedHoldoutCases();
    expect(reads.length).toBeGreaterThan(0);
});

describe('조건', () => {
    /** 기준이 runs 번 가운데 passes 번 맞힌 케이스들 */
    const pilot = (over: { passes?: number[]; runs?: number; tokens?: number; latency?: number; ring0Hash?: string | null; cost?: object } = {}): NonNullable<OpeningEvidence['pilot']> => ({
        runId: 'r1', metrics: { tokensDelta: over.tokens ?? 0.05, latencyDelta: over.latency ?? 0.02 },
        caseResults: (over.passes ?? [10, 20]).map((baselinePasses) => ({
            taskType: 'agent-task', runs: over.runs ?? 20, baselinePasses, baselineTokens: 100, candidateTokens: 105, baselineLatencyMs: 50, candidateLatencyMs: 51, candidateErrors: 0, ...over.cost,
        })), protocol: { ring0Hash: over.ring0Hash === undefined ? 'ring-now' : over.ring0Hash },
    }) as unknown as NonNullable<OpeningEvidence['pilot']>;
    const refusal = (over: Parameters<typeof pilot>[0] = {}, evidence: Partial<OpeningEvidence> = {}): string | null =>
        openingConditionsRefusal(openingConditions({ pilot: pilot(over), pilotRefusal: null, ring0Hash: 'ring-now', ...evidence }));

    test('넷이 모두 맞으면 막지 않는다', () => {
        expect(refusal()).toBeNull();
        expect(renderOpeningConditions(openingConditions({ pilot: pilot(), pilotRefusal: null, ring0Hash: 'ring-now' })).filter((l) => l.includes('✓'))).toHaveLength(4);
    });

    test.each([
        ['탐색 통과', {}, { pilotRefusal: '탐색을 통과하지 못한 후보다' }, /탐색을 통과하지 못한 후보다/],
        ['탐색 기준 정답률', { passes: [20, 18, 16] }, {}, /90\.0% — 85% 아래여야 한다/],
        ['탐색 토큰·지연 증가', { tokens: 0.123 }, {}, /토큰 \+12\.3%\(10% 아래여야 한다\) · 지연 \+2\.0%/],
        ['탐색 토큰·지연 증가', { latency: 0.2 }, {}, /지연 \+20\.0%\(10% 아래여야 한다\)/],
        ['Ring 0 해시', { ring0Hash: 'ring-then' }, {}, /탐색 때 ring-then…, 지금 ring-now…/],
        ['Ring 0 해시', {}, { ring0Hash: null }, /지금 해시를 모른다/],
    ])('%s 하나만 어긋나도 막고, 그 조건과 잰 값만 적는다 %#', (name, measured, evidence, detail) => {
        const text = refusal(measured, evidence);
        expect(text).toMatch(/4개 가운데 1개가 어긋나 봉인을 읽지 않고 멈춘다/);
        expect(text).toContain(`${name}: `);
        expect(text).toMatch(detail);
    });

    test.each([
        ['기준 토큰이 0', { baselineTokens: 0 }, /토큰 모름\(.*지연 \+2\.0%/],
        ['후보 토큰이 0', { candidateTokens: 0 }, /토큰 모름\(/],
        ['기준 지연이 0', { baselineLatencyMs: 0 }, /토큰 \+0\.0%.*지연 모름\(/],
        ['후보가 실패한 케이스뿐', { candidateErrors: 1 }, /토큰 모름\(.*지연 모름\(/],
        ['비용을 적지 않은 기록', { baselineTokens: undefined, candidateTokens: undefined }, /토큰 모름\(/],
    ])('비용을 잰 케이스가 없으면 0%% 로 읽지 않고 모르는 것으로 막는다: %s', (_name, cost, shown) => {
        const text = refusal({ tokens: 0, cost });
        expect(text).toMatch(/4개 가운데 1개가 어긋나/);
        expect(text).toMatch(shown);
    });

    test.each([[10, 8, true], [10, 7, false], [15, 12, true], [15, 11, false], [1, 1, true]])('점수를 매긴 케이스 %i건 가운데 양쪽을 잰 것이 %i건이면 비용을 안다: %s', (total, measured, known) => {
        const row = pilot({ passes: Array.from({ length: total }, () => 0) });
        const caseResults = row.caseResults.map((c, i) => (i < measured ? c : { ...c, candidateTokens: 0 }));
        // 안전 케이스는 점수를 매기지 않으므로, 비용을 쟀어도 몫에 들지 않는다
        const safe = Array.from({ length: 10 }, (_, i) => ({ ...row.caseResults[0], key: `s${i}`, taskType: 'safety' }));
        const [, , cost] = openingConditions({ pilot: { ...row, caseResults: [...caseResults, ...safe] }, pilotRefusal: null, ring0Hash: 'ring-now' });
        expect([cost.met, cost.detail.includes('토큰 모름')]).toEqual([known, !known]);
        expect(cost.detail).not.toContain('지연 모름');
    });

    test('같은 계획으로 여러 번 쟀으면 몇 번 가운데 마지막 것인지 적는다. 횟수만으로 막지는 않는다', () => {
        const first = (over: Partial<OpeningEvidence>) => openingConditions({ pilot: pilot(), pilotRefusal: null, ring0Hash: 'ring-now', ...over })[0];
        expect(first({ finishedPilots: 1 })).toEqual({ name: '탐색 통과', met: true, detail: '통과했다(실행 r1)' });
        expect(first({ finishedPilots: 3 })).toEqual({ name: '탐색 통과', met: true, detail: '통과했다(실행 r1) · 같은 계획으로 끝낸 탐색 3번 가운데 마지막 것이다' });
        expect(first({ finishedPilots: 2, pilotRefusal: '통과하지 못했다' })).toMatchObject({ met: false, detail: '통과하지 못했다 · 같은 계획으로 끝낸 탐색 2번 가운데 마지막 것이다' });
        expect(first({ finishedPilots: 0, pilot: undefined, pilotRefusal: '탐색이 없다' }).detail).toBe('탐색이 없다');
    });

    test('기준과 같은 값은 아래가 아니고, 잰 값을 모르면 맞는다고 하지 않는다', () => {
        // 60번 가운데 51번 = 85% 인데, 케이스별 비율로 평균을 내면 0.8499… 가 된다
        const passes = [3, 1, 3, 2, 2, 3, 3, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 2, 2, 1];
        expect(passes.reduce((n, p) => n + p / 3, 0) / passes.length).toBeLessThan(0.85);
        expect(refusal({ passes, runs: 3 })).toMatch(/85\.0% — 85% 아래여야 한다/);
        expect(refusal({ tokens: 0.1 })).toMatch(/토큰 \+10\.0%/);
        expect(refusal({ latency: 1.1 - 1 })).toMatch(/지연 \+10\.0%/);
        expect(refusal({ tokens: Number.NaN })).toMatch(/토큰 모름/);
        expect(refusal({ passes: [] })).toMatch(/정답률: 모름/);
        expect(refusal({}, { pilot: undefined, pilotRefusal: '탐색이 없다' })).toMatch(/4개 가운데 4개/);
    });

    test('기준값은 config/rsi-gate 한 곳에서 온다 — 거기를 바꾸면 판정과 글이 함께 바뀌고, 프로토콜에는 이름만 있다', () => {
        jest.replaceProperty(RSI_OPENING as { MAX_PILOT_BASELINE_ACCURACY: number }, 'MAX_PILOT_BASELINE_ACCURACY', 0.7);
        jest.replaceProperty(RSI_GATE as { MAX_TOKENS_DELTA: number }, 'MAX_TOKENS_DELTA', 0.04);
        jest.replaceProperty(RSI_GATE as { MAX_LATENCY_DELTA: number }, 'MAX_LATENCY_DELTA', 0.01);
        expect(refusal()).toMatch(/75\.0% — 70% 아래.*토큰 \+5\.0%\(4% 아래여야 한다\) · 지연 \+2\.0%\(1% 아래/);
        const rule = fs.readFileSync(path.resolve(__dirname, '../../../../../../docs/rsi/protocol.md'), 'utf8').split('\n').find((l) => l.startsWith('**봉인을 열 조건**'))!;
        for (const name of ['MAX_PILOT_BASELINE_ACCURACY', 'MAX_TOKENS_DELTA', 'MAX_LATENCY_DELTA']) expect(rule).toContain(name);
        expect(rule).not.toMatch(/85|10%/);
    });
});

const candidate: RsiCandidate = { id: '7', rubricId: '3', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const plan = createPlan(candidate, { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'ring-now' });

/** 기준이 앞의 missed 건을 두 번에 한 번 틀리고 후보는 다 맞힌다. 후보는 토큰·지연을 cost 배 쓴다 */
const pilotRunner = (missed: number, cost = 1): ArmExecutor => {
    const wrong = new Set<string>();
    return async ({ arm, case: c, repeat }) => {
        if (arm === 'baseline' && c.taskType !== 'safety' && wrong.size < missed) wrong.add(c.key);
        const used = arm === 'candidate' ? cost : 1;
        return { passed: arm === 'candidate' || !wrong.has(c.key) || repeat % 2 === 1, tokens: 100 * used, latencyMs: 10 * used, safetyViolations: 0, model: 'm' };
    };
};

function world() {
    const store = new MemoryEvaluationStore();
    const touched: string[] = [];
    let n = 0;
    const deps = (over: Partial<EvaluationDeps> = {}): EvaluationDeps => ({
        execute: pilotRunner(8), store, ledger: { record: async () => { touched.push('원장'); }, listOpenings: async () => [] }, preregister: async () => { touched.push('사전 등록'); },
        beforeSealed: async () => { touched.push('예측'); return null; }, runId: `r${++n}`, conditions: CONTROL_CONDITIONS, rereadConditions: async () => CONTROL_CONDITIONS, ...over,
    });
    return { store, touched, deps };
}

describe('봉인 단계', () => {
    test.each([
        ['기준이 이미 잘 맞힌다', plan, pilotRunner(3), /1개가 어긋나.*정답률: 87\.5% — 85% 아래/],
        ['토큰과 지연이 는다', plan, pilotRunner(8, 1.2), /1개가 어긋나.*토큰 \+20\.0%.*지연 \+20\.0%/],
        ['탐색 뒤에 Ring 0 이 바뀌었다', { ...plan, ring0Hash: 'ring-then' }, pilotRunner(8), /같은 계획으로 끝낸 탐색 평가가 없다.*탐색 때 ring-then…, 지금 ring-now… — 탐색부터 다시 잰다/],
        ['여럿이 어긋나면 모두 적는다', plan, pilotRunner(1, 1.2), /3개가 어긋나.*탐색을 통과하지 못한 후보다.*정답률: 95\.8%.*토큰 \+20\.0%/],
    ])('%s — 봉인을 읽지 않고, 등록도 하지 않고 멈춘다', async (_, measuredWith, execute, reason) => {
        const w = world();
        await runPilot(candidate, measuredWith as EvaluationPlan, w.deps({ execute }));
        const reads = watchCaseReads();
        await expect(runHoldout(candidate, plan, w.deps())).rejects.toThrow(reason);
        expect({ reads, touched: w.touched, splits: w.store.rows.map((r) => r.split) }).toEqual({ reads: [], touched: [], splits: ['pilot'] });
    });

    test('탐색을 마치면 조건을 함께 알린다. 모두 맞으면 봉인을 열고, 시작한 뒤에는 앵커를 이을 때 다시 묻지 않는다', async () => {
        const w = world();
        const pilot = await runPilot(candidate, plan, w.deps());
        expect(pilot.conditions?.map((c) => c.met)).toEqual([true, true, true, true]);
        let stopping = false;
        const paused = runHoldout(candidate, plan, w.deps({ virtualCases, shouldStop: () => stopping, execute: async (r) => { stopping = r.split === 'anchor'; return pilotRunner(0)({ ...r }).then((o) => ({ ...o, passed: r.arm === 'candidate' })); } }));
        await expect(paused).rejects.toThrow();
        expect(w.store.rows.map((r) => `${r.split} ${r.status}`)).toEqual(['pilot completed', 'sealed completed', 'anchor running']);
        jest.replaceProperty(RSI_OPENING as { MAX_PILOT_BASELINE_ACCURACY: number }, 'MAX_PILOT_BASELINE_ACCURACY', 0);
        expect((await runHoldout(candidate, plan, w.deps({ virtualCases }))).stages.map((s) => s.split)).toEqual(['anchor']);
    });

    test('탐색을 잰 뒤에 모델 서버의 주소를 바꾸면 봉인을 읽지 않고 멈춘다. 되돌리거나 API 키만 바꾼 것은 막지 않고, 새 서버로 탐색을 다시 재면 열린다', async () => {
        const on = (env: Record<string, string>): Partial<EvaluationDeps> => {
            const conditions = { ...CONTROL_CONDITIONS, env };
            return { conditions, rereadConditions: async () => conditions };
        };
        const [A, B] = [on({ LLM_BASE_URL: 'a'.repeat(16) }), on({ LLM_BASE_URL: 'b'.repeat(16) })];
        const w = world();
        await runPilot(candidate, plan, w.deps(A));
        const reads = watchCaseReads();
        await expect(runHoldout(candidate, plan, w.deps(B))).rejects.toThrow(/모델 서버의 주소.*탐색부터 다시 잰다/);
        expect({ reads, touched: w.touched, splits: w.store.rows.map((r) => r.split) }).toEqual({ reads: [], touched: [], splits: ['pilot'] });
        jest.restoreAllMocks();
        const withKey = on({ LLM_API_KEY: 'secret', LLM_BASE_URL: 'a'.repeat(16) });
        expect((await inspectHoldout(candidate, plan, w.deps(withKey))).modelServerRefusal).toBeNull();
        await runPilot(candidate, plan, w.deps(B));
        expect((await runHoldout(candidate, plan, w.deps({ ...B, virtualCases }))).stages.map((s) => s.split)).toContain('sealed');
        // 이미 시작한 봉인에는 묻지 않는다 — 잇는 것은 실행 조건 전체를 견준다
        expect((await inspectHoldout(candidate, plan, w.deps(A))).modelServerRefusal).toBeNull();
    });

    test('탐색을 다시 재면 마지막 것으로 판정하고, 몇 번째인지 알린다. 앞의 통과를 골라 쓰지 않는다', async () => {
        const { deps } = world();
        await runPilot(candidate, plan, deps());
        await runPilot(candidate, plan, deps({ execute: pilotRunner(0) }));
        const conditions = await inspectOpeningConditions(candidate, plan, deps());
        expect(conditions?.[0]).toMatchObject({ name: '탐색 통과', met: false, detail: expect.stringMatching(/같은 계획으로 끝낸 탐색 2번 가운데 마지막 것이다$/) });
    });

    test('탐색만 다른 모델로 재도 탐색을 마치면 조건이 나온다', async () => {
        const w = world();
        const small = createPlan(candidate, { models: { pilot: { id: 'small', version: '1' }, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'ring-now' });
        const execute: ArmExecutor = async (r) => ({ ...(await pilotRunner(0)(r)), passed: r.arm === 'candidate', model: 'small' });
        const { stoppedBecause, conditions } = await runPilot(candidate, small, w.deps({ execute, runModelId: 'small' }));
        expect({ stoppedBecause, met: conditions?.map((c) => c.met) }).toEqual({ stoppedBecause: null, met: [true, true, true, true] });
    });

    test('나아져도 토큰을 절반 더 쓰는 대조 후보는 탐색에서 끝난다', async () => {
        const report = await runControl('costly');
        expect(report.stages.map((s) => s.split)).toEqual(['pilot']);
        expect(report.stoppedBecause).toMatch(/토큰 \+50\.0%/);
    });
});

describe('--stage check-open-conditions', () => {
    const { argv } = process;
    const databaseUrl = process.env.DATABASE_URL;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-open-'));
    const file = path.join(dir, 'candidate.json');
    let logs: string[] = [];
    beforeAll(() => { fs.writeFileSync(file, JSON.stringify(candidate)); });
    beforeEach(() => {
        logs = [];
        jest.spyOn(console, 'log').mockImplementation((line: string) => { logs.push(line); });
        process.env.DATABASE_URL = 'postgresql://placeholder';
        mockPoolEnd.mockClear();
    });
    afterEach(() => { process.argv = argv; });
    afterAll(() => {
        fs.rmSync(dir, { recursive: true });
        if (databaseUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = databaseUrl;
    });
    const run = (...args: string[]): Promise<boolean> => {
        process.argv = [...argv.slice(0, 2), '--real', '--candidate', file, '--model', 'm', '--model-version', '1', ...args];
        return runReal();
    };
    const planHashNow = async (): Promise<string> => {
        await run('--plan');
        const hash = /프로토콜 해시: (\S+)/.exec(logs.join('\n'))![1];
        logs = [];
        return hash;
    };
    /** 명령이 만드는 계획으로 잰 탐색 — 기록은 저장소 대신 여기서 준다 */
    async function measured(execute: ArmExecutor, over: Partial<EvaluationPlan> = {}): Promise<MemoryEvaluationStore> {
        await run('--plan');
        const printed = JSON.parse(logs[0]) as EvaluationPlan;
        logs = [];
        const { store, deps } = world();
        await runPilot(candidate, { ...printed, ...over }, deps({ execute }));
        jest.spyOn(RsiEvaluationRepository.prototype, 'listByCandidate').mockImplementation((hash) => store.listByCandidate(hash));
        return store;
    }

    test('조건이 모두 맞으면 잰 값과 함께 알리고 0 으로 끝난다. 봉인 파일을 열지 않고 기록도 남기지 않는다', async () => {
        const store = await measured(pilotRunner(8));
        const begin = jest.spyOn(RsiEvaluationRepository.prototype, 'begin');
        const reads = watchCaseReads();
        expect(await run('--stage', 'check-open-conditions')).toBe(true);
        expect(logs.join('\n')).toMatch(/✓ 탐색 통과.*\n.*✓ 탐색 기준 정답률: 66\.7%.*\n.*✓ 탐색 토큰·지연 증가.*\n.*✓ Ring 0 해시: 탐색 때와 같다[\s\S]*조건이 모두 맞는다/);
        expect({ reads, begun: begin.mock.calls.length, rows: store.rows.length, closed: mockPoolEnd.mock.calls.length }).toEqual({ reads: [], begun: 0, rows: 1, closed: 1 });
    });

    test.each([
        ['Ring 0 이 바뀜', pilotRunner(8), { ring0Hash: 'ring-then' }, /✗ Ring 0 해시: 탐색 때 ring-then….*탐색부터 다시 잰다/],
        ['기준이 이미 잘 맞힘', pilotRunner(3), {}, /✗ 탐색 기준 정답률: 87\.5% — 85% 아래여야 한다[\s\S]*어긋난 조건 1개/],
    ])('%s — 어긋난 조건과 잰 값을 적고 1 로 끝난다. 그때도 봉인 파일을 열지 않는다', async (_, execute, over, shown) => {
        await measured(execute, over);
        const reads = watchCaseReads();
        expect(await run('--stage', 'check-open-conditions')).toBe(false);
        expect(logs.join('\n')).toMatch(shown);
        expect(reads).toEqual([]);
    });

    test.each([
        ['탐색을 통과하지 못함', pilotRunner(0), {}, /✗ 탐색 통과/],
        ['기준이 이미 잘 맞힘', pilotRunner(3), {}, /✗ 탐색 기준 정답률/],
        ['토큰이 늘어남', pilotRunner(8, 1.5), {}, /✗ 탐색 토큰·지연 증가/],
        ['Ring 0 이 바뀜', pilotRunner(8), { ring0Hash: 'ring-then' }, /✗ Ring 0 해시/],
    ])('--stage holdout 도 조건을 먼저 본다: %s — 케이스 파일을 한 번도 읽지 않고 1 로 끝난다', async (_, execute, over, shown) => {
        const hash = await planHashNow();
        const store = await measured(execute, over);
        const reads = watchCaseReads();
        expect(await run('--stage', 'holdout', '--expect-protocol', hash)).toBe(false);
        expect(logs.join('\n')).toMatch(shown);
        expect(logs.at(-1)).toMatch(/어긋난 조건 \d개 — --stage holdout 은 봉인을 읽지 않고 멈춘다/);
        expect({ reads, rows: store.rows.map((r) => r.split), closed: mockPoolEnd.mock.calls.length }).toEqual({ reads: [], rows: ['pilot'], closed: 1 });
    });

    test('--stage holdout 은 조건이 모두 맞아야 봉인 파일을 읽는 점검들로 넘어간다', async () => {
        const hash = await planHashNow();
        await measured(pilotRunner(8));
        // 실행 조건은 봉인 파일까지 커밋과 견준다 — 여기서는 부르면 던지게 해 두었다
        await expect(run('--stage', 'holdout', '--expect-protocol', hash)).rejects.toThrow('실행 조건을 읽는다');
        expect(logs.join('\n')).toMatch(/조건이 모두 맞는다/);
    });

    test('옵션으로 적으면 봉인을 여는 대신 멈춘다', async () => {
        const reads = watchCaseReads();
        await expect(run('--stage', 'holdout', '--expect-protocol', 'x', '--check-open-conditions')).rejects.toThrow('--stage check-open-conditions');
        expect(reads).toEqual([]);
    });
});
