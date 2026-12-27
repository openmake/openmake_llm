/** 평가 명령의 순서 — 점검이 막으면 어느 단계도 시작하지 않고, 멈춤 신호와 끝내기 명령이 뜻대로 도는지. 모델과 DB 는 쓰지 않는다. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { OpeningCondition } from '../opening-conditions';
import type { PreflightProbes } from '../preflight';
import type * as StagedEvaluation from '../staged-evaluation';

const stages = { pilot: jest.fn(), holdout: jest.fn(), smoke: jest.fn(), abandon: jest.fn() };
const mockStages = stages;
/** 봉인을 열 조건 — null 은 이미 시작한 봉인이라 묻지 않는다는 뜻이다 */
const mockConditions = jest.fn(async (): Promise<OpeningCondition[] | null> => null);
jest.mock('../staged-evaluation', () => ({
    ...jest.requireActual<typeof StagedEvaluation>('../staged-evaluation'),
    runPilot: (...a: unknown[]) => mockStages.pilot(...a), runHoldout: (...a: unknown[]) => mockStages.holdout(...a), abandonEvaluation: (...a: unknown[]) => mockStages.abandon(...a),
    inspectOpeningConditions: () => mockConditions(),
}));
jest.mock('../smoke', () => ({ runSmoke: (...a: unknown[]) => mockStages.smoke(...a) }));
const mockRemoveLeftoverTasks = jest.fn(async () => 0);
const mockRemoveLeftoverWorkspaces = jest.fn(async () => ({ removed: 0, left: [] as string[] }));
const mockCreateCaseRunner = jest.fn(async (_options: unknown) => async () => { throw new Error('모델을 부르면 안 된다'); });
jest.mock('../real-executor', () => ({
    basePromptTexts: async () => [], codeAgentPromptTexts: () => [], promptHashes: () => ({ baseline: 'b', candidate: 'c' }), createRealExecutor: () => async () => { throw new Error('모델을 부르면 안 된다'); },
    createCaseRunner: (o: unknown) => mockCreateCaseRunner(o), removeLeftoverTasks: () => mockRemoveLeftoverTasks(), removeLeftoverWorkspaces: () => mockRemoveLeftoverWorkspaces(),
}));
let mockProbes: Partial<PreflightProbes> = {};
jest.mock('../preflight-probes', () => ({ createPreflightProbes: () => mockProbes }));
jest.mock('../arm-probe', () => ({ installArmProbe: () => ({ uninstall: () => undefined }) }));
const mockCommit = { now: 'g' };
jest.mock('../run-conditions', () => ({ readRunConditions: async (o: { timeoutMs: number; maxTokensPerCase: number }) => ({ commit: mockCommit.now, localChanges: null, env: {}, timeoutMs: o.timeoutMs, maxTokensPerCase: o.maxTokensPerCase }) }));
const mockPoolEnd = jest.fn(async () => undefined);
jest.mock('pg', () => ({ Pool: class { on() { return this; } async query() { return { rows: [] }; } end() { return mockPoolEnd(); } } }));

import { runReal, SWITCH_ARGS, VALUE_ARGS, watchStopSignals } from '../run-rsi-evaluation';
import { RSI_STOP_SIGNAL_WINDOW_MS } from '../settings';

const PASSING: Partial<PreflightProbes> = {
    env: { DATABASE_URL: 'x', JWT_SECRET: 'x' } as unknown as NodeJS.ProcessEnv,
    pendingMigrations: async () => [], sessionLocksHold: async () => true, ring0Problem: async () => null, treeProblem: async () => null, registrationRefusal: async () => null, formProblems: async () => [],
    holdout: async () => { throw new Error('아직 탐색이 없다'); }, reevaluation: async () => { throw new Error('재평가가 아니다'); },
    proposalModel: async () => 'proposer', judgeModel: async () => 'judge', agentModel: async () => ({ modelId: 'm' }), modelServerGap: async () => ({ differs: [], unreadable: [] }), gatewayModels: async () => ['m'],
    accountExists: async () => true, accountProblem: async () => null, codeAgentDrift: () => null, sandboxProblem: async () => null, driftedCases: () => [], measured: async () => [],
};
const { argv } = process;
const databaseUrl = process.env.DATABASE_URL;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-cli-'));
const file = path.join(dir, 'candidate.json');
let logs: string[] = [];

beforeEach(() => {
    jest.clearAllMocks();
    logs = [];
    jest.spyOn(console, 'log').mockImplementation((line: string) => { logs.push(line); });
    process.env.DATABASE_URL = 'postgresql://placeholder';
    fs.writeFileSync(file, JSON.stringify({ id: '7', rubricId: '3', surfaces: ['agent_task'], instruction: '확인하고 답한다' }));
    mockProbes = PASSING;
    for (const run of Object.values(stages)) run.mockRejectedValue(new Error('단계가 시작됐다'));
});
afterEach(() => { process.argv = argv; jest.restoreAllMocks(); });
afterAll(() => {
    fs.rmSync(dir, { recursive: true });
    if (databaseUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = databaseUrl;
});

const run = (...args: string[]): Promise<boolean> => {
    process.argv = [...argv.slice(0, 2), '--real', '--candidate', file, '--model', 'm', '--model-version', '1', ...args];
    return runReal();
};
async function expected(): Promise<string> {
    await run('--plan');
    return /프로토콜 해시: (\S+)/.exec(logs.join('\n'))![1];
}

describe('점검이 막으면 시작하지 않는다', () => {
    test.each(['smoke', 'pilot', 'holdout'] as const)('%s', async (stage) => {
        const args = ['--stage', stage, ...(stage === 'holdout' ? ['--expect-protocol', await expected()] : [])];
        mockProbes = { ...PASSING, pendingMigrations: async () => ['251_rsi_outcome_predictions.sql'] };
        expect(await run(...args)).toBe(false);
        expect(stages[stage]).not.toHaveBeenCalled();
        expect(mockCreateCaseRunner).not.toHaveBeenCalled();
        expect(logs.join('\n')).toMatch(/돌리지 않는다/);
        // 막혀도 앞의 실행이 남긴 봉인 과제의 글은 치운다
        expect(mockRemoveLeftoverTasks).toHaveBeenCalledTimes(1);
        expect(mockRemoveLeftoverWorkspaces).toHaveBeenCalledTimes(1);
        // 봉인 단계는 조건을 볼 때 연결을 하나 더 쓰고 닫는다
        expect(mockPoolEnd).toHaveBeenCalledTimes(stage === 'holdout' ? 2 : 1);
    });

    test('모델 서버 설정이 서버의 것과 다르면 봉인은 열기 전에 멈추고, 탐색은 알리고 시작한다', async () => {
        const hash = await expected();
        mockProbes = { ...PASSING, holdout: async () => { throw new Error('기록을 읽지 못했다'); }, modelServerGap: async () => ({ differs: ['LLM_BASE_URL'], unreadable: [] }) };
        logs = [];
        expect(await run('--stage', 'holdout', '--expect-protocol', hash)).toBe(false);
        expect(stages.holdout).not.toHaveBeenCalled();
        expect(mockCreateCaseRunner).not.toHaveBeenCalled();
        expect(logs.join('\n')).toMatch(/막힌 것 \d+개: .*모델 서버 설정.* — 돌리지 않는다/);
        logs = [];
        await expect(run('--stage', 'pilot')).rejects.toThrow('단계가 시작됐다');
        expect(logs.join('\n')).toMatch(/✗ 모델 서버 설정\(봉인을 막는다\): .*LLM_BASE_URL/);
    });

    test('봉인을 열 조건이 어긋나면 점검도 시작하지 않는다', async () => {
        const hash = await expected();
        const probed: string[] = [];
        mockProbes = new Proxy(PASSING, { get: (probes, name) => { probed.push(String(name)); return Reflect.get(probes, name); } });
        mockConditions.mockResolvedValueOnce([{ name: '탐색 통과', met: true, detail: '통과했다' }, { name: 'Ring 0 해시', met: false, detail: '탐색 때와 다르다' }]);
        expect(await run('--stage', 'holdout', '--expect-protocol', hash)).toBe(false);
        expect(logs.join('\n')).toMatch(/✗ Ring 0 해시: 탐색 때와 다르다\n어긋난 조건 1개/);
        expect({ probed, started: stages.holdout.mock.calls.length, closed: mockPoolEnd.mock.calls.length }).toEqual({ probed: [], started: 0, closed: 1 });
    });

    test('지우지 못한 코드 에이전트 작업 폴더는 이름을 알린다', async () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        mockRemoveLeftoverWorkspaces.mockResolvedValueOnce({ removed: 2, left: ['rsi-code-ab-cd'] });
        mockProbes = { ...PASSING, pendingMigrations: async () => ['251_rsi_outcome_predictions.sql'] };
        expect(await run('--stage', 'pilot')).toBe(false);
        expect(logs.join('\n')).toMatch(/작업 폴더 2개를 지웠다/);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('rsi-code-ab-cd'));
    });

    test('커밋하지 않은 변경은 봉인만 막는다. 막히지 않은 탐색은 실행 조건을 받아 시작한다', async () => {
        const hash = await expected();
        mockProbes = { ...PASSING, holdout: async () => { throw new Error('기록을 읽지 못했다'); }, treeProblem: async () => '커밋하지 않은 변경이 있다' };
        expect(await run('--stage', 'holdout', '--expect-protocol', hash)).toBe(false);
        expect(stages.holdout).not.toHaveBeenCalled();
        expect(logs.at(-1)).toMatch(/막힌 것.*작업 트리/);
        await expect(run('--stage', 'pilot', '--timeout-ms', '9000')).rejects.toThrow('단계가 시작됐다');
        expect(stages.pilot.mock.calls[0][2]).toMatchObject({ conditions: { commit: 'g', timeoutMs: 9_000, maxTokensPerCase: 2_000 } });
        // 처음 읽은 것을 되돌려 주지 않고 그때그때 다시 읽는다
        mockCommit.now = 'later';
        expect(await stages.pilot.mock.calls[0][2].rereadConditions()).toMatchObject({ commit: 'later', timeoutMs: 9_000, maxTokensPerCase: 2_000 });
        mockCommit.now = 'g';
        expect(mockCreateCaseRunner).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 9_000, maxTokensPerCase: 2_000 }));
    });
});

test('탐색을 마치면 고칠 여지를 화면과 결과 파일에 남긴다', async () => {
    const headroom = { cases: 12, fixableCases: 1, baselineAccuracy: 11 / 12, neededNetFixes: 2 };
    stages.pilot.mockResolvedValueOnce({ protocolHash: 'h', stages: [], stoppedBecause: '한 건 많을 뿐이다', headroom });
    await run('--stage', 'pilot');
    const saved = path.resolve(logs.find((l) => l.startsWith('→ '))!.slice(2));
    try {
        expect(logs.join('\n')).toMatch(/다음 단계로 가지 않음: 한 건 많을 뿐이다\n고칠 여지: 기준 정답률 91\.7% .*1\/12건.*\n이번에 잰 것으로는 통과할 수 없다/);
        expect(JSON.parse(fs.readFileSync(saved, 'utf8'))).toMatchObject({ candidateId: '7', headroom });
    } finally {
        fs.rmSync(saved);
    }
});

test('탐색을 통과하면 봉인을 열 조건을 화면과 결과 파일에 남긴다 — 통과했어도 어긋난 것이 있으면 바로 안다', async () => {
    const conditions = [{ name: '탐색 통과', met: true, detail: '통과했다' }, { name: '탐색 기준 정답률', met: false, detail: '91.7% — 85% 아래여야 한다' }];
    stages.pilot.mockResolvedValueOnce({ protocolHash: 'h', stages: [], stoppedBecause: null, conditions });
    await run('--stage', 'pilot');
    const saved = path.resolve(logs.find((l) => l.startsWith('→ '))!.slice(2));
    try {
        expect(logs.join('\n')).toMatch(/봉인을 열 조건\n {2}✓ 탐색 통과: 통과했다\n {2}✗ 탐색 기준 정답률: 91\.7%.*\n어긋난 조건 1개/);
        expect(JSON.parse(fs.readFileSync(saved, 'utf8'))).toMatchObject({ conditions });
    } finally {
        fs.rmSync(saved);
    }
});

test('남은 작업을 치우지 못했으면, 막히지 않았어도 시작하지 않는다', async () => {
    mockRemoveLeftoverTasks.mockRejectedValueOnce(new Error('지우지 못했다'));
    await expect(run('--stage', 'pilot')).rejects.toThrow('지우지 못했다');
    expect(stages.pilot).not.toHaveBeenCalled();
});

test('끝내기는 계획과 점검 없이 되고, 사유가 있어야 한다', async () => {
    mockProbes = {};
    await expect(run('--stage', 'abandon')).rejects.toThrow(/--rerun-reason/);
    stages.abandon.mockResolvedValueOnce([{ runId: 'r2', split: 'sealed', candidateRan: true }]).mockResolvedValueOnce([]);
    expect(await run('--stage', 'abandon', '--rerun-reason', '커밋을 되돌릴 수 없다')).toBe(true);
    expect(stages.abandon).toHaveBeenLastCalledWith({ candidateHash: expect.any(String) }, { id: 'm' }, '커밋을 되돌릴 수 없다', expect.anything());
    expect(logs.join('\n')).toMatch(/r2.*다시 열 수 없다/);
    expect(await run('--stage', 'abandon', '--rerun-reason', '커밋을 되돌릴 수 없다')).toBe(false);
    stages.abandon.mockResolvedValueOnce([{ runId: 'r3', split: 'sealed', candidateRan: true, beforeAnchor: true }]);
    expect(await run('--stage', 'abandon', '--rerun-reason', '모델 서버를 되돌릴 수 없다')).toBe(true);
    expect(logs.join('\n')).toMatch(/r3.*앵커는 열지 않는다.*승격되지 않/);
    stages.abandon.mockResolvedValueOnce([{ runId: 'r4', split: 'anchor', candidateRan: false }]);
    expect(await run('--stage', 'abandon', '--rerun-reason', '모델 서버가 꺼져 있었다')).toBe(true);
    expect(logs.join('\n')).toMatch(/r4.*봉인은 그대로다.*앵커를 다시 열 수 있다.*한 번 더 돌린다/);
});

describe('중지 신호', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    const watch = () => {
        const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
        return { exit, stop: watchStopSignals() };
    };

    test('첫 신호에는 멈춰 달라고만 하고, 시간이 지난 뒤의 두 번째 신호에는 곧바로 끝낸다', () => {
        const before = process.listenerCount('SIGINT');
        const { exit, stop } = watch();
        expect(stop.shouldStop()).toBe(false);
        process.emit('SIGINT');
        expect([stop.shouldStop(), exit.mock.calls]).toEqual([true, []]);
        jest.advanceTimersByTime(RSI_STOP_SIGNAL_WINDOW_MS);
        process.emit('SIGTERM');
        expect(exit.mock.calls).toEqual([[1]]);
        stop.dispose();
        expect(process.listenerCount('SIGINT')).toBe(before);
    });

    test('npm 으로 띄우고 Ctrl+C 를 한 번 누르면 신호가 둘 온다 — 한 번으로 보고, 잇달아 와도 끝낼 수 있는 때를 미루지 않는다', () => {
        const { exit, stop } = watch();
        process.emit('SIGINT');
        process.emit('SIGINT');
        jest.advanceTimersByTime(RSI_STOP_SIGNAL_WINDOW_MS - 1);
        process.emit('SIGINT');
        expect([stop.shouldStop(), exit.mock.calls]).toEqual([true, []]);
        jest.advanceTimersByTime(1);
        process.emit('SIGINT');
        expect(exit.mock.calls).toEqual([[1]]);
        stop.dispose();
    });
});

describe('모르는 인자와 되풀이한 옵션은 아무것도 돌리지 않고 거절한다', () => {
    test.each([
        ['단계를 두 번 — 미리 보기를 뒤에 붙임', ['--stage', 'check-open-conditions'], '--stage 를 두 번 줬습니다'],
        ['같은 단계를 두 번', ['--stage', 'holdout'], '--stage 를 두 번 줬습니다'],
        ['미리 보기로 알고 붙임', ['--dry-run'], '모르는 인자입니다: --dry-run'],
        ['미리 보기로 알고 붙임 2', ['--preview'], '모르는 인자입니다: --preview'],
        ['등호로 적음', ['--stage=check-open-conditions'], '모르는 인자입니다: --stage=check-open-conditions'],
        ['줄표로 바뀐 옵션', ['—dry-run'], '모르는 인자입니다: —dry-run'],
        ['옵션 표시를 빠뜨림', ['dry-run'], '모르는 인자입니다: dry-run'],
    ])('%s', async (_name, extra, message) => {
        const hash = await expected();
        await expect(run('--stage', 'holdout', '--expect-protocol', hash, ...extra)).rejects.toThrow(message);
        await expect(run('--stage', 'pilot', ...extra)).rejects.toThrow(message);
        expect([mockConditions, stages.holdout, stages.pilot, mockPoolEnd].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
    });

    test('실행기가 읽는 옵션은 모두 받는다', () => {
        const code = fs.readFileSync(path.resolve(__dirname, '../run-rsi-evaluation.ts'), 'utf8');
        const read = (re: RegExp): string[] => [...new Set([...code.matchAll(re)].map((m) => m[1]))].sort();
        expect([...VALUE_ARGS].sort()).toEqual(read(/(?:argValue|required|intArg)\('(--[a-z-]+)'\)/g));
        expect([...SWITCH_ARGS].sort()).toEqual(read(/argv\.includes\('(--[a-z-]+)'\)/g).filter((flag) => !VALUE_ARGS.includes(flag)));
    });
});
