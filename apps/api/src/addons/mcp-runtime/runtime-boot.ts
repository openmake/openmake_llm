/**
 * Tool Runtime 부팅 — 외부 MCP 서버 연결·샌드박스 점검·사용자 MCP 풀 supervisor (2026-09-19).
 *
 * MCP 런타임은 Base 다(config/addon-boundary.ts). 다만 기동 절차를 `server.ts` 가 직접 조립하지 않도록 여기 한 곳에 둔다 —
 * supervisor 조립이 listen 콜백과 직접 실행 블록에 두 벌 있어, 가드 없는 쪽이 복구를 시작한 supervisor 를 덮어쓸 수 있었다.
 *
 * @module mcp/runtime-boot
 */
import { getPool } from '../../runtime-ports/db-access';
import { McpServerRepository } from './data/mcp-server-repository';
import { createLogger } from '../../utils/logger';
import { USER_POOL_IDLE_SWEEP_MS, USER_POOL_IDLE_TTL_MS } from '../../config/timeouts';
import type { ExternalMCPClient } from './external-client';
import type { ServerSpawnConfig } from './lifecycle-supervisor';

const logger = createLogger('ToolRuntime');

/** 사용자 MCP 풀 유휴 회수 타이머(R6) — supervisor 기동 때 걸고 shutdown 에서 푼다 */
let idleSweepTimer: NodeJS.Timeout | null = null;

export function stopMcpIdleSweep(): void {
    if (idleSweepTimer) clearInterval(idleSweepTimer);
    idleSweepTimer = null;
}

/** 외부 MCP 서버 초기화(DB 설정 로드 → 연결) + 샌드박스 자세 관측·고아 컨테이너 정리. 실패는 호출부가 fail-open 으로 다룬다. */
export async function startToolRuntime(): Promise<void> {
    const { getUnifiedMCPClient } = await import('./index');
    // 협상 관측(MCP-1) 저장소 — 플래그가 꺼져 있으면 관측기가 쓰지 않는다. 연결 전에 등록해야 첫 연결도 기록된다
    const [{ setNegotiationSink }, { McpNegotiationRepository }] = await Promise.all([
        import('./negotiation-observer'), import('./data/mcp-negotiation-repository'),
    ]);
    const negotiationRepo = new McpNegotiationRepository(getPool());
    setNegotiationSink(negotiationRepo);
    // 같은 관측을 구성요소 관측 포트로 내준다(갤러리 판정 등 다른 add-on 이 읽는다 — 관측이 없으면 빈 결과)
    const [{ registerComponentInsightProvider }, { mcpServerInsightProvider }] = await Promise.all([
        import('../../runtime-ports/component-insights'), import('./component-insights'),
    ]);
    registerComponentInsightProvider('mcpServers', mcpServerInsightProvider(negotiationRepo));
    // 서버 소개(연결 때 기록)와 채팅의 연결된 서버 목록·서버별 산출물 안내 판정이 같은 저장소를 쓴다 — 연결 전에 등록해야 첫 연결도 기록된다
    const [{ setIntroductionSink }, { setConnectedServerSource }, { setServerGuideSource }, { McpServerIntroductionRepository }] = await Promise.all([
        import('./server-introduction'), import('./connected-servers'), import('./server-guides'), import('./data/mcp-server-introduction-repository'),
    ]);
    const introductionRepo = new McpServerIntroductionRepository(getPool());
    setIntroductionSink(introductionRepo);
    setConnectedServerSource(introductionRepo);
    setServerGuideSource(introductionRepo);
    await getUnifiedMCPClient().initializeExternalServers(new McpServerRepository(getPool()));
    logger.info('외부 MCP 서버 초기화 완료');
    // 샌드박스 자세 관측(1회) — OFF+docker 가용(격리 권장) / ON+docker 부재(fail-closed 조기 경보)
    const { sandboxBootAdvisory, reapOrphanSandboxContainers } = await import('./sandbox-bootstrap');
    const advisory = sandboxBootAdvisory();
    if (advisory) logger.warn(advisory);
    // 소유 프로세스가 죽은 MCP 샌드박스 컨테이너 정리 (라벨 pid 기준, fail-open)
    const reap = reapOrphanSandboxContainers();
    if (reap.reaped > 0 || reap.errors.length > 0) {
        logger.warn(`MCP 샌드박스 고아 스윕: 검사 ${reap.scanned}, 정리 ${reap.reaped}, 보류 ${reap.skipped}, 오류 ${reap.errors.length}`);
    }
    // 동봉 파일 폴더 — 주인 서버가 없어진 것(앱이 꺼진 사이 지워짐 등). 실패해도 기동은 계속한다
    const { sweepOrphanBundles } = await import('./bundle-files');
    await sweepOrphanBundles({ db: getPool() })
        .then((n) => { if (n > 0) logger.info(`MCP 동봉 파일 폴더 ${n}개 정리`); })
        .catch((e) => logger.warn('MCP 동봉 파일 폴더 정리 실패', e));
}

/** 사용자 MCP 풀 spawn 설정 → 외부 클라이언트 설정. 필드를 옮겨 담는 곳이라 새 필드는 여기서 빠지기 쉽다(테스트로 고정). */
export function toUserPoolClientConfig(config: ServerSpawnConfig): ConstructorParameters<typeof ExternalMCPClient>[0] {
    return {
        id: config.id,
        name: config.name ?? config.id,
        transport_type: config.transport_type,
        command: config.command ?? undefined,
        args: config.args as string[] | undefined,
        env: config.env ?? undefined,
        url: config.url ?? undefined,
        enabled: true,
        created_at: '',
        updated_at: '',
        catalog_template_id: config.catalog_template_id ?? undefined,
        sandbox_network: config.sandbox_network ?? 'full',
        sandbox_bridge_allowed: config.sandbox_bridge_allowed === true,
        tool_allowlist: config.tool_allowlist,
        user_id: config.user_id,
        alias_server_key: config.alias_server_key,
        alias_extension_name: config.alias_extension_name,
        installing: config.installing,
        startId: config.startId,
    };
}

/**
 * 사용자별 MCP 프로세스 풀 supervisor — listen 완료 후 1회. 이미 있으면 아무것도 하지 않는다(멱등).
 * 실패해도 서버는 계속 뜬다(graceful skip) — 알아채는 방법은 이 오류 로그와 user MCP 도구 부재.
 */
export async function startMcpLifecycleSupervisor(): Promise<void> {
    try {
        const [
            { MCPLifecycleSupervisor, setLifecycleSupervisor, getLifecycleSupervisor },
            { getUserMCPPool },
            { McpCatalogRepository },
            { ExternalMCPClient },
            { getUnifiedDatabase },
        ] = await Promise.all([
            import('./lifecycle-supervisor'),
            import('./user-pool'),
            import('./data/mcp-catalog-repository'),
            import('./external-client'),
            import('../../data/models/unified-database'),
        ]);
        if (getLifecycleSupervisor()) return;  // 중복 초기화 방지
        const supervisor = new MCPLifecycleSupervisor({
            userPool: getUserMCPPool(),
            repo: new McpCatalogRepository(getUnifiedDatabase().getPool()),
            clientFactory: (config) => new ExternalMCPClient(toUserPoolClientConfig(config)),
        });
        setLifecycleSupervisor(supervisor);
        logger.info('MCP Lifecycle Supervisor 초기화 완료');
        // 재시작 후 user MCP 풀은 비어 있다 — enabled+auto_spawn 서버를 다시 띄운다.
        // 기동을 막지 않도록 await 하지 않는다(자식 프로세스 spawn 이 수 초 걸린다).
        void supervisor.restoreOnBoot();
        if (USER_POOL_IDLE_TTL_MS > 0) {
            // 한 회차가 주기보다 길면(도커 정지 등) 다음 회차가 같은 사용자를 다시 고르지 않게 겹침을 막는다
            let sweeping = false;
            idleSweepTimer = setInterval(() => {
                if (sweeping) return;
                sweeping = true;
                supervisor.sweepIdleUsers()
                    .catch(e => logger.warn(`사용자 MCP 풀 유휴 회수 실패: ${e}`))
                    .finally(() => { sweeping = false; });
            }, USER_POOL_IDLE_SWEEP_MS);
            idleSweepTimer.unref();
        }
    } catch (err) {
        logger.error('MCP Lifecycle Supervisor 초기화 실패 (graceful skip):', err);
    }
}
