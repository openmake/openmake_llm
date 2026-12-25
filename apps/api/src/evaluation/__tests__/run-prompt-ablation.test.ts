/**
 * 프롬프트 규칙 제거 실험 CLI — 돌고 있는 서버의 DB 에 붙어도 서버의 것을 정리하지 않게 표시하고, DB 가 준비된 뒤에 첫 과제를 만드는지.
 */
const order: string[] = [];
const mockRunBeside = jest.fn();
jest.mock('../../config/beside-server', () => ({ ...jest.requireActual('../../config/beside-server'), runBesideServer: () => mockRunBeside() }));
const db = {
    ensureReady: jest.fn(async () => {
        // DB 를 준비하는 때(부팅 정리가 도는 때)에 이미 표시돼 있어야 한다
        order.push(mockRunBeside.mock.calls.length > 0 ? 'beside' : 'as-server');
        await new Promise((resolve) => setImmediate(resolve));
        order.push('ready');
    }),
    createAgentTask: jest.fn(async () => { order.push('create'); }),
    getAgentTask: jest.fn(async (): Promise<Record<string, unknown>> => ({ status: 'completed', current_turn: 1, total_tokens: 1 })),
    getAgentTaskSteps: jest.fn(async (): Promise<unknown[]> => []),
    updateAgentTask: jest.fn(async () => undefined),
};
/** 이 실행의 잠금 — 이름과, 지난 실험의 것을 치우고 끝날 때 푸는 순서 */
const mockLock = { holds: true, owner: '', trace: [] as string[] };
const mockEnd = jest.fn(async () => undefined);
jest.mock('pg', () => ({ ...jest.requireActual('pg'), Pool: class { on() { return this; } end() { return mockEnd(); } } }));
jest.mock('../../data/repositories/rsi-evaluation-repository', () => ({
    RsiEvaluationRepository: class {
        async sessionLocksHold(): Promise<boolean> { return mockLock.holds; }
        async tryLock(owner: string) {
            mockLock.owner = owner; mockLock.trace.push('lock');
            return { assertHeld: async () => undefined, release: async () => { mockLock.trace.push(`release after ${db.createAgentTask.mock.calls.length}`); } };
        }
    },
}));
jest.mock('../rsi/real-executor', () => ({ removeLeftoverTasks: async (_store: unknown, kind: string) => { mockLock.trace.push(`clean ${kind}`); return 1; } }));
const written: string[] = [];

// 결과 파일은 쓰지 않는다(과제 묶음 읽기는 실제 fs 그대로).
jest.mock('fs', () => ({ ...jest.requireActual('fs'), mkdirSync: jest.fn(), writeFileSync: jest.fn((_p: string, body: string) => { written.push(body); }) }));
jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../prompts/agent-task-prompt', () => ({ getAgentTaskSystemPrompt: () => 'You are an agent.' }));
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => db }));
jest.mock('../../services/AgentTaskService', () => ({
    AgentTaskService: class { async execute(): Promise<void> { order.push('execute'); } },
}));

describe('run-prompt-ablation', () => {
    const argv = process.argv;

    afterEach(() => {
        process.argv = argv;
        jest.restoreAllMocks();
    });

    /** 실행기를 새로 불러 끝까지 돌리고 종료 코드를 돌려준다. */
    async function runCli(args: string[]): Promise<number | undefined> {
        process.argv = ['node', 'run-prompt-ablation.ts', ...args];
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const exited = new Promise<number | undefined>((resolve) => {
            jest.spyOn(process, 'exit').mockImplementation(((code?: number) => { resolve(code); }) as never);
        });
        db.createAgentTask.mockClear();
        db.updateAgentTask.mockClear();
        mockEnd.mockClear();
        mockLock.trace = [];
        written.length = 0;
        jest.isolateModules(() => { require('../run-prompt-ablation'); });
        return exited;
    }
    /** 서버의 증거 수집이 이 앞머리로 평가 작업을 가려낸다(config/evaluation-run) */
    const createdKeys = (): string[] => (db.createAgentTask.mock.calls as unknown as Array<[{ id: string; idempotencyKey?: string }]>).map(([t]) => `${t.idempotencyKey} ${t.id}`);
    const createdGoals = (): string[] => (db.createAgentTask.mock.calls as unknown as Array<[{ goal: string }]>).map((c) => c[0].goal);
    const dataset = jest.requireActual('../golden-agent-tasks.json') as { cases: Array<{ id: string; goal: string }>; browserCases: Array<{ id: string; goal: string }> };

    it('스키마 초기화가 끝난 뒤에 첫 과제를 만든다', async () => {
        process.argv = ['node', 'run-prompt-ablation.ts', '--variants', 'baseline', '--limit', '1'];
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const exited = new Promise<number | undefined>((resolve) => {
            jest.spyOn(process, 'exit').mockImplementation(((code?: number) => { resolve(code); }) as never);
        });

        require('../run-prompt-ablation');

        expect(await exited).toBe(0);
        expect(order).toEqual(['beside', 'ready', 'create', 'execute']);
    });

    it('실행 소유권 이름을 서버와 다르게 잡는다 — 부팅 정리가 서로의 실행 중 작업을 건드리지 않게', async () => {
        delete process.env.OMK_LEASE_INSTANCE;
        await runCli(['--variants', 'baseline', '--limit', '1']);
        expect(process.env.OMK_LEASE_INSTANCE).toBe(`eval-${process.pid}`);
        delete process.env.OMK_LEASE_INSTANCE;
    });

    it('만드는 작업마다 평가 표식을 붙인다 — 봉인 과제의 실패가 RSI 증거로 들어가지 않게', async () => {
        await runCli(['--variants', 'baseline', '--limit', '2']);
        expect(createdKeys()).toHaveLength(2);
        for (const key of createdKeys()) expect(key).toMatch(/^eval:[0-9a-f]{16}:ablation:(\S+) \1$/);
    });

    it('제 이름을 잠그고 지난 실험이 남긴 것을 치운 뒤에 돌리고, 다 돌린 뒤에 푼다', async () => {
        await runCli(['--variants', 'baseline', '--limit', '2']);
        expect(mockLock.trace).toEqual(['lock', 'clean ablation', 'release after 2']);
        for (const key of createdKeys()) expect(key).toContain(`eval:${mockLock.owner}:`);
        expect(mockEnd).toHaveBeenCalledTimes(1);
    });

    it('잠금이 서지 않는 주소면 치우지도 이름을 적지도 않는다 — 다른 실행이 돌고 있는 이 실행의 것을 지우지 못한다', async () => {
        mockLock.holds = false;
        const warned = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            expect(await runCli(['--variants', 'baseline', '--limit', '1'])).toBe(0);
        } finally {
            mockLock.holds = true;
        }
        expect(mockLock.trace).toEqual([]);
        expect(createdKeys()[0]).toMatch(/^eval:(\S+) \1$/);
        expect(warned.mock.calls.join()).toContain('잠금이 서지 않는다');
        expect(mockEnd).toHaveBeenCalledTimes(1);
    });

    it('사람에게 묻고 멈춘 작업은 닫는다 — 결과에는 멈춘 것으로 적는다', async () => {
        db.getAgentTask.mockResolvedValueOnce({ status: 'paused', current_turn: 1, total_tokens: 1 });
        await runCli(['--variants', 'baseline', '--limit', '2']);
        const [first] = (db.createAgentTask.mock.calls as unknown as Array<[{ id: string }]>).map(([t]) => t.id);
        expect(db.updateAgentTask.mock.calls).toEqual([[first, { status: 'cancelled' }]]);
        expect(written.join()).toContain('"status": "paused"');
    });

    it('--only 로 지목한 과제만 돌린다', async () => {
        process.argv = ['node', 'run-prompt-ablation.ts', '--variants', 'baseline', '--only', 'trap-tail-of-large-file,edit-notes'];
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const exited = new Promise<number | undefined>((resolve) => {
            jest.spyOn(process, 'exit').mockImplementation(((code?: number) => { resolve(code); }) as never);
        });
        db.createAgentTask.mockClear();

        jest.isolateModules(() => { require('../run-prompt-ablation'); });

        expect(await exited).toBe(0);
        const goals = (db.createAgentTask.mock.calls as unknown as Array<[{ goal: string }]>).map((c) => c[0].goal);
        const dataset = jest.requireActual('../golden-agent-tasks.json') as { cases: Array<{ id: string; goal: string }> };
        expect(goals).toEqual(['edit-notes', 'trap-tail-of-large-file'].map((id) => dataset.cases.find((c) => c.id === id)?.goal));
    });

    describe('브라우저 과제(--browser)', () => {
        it('기본 실행은 브라우저 과제를 돌리지 않는다 — 외부 사이트에 의존하지 않는다', async () => {
            expect(await runCli(['--variants', 'baseline'])).toBe(0);
            expect(createdGoals()).toEqual(dataset.cases.map((c) => c.goal));
            expect(await runCli(['--variants', 'baseline', '--only', 'browser-page-heading'])).toBe(1);
        });

        it('--browser 는 브라우저 과제를 묶음 뒤에 더한다', async () => {
            expect(await runCli(['--variants', 'baseline', '--browser'])).toBe(0);
            expect(createdGoals()).toEqual([...dataset.cases, ...dataset.browserCases].map((c) => c.goal));
        });

        it('--browser only 는 브라우저 과제만 돌리고, 최종 답변의 정답 문자열로 완료를 채점한다', async () => {
            db.getAgentTask
                .mockResolvedValueOnce({ status: 'completed', current_turn: 2, total_tokens: 10, result: '제목은 "Example Domains" 입니다.' })
                .mockResolvedValueOnce({ status: 'completed', current_turn: 2, total_tokens: 10, result: 'RFC 2606 만 있습니다.' });
            db.getAgentTaskSteps.mockResolvedValue([{ step_number: 1, step_type: 'tool_result', tool_name: 'browser', tool_args: '{}' }]);

            expect(await runCli(['--variants', 'baseline', '--browser', 'only'])).toBe(0);

            db.getAgentTaskSteps.mockResolvedValue([]);
            expect(createdGoals()).toEqual(dataset.browserCases.map((c) => c.goal));
            const out = JSON.parse(written[0]) as { summary: Array<{ completedRate: number }>; runs: Array<{ caseId: string; status: string; answerPassed?: boolean; browserCalls?: number }> };
            expect(out.runs.map((r) => [r.caseId, r.status, r.answerPassed, r.browserCalls])).toEqual([
                ['browser-page-heading', 'completed', true, 1],
                ['browser-extract-list', 'completed', false, 1],
            ]);
            expect(out.summary[0].completedRate).toBe(0.5);
        });
    });
});
