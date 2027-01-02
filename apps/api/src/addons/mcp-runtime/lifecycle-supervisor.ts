/**
 * MCP Lifecycle Supervisor — 사용자별 MCP 서버 프로세스 spawn/kill 관리.
 *
 * Lifecycle 분리 (P7-D3):
 *   - per_session : onUserLogin 에서 spawn, onUserLogout 에서 kill
 *   - per_chat    : onChatStart 에서 spawn, onChatEnd 에서 kill (에이전트 작업이 띄운 것은 onTaskEnd — 채팅·다른 작업이 없을 때)
 *   - long_lived  : 서버 부팅 시 (initializeFromDB) spawn — 본 supervisor 영역 외
 *
 * Crash detection (P7-D5):
 *   - ExternalMCPClient (EventEmitter) 의 'exit'/'error' 이벤트 listen
 *   - crash 감지 시: 풀에서 제거 + mcp_server_instances 에 'crashed' 기록
 *   - 종료 절차가 시작된 뒤(shutdown-state — 종료 신호 직후)의 끊김은 크래시가 아니다: 'stopped' 로 남기고 새로 띄우지 않는다
 *     (종료 신호가 자식에게도 가 shutdownAll 보다 먼저 끝나는 서버가 배포마다 거짓 크래시로 쌓였다, 2026-12-20)
 *
 * 자동 재시작 (P7-D8): off by default — crash 시 풀 제거만, 명시적 /start 만 재시작.
 * 유휴 회수 (R6): 채팅·작업 참조 없이 TTL 을 넘긴 사용자 풀은 sweepIdleUsers 가 닫는다(타이머는 runtime-boot).
 *
 */
import type { UserMCPPool } from './user-pool';
import { wrapEnvPlaceholdersAsShellRefs } from '../../tool-contract/env-placeholder-shell';
import type { ExternalMCPClient } from './external-client';
import type { McpCatalogRepository, UserMcpServerRow } from './data/mcp-catalog-repository';
import { createLogger } from '../../utils/logger';
import { randomUUID } from 'crypto';
import { classifyConnectError, connectFailure, serializeConnectError } from './connect-error';
import { MCP_SANDBOX_EGRESS_REQUIRED_CODE, MCP_SANDBOX_REQUIRED_CODE } from './sandbox-docker';
import { releaseClock, stoppedError } from './release-clock';
import { closeQuietly, closeShared, trackSpawn, waitForSpawns, type Spawn } from './user-spawn';
import { McpServerDisabledError } from './server-disabled.error';
import { isMcpShutdownStarted, MCP_SHUTDOWN_STOP_NOTE } from './shutdown-state';
import { InstallFinisher, raisesInstallMemory } from './install-recovery';
import type { ServerStarting } from './server-starting';
import { MCP_RUNNER_CACHE_REPAIRED_NOTE, repairBrokenRunnerCache, type FailedStart, type RunnerCacheRepairOutcome } from './runner-cache-repair';
import { recordSecurityAudit } from '../../runtime-ports/audit-port';
import { USER_POOL_IDLE_TTL_MS } from '../../config/timeouts';
import { EXTENSION_REMOTE_MCP_CODES } from '../../runtime-ports/extension-remote-mcp';

const logger = createLogger('LifecycleSupervisor');

type McpLifecycle = 'per_chat' | 'per_session' | 'long_lived';

export interface ServerSpawnConfig {
    id: string;
    user_id: string;
    name: string;
    transport_type: 'stdio' | 'sse' | 'streamable-http';
    command?: string | null;
    args?: unknown[] | null;
    env?: Record<string, string> | null;
    url?: string | null;
    lifecycle?: McpLifecycle;
    catalog_template_id?: string;
    sandbox_network?: 'full' | 'none' | 'host';
    /** 관리자 bridge 허용 옵션(2026-11-08 점검 후속) — DB sandbox_bridge_allowed */
    sandbox_bridge_allowed?: boolean;
    /** 채팅 자동 노출 도구 화이트리스트 — 카탈로그 템플릿(tool_allowlist)에서 spawn 시 복사 */
    tool_allowlist?: string[];
    /** 확장 매니페스트가 선언한 서버 키(manifest_meta.serverKey) — 도구 이름 별칭 해석용 */
    alias_server_key?: string;
    /** 이 서버를 설치한 확장 이름(manifest_meta.extensionName) — 도구 이름 별칭 해석용 */
    alias_extension_name?: string;
    /** 설치를 마치려고 한 번 띄우는 것 — 메모리 상한과 연결 제한만 올린다(install-recovery) */
    installing?: boolean;
    /** 이번 시작의 ID — 띄울 때마다 새로 정한다 */
    startId?: string;
}

type ClientFactory = (config: ServerSpawnConfig) => ExternalMCPClient;

interface SupervisorDeps {
    userPool: UserMCPPool;
    repo: Pick<McpCatalogRepository, 'listUserServers' | 'recordToolsRefreshed' | 'getServerById' | 'decryptEnvForSpawn' | 'recordInstanceTransition' | 'getCatalogToolAllowlist' | 'listAutoSpawnUserIds' | 'closeOrphanInstances'>
        & Partial<Pick<McpCatalogRepository, 'getServerStatus'>>;
    clientFactory: ClientFactory;
    /** 깨진 실행기 캐시 정리 — 미지정 시 runner-cache-repair(같은 런타임 이미지의 일회용 컨테이너) */
    repairRunnerCache?: (serverId: string, error: unknown, failed: FailedStart) => Promise<RunnerCacheRepairOutcome>;
    /** 라벨이 붙은 컨테이너를 없애고 없어진 것을 확인한다 — 미지정 시 runner-cache-repair 의 removeContainers */
    removeContainers?: (label: string) => Promise<void>;
}

interface LifecycleSupervisor {
    onUserLogin(userId: string): Promise<void>;
    onUserLogout(userId: string): Promise<void>;
    onChatStart(userId: string, chatId: string, opts?: { startServers?: boolean }): Promise<void>;
    ensureUserServers(userId: string, ctx?: string, opts?: { startServers?: boolean; since?: number; signal?: AbortSignal }): Promise<void>;
    onChatEnd(userId: string, chatId: string): Promise<void>;
    onTaskEnd(userId: string, taskId: string): Promise<void>;
    sweepIdleUsers(now?: number): Promise<string[]>;
    spawnUserServer(userId: string, serverId: string, since: number): Promise<ExternalMCPClient>;
    resetUserServer(userId: string, serverId: string, since: number): Promise<number>;
    /** 시작 중인 것까지 멈춘다 — 닫은 것이 있으면 true */
    killUserServer(userId: string, serverId: string): Promise<boolean>;
    getUserClient(userId: string, serverId: string): ExternalMCPClient | undefined;
    restoreOnBoot(): Promise<void>;
    shutdownAll(): Promise<void>;
    /** 시작 중이면 언제부터·어느 단계인지 */
    getStarting(userId: string, serverId: string): ServerStarting | undefined;
}

type ServerWithLifecycle = UserMcpServerRow & { lifecycle?: McpLifecycle };

/**
 * command/args 의 `{{env.KEY}}` placeholder 를 복호화된 env 값으로 치환.
 *
 * secret(connection string·토큰 등)을 env_schema(암호화 저장)로 받되, 위치 인자로
 * 전달해야 하는 MCP 서버(예: @modelcontextprotocol/server-postgres 는 URL 을 argv 로
 * 받음)를 지원한다 — 평문을 args(미암호화) 에 저장하지 않고 spawn 시점에만 주입.
 */
export class MCPLifecycleSupervisor implements LifecycleSupervisor {
    private readonly userPool: UserMCPPool;
    private readonly repo: SupervisorDeps['repo'];
    private readonly clientFactory: ClientFactory;
    private readonly chatOwners = new Map<string, string>();
    /** 사용자별 진행 중 에이전트 작업(ensureUserServers ctx `task=<id>`) — onTaskEnd 가 지운다 */
    private readonly taskRefs = new Map<string, Set<string>>();
    /** 진행 중 spawn(user:server) — 동시 호출이 같은 Promise 를 공유해 컨테이너 이중 기동을 막는다 */
    private readonly inFlightSpawns = new Map<string, Spawn>();
    /** 서버마다 가장 나중에 받아들인 시작의 번호 — resetUserServer 가 해제 뒤에 새로 연결했는지 본다 */
    private readonly lastStart = new Map<string, number>();
    /** 종료를 시작했다 — 그 뒤의 시작은 띄우지 않는다 */
    private closing = false;

    /** 풀 정리(shutdownAll)를 시작했거나 프로세스가 종료 절차에 들어갔다(shutdown-state) — 끊김은 크래시가 아니고, 새로 띄우지 않는다 */
    private isClosing(): boolean {
        return this.closing || isMcpShutdownStarted();
    }

    private readonly runnerCacheRepair: NonNullable<SupervisorDeps['repairRunnerCache']>;
    private readonly installs: InstallFinisher;

    constructor(deps: SupervisorDeps) {
        this.userPool = deps.userPool;
        this.repo = deps.repo;
        this.clientFactory = deps.clientFactory;
        this.runnerCacheRepair = deps.repairRunnerCache ?? repairBrokenRunnerCache;
        this.installs = new InstallFinisher(deps.clientFactory, deps.removeContainers);
    }

    async onUserLogin(userId: string): Promise<void> {
        const since = releaseClock.now();
        const servers = await this.repo.listUserServers(userId);
        const targets = servers.filter(s =>
            s.user_id === userId &&
            // lifecycle 미지정(컬럼 부재) 서버는 per_session 으로 간주 — safeSpawn 의
            // 기본값(?? 'per_session')과 동일 규칙. strict 비교만 하면 카탈로그로
            // 등록된 auto_spawn 서버가 재시작/재로그인 후 영원히 복구되지 않는다.
            (((s as ServerWithLifecycle).lifecycle ?? 'per_session') === 'per_session') &&
            s.auto_spawn === true &&
            s.enabled === true,
        );
        logger.info(`onUserLogin u=${userId}: per_session 후보 ${targets.length}개`);
        await waitForSpawns(targets.map((s) => this.startSpawn(userId, s.id, since)));
    }

    async onUserLogout(userId: string): Promise<void> {
        logger.info(`onUserLogout u=${userId}: ${this.userPool.size()} 활성 풀`);
        const starting = [...this.inFlightSpawns.values()].filter((s) => s.userId === userId);
        const serverIds = new Set([...starting.map((s) => s.serverId), ...[...this.userPool.forUser(userId)].map(([id]) => id)]);
        const closed = this.userPool.closeUser(userId); // 기다리기 전에 뺀다 — 그사이 새로 붙은 연결은 닫지 않는다
        await Promise.all(starting.map((s) => this.stopSpawn(s)));
        for (const serverId of serverIds) {
            await this.repo.recordInstanceTransition(serverId, userId, 'stopped').catch(() => { /* noop */ });
        }
        await closed;
    }

    async onChatStart(userId: string, chatId: string, opts?: { startServers?: boolean }): Promise<void> {
        this.chatOwners.set(chatId, userId);
        if (opts?.startServers === false) return;
        await this.ensureUserServers(userId, `chat=${chatId}`);
    }

    /**
     * 사용자의 auto_spawn(per_chat/per_session) MCP 서버를 풀에 ensure.
     * per_chat 뿐 아니라 per_session(lifecycle 컬럼 부재 시 기본) 도 포함 — 세션 도중
     * 카탈로그 설치/프로세스 재시작으로 풀이 비워졌을 때 재로그인 없이 도구를 복구한다.
     * safeSpawn 멱등 가드로 이미 살아있는 클라이언트는 재spawn 하지 않는다. onChatEnd 는
     * per_chat 만 kill 하므로 per_session 은 onUserLogout 까지 유지된다.
     *
     * onChatStart(채팅 시작) 외에 도구 picker 엔드포인트도 호출 — 목록 표시 전 풀 보장.
     */
    async ensureUserServers(userId: string, ctx = '', opts?: { startServers?: boolean; since?: number; signal?: AbortSignal }): Promise<void> {
        if (ctx.startsWith('task=')) {
            const refs = this.taskRefs.get(userId) ?? new Set<string>();
            refs.add(ctx.slice('task='.length));
            this.taskRefs.set(userId, refs);
        }
        // 내부 전용 문맥 — 장부(taskRefs)만 적고 서버를 띄우지 않는다
        if (opts?.startServers === false) return;
        const since = opts?.since ?? releaseClock.now();
        const servers = await this.repo.listUserServers(userId);
        const targets = servers.filter(s => {
            if (s.user_id !== userId || s.auto_spawn !== true || s.enabled !== true) return false;
            const lc = (s as ServerWithLifecycle).lifecycle ?? 'per_session';
            return lc === 'per_chat' || lc === 'per_session';
        });
        const perChat = targets.filter(s => ((s as ServerWithLifecycle).lifecycle ?? 'per_session') === 'per_chat').length;
        logger.info(`ensureUserServers u=${userId} ${ctx}: spawn 후보 ${targets.length}개 (per_chat ${perChat})`);
        await waitForSpawns(targets.map((s) => this.startSpawn(userId, s.id, since)), opts?.signal);
    }

    async onChatEnd(userId: string, chatId: string): Promise<void> {
        this.chatOwners.delete(chatId);
        await this.killPerChatServers(userId);
    }

    /** 작업 종료(R6) — 참조를 지우고, 열린 채팅도 다른 작업도 없으면 per_chat 만 닫는다(per_session 은 유휴 회수까지) */
    async onTaskEnd(userId: string, taskId: string): Promise<void> {
        // ensure 에 닿지 못한 작업(시작 전 취소 등)은 잡은 것이 없다 — 남의 per_chat 을 닫지 않는다
        const refs = this.taskRefs.get(userId);
        if (!refs?.has(taskId)) return;
        refs.delete(taskId);
        if (refs.size === 0) this.taskRefs.delete(userId);
        if (this.isInUse(userId)) return;
        // 목록을 기다리는 사이 후속 작업·채팅이 잡았으면 닫지 않는다(이어가기 체인)
        await this.killPerChatServers(userId, true);
    }

    /** 유휴 회수(R6) — 채팅·작업 없이 마지막 활동이 TTL 을 넘긴 사용자를 onUserLogout 으로 닫고 목록 반환(TTL 0 = 끔) */
    async sweepIdleUsers(now = Date.now()): Promise<string[]> {
        if (!(USER_POOL_IDLE_TTL_MS > 0)) return [];
        const isIdle = (u: string): boolean => !this.isInUse(u) && this.userPool.lastActivity(u) < now - USER_POOL_IDLE_TTL_MS;
        const closed: string[] = [];
        for (const userId of [...this.userPool.userIds()].filter(isIdle)) {
            // 앞 사용자를 닫는(await) 사이 작업·채팅이 시작됐을 수 있다 — 닫기 직전에 다시 본다
            if (!isIdle(userId)) continue;
            logger.info(`유휴 회수 u=${userId}: 마지막 활동 ${Math.round((now - this.userPool.lastActivity(userId)) / 1000)}초 전`);
            await this.onUserLogout(userId).catch(e => logger.warn(`유휴 회수 실패 u=${userId}: ${e}`));
            closed.push(userId);
        }
        return closed;
    }

    /** 진행 중 작업 참조나 열린 채팅이 있는가 */
    private isInUse(userId: string): boolean {
        return this.taskRefs.has(userId) || this.hasOpenChat(userId);
    }

    private hasOpenChat(userId: string): boolean {
        for (const owner of this.chatOwners.values()) if (owner === userId) return true;
        return false;
    }

    private async killPerChatServers(userId: string, skipIfInUse = false): Promise<void> {
        const attached = new Map(this.userPool.forUser(userId)); // 목록을 읽는 사이 새로 붙은 연결은 닫지 않는다
        const servers = await this.repo.listUserServers(userId);
        if (skipIfInUse && this.isInUse(userId)) return;
        const targets = servers.filter(s =>
            s.user_id === userId &&
            (s as ServerWithLifecycle).lifecycle === 'per_chat',
        );
        for (const s of targets) {
            const client = attached.get(s.id);
            if (client && this.userPool.get(userId, s.id) === client) {
                await this.killUserServer(userId, s.id).catch(e => {
                    logger.warn(`per_chat kill 실패 s=${s.id}: ${e}`);
                });
            }
        }
    }

    /**
     * 단일 유저 서버 spawn — killUserServer 의 대칭(수동 [연결] 경로용).
     *
     * user 소유 서버는 **반드시 이 경로(userPool)** 로 띄워야 한다. 전역 server-registry
     * 로 띄우면 tool-router 의 전역 externalTools fallback(visibility=global 전용)에
     * 도구가 등록돼 **다른 사용자도 그 도구를 실행**할 수 있다(= 남의 자격증명으로
     * 접근하는 데이터가 유출).
     * @param since 서버를 처음 조회하기 전의 해제 번호(release-clock) — 그 뒤에 해제됐으면 띄우지 않는다
     */
    async spawnUserServer(userId: string, serverId: string, since: number): Promise<ExternalMCPClient> {
        if (!releaseClock.isCurrent(serverId, since)) throw stoppedError(serverId); // 해제 뒤에 붙은 새 연결도 나눠 쓰지 않는다
        const existing = this.userPool.get(userId, serverId);
        if (existing) return existing;
        return this.safeSpawn(userId, serverId, since);
    }

    async killUserServer(userId: string, serverId: string): Promise<boolean> {
        releaseClock.release(serverId); // 기다리기 전에 — 띄운 것이 없어도, 조회만 하고 있는 시작까지 멈춘다
        return this.closeUserServer(userId, serverId);
    }

    /**
     * 설정이나 토큰이 바뀐 서버의 연결을 닫고, 이어서 다시 띄울 때 쓸 번호를 돌려준다.
     * `since` 뒤에 사용자가 해제했고 그 뒤로 새로 연결하지도 않았으면 `since` 그대로다 — 그 번호로는 뜨지 않는다.
     */
    async resetUserServer(userId: string, serverId: string, since: number): Promise<number> {
        const latest = Math.max(since, this.lastStart.get(`${userId}:${serverId}`) ?? 0);
        if (!releaseClock.isCurrent(serverId, latest)) return since;
        const own = releaseClock.release(serverId);
        await this.closeUserServer(userId, serverId).catch((e) => logger.warn(`옛 연결 정리 실패 s=${serverId}: ${e}`));
        return own;
    }

    private async closeUserServer(userId: string, serverId: string): Promise<boolean> {
        // 닫을 것은 기다리기 전에 정하고 풀에서 뺀다 — 기다리는 사이 새로 붙은 연결은 닫지 않는다
        const starting = this.inFlightSpawns.get(`${userId}:${serverId}`);
        const attached = this.userPool.get(userId, serverId);
        if (!starting && !attached) return false;
        const closed = attached && this.userPool.remove(userId, serverId, attached);
        if (starting) await this.stopSpawn(starting);
        await this.repo.recordInstanceTransition(serverId, userId, 'stopped').catch(() => { /* noop */ });
        await closed;
        return true;
    }

    /** 진행 중인 시작을 멈추고 끝나기를 기다린다 — 설정이 바뀌거나 지워진 서버가 뒤늦게 옛 설정으로 붙지 않게 */
    private async stopSpawn(spawn: Spawn): Promise<void> {
        spawn.run.stopped = true;
        spawn.run.cancelWait?.();
        await closeShared(spawn.run.client);
        await spawn.done.catch(() => undefined);
    }

    getUserClient(userId: string, serverId: string): ExternalMCPClient | undefined {
        return this.userPool.get(userId, serverId);
    }

    /**
     * 부팅 시 자동 복원 — 프로세스 재시작 후 user MCP 풀은 비어 있다. 종전에는 복원 경로가
     * 없어 채팅 시작(onChatStart)·로그인 전까지 서버가 뜨지 않았고, 설정 화면이 계속
     * "연결 끊김"으로 보였다(enabled/auto_spawn 은 저장돼 있는데도).
     *
     * 먼저 직전 프로세스의 고아 instance 행을 stopped 로 마감한 뒤, enabled+auto_spawn
     * 서버를 가진 사용자별로 ensureUserServers 를 돌린다(멱등).
     *
     * MCP_RESTORE_ON_BOOT=false 로 끌 수 있다 — 사용자가 많아 부팅 시 자식 프로세스가
     * 과도해지는 환경을 위한 opt-out. 실패는 기동을 막지 않는다.
     */
    async restoreOnBoot(): Promise<void> {
        if (process.env.MCP_RESTORE_ON_BOOT === 'false') {
            logger.info('restoreOnBoot: MCP_RESTORE_ON_BOOT=false — 건너뜀');
            return;
        }
        try {
            const closed = await this.repo.closeOrphanInstances();
            if (closed > 0) logger.info(`restoreOnBoot: 고아 instance ${closed}건 stopped 로 마감`);

            const userIds = await this.repo.listAutoSpawnUserIds();
            if (userIds.length === 0) {
                logger.info('restoreOnBoot: 복원 대상 사용자 없음');
                return;
            }
            logger.info(`restoreOnBoot: 사용자 ${userIds.length}명 복원 시작`);
            // 사용자별 순차 — 동시에 몰면 부팅 직후 자식 프로세스가 한꺼번에 뜬다.
            for (const userId of userIds) {
                await this.ensureUserServers(userId, 'boot').catch(e =>
                    logger.warn(`restoreOnBoot 실패 u=${userId}: ${e instanceof Error ? e.message : String(e)}`));
            }
            logger.info('restoreOnBoot: 복원 완료');
        } catch (e) {
            logger.warn(`restoreOnBoot 실패(기동은 계속): ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    async shutdownAll(): Promise<void> {
        this.closing = true;
        logger.info(`shutdownAll: 전체 풀 정리 (size=${this.userPool.size()}, 시작 중 ${this.inFlightSpawns.size})`);
        await Promise.all([...this.inFlightSpawns.values()].map((s) => this.stopSpawn(s)));
        // 풀만 닫으면 instance 행이 running 인 채로 남아 이력이 거짓이 된다 —
        // 다음 부팅의 closeOrphanInstances 가 보완하지만, graceful 종료에선 여기서 마감한다.
        await this.repo.closeOrphanInstances().catch(() => { /* 이력 실패는 종료를 막지 않는다 */ });
        await Promise.all([this.userPool.closeAll(), this.installs.close()]);
    }

    /**
     * 동시 호출 dedupe — 설치 즉시 spawn 과 채팅의 ensureUserServers 가 같은 서버를 동시에 spawn 하면 둘 다 풀 검사(get)를
     * 통과해 컨테이너 2개가 뜨고 먼저 등록된 client 가 누수됐다(2026-09-08 운영 실측). 진행 중인 시작을 키(user:server)로
     * 공유해 두 번째 호출자가 같은 client 를 받게 한다. 멈추는 중이거나 해제 전에 출발한 시작은 공유하지 않고, 끝난 뒤 새로 띄운다.
     * 그사이 해제한 서버면 null.
     */
    private startSpawn(userId: string, serverId: string, since: number): Spawn | null {
        if (!releaseClock.isCurrent(serverId, since)) return null;
        const key = `${userId}:${serverId}`;
        this.lastStart.set(key, since);
        const pending = this.inFlightSpawns.get(key);
        if (pending && !pending.run.stopped && releaseClock.isCurrent(serverId, pending.since)) return pending;
        const run: Spawn['run'] = { stopped: this.isClosing(), client: null };
        const before = pending?.done.catch(() => undefined) ?? Promise.resolve();
        const done = before.then(() => this.doSpawn(userId, serverId, run, since))
            .finally(() => { if (this.inFlightSpawns.get(key)?.run === run) this.inFlightSpawns.delete(key); });
        const spawn = trackSpawn({ userId, serverId, run, done, startedAt: new Date().toISOString(), since });
        this.inFlightSpawns.set(key, spawn);
        return spawn;
    }

    private async safeSpawn(userId: string, serverId: string, since: number): Promise<ExternalMCPClient> {
        const spawn = this.startSpawn(userId, serverId, since);
        if (!spawn) throw stoppedError(serverId);
        return spawn.done;
    }

    /** 멈추는 중인 시작은 시작 중으로 보지 않는다 */
    getStarting(userId: string, serverId: string): ServerStarting | undefined {
        const spawn = this.inFlightSpawns.get(`${userId}:${serverId}`);
        if (!spawn || spawn.run.stopped || !releaseClock.isCurrent(serverId, spawn.since)) return undefined;
        const phase = spawn.run.cancelWait ? 'waiting_install' : this.installs.isInstalling(serverId) ? 'installing' : 'starting';
        return { phase, startedAt: spawn.startedAt };
    }

    private async doSpawn(userId: string, serverId: string, run: Spawn['run'], since: number): Promise<ExternalMCPClient> {
        const stopped = () => stoppedError(serverId);
        const stopping = (): boolean => run.stopped || this.isClosing() || !releaseClock.isCurrent(serverId, since);
        // 멱등 가드 — 이미 풀에 "살아있는" 클라이언트가 있으면 재spawn 하지 않는다
        // (로그인 반복 시 자식 프로세스 중복 생성/누수 방지).
        // self-heal: transport 가 exit/error 로 죽었다고 표시된(status!=='connected')
        // client 는 evict 후 respawn — 죽은 client 를 그대로 반환해 도구가 영구
        // "Not connected" 로 남던 갭을 막는다. (조용한 死는 tool-router 의
        // evict-on-error 가 실제 호출 실패로 보완.)
        const existing = this.userPool.get(userId, serverId);
        if (existing) {
            if (existing.getStatus().status === 'connected') return existing;
            logger.warn(`stale client evict u=${userId} s=${serverId} (status=${existing.getStatus().status}) → respawn`);
            await this.userPool.remove(userId, serverId, existing);
        }
        const server = await this.repo.getServerById(serverId);
        if (!server) throw new Error(`server not found: ${serverId}`);
        if (server.user_id !== userId) {
            throw new Error(`서버 소유자 불일치: u=${userId} owner=${server.user_id}`);
        }
        // 원격 관리 등록 — 승인 전(draft)·회수된(archived) 서버는 수동 연결·OAuth 콜백 연결도 띄우지 않는다.
        // 자동 경로(로그인·채팅 시작·부팅 복원)는 enabled+auto_spawn 조건이라 원래 draft 를 띄우지 않는다.
        if (this.repo.getServerStatus) {
            const status = await this.repo.getServerStatus(serverId);
            if (status !== 'active') {
                throw new Error(`${EXTENSION_REMOTE_MCP_CODES.NOT_APPROVED}: 승인되지 않은 서버는 연결할 수 없습니다 (s=${serverId} status=${status})`);
            }
        }
        if (!server.enabled) throw new McpServerDisabledError();
        const env = await this.repo.decryptEnvForSpawn(serverId);

        const lifecycle = (server as ServerWithLifecycle).lifecycle ?? 'per_session';

        // 카탈로그 템플릿의 채팅 노출 화이트리스트 — spawn 시점 조회라 카탈로그 수정이
        // user row snapshot 문제 없이 다음 respawn 부터 반영된다. is_enabled 와 무관하게
        // 조회한다(비활성화된 카탈로그가 오히려 노출 제한을 해제하는 fail-open 방지).
        // 조회 오류(일시 DB 장애)만 전체 노출로 폴백하고 경고를 남긴다.
        let toolAllowlist: string[] | undefined;
        if (server.catalog_template_id) {
            try {
                toolAllowlist = await this.repo.getCatalogToolAllowlist(server.catalog_template_id) ?? undefined;
            } catch (e) {
                logger.warn(`tool_allowlist 조회 실패 — 전체 노출 폴백 s=${serverId}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        const shellWrapped = server.command
            ? wrapEnvPlaceholdersAsShellRefs(server.command, Array.isArray(server.args) ? server.args : [])
            : { command: server.command, args: server.args, wrapped: false, keys: [] as string[] };
        if (shellWrapped.wrapped) {
            const missing = shellWrapped.keys.filter((k) => !(k in env));
            if (missing.length) logger.warn(`{{env.*}} 참조 키가 env 에 없음 (빈값으로 전개) s=${serverId}: ${missing.join(',')}`);
        }
        const config: ServerSpawnConfig = {
            id: server.id,
            user_id: userId,
            name: server.name,
            transport_type: server.transport_type,
            // {{env.KEY}} 자리표시자(위치 인자 secret)는 값을 argv 에 박지 않고 sh 변수 참조로 감싼다
            // (env-placeholder-shell — ps 노출 차단, 2026-09-03). 값은 env 로만 전달.
            command: shellWrapped.command,
            args: shellWrapped.args,
            env,
            url: server.url,
            lifecycle,
            catalog_template_id: server.catalog_template_id ?? undefined,
            sandbox_network: (() => { const n = (server as ServerWithLifecycle).sandbox_network; return n === 'none' || n === 'host' ? n : 'full'; })(),
            sandbox_bridge_allowed: server.sandbox_bridge_allowed === true,
            tool_allowlist: toolAllowlist,
            alias_server_key: server.server_key ?? undefined,
            alias_extension_name: server.extension_name ?? undefined,
        };

        if (stopping()) throw stopped();
        await this.repo.recordInstanceTransition(serverId, userId, 'starting').catch(() => { /* noop */ });
        // 깨진 실행기(npx) 캐시는 이 연결 시도 안에서 한 번만 치우고 다시 띄운다 — 또 실패하면 그 실패를 그대로 남긴다.
        // 치우고 다시 띄워 성공하면 첫 실패는 크래시로 남기지 않는다(스스로 고쳤다 — Top 크래시에 잡히지 않게). 치우는 중에
        // 프로세스가 죽으면 처음의 starting 행만 남고 부팅 고아 정리가 stopped('process restart')로 마감한다(실패는 warn 로그에 남는다).
        for (let repaired = false; ; repaired = true) {
            if (stopping()) throw stopped();
            // 앞서 설치하며 띄운 컨테이너가 남아 있으면 같은 캐시를 함께 쓴다 — 없어진 것을 확인할 때까지 띄우지 않는다
            const leftover = await this.installs.removeLeftovers(serverId).then(() => null, (reason: unknown) => ({ reason }));
            if (stopping()) throw stopped();
            if (leftover) {
                const { failure, classified } = this.describeFailure(leftover.reason, config);
                await this.recordCrash(config, classified);
                throw failure;
            }
            const started = { ...config, startId: randomUUID() };
            const client = this.clientFactory(started);
            run.client = client;
            this.watchClient(client, userId, serverId);
            // 연결 실패를 **영속화**한 뒤 rethrow — 실패한 client 는 풀에 등록되지 않으므로
            // 기록하지 않으면 목록 API 가 `connectionError: null` 을 돌려주고, 화면에는 원인
            // 없는 "연결 안 됨"만 남는다(승인은 됐는데 도구가 영영 0개인 상태를 알아챌 수 없다).
            try {
                await client.connect();
            } catch (e) {
                // 연결 절차 중간에 실패해도 띄운 프로세스가 남지 않게 닫는다
                await closeQuietly(client);
                // 종료 신호로 시작 중에 끝난 것도 크래시가 아니다 — 남은 starting 행은 shutdownAll(또는 다음 부팅)의 고아 정리가 stopped 로 마감한다
                if (stopping()) throw stopped();
                let cause: unknown = e;
                let { failure, classified } = this.describeFailure(e, config);
                // 깨진 캐시면 크래시로 남기기 전에 먼저 치워 본다 — 치웠으면 다시 띄우는 시도의 starting 행에 사유 글만 남긴다
                const repairedEntry = !repaired && classified.code === 'broken_runner_cache'
                    ? await this.repairRunnerCache(userId, serverId, e, { startId: started.startId, stopped: stopping }) : null;
                if (repairedEntry !== null && !stopping()) {
                    await this.repo.recordInstanceTransition(serverId, userId, 'starting', undefined, `${MCP_RUNNER_CACHE_REPAIRED_NOTE}: npx=${repairedEntry}`)
                        .catch(() => { /* noop */ });
                    if (!raisesInstallMemory(config)) continue;
                    // 처음부터 다시 설치한다 — 상한을 올려 마친 뒤 원래 상한으로 띄운다. 마치지 못하면 그 실패를 남긴다
                    const installError = await this.installs.finish(config, run, stopping).then(() => null, (reason: unknown) => ({ reason }));
                    if (!installError) continue;
                    cause = installError.reason;
                    ({ failure, classified } = this.describeFailure(cause, config));
                }
                // 고치는 사이에 멈췄을 수 있다 — 그것도 크래시가 아니다
                if (stopping()) throw stopped();
                await this.recordCrash(config, classified);
                const code = (cause as { code?: string }).code;
                if (code === MCP_SANDBOX_REQUIRED_CODE || code === MCP_SANDBOX_EGRESS_REQUIRED_CODE) {
                    const reason = code === MCP_SANDBOX_REQUIRED_CODE ? 'sandbox_required' : 'egress_proxy_required';
                    void recordSecurityAudit({ action: 'mcp_server.spawn_refused', userId, resourceType: 'mcp_server', resourceId: serverId, details: { reason } });
                }
                throw failure;
            }
            if (stopping()) {
                await closeQuietly(client);
                throw stopped();
            }
            this.userPool.add(userId, serverId, client);
            // pid 를 함께 남긴다 — 이게 없어서 운영 instance 행이 전부 pid NULL 이었고,
            // 헬스체크(verifyRunningInstancesByPid)가 항상 missingPid 만 반환해
            // 죽은 프로세스를 판별하지 못했다. 원격 transport 는 pid 가 없어 종전대로 null.
            const pid = client.getPid?.() ?? undefined;
            await this.repo.recordInstanceTransition(serverId, userId, 'running', pid).catch(() => { /* noop */ });
            logger.info(`spawn 완료 u=${userId} s=${serverId} pid=${pid ?? 'n/a'}`);
            return client;
        }
    }

    private async recordCrash(config: ServerSpawnConfig, classified: ReturnType<typeof classifyConnectError>): Promise<void> {
        await this.repo
            .recordInstanceTransition(config.id, config.user_id, 'crashed', undefined, serializeConnectError(classified))
            .catch(() => { /* 기록 실패가 원인 전파를 막지 않게 한다 */ });
    }

    private describeFailure(cause: unknown, config: ServerSpawnConfig): { failure: unknown; classified: ReturnType<typeof classifyConnectError> } {
        const failure = connectFailure(cause, { remote: config.transport_type !== 'stdio' });
        const classified = classifyConnectError(failure);
        logger.warn(`connect 실패 u=${config.user_id} s=${config.id} code=${classified.code}: ${classified.message}`);
        return { failure, classified };
    }

    /** 깨진 실행기 캐시 — 그 폴더만 치운다. 치웠으면 그 npx 폴더 이름(호출자가 한 번 다시 띄운다), 못 치웠으면 이유를 남기고 null */
    private async repairRunnerCache(userId: string, serverId: string, error: unknown, failed: FailedStart): Promise<string | null> {
        const outcome = await this.runnerCacheRepair(serverId, error, failed)
            .catch((e: unknown): RunnerCacheRepairOutcome => ({ repaired: false, reason: 'failed', detail: e instanceof Error ? e.message : String(e) }));
        if (outcome.repaired) {
            logger.info(`깨진 실행기 캐시를 치웠다 u=${userId} s=${serverId} npx=${outcome.entry} — 한 번 다시 띄운다(첫 실패는 크래시로 세지 않음)`);
            return outcome.entry;
        }
        logger.warn(`깨진 실행기 캐시 — 치우지 않음 u=${userId} s=${serverId} reason=${outcome.reason}${outcome.detail ? `: ${outcome.detail}` : ''}`);
        return null;
    }

    /** 띄운 서버의 끊김·도구 목록 갱신을 지켜본다 */
    private watchClient(client: ExternalMCPClient, userId: string, serverId: string): void {
        // Crash detection — transport 의 exit/error 이벤트 forward
        const onExit = (code?: number, _signal?: NodeJS.Signals | null, reason?: string): void => {
            const last = `exit code=${code ?? '?'} reason=${reason ?? ''}`.trim();
            if (this.isClosing()) {
                // 종료 신호가 자식에게도 갔다 — 정리보다 먼저 끝난 것은 크래시가 아니다(재시도도 없다: 새 시작은 isClosing 이 막는다)
                logger.info(`종료 중 끊김 u=${userId} s=${serverId}: ${last} — 크래시로 세지 않음`);
                this.repo.recordInstanceTransition(serverId, userId, 'stopped', undefined, `${MCP_SHUTDOWN_STOP_NOTE}: ${last}`).catch(() => { /* noop */ });
            } else {
                logger.warn(`crash 감지 u=${userId} s=${serverId}: ${last}`);
                this.repo.recordInstanceTransition(serverId, userId, 'crashed', undefined, last).catch(() => { /* noop */ });
            }
            void this.userPool.remove(userId, serverId, client);
        };
        client.on?.('exit', onExit);
        client.on?.('error', (err: unknown) => onExit(undefined, null, String(err)));
        // 도구 목록 갱신 관측(133) — listChanged 알림·stale 재조회 결과를 instance 행에 남긴다.
        client.on?.('tools_changed', (ev: { count: number }) => {
            this.repo.recordToolsRefreshed(serverId, userId, ev.count).catch(() => { /* noop */ });
        });
    }
}

let _instance: LifecycleSupervisor | null = null;

export function setLifecycleSupervisor(sv: LifecycleSupervisor): void {
    _instance = sv;
}

export function getLifecycleSupervisor(): LifecycleSupervisor | null {
    return _instance;
}
