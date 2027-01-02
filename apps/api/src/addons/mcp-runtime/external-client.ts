/**
 * ============================================================
 * ExternalMCPClient - 외부 MCP 서버 클라이언트
 * ============================================================
 *
 * @modelcontextprotocol/client(v2) 기반 외부 MCP 서버 연결 클라이언트입니다.
 * 협상 모드는 기본(legacy 2025 핸드셰이크) — 등록 서버 23종이 모두 v1 SDK 라 그대로 통한다.
 * stdio, SSE, Streamable HTTP 세 가지 전송 방식을 지원합니다.
 *
 * @module mcp/external-client
 * @description
 * - 외부 MCP 서버에 연결하고 도구 목록을 자동 검색
 * - 검색된 도구를 MCPTool 형식으로 변환하여 ToolRouter에 등록
 * - 도구 실행 요청을 원본 이름으로 외부 서버에 전달
 * - 연결 상태 모니터링 (ping)
 *
 * 연결 플로우:
 * 1. MCPServerConfig로 인스턴스 생성
 * 2. connect() → 전송 방식별 Transport 생성 → SDK Client 연결
 * 3. listTools() → SDK 도구를 MCPTool로 변환하여 저장
 * 4. callTool() → 도구 실행 결과를 MCPToolResult로 변환
 * 5. disconnect() → 클라이언트 및 전송 정리
 */

import { Client, StreamableHTTPClientTransport, SSEClientTransport, type PriorDiscovery } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { StringDecoder } from 'string_decoder';
import type { MCPServerConfig, MCPConnectionStatus, MCPTool, MCPToolResult } from '../../tool-contract/types';
import { buildSandboxedCommand } from './sandbox-docker';
import { SignInBlock, withStderrCause } from './connect-error';
import { prepareSandboxConfig } from './sandbox-egress';
import { MCP_INSTALL_RECOVERY } from '../../config/mcp-install-recovery';
import { assertAnotherHost, runsOnAnotherHost } from './server-location';
import { needsPlaywrightBrowser } from './sandbox-playwright';
import { stripControlEnv } from '../../security/spawn-env-policy';
import { isConnectionDeathError } from '../../tool-contract/tool-error-classifier';
import { createLogger } from '../../utils/logger';
import { createPinnedFetch, resolveOutboundUrl } from '../../security/ssrf-guard';
import { MCP_EXTERNAL_TOOL_LIMITS } from '../../config/timeouts';
import { MCP_ELICITATION_ENABLED, MCP_IDEMPOTENCY_META_KEY } from '../../config/runtime-limits';
import { getToolCallIdempotencyKey } from '../../utils/tool-call-context';
import { unknownOutcomeNotice, type UnknownOutcome } from '../../runtime-ports/tool-outcome';
import type { OnCall } from './external-call';
import { httpCutAfterConnect } from './http-cut';
import { dropHiddenArgs, sdkResultToMCPToolResult, sdkToolToMCPTool, type SDKCallToolResult, type SDKTool } from './tool-schema';
import { offloadMediaBlocks } from './media-content';
import { ElicitationCallTracker } from './elicitation-bridge';
import { getConfig } from '../../config/env';
import { observeConnection } from './connection-observer';
import { forgetVerdict, priorFor, rememberVerdict, resolveNegotiationMode, versionNegotiationOption } from './protocol-negotiation';

const logger = createLogger('ExternalMCP');

/** 지원되는 Transport 인스턴스 유니온 타입 */
type TransportInstance = StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport;

/**
 * 외부 MCP 서버 클라이언트
 *
 * MCPServerConfig 기반으로 외부 MCP 서버에 연결하고,
 * 도구 검색/실행/상태 모니터링 기능을 제공합니다.
 * MCPServerRegistry에 의해 생명주기가 관리됩니다.
 *
 * EventEmitter 상속:
 *   - 'exit' : transport 가 종료되거나 child process 가 죽으면 emit
 *   - 'error': transport 에러
 * Phase 7 LifecycleSupervisor 가 listen 해서 crash detection 수행.
 *
 * @class ExternalMCPClient
 */
import { EventEmitter } from 'events';
import { McpOAuthProvider } from './oauth-provider';

export class ExternalMCPClient extends EventEmitter {
    /** SDK 클라이언트 인스턴스 */
    private client: Client | null = null;
    /** Transport 인스턴스 (stdio/SSE/HTTP) */
    private transport: TransportInstance | null = null;
    /** 서버 연결 설정 */
    private config: MCPServerConfig;
    /** 현재 연결 상태 */
    private status: MCPConnectionStatus['status'] = 'disconnected';
    /** 검색된 도구 목록 (MCPTool 형식) */
    private discoveredTools: MCPTool[] = [];
    /** 서버가 읽기 전용(annotations.readOnlyHint)이라고 밝힌 도구 — 밝히지 않으면 쓰기로 본다 */
    private readOnlyTools = new Set<string>();
    /** 지금까지 전송을 시작한 도구 호출 수 */
    private callsSent = 0;
    /** 마지막 에러 메시지 */
    private lastError: string | undefined;
    private readonly signIn = new SignInBlock();
    /** 마지막 ping 시각 (ISO 8601) */
    private lastPing: string | undefined;
    /** stdio 자식 stderr 끝부분 — 예기치 않은 종료 사유로 쓴다 */
    private stderrTail = '';
    /** 도구 목록을 마지막으로 반영한 시각(ms) — stale 판정(F13.12) */
    private toolsRefreshedAt = 0;
    /** stale 재조회 진행 중이면 그 promise — 동시 getAllTools 가 listTools 를 겹쳐 부르지 않게 */
    private refreshing: Promise<boolean> | null = null;
    /** initialize 응답의 서버 capabilities — resources/prompts 지원 판정(F13.2) */
    private serverCapabilities: ReturnType<Client['getServerCapabilities']> = undefined;
    /** 사용자 입력 요청(F13.10) — 플래그 ON + 사용자 풀 서버만. 채팅·전역 서버는 elicitation 을 광고하지 않는다 */
    private readonly elicitation: ElicitationCallTracker | null;
    /** 이번 연결의 OAuth provider — 협상 관측(MCP-1)이 인증 방식 분류에만 쓴다 */
    private authProvider: McpOAuthProvider | undefined;
    /** 이번 연결의 서버가 사용자 폴더를 보지 않는 곳(컨테이너 안·다른 장비)에서 도는가 — createTransport 가 실제로 띄운 방식으로 정한다 */
    private outsideHost = false;
    /** 마지막 활동 시각(ms) — connect·callTool 에서 갱신. 사용자 풀 유휴 회수(R6)의 입력 */
    lastUsedAt = 0;

    /**
     * ExternalMCPClient 인스턴스를 생성합니다.
     *
     * @param config - 외부 MCP 서버 연결 설정
     */
    constructor(config: MCPServerConfig) {
        super();
        this.config = config;
        this.elicitation = MCP_ELICITATION_ENABLED && config.user_id ? new ElicitationCallTracker(config.name) : null;
    }

    /**
     * 서버에 연결하고 도구 목록을 자동 검색
     *
     * transport_type에 따라 적절한 Transport를 생성하고,
     * SDK Client를 통해 서버에 연결한 후, listTools()로 도구를 검색합니다.
     *
     * @throws {Error} 연결 실패 시 (status를 'error'로 설정)
     */
    async connect(): Promise<void> {
        if (this.status === 'connected') {
            return;
        }

        this.status = 'connecting';
        this.lastError = undefined;
        this.signIn.clear();

        try {
            this.authProvider = undefined;
            this.outsideHost = false;
            this.stderrTail = '';
            this.transport = await this.createTransport();
            this.countSentCalls(this.transport);
            // 전송을 준비하는 사이 disconnect() 됐다 — 서버를 띄우지 않는다
            if ((this.status as string) === 'disconnected') throw new Error('연결을 시작하는 중에 닫혔습니다');
            this.captureStderr(this.transport);

            // MCP-2 협상 방식 — legacy(기본)면 옵션·prior 를 넘기지 않아 종전과 같고, auto 면 탐지 후 폴백한다.
            const negotiationMode = resolveNegotiationMode();
            const negotiation = versionNegotiationOption(negotiationMode);
            const prior = priorFor(this.config.id, negotiationMode);
            this.client = new Client(
                { name: 'openmake-llm', version: '1.0.0' },
                {
                    ...(negotiation ? { versionNegotiation: negotiation } : {}),
                    capabilities: this.elicitation ? { elicitation: { form: {} } } : {},
                    // 서버가 tools listChanged 를 광고하면 SDK 가 알림을 구독해 갱신 목록을 넘긴다(F13.12).
                    // 미광고 서버는 조용히 건너뛰므로 stale 폴링(refreshToolsIfStale)이 안전망.
                    listChanged: {
                        tools: {
                            onChanged: (error: Error | null, tools: SDKTool[] | null | undefined) => {
                                if (error || !tools) {
                                    logger.warn(`"${this.config.name}" tools listChanged 오류: ${error?.message ?? 'no tools'}`);
                                    return;
                                }
                                this.applyTools(tools, 'list_changed');
                            },
                        },
                    },
                }
            );
            this.client.onclose = () => this.handleUnexpectedClose();
            this.elicitation?.attach(this.client);

            const connectOptions = {
                ...(prior ? { prior: prior as PriorDiscovery } : {}),
                ...(this.config.installing ? { timeout: MCP_INSTALL_RECOVERY.CONNECT_TIMEOUT_MS } : {}),
            };
            await (Object.keys(connectOptions).length > 0 ? this.client.connect(this.transport, connectOptions) : this.client.connect(this.transport));
            rememberVerdict(this.config.id, negotiationMode, this.client, prior);
            this.serverCapabilities = this.client.getServerCapabilities?.();

            // 도구 목록 검색
            const toolsResult = await this.client.listTools();
            this.setTools(toolsResult.tools || []);
            this.toolsRefreshedAt = Date.now();

            this.status = 'connected';
            this.lastUsedAt = Date.now();
            this.lastPing = new Date().toISOString();
            logger.info(`Connected to "${this.config.name}" — ${this.discoveredTools.length} tools discovered`);
            // 연결 관측(협상 MCP-1·서버 소개) — 기다리지 않으며 실패해도 연결에 영향이 없다.
            void observeConnection(this.config, this.client, this.authProvider, this.discoveredTools).catch(() => undefined);
        } catch (cause) {
            // 자식이 시작 중 죽으면 SDK 는 'Connection closed' 만 준다 — 자식이 남긴 출력에서 원인을 붙인다
            const error = withStderrCause(cause, this.stderrTail, this.config.env);
            this.status = 'error';
            this.lastError = error instanceof Error ? error.message : String(error);
            this.discoveredTools = [];
            forgetVerdict(this.config.id);
            logger.error(`Failed to connect to "${this.config.name}":`, this.lastError);
            throw error;
        }
    }

    /**
     * 연결 해제 및 프로세스 정리
     *
     * SDK Client를 닫고, Transport를 정리하며, 검색된 도구 목록을 초기화합니다.
     */
    async disconnect(): Promise<void> {
        // close() 가 onclose 를 부르기 전에 상태를 내려 둔다 — 의도한 종료를 'exit' 로 오인하지 않게.
        this.status = 'disconnected';
        if (this.client) {
            try {
                await this.client.close();
            } catch (error) {
                logger.warn(`Error closing client "${this.config.name}":`, error);
            }
            this.client = null;
        }
        this.transport = null;
        this.discoveredTools = [];
        logger.info(`Disconnected from "${this.config.name}"`);
    }

    /**
     * transport 가 disconnect() 없이 닫힘 — stdio 자식 종료(open-design MCP 는 30분 유휴 시 스스로 종료)·원격 세션 종료.
     * 상태를 내리고 'exit' 를 발행해 LifecycleSupervisor 가 풀에서 빼게 한다(다음 ensureUserServers 가 새로 띄운다).
     * 이 발행이 없어 status 가 'connected' 로 남았고, 끊긴 뒤 첫 도구 호출이 "Not connected" 로 실패했다(2026-09-15).
     */
    private handleUnexpectedClose(): void {
        if (this.status !== 'connected') return;
        const tail = this.stderrTail.trim();
        this.status = 'disconnected';
        this.discoveredTools = [];
        this.lastError = tail ? `transport closed: ${tail}` : 'transport closed';
        logger.warn(`Connection to "${this.config.name}" closed unexpectedly${tail ? ` — stderr: ${tail}` : ''}`);
        this.emit('exit', undefined, null, this.lastError);
    }

    /** stdio 자식 stderr 를 비워 가며 끝부분만 보관 — 읽지 않으면 종료 사유가 사라지고 파이프 버퍼가 찬다 */
    private captureStderr(transport: TransportInstance): void {
        if (!(transport instanceof StdioClientTransport)) return;
        // 조각마다 따로 문자열로 바꾸면 경계에 걸린 다바이트 글자가 U+FFFD 로 깨진다 — 이어 디코드한다
        const decoder = new StringDecoder('utf8');
        transport.stderr?.on('data', (chunk: Buffer | string) => {
            const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
            this.stderrTail = (this.stderrTail + text).slice(-MCP_EXTERNAL_TOOL_LIMITS.STDERR_TAIL_MAX_CHARS);
        });
    }

    /**
     * 검색된 도구 목록 반환
     *
     * connect() 성공 후에만 도구가 포함됩니다.
     * 배열의 복사본을 반환합니다.
     *
     * @returns MCPTool 배열 (복사본)
     */
    getTools(): MCPTool[] {
        return [...this.discoveredTools];
    }

    private setTools(tools: SDKTool[]): void {
        this.discoveredTools = tools.map((t) => sdkToolToMCPTool(t));
        this.readOnlyTools = new Set(tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name));
    }

    /** 도구 호출이 전송으로 넘어갔는지 센다 — 넘어가지 않은 호출은 서버가 실행했을 수 없다 */
    private countSentCalls(transport: TransportInstance): void {
        const t = transport as { send?: (message: unknown, options?: unknown) => Promise<void> };
        const send = t.send?.bind(transport);
        if (!send) return;
        t.send = (message, options) => {
            if ([message].flat().some((m) => (m as { method?: unknown } | null)?.method === 'tools/call')) this.callsSent++;
            return send(message, options);
        };
    }

    /** 도구 목록 교체 + 'tools_changed' 발행(F13.12). 스냅샷(getTools 복사본)을 쥔 호출자는 영향 없음. */
    private applyTools(tools: SDKTool[], source: 'list_changed' | 'stale'): void {
        const before = this.discoveredTools.map((t) => t.name).join(',');
        this.setTools(tools);
        this.toolsRefreshedAt = Date.now();
        const after = this.discoveredTools.map((t) => t.name).join(',');
        if (before !== after || source === 'list_changed') {
            logger.info(`"${this.config.name}" 도구 목록 갱신(${source}): ${this.discoveredTools.length}개`);
            this.emit('tools_changed', { serverId: this.config.id, count: this.discoveredTools.length, source });
        }
    }

    /**
     * 도구 목록이 stale(마지막 반영 후 `MCP_TOOL_LIST_STALE_MS` 경과)이면 tools/list 를 다시 부른다.
     * 0 이면 끔. 연결이 아니면 false. 재조회 중 연결 사망은 기존 exit 경로가 처리하므로 여기선 warn 만.
     * @returns 재조회를 실제로 수행했으면 true
     */
    async refreshToolsIfStale(now: number = Date.now()): Promise<boolean> {
        const staleMs = getConfig().mcpToolListStaleMs;
        if (staleMs <= 0 || this.status !== 'connected' || !this.client) return false;
        if (now - this.toolsRefreshedAt < staleMs) return false;
        if (this.refreshing) return this.refreshing;
        const client = this.client;
        this.refreshing = (async () => {
            try {
                const r = await client.listTools();
                this.applyTools(r.tools || [], 'stale');
                return true;
            } catch (e) {
                // 다음 stale 판정까지 재시도하지 않도록 시각만 갱신(죽은 서버를 매 호출마다 두드리지 않게)
                this.toolsRefreshedAt = Date.now();
                logger.warn(`"${this.config.name}" stale 도구 재조회 실패 (무시): ${e instanceof Error ? e.message : e}`);
                return false;
            } finally {
                this.refreshing = null;
            }
        })();
        return this.refreshing;
    }

    /**
     * 도구 실행 (원본 이름 사용)
     *
     * 네임스페이스 처리는 ToolRouter가 담당하므로,
     * 이 메서드에는 원본 도구 이름을 전달합니다.
     * SDK 결과를 MCPToolResult로 변환하여 반환합니다.
     *
     * @param name - 원본 도구 이름 (네임스페이스 미포함)
     * @param args - 도구 실행 인자
     * @param opts - 중단 신호(2026-10-22 R4) — 에이전트 작업 취소·시간 초과·lease 상실 시 SDK 요청을 끊는다
     * @returns MCPToolResult 형식의 실행 결과
     */
    async callTool(name: string, args: Record<string, unknown>, opts?: { signal?: AbortSignal; onCall?: OnCall }): Promise<MCPToolResult> {
        if (!this.client || this.status !== 'connected') {
            return {
                content: [{ type: 'text', text: `서버 "${this.config.name}"에 연결되어 있지 않습니다.` }],
                isError: true,
                connectionLost: 'safe',
            };
        }
        this.lastUsedAt = Date.now();
        const signal = opts?.signal;
        if (signal?.aborted) {
            return {
                content: [{ type: 'text', text: `도구 호출이 중단되었습니다(${this.config.name}::${name})` }],
                isError: true,
            };
        }

        args = dropHiddenArgs(args, `${this.config.name}::${name}`);
        // 연결이 끊기면 도구 목록도 비워지므로 부르기 전에 본다
        const readOnly = this.readOnlyTools.has(name);
        const sentBefore = this.callsSent;
        const mayHaveRun = (): boolean => !readOnly && this.callsSent !== sentBefore;
        opts?.onCall?.(mayHaveRun);

        try {
            const client = this.client;
            // 멱등 키(175) — 에이전트 작업의 외부 도구 호출이면 문맥에 키가 있다. 같은 호출의 재실행도 같은 키다.
            const idempotencyKey = getToolCallIdempotencyKey();
            const params = { name, arguments: args, ...(idempotencyKey ? { _meta: { [MCP_IDEMPOTENCY_META_KEY]: idempotencyKey } } : {}) };
            // elicitation 경로는 브리지 마감 신호와 호출자 중단 신호 중 먼저 오는 쪽으로 끊는다.
            const call = (eopts?: { signal: AbortSignal; timeout: number }) => (eopts
                ? client.callTool(params, signal ? { signal: AbortSignal.any([eopts.signal, signal]), timeout: eopts.timeout } : eopts)
                : signal ? client.callTool(params, { signal }) : client.callTool(params)) as Promise<SDKCallToolResult>;
            const result = this.elicitation ? await this.elicitation.call(call) : await call();
            this.signIn.succeeded(name);
            return sdkResultToMCPToolResult(await offloadMediaBlocks(result, name));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (this.authProvider) this.signIn.failed(name, error);
            // self-heal: 연결 사망(컨테이너 死/세션 무효 — "Not connected"/"Session not found")
            // 은 SDK 가 throw 하지만 isError 결과로 정규화되어 상위 catch 를 타지 않는다.
            // status 를 'error' 로 내려 supervisor.safeSpawn 의 liveness 가드가 다음
            // ensureUserServers 에서 이 client 를 evict → fresh respawn 하게 한다.
            // (이 표시가 없으면 status 는 'connected' 로 남아 도구가 영구 "Not connected".)
            const unknown = (kind: UnknownOutcome) => [{ type: 'text' as const, text: unknownOutcomeNotice(kind) }];
            if (isConnectionDeathError(message)) {
                this.status = 'error';
                this.lastError = message;
                const connectionLost = mayHaveRun() ? 'unknown' : 'safe';
                logger.warn(`"${this.config.name}" 호출 중 연결 끊김(${name}, ${connectionLost}): ${message}`);
                if (connectionLost === 'unknown') return { content: unknown('disconnected'), isError: true, connectionLost };
                return { content: [{ type: 'text', text: `도구 실행 오류 (${this.config.name}::${name}): ${message}` }], isError: true, connectionLost };
            }
            // HTTP 요청 하나가 끊겼거나 시간이 다 됐다(SDK 의 상한, 입력을 기다리지 않을 때의 마감) — 연결은 그대로 두고 다시 보내지 않는다.
            // 부른 쪽이 끊은 것도 시간 초과와 같은 코드라 뺀다
            const timedOut = !signal?.aborted && (error as { code?: unknown } | null)?.code === 'REQUEST_TIMEOUT';
            const kind = mayHaveRun() ? httpCutAfterConnect(error) ?? (timedOut ? 'timedOut' : undefined) : undefined;
            if (kind) {
                logger.warn(`"${this.config.name}" 호출 결과 미확인(${name}, ${kind}): ${message}`);
                return { content: unknown(kind), isError: true };
            }
            return {
                content: [{ type: 'text', text: `도구 실행 오류 (${this.config.name}::${name}): ${message}` }],
                isError: true,
            };
        }
    }

    /**
     * 연결 상태 확인 (ping)
     *
     * SDK Client의 ping 메서드로 서버 연결 상태를 확인합니다.
     * 실패 시 status를 'error'로 설정합니다.
     *
     * @returns 연결 정상이면 true
     */
    async ping(): Promise<boolean> {
        if (!this.client || this.status !== 'connected') {
            return false;
        }

        try {
            await this.client.ping();
            this.lastPing = new Date().toISOString();
            return true;
        } catch {
            this.status = 'error';
            this.lastError = 'Ping failed';
            return false;
        }
    }

    /**
     * 현재 연결 상태 반환
     *
     * @returns MCPConnectionStatus 객체 (serverId, 상태, 도구 수, 에러 등)
     */
    /** 서버가 광고한 capabilities(연결 후) — resources/prompts 메타 도구의 지원 판정용 */
    getServerCapabilities(): ReturnType<Client['getServerCapabilities']> {
        return this.serverCapabilities;
    }

    /** 사용자 입력 요청 응답을 기다리는 중인지 — 라우터 호출 마감 연장(F13.10) */
    isAwaitingInput(): boolean {
        return this.elicitation?.isAwaitingInput() ?? false;
    }

    /** 지금 연결된 서버가 컨테이너 안이나 다른 장비에서 도는가. 연결되지 않았거나 확인하지 못했으면 false. */
    runsOutsideHost(): boolean {
        return this.status === 'connected' && this.outsideHost;
    }

    /** SDK 클라이언트 원본 — external-resources 래퍼 전용. 도구 호출은 callTool 을 쓸 것. */
    getSdkClient(): Client | null {
        return this.client;
    }

    getStatus(): MCPConnectionStatus {
        return {
            serverId: this.config.id,
            serverName: this.config.name,
            status: this.status,
            toolCount: this.discoveredTools.length,
            lastPing: this.lastPing,
            error: this.lastError,
            ...this.signIn.status(),
        };
    }

    /**
     * stdio transport 가 spawn 한 자식 프로세스의 pid.
     *
     * lifecycle-supervisor 가 'running' 전이를 기록할 때 함께 남겨,
     * 이후 헬스체크(process.kill(pid,0))가 실제 생존을 검증할 수 있게 한다.
     * 이 접근자가 없어 pid 가 한 번도 기록되지 않았고(운영 3,404행 전부 NULL),
     * 헬스체크가 항상 missingPid 만 반환했다.
     *
     * 원격 transport(sse/streamable-http)는 로컬 프로세스가 없으므로 null.
     * Docker 샌드박스 경로에서는 `docker run` 프로세스의 pid 로, 컨테이너가 사는 동안
     * 함께 살아 있어 생존 신호로 유효하다.
     *
     * @returns 자식 프로세스 pid, 없으면 null
     */
    getPid(): number | null {
        const t = this.transport;
        if (!t || !('pid' in t)) return null;
        const pid = (t as { pid: number | null }).pid;
        return typeof pid === 'number' ? pid : null;
    }

    /**
     * 서버 설정 반환
     *
     * @returns MCPServerConfig 복사본
     */
    getConfig(): MCPServerConfig {
        return { ...this.config };
    }

    /**
     * transport_type에 따른 Transport 인스턴스 생성
     *
     * - stdio: StdioClientTransport (자식 프로세스, command 필수)
     * - sse: SSEClientTransport (URL 필수)
     * - streamable-http: StreamableHTTPClientTransport (URL 필수)
     *
     * @returns 생성된 Transport 인스턴스
     * @throws {Error} 필수 설정 누락 또는 알 수 없는 transport_type
     */
    /**
     * 원격 transport 용 OAuth provider — 사용자 소유 서버에만 붙는다.
     * 401 이면 SDK 가 저장된 토큰(갱신 포함)을 쓰고, 없으면 인가 URL 만 붙잡아 둔 채
     * UnauthorizedError 를 던진다 → `auth_required` 로 분류돼 화면에 [로그인] 이 뜬다.
     */
    private createAuthProvider(): McpOAuthProvider | undefined {
        if (!this.config.user_id) return (this.authProvider = undefined);
        return (this.authProvider = new McpOAuthProvider({ serverId: this.config.id, userId: this.config.user_id }));
    }

    /**
     * 원격 서버에 쓰는 fetch — 도는 곳을 정하고(outsideHost), "다른 장비"로 정했으면 이 서버로 가는 요청마다 실제 연결 주소로 다시 확인한다.
     * 로그인 서버(다른 origin)로 가는 요청에는 도구 인자가 실리지 않으므로 그 확인을 걸지 않는다.
     */
    private async remoteFetch(serverUrl: string): Promise<ReturnType<typeof createPinnedFetch>> {
        this.outsideHost = await runsOnAnotherHost(serverUrl, resolveOutboundUrl);
        const pinned = createPinnedFetch();
        if (!this.outsideHost) return pinned;
        const elsewhere = createPinnedFetch(undefined, assertAnotherHost);
        const { origin } = new URL(serverUrl);
        return (input, init) => (new URL(input instanceof Request ? input.url : input).origin === origin ? elsewhere : pinned)(input, init);
    }

    private async createTransport(): Promise<TransportInstance> {
        switch (this.config.transport_type) {
            case 'stdio': {
                if (!this.config.command) {
                    throw new Error(`stdio transport requires "command" for server "${this.config.name}"`);
                }
                // 🔒 OS 격리: docker 컨테이너로 command/args 를 감싼다(게이트 미충족 시 원본 no-op).
                //   sandboxed 시 인자엔 `-e KEY`(이름만) 만 들어가고 값은 sb.env 로 온다.
                //   사용자 소유 서버는 egress 프록시를 먼저 보장한다(못 하면 거부 — 2026-11-08 점검).
                const network = this.config.sandbox_network ?? 'full';
                const ownerScope = this.config.user_id ? 'user' : 'global';
                const bridgeAllowed = this.config.sandbox_bridge_allowed === true;
                const sandboxCfg = await prepareSandboxConfig({ network, ownerScope, bridgeAllowed });
                const sb = buildSandboxedCommand({
                    command: this.config.command,
                    args: this.config.args || [],
                    serverId: this.config.id,
                    network,
                    env: this.config.env,
                    ownerScope,
                    bridgeAllowed,
                    bundleDir: await (await import('./bundle-files')).bundleDirFor(this.config),
                    installing: this.config.installing,
                    startId: this.config.startId,
                }, sandboxCfg);
                this.outsideHost = sb.sandboxed === true;
                if (sb.sandboxed) {
                    logger.info(`MCP 서버 "${this.config.name}" docker 격리 적용 (net=${sb.network ?? network})`);
                    if (needsPlaywrightBrowser({ command: this.config.command, args: this.config.args || [], env: this.config.env })) {
                        logger.info(`[McpSandbox] ${this.config.id}: playwright 브라우저 사전 설치 래핑`);
                    }
                }
                return new StdioClientTransport({
                    command: sb.command,
                    args: sb.args,
                    // 🔒 보안: process.env 전체 상속 금지 — 외부(승인) MCP 서버가 호스트 비밀
                    //   (DATABASE_URL/JWT_SECRET/TOKEN_ENCRYPTION_KEY/LLM_API_KEY/GOOGLE_* 등)에
                    //   접근하던 누출을 차단. SDK 가 getDefaultEnvironment()(PATH/HOME 등 안전
                    //   부분집합)를 base 로 병합한다. sandboxed(docker) 시엔 sb.env 를 넘겨 docker
                    //   프로세스가 `-e KEY` 로 컨테이너에 전달하게 한다 — 값을 인자에 baked 하면
                    //   같은 호스트의 아무 프로세스나 `ps` 로 비밀을 읽을 수 있다.
                    //   제어 키(spawn-env-policy)는 저장 시 거부되지만, 과거 행 보호로 여기서도 걷어낸다.
                    env: sb.sandboxed
                        ? sb.env
                        : stripControlEnv(this.config.env) as Record<string, string> | undefined,
                    stderr: 'pipe',
                });
            }
            case 'sse': {
                if (!this.config.url) {
                    throw new Error(`SSE transport requires "url" for server "${this.config.name}"`);
                }
                // 🔒 SSRF: URL 은 등록 시 1회만 검증되므로, 런타임 network 는 매번 재검증 + resolved IP
                //   고정하는 fetch 로 DNS Rebinding(TOCTOU)을 차단한다.
                return new SSEClientTransport(new URL(this.config.url), { fetch: await this.remoteFetch(this.config.url), authProvider: this.createAuthProvider() });
            }
            case 'streamable-http': {
                if (!this.config.url) {
                    throw new Error(`streamable-http transport requires "url" for server "${this.config.name}"`);
                }
                return new StreamableHTTPClientTransport(new URL(this.config.url), { fetch: await this.remoteFetch(this.config.url), authProvider: this.createAuthProvider() });
            }
            default:
                throw new Error(`Unknown transport type: ${this.config.transport_type}`);
        }
    }
}
