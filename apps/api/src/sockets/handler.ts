/**
 * ============================================================
 * WebSocket Handler - 실시간 WebSocket 통신 핸들러
 * ============================================================
 *
 * 실시간 AI 채팅 스트리밍, 클러스터 이벤트 브로드캐스트,
 * MCP 설정 동기화, 에이전트 목록 제공 등을 담당합니다.
 * Cookie/Bearer 기반 인증, 핑/퐁 하트비트(좀비 연결 정리),
 * AbortController 기반 생성 중단을 지원합니다.
 *
 * @module sockets/handler
 * @description 지원하는 WebSocket 메시지 타입:
 * - 'refresh'        - 클러스터 상태 업데이트 요청
 * - 'request_agents' - MCP 도구 목록 (에이전트 형식) 요청
 * - 'chat'           - AI 채팅 메시지 (스트리밍 토큰 응답)
 * - 'abort'          - 진행 중인 채팅 생성 중단
 *
 * @description 서버에서 전송하는 메시지 타입:
 * - 'init'               - 초기 클러스터/MCP 상태
 * - 'stats'              - MCP 통계
 * - 'update'             - 클러스터 상태 업데이트
 * - 'agents'             - 에이전트(도구) 목록
 * - 'token'              - AI 응답 스트리밍 토큰
 * - 'session_created'    - 새 세션 ID 알림
 * - 'agent_selected'     - 에이전트 선택 알림
 * - 'chat_mode_progress' - 채팅 모드(add-on) 진행 상황
 * - 'done'               - 생성 완료
 * - 'aborted'            - 생성 중단 확인
 * - 'error'              - 오류 메시지
 * - 'cluster_event'      - 클러스터 이벤트
 *
 * @requires ChatService - AI 메시지 처리 서비스
 * @requires ClusterManager - LLM 클러스터 관리
 */
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { IncomingMessage } from 'http';
import crypto from 'node:crypto';
import { ClusterManager } from '../cluster/manager';
import { buildInitPayload, buildUpdatePayload, selectAdminConnections } from './init-payload';
import { getToolRuntime } from '../runtime-ports/tool-runtime';
import { createLogger } from '../utils/logger';
import { WSMessage, ExtendedWebSocket } from './ws-types';
import { authenticateWebSocket, refreshWebSocketAuthentication } from './ws-auth';
import { WEBSOCKET_TIMEOUTS, WS_LIMITS } from '../config/timeouts';
import { WS_SECURITY } from '../config/security';
import { getBuildId } from '../config/build-id';
import { handleChatMessage } from './ws-chat-handler';
import { getInFlightStreamRegistry } from './ws-stream-registry';
import { handleStreamAbort, handleStreamResume, WS_CHAT_CAPABILITIES } from './ws-stream-control';
import { bufferEarlyMessages } from './ws-early-messages';
import { connectionErrorFrame, connectionNoticeLanguage, nextConnectionNoticeLanguage } from './ws-connection-locales';
import { replyToAppPing } from './ws-app-ping';
import { handleRequestAgents } from './ws-agents-handler';
import { getLocalBridgeRegistry } from '../services/local-bridge/registry';
import { handleBridgeMessage, closeExpiredBridge } from './ws-bridge-handler';
import { defersExpiry, refuseExpired, refuseWhileExpired } from './ws-token-expiry';
import { allowApiKeyMessage, connectionHasScope } from './ws-api-key-gate';
import { API_KEY_ACCESS } from '../config/api-key-scopes';
import { withSpan } from '../observability/otel';
import { getAnalyticsSystem } from '../monitoring/analytics';
import { getEventBus, AGENT_TASK_PROGRESS, type AgentTaskProgressEvent } from '../utils/event-bus';
import { sequenceAgentTaskProgress, replayAgentTaskProgress } from './agent-task-progress-log';
import { runWithRequestContext } from '../utils/request-context';
import { isOriginAllowed } from '../security/cors-policy';
import { WsConnectionGuard } from './ws-connection-guard';
import { broadcastWithBackpressure, sendToConnections, sweepHeartbeat } from './ws-broadcast';
import { subscribeUserAuthRevoked } from './ws-user-eviction';

const log = createLogger('WebSocketHandler');

// 대화 DB는 ChatRequestHandler 내부에서 getConversationDB()로 접근합니다.

/**
 * WebSocket 연결 핸들러 클래스
 * 클라이언트 연결 관리, 메시지 라우팅, AI 채팅 스트리밍,
 * 하트비트 기반 좀비 연결 정리를 담당합니다.
 */
export class WebSocketHandler {
    private wss: WebSocketServer;
    private cluster: ClusterManager;
    private clients: Set<WebSocket> = new Set();
    /** broadcast 시 backpressure 임계 초과 횟수 — terminate 임계 도달 시 강제 종료 */
    private slowClientCounters: WeakMap<WebSocket, number> = new WeakMap();
    /** 연결 수락 제어(IP/user rate limit + user 레지스트리) — ws-connection-guard.ts */
    private guard = new WsConnectionGuard();
    private unsubscribeAuthRevoked = subscribeUserAuthRevoked(this.guard, (ws) => this.unregisterConnection(ws));
    /** 하트비트 인터벌 타이머 (30초 주기) */
    private heartbeatInterval: ReturnType<typeof setInterval> | null = null;

    /**
     * WebSocketHandler 생성자
     * WebSocket 서버와 클러스터 매니저를 연결하고,
     * 연결 핸들러, 클러스터 이벤트, 하트비트를 초기화합니다.
     * @param wss - WebSocket 서버 인스턴스
     * @param cluster - LLM 클러스터 매니저
     */
    constructor(wss: WebSocketServer, cluster: ClusterManager) {
        this.wss = wss;
        this.cluster = cluster;
        this.setupConnection();
        this.setupClusterEvents();
        this.startHeartbeat();
        this.guard.startCleanup();
        this.subscribeAgentTaskEvents();
    }

    /**
     * 현재 연결된 WebSocket 클라이언트 수를 반환합니다.
     * @returns 연결된 클라이언트 수
     */
    public get connectedClientsCount(): number {
        return this.clients.size;
    }

    /**
     * 클러스터 이벤트 리스너를 설정합니다.
     * 클러스터 이벤트는 관리자 연결에만 전송합니다(인증 보강, 2026-11-08 점검).
     */
    private setupClusterEvents(): void {
        this.cluster.on('event', (event: Record<string, unknown>) => {
            this.broadcastToAdmins({
                type: 'cluster_event',
                event
            });
        });
    }

    /**
     * WebSocket 연결 핸들러를 설정합니다.
     * 새 연결 시 Cookie/Bearer 인증, 초기 상태 전송,
     * 메시지/종료/pong 이벤트 리스너를 등록합니다.
     */
    private setupConnection(): void {
        this.wss.on('connection', async (ws: WebSocket, req: IncomingMessage) => {
            // 인증(await) 구간에 도착한 프레임을 모아 둔다 — 리스너가 없으면 ws 가 그대로 버리기 때문.
            // 아래 모든 경로에서 early.attach(정상) 또는 early.discard(거부)로 반드시 끝낸다.
            // 연결 단계 오류 안내의 언어 — 연결 주소의 화면 언어 쿼리, 없으면 한국어(ws-connection-locales)
            const noticeLang = connectionNoticeLanguage(req.url);
            const early = bufferEarlyMessages(ws, noticeLang);

            // CSWSH 방어: Origin 헤더 화이트리스트 검증
            // CORS는 WS upgrade에 적용되지 않으므로 서버가 직접 검증해야 한다.
            const origin = req.headers.origin;
            // API key(omk_live_*) 인증 요청은 Origin 검증 면제 — CSWSH 는 브라우저가 쿠키를
            // 자동 첨부하는 쿠키기반 공격이라, 헤더로 API key 를 제시하는 네이티브 클라이언트
            // (CLI 브리지)엔 성립하지 않는다(ambient credential 부재). 쿠키 세션엔 그대로 적용.
            const authHeader = req.headers.authorization || '';
            const isApiKeyClient = authHeader.startsWith('Bearer omk_live_')
                || (typeof req.headers['x-api-key'] === 'string' && (req.headers['x-api-key'] as string).startsWith('omk_live_'));
            // REST CORS 와 동일한 allowlist 정책(security/cors-policy) 사용 — '*' reflect 금지, 정확 비교.
            if (!isApiKeyClient && !isOriginAllowed(origin)) {
                const clientIpForLog = this.guard.getClientIp(req);
                log.warn(`[WS] Origin 거부: origin=${origin ?? '<none>'}, ip=${clientIpForLog}`);
                try {
                    ws.send(connectionErrorFrame(noticeLang, 'originRejected'));
                } catch {
                    /* socket may already be closed */
                }
                ws.close(WS_SECURITY.ORIGIN_REJECTED_CLOSE_CODE, WS_SECURITY.ORIGIN_REJECTED_REASON);
                early.discard();
                return;
            }

            // 모니터링: WS 연결 origin 로그 — 외부 origin 의 채팅이 백엔드까지 도달하는지 추적용.
            log.info(`[WS] 연결 허용 origin=${origin ?? '<none>'}`);

            // WebSocket 연결 인증
            const auth = await authenticateWebSocket(req, log);
            if (this.refuseWhenStopping(ws)) { early.discard(); return; }

            const extWs = ws as ExtendedWebSocket;
            const clientIp = this.guard.getClientIp(req);

            if (this.guard.isIpRateLimited(clientIp)) {
                ws.send(connectionErrorFrame(noticeLang, 'connectionRateLimited'));
                ws.close(1008, 'connection_rate_limited');
                early.discard();
                return;
            }

            if (auth.userId && this.guard.isUserRateLimited(auth.userId)) {
                ws.send(connectionErrorFrame(noticeLang, 'userConnectionRateLimited'));
                ws.close(1008, 'user_connection_rate_limited');
                early.discard();
                return;
            }

            if (auth.userId && this.guard.getActiveConnectionsForUser(auth.userId) >= WS_LIMITS.MAX_CONNECTIONS_PER_USER) {
                ws.send(connectionErrorFrame(noticeLang, 'connectionLimitExceeded'));
                ws.close(1008, 'connection_limit_exceeded');
                early.discard();
                return;
            }

            this.clients.add(ws);

            // WebSocket 인스턴스에 인증 정보 및 중단 컨트롤러 저장
            extWs._authenticatedUserId = auth.userId;
            extWs._authenticatedUserRole = auth.userRole;
            extWs._apiKeyScopes = auth.apiKeyScopes; // API key 연결이면 스코프(브리지 게이트)
            extWs._apiKeyId = auth.apiKeyId; // 키 폐기 시 이 키로 등록한 브리지 연결을 닫는다
            extWs._authFailure = auth.authFailure === 'inactive' ? undefined : auth.authFailure; // 게스트 브리지 닫기 사유 — JWT 'inactive' 는 브리지 계약(앱 1:1) 밖
            extWs._abortController = null;
            // 🔒 Phase 2: heartbeat alive 플래그 초기화
            extWs._isAlive = true;
            extWs._authTokenExpiresAtMs = auth.tokenExpiresAtMs;
            extWs._authTokenIssuedAtMs = auth.tokenIssuedAtMs;
            extWs._authTokenJti = auth.tokenJti;
            extWs._authTokenFingerprint = auth.tokenFingerprint;
            extWs._authMethod = auth.authMethod;
            extWs._clientIp = clientIp;
            extWs._noticeLanguage = noticeLang;
            extWs._connectedAtMs = Date.now();
            extWs._lastActivityAtMs = Date.now();
            extWs._messageCount = 0;
            // AnalyticsSystem 세션 시작(WS 연결=세션) — 사용자 행동의 세션 길이·세션당 쿼리 집계.
            // (회귀 수정 2026-07-11: startSession/endSession/incrementSessionQuery 가 정의만 되고
            //  호출부가 전무해 avgSessionLength·avgQueriesPerSession 이 영구 0 이던 결함.)
            extWs._analyticsSessionId = crypto.randomUUID();
            getAnalyticsSystem().startSession(extWs._analyticsSessionId);
            extWs._messageTimestamps = [];
            extWs._lastExpiryWarningAtMs = 0;

            this.guard.registerUser(extWs);

            if (this.isTokenExpired(extWs)) {
                ws.send(connectionErrorFrame(noticeLang, 'tokenExpired'));
                this.unregisterConnection(ws);
                ws.close(1008, 'token_expired');
                early.discard();
                return;
            }

            // 초기 상태 전송
            ws.send(JSON.stringify({
                type: 'init',
                data: buildInitPayload(this.cluster, extWs._authenticatedUserRole),
                capabilities: WS_CHAT_CAPABILITIES, // 이 연결이 지원하는 새 계약(정확 이어받기 등) — ws-stream-control
            }));

            // 초기 데이터 전송 (MCP)
            const stats = { tools: (await getToolRuntime().listTools()).length };
            ws.send(JSON.stringify({ type: 'stats', stats }));

            // Build ID handshake — 클라이언트가 자신의 build ID(meta[name=build-id])와 비교해
            // 구버전 탭이면 자동 reload. 새 메시지 타입만 추가(기존 핸들러 영향 없음).
            ws.send(JSON.stringify({ type: 'build_id', buildId: getBuildId() }));

            ws.on('close', () => {
                this.unregisterConnection(ws);
                // Local Bridge: 이 소켓이 등록한 로컬 실행기 세션 해제(pending 요청 reject).
                getLocalBridgeRegistry().unregister(ws);
                // 진행 중 생성은 즉시 끊지 않는다 — 탭 백그라운드·앱 전환으로 끊긴 소켓이 유예 안에
                // resume 하면 이어받는다(ws-stream-registry). 이어받기 대상이 아닌 연결만 종전대로 abort.
                if (getInFlightStreamRegistry().detach(extWs)) return;
                if (extWs._abortController) {
                    extWs._abortController.abort();
                    extWs._abortController = null;
                    log.info(`[WS] 클라이언트 연결 종료 → AI 생성 중단: userId=${extWs._authenticatedUserId || 'anonymous'}`);
                }
            });

            // 🔒 Phase 2: pong 수신 시 alive 플래그 갱신
            ws.on('pong', () => {
                extWs._isAlive = true;
                this.touchActivity(extWs);
            });

            ws.on('error', (err) => {
                log.warn(`WebSocket error for user ${extWs._authenticatedUserId || 'anonymous'}:`, err);
            });

            const onMessage = async (data: RawData): Promise<void> => {
                const wsRequestId = crypto.randomUUID();
                await runWithRequestContext({ requestId: wsRequestId }, async () => {
                    try {
                        if (this.refuseWhenStopping(ws) || !this.validateSessionOnMessage(ws)) {
                            return;
                        }

                        const raw = data.toString();
                        if (raw.length > WS_LIMITS.MAX_MESSAGE_CHARS) {
                            ws.send(connectionErrorFrame(extWs._noticeLanguage, 'messageTooLarge'));
                            return;
                        }

                        let msg: WSMessage;
                        try {
                            msg = JSON.parse(raw);
                        } catch {
                            ws.send(connectionErrorFrame(extWs._noticeLanguage, 'invalidMessage'));
                            return;
                        }
                        if (replyToAppPing(ws, msg)) return; // 앱 수준 생존 확인 — 빈도 제한·활동·로그 밖(ws-app-ping)

                        log.debug(`[WS] 메시지 수신: type=${msg.type}`);
                        this.touchActivity(extWs);
                        extWs._messageCount = (extWs._messageCount || 0) + 1;
                        if (extWs._analyticsSessionId) {
                            getAnalyticsSystem().incrementSessionQuery(extWs._analyticsSessionId);
                        }

                        // 🔒 메시지 빈도 제한: 윈도우 내 최대 메시지 수 초과 시 차단
                        const now = Date.now();
                        if (!extWs._messageTimestamps) extWs._messageTimestamps = [];
                        extWs._messageTimestamps.push(now);
                        const windowStart = now - WS_LIMITS.MESSAGE_RATE_WINDOW_MS;
                        extWs._messageTimestamps = extWs._messageTimestamps.filter(ts => ts > windowStart);
                        if (extWs._messageTimestamps.length > WS_LIMITS.MESSAGE_RATE_MAX_PER_WINDOW) {
                            log.warn(`[WS] 메시지 빈도 초과: userId=${extWs._authenticatedUserId || 'anonymous'}, count=${extWs._messageTimestamps.length}/${WS_LIMITS.MESSAGE_RATE_MAX_PER_WINDOW}`);
                            ws.send(connectionErrorFrame(extWs._noticeLanguage, 'messageRateLimited'));
                            return;
                        }

                        if (this.isTokenExpired(extWs) && refuseWhileExpired(ws, msg.type)) return; // 답을 만드는 중이라 닫기를 미룬 연결

                        await this.handleMessage(ws, msg);
                    } catch (e: unknown) {
                        log.error('[WS] 메시지 처리 오류:', (e instanceof Error ? e.message : String(e)) || e);
                    }
                });
            };
            // 실제 핸들러 등록 + 인증 전 도착분 재생(도착 순서 유지).
            early.attach(onMessage);
        });
    }

    /**
     * 수신된 WebSocket 메시지를 타입별로 라우팅합니다.
     * 유효한 타입: 'refresh', 'request_agents', 'chat', 'abort'
     * @param ws - WebSocket 클라이언트 인스턴스
     * @param msg - 파싱된 메시지 객체
     */
    private async handleMessage(ws: WebSocket, msg: unknown): Promise<void> {
        if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') {
            ws.send(connectionErrorFrame((ws as ExtendedWebSocket)._noticeLanguage, 'invalidMessage'));
            return;
        }

        const typedMsg = msg as WSMessage;

        // Local Bridge (Cowork D1a): 데스크톱 실행기 등록/결과 — 인증된 연결 전용.
        // 채팅 파이프라인과 무관한 얇은 위임이라 validTypes/span 밖에서 조기 처리(ws-bridge-handler).
        if (typedMsg.type === 'bridge_hello' || typedMsg.type === 'bridge_result' || typedMsg.type === 'bridge_event') {
            await handleBridgeMessage(ws, typedMsg);
            return;
        }

        if (!allowApiKeyMessage(ws, typedMsg.type)) return; // API 키 연결은 키의 스코프가 허용하는 메시지만(ws-api-key-gate)

        // 에이전트 작업 진행 이벤트 이어받기 — 재연결한 클라이언트가 마지막으로 받은 순번을 보낸다(agent-task-progress-log).
        if (typedMsg.type === 'agent_task_resume') {
            replayAgentTaskProgress(ws, (ws as ExtendedWebSocket)._authenticatedUserId ?? undefined, typedMsg.afterSeq);
            return;
        }

        const validTypes: WSMessage['type'][] = ['refresh', 'request_agents', 'chat', 'abort', 'resume'];
        if (!validTypes.includes(typedMsg.type)) {
            log.debug(`[WS] 알 수 없는 메시지 타입: ${typedMsg.type}`);
            return;
        }

        await withSpan('WebSocketHandler', `ws.${typedMsg.type}`, async (span) => {
            span.setAttribute('ws.message_type', typedMsg.type);

            switch (typedMsg.type) {
                case 'refresh':
                    if (!await this.handleRefresh(ws, typedMsg)) break;
                    ws.send(JSON.stringify({
                        type: 'update',
                        data: buildUpdatePayload(this.cluster, (ws as ExtendedWebSocket)._authenticatedUserRole)
                    }));
                    break;

                case 'request_agents':
                    // MCP 도구 목록을 에이전트 형식으로 반환 (내장 + 외부) — ws-agents-handler.ts
                    await handleRequestAgents(ws, log);
                    break;

                case 'chat':
                    await this.handleChat(ws, typedMsg);
                    break;

                case 'abort':
                    // 현재 진행 중인 채팅 중단 — ws-stream-control
                    handleStreamAbort(ws);
                    break;

                case 'resume':
                    // 재연결 후 끊겼던 스트림 이어받기 — 없으면 resume_none (ws-stream-control)
                    handleStreamResume(ws, typedMsg);
                    break;
            }
        });
    }

    private async handleRefresh(ws: WebSocket, msg: WSMessage): Promise<boolean> {
        const extWs = ws as ExtendedWebSocket;
        // 클라이언트가 새 access token을 전송하여 WebSocket 세션 인증 갱신
        // 주의: 이것은 HTTP refresh token 흐름과 별개 — access token만 허용됨
        const newAccessToken = typeof msg.authToken === 'string' ? msg.authToken : null;
        if (!newAccessToken) {
            if (!this.isTokenExpired(extWs)) return true;
            refuseExpired(ws);
            return false;
        }

        const refreshed = await refreshWebSocketAuthentication(newAccessToken, log);
        if (!refreshed.userId) {
            ws.send(connectionErrorFrame(extWs._noticeLanguage, 'authRefreshFailed'));
            this.unregisterConnection(ws);
            ws.close(1008, 'refresh_auth_failed');
            return false;
        }

        if (extWs._authenticatedUserId && extWs._authenticatedUserId !== refreshed.userId) {
            ws.send(connectionErrorFrame(extWs._noticeLanguage, 'refreshUserMismatch'));
            this.unregisterConnection(ws);
            ws.close(1008, 'user_mismatch');
            return false;
        }

        extWs._authenticatedUserId = refreshed.userId;
        extWs._authenticatedUserRole = refreshed.userRole;
        extWs._authTokenExpiresAtMs = refreshed.tokenExpiresAtMs;
        extWs._authTokenIssuedAtMs = refreshed.tokenIssuedAtMs;
        extWs._authTokenJti = refreshed.tokenJti;
        extWs._authTokenFingerprint = refreshed.tokenFingerprint;
        extWs._authMethod = refreshed.authMethod;
        this.touchActivity(extWs);
        return true;
    }

    /**
     * AI 채팅 메시지를 처리합니다.
     * ChatRequestHandler를 통해 공통 로직(모델 해석, 세션 관리, DB 저장)을 재사용하고,
     * WebSocket 고유 기능(abort, 웹 검색 컨텍스트, 진행 콜백)을 추가합니다.
     * @param ws - WebSocket 클라이언트 인스턴스
     * @param msg - 채팅 메시지 데이터 (message, model, history 등)
     */
    private async handleChat(ws: WebSocket, msg: WSMessage): Promise<void> {
        const extWs = ws as ExtendedWebSocket;
        // 화면 언어 전환 — 웹은 다시 연결하지 않으므로 chat 의 uiLanguage 로 연결 단계 안내 언어를 맞춘다
        extWs._noticeLanguage = nextConnectionNoticeLanguage(extWs._noticeLanguage, msg.uiLanguage);
        await handleChatMessage(ws, msg, { cluster: this.cluster, extWs, logger: log });
    }

    /**
     * 🔒 Phase 2 보안 패치: WebSocket 핑/퐁 하트비트
     * 30초마다 모든 클라이언트에 ping을 보내고,
     * 응답이 없는 좀비 연결을 강제 종료합니다.
     */
    private startHeartbeat(): void {
        this.heartbeatInterval = setInterval(() => {
            // 🔒 Phase 3: 순회 중 삭제 방지 — 먼저 좀비 연결을 수집 후 일괄 처리
            const deadConnections = sweepHeartbeat(this.clients, (w: ExtendedWebSocket) => this.isTokenExpired(w) && !defersExpiry(w));

            // 수집된 좀비 연결 일괄 종료 (Set 순회 완료 후)
            for (const { ws, reason } of deadConnections) {
                const extWs = ws as ExtendedWebSocket;
                log.info(reason === 'token_expired'
                    ? '[WS] 인증 토큰 만료 → 연결 종료'
                    : `[WS] 하트비트 미응답 → 연결 종료: userId=${extWs._authenticatedUserId || 'anonymous'}`);
                // 진행 중 생성은 detach(유예 후 abort) — 이어받기 대상이 아니면 즉시 중단
                if (!getInFlightStreamRegistry().detach(extWs) && extWs._abortController) {
                    extWs._abortController.abort();
                    extWs._abortController = null;
                }
                this.unregisterConnection(ws);
                // 키가 만료된 브리지 연결은 사유를 실어 닫는다(앱이 만료를 알린다) — 그 밖은 종전대로 terminate
                if (!(reason === 'token_expired' && closeExpiredBridge(ws))) ws.terminate();
            }
        }, WEBSOCKET_TIMEOUTS.HEARTBEAT_INTERVAL_MS); // 30초 주기
        // Allow process to exit during tests — don't hold event loop
        if (this.heartbeatInterval && typeof this.heartbeatInterval === 'object' && 'unref' in this.heartbeatInterval) {
            (this.heartbeatInterval as NodeJS.Timeout).unref();
        }
    }

    private unregisterConnection(ws: WebSocket): void {
        this.clients.delete(ws);
        this.guard.unregisterUser(ws);
        // AnalyticsSystem 세션 종료 — 모든 종료 경로(정상 close·토큰 만료·rate limit)가 통과하는
        // 단일 지점. endSession 은 idempotent(!s.end 매칭)라 중복 호출도 안전.
        const analyticsSessionId = (ws as ExtendedWebSocket)._analyticsSessionId;
        if (analyticsSessionId) {
            getAnalyticsSystem().endSession(analyticsSessionId);
        }
    }

    private touchActivity(extWs: ExtendedWebSocket): void {
        extWs._lastActivityAtMs = Date.now();
    }

    private isTokenExpired(extWs: ExtendedWebSocket): boolean {
        if (!extWs._authTokenExpiresAtMs) {
            return false;
        }
        return extWs._authTokenExpiresAtMs <= Date.now();
    }

    private validateSessionOnMessage(ws: WebSocket): boolean {
        const extWs = ws as ExtendedWebSocket;

        if (this.isTokenExpired(extWs)) {
            if (defersExpiry(extWs)) return true;
            ws.send(connectionErrorFrame(extWs._noticeLanguage, 'tokenExpired'));
            this.unregisterConnection(ws);
            ws.close(1008, 'token_expired');
            return false;
        }

        if (extWs._authTokenExpiresAtMs) {
            const now = Date.now();
            const remainingMs = extWs._authTokenExpiresAtMs - now;
            if (remainingMs > 0 && remainingMs <= WS_LIMITS.AUTH_EXPIRY_WARNING_WINDOW_MS) {
                const warnedAt = extWs._lastExpiryWarningAtMs || 0;
                if (now - warnedAt > WS_LIMITS.AUTH_EXPIRY_WARNING_COOLDOWN_MS) {
                    ws.send(JSON.stringify({ type: 'token_warning', message: '인증 토큰이 곧 만료됩니다. refresh 메시지로 토큰을 갱신하세요.' }));
                    extWs._lastExpiryWarningAtMs = now;
                }
            }
        }

        return true;
    }

    /** 서버가 꺼지는 중이면 연결을 닫고 true — 만들던 답은 이 연결이 닫혀도 멈춰 저장된다 */
    private refuseWhenStopping(ws: WebSocket): boolean {
        if (!getInFlightStreamRegistry().stopping) return false;
        ws.close(1001, 'server_shutdown');
        return true;
    }

    /**
     * 하트비트·정리 타이머와 계정 폐기 구독을 멈춘다 — 연결을 다 정리한 뒤에 부른다
     */
    public stopHeartbeat(): void {
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = null;
        }
        this.guard.stopCleanup();
        this.unsubscribeAuthRevoked();
    }

    /**
     * 모든 연결된 클라이언트에 메시지를 브로드캐스트합니다.
     * OPEN 상태이며 backpressure 임계 미만인 클라이언트에만 전송합니다.
     *
     * Backpressure 정책:
     *  - bufferedAmount > THRESHOLD_BYTES: 송신 skip + slowClient 카운터 증가
     *  - 카운터가 TERMINATE_AFTER 초과: ws.terminate() 로 강제 종료
     *    (heartbeat 가 없는 dead connection 정리)
     *  - 정상 송신 시 카운터 리셋
     *
     * 이전 동작 (await/콜백 없는 단순 send) 은 슬로우 클라이언트가
     * 이벤트 루프와 Node 메모리를 점유하여 fast 클라이언트의 latency 까지 끌어올렸음.
     *
     * @param data - 전송할 JSON 직렬화 가능 데이터
     */
    public broadcast(data: Record<string, unknown>): void {
        broadcastWithBackpressure(this.unexpired(this.clients as Set<ExtendedWebSocket>), this.slowClientCounters, data);
    }

    /** 알림을 받을 연결 — 토큰이 만료됐으면(답을 만드는 중이라 닫기를 미룬 것도) 뺀다. 만들던 답은 그 연결로 바로 보내므로 여기를 지나지 않는다 */
    private unexpired(connections: Iterable<ExtendedWebSocket>): ExtendedWebSocket[] {
        return [...connections].filter((c) => !this.isTokenExpired(c));
    }

    /** 관리자 연결에만 backpressure 정책으로 전송한다(인증 보강, 2026-11-08 점검). */
    private broadcastToAdmins(data: Record<string, unknown>): void {
        sendToConnections(selectAdminConnections(this.unexpired(this.clients as Set<ExtendedWebSocket>)), data, this.slowClientCounters);
    }

    /**
     * EventBus 의 에이전트 작업 진행 이벤트를 구독해 owner user 의 ws 로 relay.
     * ⚠️ 생성자에서 1회만 호출 (단일 인스턴스). per-connection 구독 금지 — 리스너 누수 방지.
     * AgentTaskService 는 ws 를 모르고 emit 만 하므로 실행은 소켓과 완전히 분리된다.
     */
    private subscribeAgentTaskEvents(): void {
        getEventBus().on(AGENT_TASK_PROGRESS, (ev: AgentTaskProgressEvent) => {
            this.sendToUser(ev.userId, sequenceAgentTaskProgress(ev));
        });
    }

    /**
     * 특정 user 의 모든 활성 ws 연결에 메시지 전송 (진행상황 relay — 작업을 볼 수 없는 스코프의 API 키 연결은 뺀다).
     * 연결이 없으면 no-op — 발행자는 누가 듣는지 신경 쓰지 않는다 (순수 read-overlay).
     */
    public sendToUser(userId: string, data: Record<string, unknown>): void {
        if (!userId) return;
        const connections = this.unexpired(this.guard.getUserConnections(userId) as Set<ExtendedWebSocket>).filter((c) => connectionHasScope(c, API_KEY_ACCESS.agentTasks));
        if (connections.length === 0) return;
        sendToConnections(connections, data, this.slowClientCounters);
    }
}
