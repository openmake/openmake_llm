/**
 * ============================================================
 * MCPServerRegistry - 외부 MCP 서버 연결 관리자
 * ============================================================
 *
 * DB에 저장된 외부 MCP 서버 설정을 로드하고, ExternalMCPClient 인스턴스를 관리하며,
 * ToolRouter에 도구를 자동 등록/해제합니다.
 *
 * @module mcp/server-registry
 * @description
 * - DB(mcp_servers 테이블)에서 활성 서버 설정 로드 및 자동 연결
 * - 서버 해제(연결 끊기 + DB 삭제)
 * - 연결된 서버의 도구를 ToolRouter에 자동 등록
 * - 전체/개별 서버 연결 상태 모니터링 및 ping
 * - Graceful shutdown 시 전체 서버 연결 해제
 *
 * 생명주기:
 * 1. 앱 초기화: initializeFromDB() → DB에서 enabled 서버 로드 → 각 서버 connectServer()
 * 2. 런타임: unregisterServer() → 제거
 * 3. 종료: disconnectAll() → 모든 연결 정리
 */

import { ExternalMCPClient } from './external-client';
import { wrapEnvPlaceholdersAsShellRefs } from '../../tool-contract/env-placeholder-shell';
import { ToolRouter } from './tool-router';
import type { MCPServerConfig, MCPConnectionStatus } from '../../tool-contract/types';
import type { MCPServerRow, McpServerRowSource } from './data/mcp-server-repository';
import { decryptToken } from '../../utils/token-crypto';
import { MCP_GLOBAL_RECONNECT } from '../../config/timeouts';
import { isMcpShutdownStarted } from './shutdown-state';
import type { ServerStarting } from './server-starting';
import { createLogger } from '../../utils/logger';

const logger = createLogger('MCPRegistry');

/**
 * DB 행(MCPServerRow) → MCPServerConfig 변환
 *
 * mcp_servers 에서 조회한 원시 행 데이터를 MCPServerConfig 타입으로 변환합니다.
 *
 * @param row - DB에서 조회한 MCP 서버 행
 * @returns MCPServerConfig 형식의 서버 설정
 */
/**
 * env 값 중 암호문(v1:)만 복호화. 평문 값은 그대로 둔다.
 *
 * ⚠️ decryptToken 은 fail-open 이다 — 키 부재나 포맷 오류 시 예외 대신 **암호문을 그대로
 * 반환**한다(token-crypto.ts). 그대로 넘기면 암호문이 자식 프로세스 env 에 주입돼,
 * 서버는 뜨고 도구 목록도 등록되지만 실제 API 호출만 인증 실패하는 형태로 조용히 깨진다.
 * 그래서 복호화 후에도 v1: 이 남아 있으면 실패로 보고 throw 한다(fail-closed).
 * 호출자(initializeFromDB)가 서버 단위로 잡아 그 서버만 건너뛴다.
 */
function decryptEnvValues(env: Record<string, string> | null | undefined): Record<string, string> | undefined {
    if (!env) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(env)) {
        if (typeof v !== 'string' || !v.startsWith('v1:')) {
            out[k] = v;
            continue;
        }
        const decrypted = decryptToken(v);
        if (decrypted.startsWith('v1:')) {
            throw new Error(`env "${k}" 복호화 실패 — 암호문이 그대로 남았습니다 (TOKEN_ENCRYPTION_KEY 설정 및 저장값 포맷을 확인하세요)`);
        }
        out[k] = decrypted;
    }
    return out;
}

function rowToConfig(row: MCPServerRow): MCPServerConfig {
    return {
        id: row.id,
        name: row.name,
        transport_type: row.transport_type as MCPServerConfig['transport_type'],
        command: row.command || undefined,
        args: row.args || undefined,
        // DB 원본은 secret 이 암호문(v1:)으로 저장돼 있으므로 복호화해서 넘긴다.
        // 빠뜨리면 암호문이 그대로 자식 프로세스 env 로 들어가, 서버는 뜨고 도구 목록도
        // 정상 등록되지만 실제 API 호출만 인증 실패하는 형태로 조용히 깨진다
        // (사용자풀 경로의 decryptEnvForSpawn 과 동일한 처리).
        env: decryptEnvValues(row.env),
        url: row.url || undefined,
        enabled: row.enabled,
        created_at: row.created_at,
        updated_at: row.updated_at,
        sandbox_network: row.sandbox_network === 'none' || row.sandbox_network === 'host' ? row.sandbox_network : 'full',
        alias_server_key: typeof row.manifest_meta?.serverKey === 'string' ? row.manifest_meta.serverKey : undefined,
        alias_extension_name: typeof row.manifest_meta?.extensionName === 'string' ? row.manifest_meta.extensionName : undefined,
    };
}

/**
 * 외부 MCP 서버 연결 관리 레지스트리
 *
 * ExternalMCPClient 인스턴스의 생명주기를 관리하고,
 * 연결된 서버의 도구를 ToolRouter에 자동 등록합니다.
 *
 * @class MCPServerRegistry
 */
export class MCPServerRegistry {
    /** 활성 연결 맵: serverId → ExternalMCPClient */
    private connections: Map<string, ExternalMCPClient> = new Map();
    /** 시작하는 중인 연결 — 두 번째 요청이 함께 기다린다 */
    private readonly starts = new Map<string, { done: Promise<void>; startedAt: string; previousError?: string }>();
    /** 닫는 중인 연결 — 맵에서는 이미 빠졌다. 다음 시작은 이것이 끝난 뒤에 띄운다 */
    private readonly closing = new Map<string, Promise<void>>();
    /** 해제할 때마다 오르는 번호와, 서버별·전체의 마지막 해제 번호 — 그보다 먼저 출발한 시작·재연결은 무효다 */
    private releases = 0;
    private readonly releasedAt = new Map<string, number>();
    private allReleasedAt = 0;
    /** 도구 라우터 참조 (도구 등록/해제용) */
    private toolRouter: ToolRouter;
    /** 예약된 재연결 타이머: serverId → timer */
    private reconnectTimers: Map<string, NodeJS.Timeout> = new Map();
    /** 연속 재연결 시도 횟수: serverId → 횟수 */
    private reconnectAttempts: Map<string, number> = new Map();

    /**
     * MCPServerRegistry 인스턴스를 생성합니다.
     *
     * @param toolRouter - 도구 등록/해제에 사용할 ToolRouter 인스턴스
     */
    constructor(toolRouter: ToolRouter) {
        this.toolRouter = toolRouter;
    }

    /**
     * DB에서 enabled 서버를 로드하고 연결 시도
     *
     * 앱 초기화 시 한 번 호출됩니다.
     * 개별 서버 연결 실패는 전체 초기화를 중단하지 않습니다.
     *
     * @param db - MCP 서버 행 저장소(`McpServerRepository`)
     */
    async initializeFromDB(db: McpServerRowSource): Promise<void> {
        const since = this.now();
        try {
            // 🔒 전역 서버만 전역 ToolRouter 에 등록. user_private/user_shared 는
            //   LifecycleSupervisor 가 userId 격리 풀로 spawn 하므로 여기서 제외한다
            //   (게스트/타 사용자 과노출 차단 + user_private 중복 spawn 제거).
            const servers = await db.getGlobalMcpServers();
            const enabledServers = servers.filter(s => s.enabled);

            logger.info(`Found ${enabledServers.length} enabled MCP servers in DB`);

            for (const server of enabledServers) {
                // rowToConfig 도 try 안에서 호출한다 — env 복호화가 실패하면 그 서버만
                // 건너뛰어야 하고, 루프 밖이면 예외가 바깥 catch 로 빠져 나머지 서버까지
                // 통째로 초기화되지 않는다.
                let config: MCPServerConfig;
                try {
                    config = rowToConfig(server);
                } catch (error) {
                    const msg = error instanceof Error ? error.message : String(error);
                    logger.error(`Failed to connect "${server.name}" during init:`, msg);
                    continue;
                }
                try {
                    await this.connectServer(config.id, config, since);
                } catch (error) {
                    const msg = error instanceof Error ? error.message : String(error);
                    logger.error(`Failed to connect "${server.name}" during init:`, msg);
                    // 초기화 실패는 전체를 중단하지 않음 — 부팅 직후 Docker 미기동 등 일시 실패는 재시도한다.
                    // (env 복호화 실패는 재시도로 풀리지 않으므로 위에서 건너뛴다)
                    this.scheduleReconnect(config.id, config, since);
                }
            }
        } catch (error) {
            logger.error('Failed to initialize from DB:', error);
        }
    }

    /**
     * 서버 등록 해제 (연결 해제 + DB 삭제)
     *
     * 연결을 먼저 끊고, DB에서 서버 설정을 삭제합니다.
     *
     * @param serverId - 해제할 서버 ID
     * @param db - MCP 서버 행 저장소(`McpServerRepository`)
     */
    async unregisterServer(serverId: string, db: McpServerRowSource): Promise<void> {
        await this.disconnectServer(serverId);
        await db.deleteMcpServer(serverId);
        // 지우기 직전에 설정을 읽은 연결이 그사이 출발했을 수 있다
        await this.disconnectServer(serverId);
    }

    /**
     * 서버에 연결하고 도구를 ToolRouter에 등록
     *
     * 기존 연결이 있으면 먼저 해제한 후, 새로운 ExternalMCPClient를 생성합니다.
     * 이미 시작하는 중이면 새로 띄우지 않고 그 시작을 함께 기다립니다.
     * 연결 성공 시 검색된 도구를 ToolRouter에 자동 등록합니다.
     *
     * @param serverId - 서버 고유 ID
     * @param config - 서버 연결 설정
     * @param since - 설정을 읽기 전에 받아 둔 now(). 그 뒤에 해제됐으면 옛 설정이므로 띄우지 않는다
     * @throws {Error} 연결 실패 시
     */
    async connectServer(serverId: string, config: MCPServerConfig, since = this.now()): Promise<void> {
        const starting = this.starts.get(serverId);
        if (starting) return starting.done;
        this.assertCurrent(serverId, since);
        this.cancelReconnect(serverId);
        await this.openConnection(serverId, config, since);
    }

    /** 지금의 해제 번호 — 설정을 비동기로 읽는 쪽이 읽기 전에 받아 connectServer 에 넘긴다 */
    now(): number {
        return this.releases;
    }

    /** `since` 뒤로 해제·삭제·종료가 없었는가 */
    private isCurrent(serverId: string, since: number): boolean {
        return !isMcpShutdownStarted() && since >= this.allReleasedAt && since >= (this.releasedAt.get(serverId) ?? 0);
    }

    private assertCurrent(serverId: string, since: number): void {
        if (!this.isCurrent(serverId, since)) throw new Error(`서버 시작을 멈췄습니다: ${serverId}`);
    }

    /** connectServer 본체 — 재연결은 시도 횟수를 유지하려고 이 경로로 직접 들어온다 */
    private openConnection(serverId: string, config: MCPServerConfig, since: number): Promise<void> {
        const previousError = this.connections.get(serverId)?.getStatus?.().error;
        const done = this.startConnection(serverId, config, since)
            .finally(() => { if (this.starts.get(serverId)?.done === done) this.starts.delete(serverId); });
        this.starts.set(serverId, { done, startedAt: new Date().toISOString(), ...(previousError && { previousError }) });
        return done;
    }

    /** 시작 중이면 언제부터인지와, 이번 시작 직전의 실패. 전역 서버는 상한을 올리는 설치를 하지 않아 단계가 하나다 */
    getStarting(serverId: string): (ServerStarting & { previousError?: string }) | undefined {
        const start = this.starts.get(serverId);
        return start && { phase: 'starting', startedAt: start.startedAt, ...(start.previousError && { previousError: start.previousError }) };
    }

    private async startConnection(serverId: string, config: MCPServerConfig, since: number): Promise<void> {
        // 기존 연결이 있으면 먼저 해제 (재연결 예약·횟수는 건드리지 않는다)
        await this.closeConnection(serverId);
        this.assertCurrent(serverId, since); // 기다리는 동안 해제됐으면 띄우지 않는다

        // {{env.KEY}} 자리표시자는 값을 argv 에 박지 않고 sh 변수 참조로 감싼다(env-placeholder-shell).
        // 유저풀(lifecycle-supervisor)만 감싸고 전역 경로(부팅 initializeFromDB·수동 connect)는 리터럴이
        // 그대로 argv 로 내려가 spawn 이 실패하던 갭 — 2026-09-06. 자리표시자가 없으면 원본 그대로(멱등).
        const shellWrapped = config.command
            ? wrapEnvPlaceholdersAsShellRefs(config.command, Array.isArray(config.args) ? config.args : [])
            : null;
        const effective: MCPServerConfig = shellWrapped?.wrapped
            ? { ...config, command: shellWrapped.command, args: shellWrapped.args }
            : config;
        if (shellWrapped?.wrapped) {
            const missing = shellWrapped.keys.filter((k) => !(k in (config.env ?? {})));
            if (missing.length) logger.warn(`{{env.*}} 참조 키가 env 에 없음 (빈값으로 전개) s=${serverId}: ${missing.join(',')}`);
        }
        const client = new ExternalMCPClient(effective);
        this.connections.set(serverId, client);
        let connectedAt = 0;
        // 예기치 않은 종료(stdio 자식·샌드박스 컨테이너 종료) — 도구를 내리고 재연결을 예약한다.
        // 의도한 disconnect() 는 'exit' 를 내지 않는다(external-client handleUnexpectedClose).
        client.on?.('exit', () => {
            if (this.connections.get(serverId) !== client) return;
            this.toolRouter.unregisterExternalTools(serverId);
            if (connectedAt && Date.now() - connectedAt >= MCP_GLOBAL_RECONNECT.STABLE_MS) {
                this.reconnectAttempts.delete(serverId);
            }
            this.scheduleReconnect(serverId, config, since);
        });

        await client.connect();
        if (this.connections.get(serverId) !== client || !this.isCurrent(serverId, since)) {
            // 시작하는 동안 해제됐다 — 도구를 올리지 않는다
            await client.disconnect();
            throw new Error(`서버 시작을 멈췄습니다: ${serverId}`);
        }
        connectedAt = Date.now();

        // 연결 성공 시 도구를 ToolRouter에 등록
        const tools = client.getTools();
        this.toolRouter.registerExternalTools(
            serverId,
            config.name,
            tools,
            (name, args, opts) => (opts ? client.callTool(name, args, opts) : client.callTool(name, args)),
            { serverKey: config.alias_server_key, extensionName: config.alias_extension_name },
            () => client.runsOutsideHost?.() ?? false,
        );
    }

    /**
     * 서버 연결 해제 및 ToolRouter에서 도구 해제
     *
     * @param serverId - 해제할 서버 ID
     */
    async disconnectServer(serverId: string): Promise<void> {
        // 기다리기 전에 — 먼저 출발한 시작과 재연결은 여기서부터 무효다
        this.releasedAt.set(serverId, ++this.releases);
        this.cancelReconnect(serverId);
        this.starts.delete(serverId); // 멈추는 시작은 함께 쓰지 않는다
        await this.closeConnection(serverId);
    }

    /** 맵에서 먼저 빼고 닫는다 — 닫기를 기다리는 동안 이 연결이 살아 있는 것으로 보이지 않는다 */
    private closeConnection(serverId: string): Promise<void> {
        const client = this.connections.get(serverId);
        const earlier = this.closing.get(serverId);
        if (!client) return earlier ?? Promise.resolve();
        this.connections.delete(serverId);
        this.toolRouter.unregisterExternalTools(serverId);
        const done = Promise.all([earlier, client.disconnect()]).then(() => undefined)
            .finally(() => { if (this.closing.get(serverId) === done) this.closing.delete(serverId); });
        this.closing.set(serverId, done);
        return done;
    }

    /**
     * 모든 서버 연결 해제 (Graceful Shutdown)
     *
     * Promise.allSettled로 병렬 해제하며, 개별 실패는 경고만 출력합니다.
     */
    async disconnectAll(): Promise<void> {
        this.allReleasedAt = ++this.releases; // 아직 맵에 없는 시작도 멈춘다
        for (const id of [...this.reconnectTimers.keys()]) this.cancelReconnect(id);
        this.starts.clear();
        const serverIds = [...new Set([...this.connections.keys(), ...this.closing.keys()])];
        logger.info(`Disconnecting all ${serverIds.length} external servers...`);

        const results = await Promise.allSettled(
            serverIds.map(id => this.disconnectServer(id))
        );

        const failures = results.filter(r => r.status === 'rejected');
        if (failures.length > 0) {
            logger.warn(`${failures.length} server(s) failed to disconnect cleanly`);
        }

        logger.info('All external servers disconnected');
    }

    /**
     * 재연결 예약 — 지수 백오프(BASE·2^(n-1), 상한 MAX_DELAY), MAX_ATTEMPTS 를 넘기면 멈춘다.
     * 이미 예약돼 있거나 `since` 뒤에 해제됐으면 예약하지 않는다.
     */
    private scheduleReconnect(serverId: string, config: MCPServerConfig, since: number): void {
        // 종료 신호 뒤의 끊김은 종료의 일부다 — 다시 띄우지 않는다(shutdown-state)
        if (this.reconnectTimers.has(serverId) || !this.isCurrent(serverId, since)) return;
        const attempt = (this.reconnectAttempts.get(serverId) ?? 0) + 1;
        if (attempt > MCP_GLOBAL_RECONNECT.MAX_ATTEMPTS) {
            if (MCP_GLOBAL_RECONNECT.MAX_ATTEMPTS > 0) {
                logger.error(`"${config.name}" 재연결 ${MCP_GLOBAL_RECONNECT.MAX_ATTEMPTS}회 실패 — 자동 재연결 중단 (수동 연결 필요)`);
            }
            return;
        }
        this.reconnectAttempts.set(serverId, attempt);
        const delay = Math.min(MCP_GLOBAL_RECONNECT.BASE_DELAY_MS * 2 ** (attempt - 1), MCP_GLOBAL_RECONNECT.MAX_DELAY_MS);
        logger.warn(`"${config.name}" 재연결 예약 ${attempt}/${MCP_GLOBAL_RECONNECT.MAX_ATTEMPTS} — ${delay}ms 후`);
        const timer = setTimeout(() => {
            this.reconnectTimers.delete(serverId);
            // 예약한 뒤 종료가 시작됐다 — disconnectAll 이 타이머를 거두기 전에 울려도 띄우지 않는다
            if (!this.isCurrent(serverId, since)) return;
            this.openConnection(serverId, config, since).then(() => {
                this.reconnectAttempts.delete(serverId);
                logger.info(`"${config.name}" 재연결 성공 (${attempt}회차)`);
            }).catch(() => {
                this.scheduleReconnect(serverId, config, since);
            });
        }, delay);
        timer.unref?.();
        this.reconnectTimers.set(serverId, timer);
    }

    /** 예약된 재연결과 시도 횟수를 지운다 — 수동 연결·해제·종료 시 */
    private cancelReconnect(serverId: string): void {
        const timer = this.reconnectTimers.get(serverId);
        if (timer) clearTimeout(timer);
        this.reconnectTimers.delete(serverId);
        this.reconnectAttempts.delete(serverId);
    }

    /**
     * 모든 서버 연결 상태 반환
     *
     * @returns 활성 연결된 모든 서버의 MCPConnectionStatus 배열
     */
    getAllStatuses(): MCPConnectionStatus[] {
        const statuses: MCPConnectionStatus[] = [];
        for (const client of this.connections.values()) {
            statuses.push(client.getStatus());
        }
        return statuses;
    }

    /**
     * 특정 서버 연결 상태 반환
     *
     * @param serverId - 조회할 서버 ID
     * @returns MCPConnectionStatus 또는 미연결 시 undefined
     */
    getServerStatus(serverId: string): MCPConnectionStatus | undefined {
        const client = this.connections.get(serverId);
        return client?.getStatus();
    }

    /**
     * 특정 서버의 ExternalMCPClient 인스턴스 반환
     *
     * 테스트 또는 디버깅 목적으로 직접 클라이언트에 접근할 때 사용합니다.
     *
     * @param serverId - 조회할 서버 ID
     * @returns ExternalMCPClient 인스턴스 또는 미연결 시 undefined
     */
    getClient(serverId: string): ExternalMCPClient | undefined {
        return this.connections.get(serverId);
    }
}
