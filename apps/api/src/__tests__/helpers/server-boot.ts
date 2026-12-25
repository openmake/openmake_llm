/**
 * 서버의 부팅(DashboardServer.start)을 실제로 돌리는 시험의 대역 — 라우트·모델 서버·계정·add-on·스케줄러처럼 DB 준비와 관계없는 것을 막는다.
 * DB 쪽(unified-database·interrupted-work·conversation-db·migrations/runner)은 막지 않는다. 대역을 쓸지 진짜를 쓸지는 부르는 시험이 정한다.
 */
import type { ClusterManager } from '../../cluster/manager';

export interface BootHooks {
    /** 지나간 단계를 차례로 적는다 */
    trace: string[];
    /** 모델 검증이 할 일 — 기본은 통과 */
    validateModels?: () => Promise<void>;
}

/** process.exit 를 막았을 때 던지는 것 — 진짜 프로세스처럼 그 뒤가 돌지 않게 한다 */
export class BootExit extends Error {
    constructor(readonly code: number | undefined) { super(`exit ${code}`); }
}

/** 서버를 새로 불러 띄울 준비만 한다 — start() 는 시험이 부른다. DB 쪽 대역이 있으면 이 앞에서 jest.doMock 으로 건다 */
export function loadServer({ trace, validateModels }: BootHooks, port = 1): { start(): Promise<void>; stop(): Promise<void> } {
    const step = (name: string) => async (): Promise<void> => { trace.push(name); };
    // .env 를 읽지도, 없는 시크릿을 만들어 쓰지도 않는다
    jest.doMock('dotenv', () => ({ config: jest.fn() }));
    jest.doMock('../../boot/ensure-secrets', () => ({ ensureBootSecrets: jest.fn() }));
    jest.doMock('../../observability/otel', () => ({ initTelemetry: () => null }));
    jest.doMock('../../middlewares/setup', () => ({ setupSecurity: jest.fn(), setupStaticFiles: jest.fn(), setupParsersAndLimiting: jest.fn(), setupErrorHandling: jest.fn() }));
    jest.doMock('../../routes/setup', () => ({ setupApiRoutes: jest.fn() }));
    jest.doMock('../../routes/metrics.routes', () => ({ setActiveConnectionsGetter: jest.fn() }));
    jest.doMock('../../sockets/handler', () => ({ WebSocketHandler: class { connectedClientsCount = 0; stopHeartbeat(): void { /* 연결 없음 */ } } }));
    jest.doMock('../../monitoring/analytics', () => ({ getAnalyticsSystem: () => ({ setActiveConnectionsGetter: jest.fn() }) }));
    jest.doMock('../../cluster/manager', () => ({ getClusterManager: jest.fn() }));
    jest.doMock('../../config/model-roles', () => ({ validateModels: async () => { trace.push('모델 검증'); await validateModels?.(); } }));
    jest.doMock('../../config/local-models', () => ({ probeLocalModelAvailability: jest.fn(async () => undefined) }));
    jest.doMock('../../data/user-manager', () => ({ getUserManager: () => ({ ensureReady: step('계정') }) }));
    jest.doMock('../../services/system-settings-service', () => ({ getSystemSettingsService: () => ({ loadAndApply: jest.fn(async () => undefined) }) }));
    jest.doMock('../../utils/vapid', () => ({ getVapidKeys: jest.fn() }));
    jest.doMock('../../addon-host', () => ({ startAddonHost: jest.fn(async () => undefined) }));
    jest.doMock('../../schedulers', () => ({ startAllSchedulers: () => { trace.push('스케줄러'); } }));
    jest.doMock('../../llm', () => ({ LLMClient: class { async generate(): Promise<void> { /* 워밍업 */ } } }));
    jest.doMock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ onServerReady: jest.fn(async () => undefined) }) }));

    jest.spyOn(process, 'exit').mockImplementation(((code?: number) => { trace.push(`종료 ${code}`); throw new BootExit(code); }) as never);
    for (const method of ['log', 'warn', 'error'] as const) jest.spyOn(console, method).mockImplementation(() => undefined);

    const { DashboardServer } = require('../../server') as typeof import('../../server');
    return new DashboardServer({ port, cluster: { start: step('클러스터'), stop: jest.fn() } as unknown as ClusterManager });
}
