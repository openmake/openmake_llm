/**
 * stopAllSchedulers() 가 startAllSchedulers() 가 건 타이머를 하나도 남기지 않는지 고정한다.
 *
 * 종전엔 `setInterval(...).unref()` 로 등록만 하고 핸들을 버린 타이머(생성 미디어 스윕·샌드박스 정리·주차 스윕·
 * 소유권 점검·보존 스윕 등)와, 시작 함수가 핸들을 돌려주지 않는 타이머(Job poller·DB 보존 정리·게이트 리포트)가
 * 종료 절차의 "스케줄러 중지" 뒤에도 계속 발화했다.
 *
 * 스케줄러가 부르는 모듈은 대부분 가짜다 — 타이머 등록 여부만 본다. 핸들을 돌려주는 시작 함수는 진짜 타이머를 건다.
 * 종료 알림 재전송(startTerminalNotifySweep)과 토큰 정리(startPeriodicCleanup)는 실제 시작 함수를 쓴다 —
 * 가짜로 바꾸면 시작 함수가 핸들을 내주지 않는 빈틈을 못 잡는다.
 */
const HOUR = 60 * 60 * 1000;
/** 에이전트 작업 루프 플래그 — 등록 유예 테스트(#1478)가 바꾼다 */
const mockAgentTaskLimits = {
    HITL_PARK_SWEEP_MS: 600_000, HITL_PARK_EXPIRE_SWEEP_MS: 60_000, LEASE_ENABLED: true, LEASE_SWEEP_MS: 30_000,
    WATCHDOG_ENABLED: true, WATCHDOG_MS: 60_000, SCHEDULE_TICK_MS: 60_000,
};

jest.mock('../../data/conversation-db', () => ({ startSessionCleanupScheduler: jest.fn(), stopSessionCleanupScheduler: jest.fn() }));
jest.mock('../../services/cost/quota-reconcile-job', () => ({ startQuotaReconcileJob: jest.fn(), stopQuotaReconcileJob: jest.fn() }));
jest.mock('../../data/db-retention', () => ({ startDbRetention: () => setInterval(() => undefined, HOUR) }));
jest.mock('../../utils/token-cleanup', () => {
    const actual = jest.requireActual('../../utils/token-cleanup');
    return { ...actual, stopPeriodicCleanup: jest.fn(actual.stopPeriodicCleanup) };
});
jest.mock('../../config/runtime-limits', () => ({
    ...jest.requireActual('../../config/runtime-limits'),
    CHAT_REQUESTS: { ENABLED: true, RETENTION_DAYS: 90, FINGERPRINT_RETENTION_DAYS: 180 },
    NODE_METRICS: { ENABLED: true, POLL_MS: 60_000, QUEUE_SAMPLE_MS: 30_000, RETENTION_DAYS: 14 },
    LLM_REQUEST_METRICS: { RETENTION_DAYS: 90 },
    AGENT_TASK_LIMITS: mockAgentTaskLimits,
    AGENT_TASK_RETENTION: { ENABLED: true },
    AGENT_SELF_IMPROVE: { FIRST_RUN_DELAY_MS: 60_000, INTERVAL_MS: 24 * 60 * 60 * 1000 },
}));
jest.mock('../../config/slo', () => ({ SLO_LIMITS: { FIRST_TICK_DELAY_MS: 60_000, TICK_MS: 300_000, SNAPSHOT_RETENTION_DAYS: 400 } }));
jest.mock('../../config/task-sandbox', () => ({ getTaskSandboxConfig: () => ({ enabled: true }) }));
jest.mock('../../config/artifact-exec', () => ({ ARTIFACT_EXEC: { persistEnabled: true, persistTtlMs: HOUR } }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: async () => ({ rows: [], rowCount: 0 }) }) }));
jest.mock('../../services/generated-media-retention', () => ({ reapStaleGeneratedMedia: jest.fn() }));
jest.mock('../../services/job-poller', () => ({ startJobRuntime: async () => setInterval(() => undefined, 30_000) }));
jest.mock('../../services/task-sandbox/sandbox', () => ({ reapOrphanTaskSandboxes: async () => undefined, reapStaleWorkspaces: async () => undefined }));
jest.mock('../../data/repositories/chat-request-repository', () => ({
    ChatRequestRepository: class { purge = async () => ({ requests: 0, fingerprints: 0 }); },
}));
jest.mock('../../cluster/node-metrics-collector', () => ({ scrapeNodeMetricsOnce: async () => [], currentVllmWaiting: () => 0 }));
jest.mock('../../monitoring/queue-depth-sampler', () => ({ sampleQueueDepth: async () => ({ rows: [] }) }));
jest.mock('../../data/repositories/node-metrics-repository', () => ({
    NodeMetricsRepository: class { insertSamples = async () => undefined; purge = async () => 0; },
}));
jest.mock('../../services/agent-task/task-queue', () => ({ getAgentTaskQueue: () => ({ stats: () => ({}) }) }));
jest.mock('../../monitoring/slo-runner', () => ({ runSloTick: async () => undefined }));
jest.mock('../../data/repositories/slo-repository', () => ({ SloRepository: class { purge = async () => 0; } }));
jest.mock('../../monitoring/alerts', () => ({ getAlertSystem: () => ({ sendAlert: jest.fn() }) }));
jest.mock('../../services/agent-task/hitl-park', () => ({ sweepParkedTasks: async () => undefined, expireParkedTasks: async () => undefined }));
jest.mock('../../services/agent-task/boot-recovery', () => ({
    sweepExpiredTaskLeases: async () => undefined,
    recoverInterruptedAgentTasks: async () => ({ resumed: 0, failed: 0, skipped: 0, parked: 0 }),
}));
jest.mock('../../services/agent-task/schedule-runner', () => ({ startAgentTaskScheduleScheduler: () => setInterval(() => undefined, 60_000) }));
jest.mock('../../services/agent-task/upload-retention', () => ({ sweepExpiredTaskUploads: async () => ({ sweptTasks: 0, orphanDirs: 0, tmpFiles: 0 }) }));
jest.mock('../../services/agent-task/chunk-store', () => ({ cleanupStaleChunkUploads: async () => undefined }));
jest.mock('../../services/agent-task/task-retention', () => ({ sweepAgentTaskRetention: async () => undefined }));
const mockEvidenceTick = jest.fn(async () => undefined);
jest.mock('../../rsi/evidence-scheduler', () => ({ createEvidenceTick: () => mockEvidenceTick }));
const mockCanaryTick = jest.fn(async () => undefined);
jest.mock('../../rsi/canary-watch', () => ({ createCanaryTick: () => mockCanaryTick }));
const mockCycleSync = jest.fn();
jest.mock('../../rsi/cycle', () => ({ createCycleTimer: () => ({ sync: mockCycleSync }) }));
jest.mock('../../data/repositories/artifact-execution-repository', () => ({
    ArtifactExecutionRepository: class { deleteOlderThan = async () => 0; },
}));
jest.mock('../../monitoring/gate-report', () => ({ startGateReportScheduler: () => setInterval(() => undefined, HOUR) }));
/** 메시지 이미지 고아 스윕 — 회차마다 끝을 시험이 정한다(겹침·종료 신호를 본다) */
const mockSweepRuns: Array<{ signal?: AbortSignal; finish: () => void }> = [];
jest.mock('../../data/message-images', () => ({
    sweepOrphanMessageImages: jest.fn((_now: number, opts: { signal?: AbortSignal } = {}) => new Promise<{ removedDirs: number; removedFiles: number }>((resolve) => {
        mockSweepRuns.push({ signal: opts.signal, finish: () => resolve({ removedDirs: 0, removedFiles: 0 }) });
    })),
}));
const mockLearningCalls: string[] = [];
jest.mock('../../agents/learning', () => ({
    getAgentLearningSystem: () => ({
        hydrateFromDb: async () => { mockLearningCalls.push('hydrate'); },
        runSelfImprovementCycle: async () => { mockLearningCalls.push('cycle'); return { suggestions: 0, improvedAgents: [] }; },
    }),
}));

import { startAllSchedulers, stopAllSchedulers } from '../index';
import { stopPeriodicCleanup } from '../../utils/token-cleanup';
import { getBackgroundLiveness, resetBackgroundLiveness } from '../../services/agent-task/background-liveness';

describe('stopAllSchedulers — 타이머 잔존', () => {
    afterEach(() => { jest.restoreAllMocks(); });

    test('startAllSchedulers 가 건 타이머를 전부 멈춘다', async () => {
        const setIntervalSpy = jest.spyOn(global, 'setInterval');
        const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
        await startAllSchedulers();
        const started = [...setIntervalSpy.mock.results, ...setTimeoutSpy.mock.results].map((r) => r.value as NodeJS.Timeout);
        // 등록이 실제로 일어났는지 — 플래그를 전부 켠 구성에서 주기 타이머만 20개가 넘는다
        expect(setIntervalSpy.mock.calls.length).toBeGreaterThanOrEqual(20);

        const clearSpy = jest.spyOn(global, 'clearInterval');
        stopAllSchedulers();
        const cleared = new Set(clearSpy.mock.calls.map((c) => c[0]));
        const left = started.filter((t) => !cleared.has(t));
        for (const t of left) clearInterval(t); // 실패해도 테스트 프로세스에 타이머를 남기지 않는다
        expect(left).toHaveLength(0);
    });

    test('토큰 정리(자체 타이머)를 중지한다', () => {
        stopAllSchedulers();
        expect(stopPeriodicCleanup).toHaveBeenCalled();
    });
});

describe('startAllSchedulers — 루프 생존 유예는 등록 시각부터(#1478)', () => {
    const LOOPS = ['lease_sweep', 'schedule_tick', 'watchdog'] as const;
    const saved = { ...mockAgentTaskLimits };
    beforeEach(() => resetBackgroundLiveness());
    afterEach(() => { stopAllSchedulers(); Object.assign(mockAgentTaskLimits, saved); });

    test('등록 전(모듈 import 만)에는 판정하지 않고, 켜진 루프는 등록 시각부터 3×주기 뒤 안 돌았으면 false', async () => {
        expect(getBackgroundLiveness(Date.now() + HOUR).ok).toBe(true);
        await startAllSchedulers();
        const registered = Date.now();
        const soon = getBackgroundLiveness(registered + 1_000);
        const late = getBackgroundLiveness(registered + 3 * 60_000 + 5_000);
        for (const l of LOOPS) {
            expect(soon.loops[l].ok).toBe(true);
            expect(late.loops[l].ok).toBe(false);
        }
    });

    test('꺼진 루프는 등록하지 않는다 — 나중에 켜져도 등록 전이라 판정하지 않는다', async () => {
        Object.assign(mockAgentTaskLimits, { LEASE_ENABLED: false, WATCHDOG_ENABLED: false });
        await startAllSchedulers();
        Object.assign(mockAgentTaskLimits, { LEASE_ENABLED: true, WATCHDOG_ENABLED: true });
        const r = getBackgroundLiveness(Date.now() + HOUR);
        for (const l of ['lease_sweep', 'watchdog'] as const) expect(r.loops[l]).toMatchObject({ enabled: true, lastRunAt: null, ok: true });
    });
});

describe('메시지 이미지 고아 스윕 — 겹쳐 돌지 않고, 종료 때 돌던 회차에 중단을 알린다', () => {
    const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
    beforeEach(() => { mockSweepRuns.length = 0; });
    afterEach(() => { stopAllSchedulers(); jest.restoreAllMocks(); });

    test('앞 회차가 끝나기 전의 주기 발화는 건너뛰고, stopAllSchedulers 는 돌던 회차의 signal 을 중단하며 그 뒤 발화는 시작하지 않는다', async () => {
        const { CLEANUP_INTERVALS } = jest.requireActual('../../config/timeouts');
        const setIntervalSpy = jest.spyOn(global, 'setInterval');
        await startAllSchedulers();
        expect(mockSweepRuns).toHaveLength(1); // 부팅 1회
        const maintenance = setIntervalSpy.mock.calls
            .filter(([, ms]) => ms === CLEANUP_INTERVALS.MAINTENANCE_SWEEP_MS)
            .map(([fn]) => fn as () => void);
        const fireAll = () => { for (const fn of maintenance) fn(); };

        fireAll(); // 부팅 회차가 아직 돈다 — 새 회차를 열지 않는다
        await flush();
        expect(mockSweepRuns).toHaveLength(1);

        mockSweepRuns[0].finish();
        await flush();
        fireAll();
        await flush();
        expect(mockSweepRuns).toHaveLength(2);
        const running = mockSweepRuns[1];
        expect(running.signal?.aborted).toBe(false);

        stopAllSchedulers();
        expect(running.signal?.aborted).toBe(true);
        running.finish();
        await flush();
        fireAll(); // 타이머를 멈춘 뒤 남은 발화가 와도 시작하지 않는다
        await flush();
        expect(mockSweepRuns).toHaveLength(2);
    });
});

describe('에이전트 학습 — 다른 프로세스나 보존 정리가 지운 기록을 메모리에 들고 분석하지 않는다', () => {
    afterEach(() => { stopAllSchedulers(); jest.restoreAllMocks(); });

    test('주기 회차마다 DB 에서 다시 읽은 뒤 분석한다', async () => {
        const { AGENT_SELF_IMPROVE } = jest.requireMock('../../config/runtime-limits');
        const setIntervalSpy = jest.spyOn(global, 'setInterval');
        await startAllSchedulers();
        const cycles = setIntervalSpy.mock.calls.filter(([, ms]) => ms === AGENT_SELF_IMPROVE.INTERVAL_MS).map(([fn]) => fn as () => void);
        mockLearningCalls.length = 0;
        for (const fn of cycles) fn();
        for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
        expect(mockLearningCalls).toEqual(['hydrate', 'cycle']);
    });
});

describe('RSI 증거 수집 — 플래그와 관계없이 등록하고(회차마다 읽는다) 종료 뒤에는 돌지 않는다', () => {
    afterEach(() => { stopAllSchedulers(); jest.restoreAllMocks(); });

    test('정한 주기로 등록하고, 멈춘 뒤 남은 발화는 새 회차를 열지 않는다', async () => {
        const { RSI_EVIDENCE } = jest.requireActual('../../config/rsi');
        const setIntervalSpy = jest.spyOn(global, 'setInterval');
        mockEvidenceTick.mockClear();
        await startAllSchedulers();
        const fire = () => { for (const [fn, ms] of setIntervalSpy.mock.calls) if (ms === RSI_EVIDENCE.SWEEP_MS) (fn as () => void)(); };
        fire();
        await new Promise((r) => setImmediate(r));
        expect(mockEvidenceTick).toHaveBeenCalledTimes(1);
        // 카나리 감시는 증거를 다 옮긴 뒤에 본다
        await new Promise(setImmediate);
        expect(mockCanaryTick).toHaveBeenCalledTimes(1);
        expect(mockCanaryTick.mock.invocationCallOrder[0]).toBeGreaterThan(mockEvidenceTick.mock.invocationCallOrder[0]);
        stopAllSchedulers();
        fire();
        expect(mockEvidenceTick).toHaveBeenCalledTimes(1);
    });
});
