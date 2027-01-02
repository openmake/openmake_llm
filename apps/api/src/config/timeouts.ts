/**
 * ============================================================
 * 타임아웃 및 주기 상수 중앙 관리
 * ============================================================
 * setTimeout, setInterval, 스크래핑 타임아웃, 정리 주기,
 * 서킷 브레이커 관련 시간 값을 정의합니다.
 *
 * @module config/timeouts
 */

// ============================================
// LLM / Agent 타임아웃
// ============================================

/**
 * 전역 LLM_TIMEOUT(LLMClient SDK 요청 타임아웃) 허용 상한 (ms) — 긴 문맥 추론 기준 20분.
 * env.schema.ts·env-validate.ts 검증과 llm/llm-fetch.ts 전송 상한이 함께 참조한다.
 */
export const LLM_TIMEOUT_MAX_MS = 1_200_000;

/** 0 을 "끔" 으로 살리는 ms env 읽기 — 비었거나 숫자가 아니거나 음수면 기본값. */
function readNonNegativeMs(raw: string | undefined, fallback: number): number {
    if (raw === undefined || raw.trim() === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * LLM 호출 및 에이전트 관련 타임아웃
 */
export const LLM_TIMEOUTS = {
    /** 외부 키 검증의 1토큰 확인 호출 상한 (ms). 넘으면 "키 문제 아님"으로 본다. EXTERNAL_KEY_PING_TIMEOUT_MS */
    CREDENTIAL_PING_TIMEOUT_MS: parseInt(process.env.EXTERNAL_KEY_PING_TIMEOUT_MS || '15000', 10),
    /** Deep Research 개별 스크래핑 타임아웃 (ms) */
    SCRAPE_TIMEOUT_MS: 15000,
    /** 웹 스크래핑 기본 요청 타임아웃 (ms) */
    WEB_SCRAPE_TIMEOUT_MS: 30000,
    /** LLM 기반 쿼리 분류기 타임아웃 (ms) */
    CLASSIFIER_TIMEOUT_MS: 10000,
    /** fire-and-forget 메모리 추출 LLM 호출 타임아웃 (ms) */
    MEMORY_EXTRACTION_TIMEOUT_MS: 30000,
    /** 웹 검색 프로바이더 개별 fetch 타임아웃 (ms) — timeout 부재 시 Promise.all 무한 hang 방지. env override: WEB_SEARCH_FETCH_TIMEOUT_MS */
    WEB_SEARCH_FETCH_TIMEOUT_MS: Number(process.env.WEB_SEARCH_FETCH_TIMEOUT_MS) || 12000,
    /**
     * Fast-fail(TTFT race) 대형 프롬프트 prefill 보정: 입력 1k 토큰 추정치당 가산 시간 (ms).
     * vLLM 은 prefill 완료 후에야 첫 SSE 청크를 보내므로, 고정 fast-fail 은 대형 첨부(수만 토큰)의
     * 정상 prefill 을 죽인다. env override: LLM_FAST_FAIL_PREFILL_MS_PER_1K_TOKENS
     */
    FAST_FAIL_PREFILL_MS_PER_1K_TOKENS: Number(process.env.LLM_FAST_FAIL_PREFILL_MS_PER_1K_TOKENS) || 1000,
    /** Fast-fail 유효 타임아웃 상한 (ms) — 전역 LLM_TIMEOUT(기본 120000)과 정렬. env override: LLM_FAST_FAIL_MAX_MS */
    FAST_FAIL_MAX_MS: Number(process.env.LLM_FAST_FAIL_MAX_MS) || 120000,
    /**
     * 외부 provider 스트리밍 채팅: 요청 전송부터 첫 SSE 청크(내용 무관)까지 상한 (ms). 0 = 끔.
     * SDK·전송층에 앱 시한이 없어 upstream 이 조용하면 300초까지 무표시로 기다리던 구멍(2026-11-16 운영 gemini-3.8-flash)을 막는다.
     * env override: EXTERNAL_LLM_FIRST_CHUNK_TIMEOUT_MS
     */
    EXTERNAL_FIRST_CHUNK_TIMEOUT_MS: readNonNegativeMs(process.env.EXTERNAL_LLM_FIRST_CHUNK_TIMEOUT_MS, 120000),
    /** 외부 provider 스트리밍 채팅: 첫 청크 뒤 청크 사이 유휴 상한 (ms). 0 = 끔. env override: EXTERNAL_LLM_STREAM_IDLE_TIMEOUT_MS */
    EXTERNAL_STREAM_IDLE_TIMEOUT_MS: readNonNegativeMs(process.env.EXTERNAL_LLM_STREAM_IDLE_TIMEOUT_MS, 120000),
    /**
     * 내부 모델 스트리밍 채팅: 첫 청크까지 상한 (ms) — 입력 1k 토큰마다 FAST_FAIL_PREFILL_MS_PER_1K_TOKENS 를 더한다. 0 = 끔.
     * fast-fail 이 걸리는 첫 시도는 그것이 대신하고, 다른 모델로 다시 부른 시도와 fast-fail 을 끈 구성에 쓴다. env override: LLM_STREAM_FIRST_CHUNK_TIMEOUT_MS
     */
    STREAM_FIRST_CHUNK_TIMEOUT_MS: readNonNegativeMs(process.env.LLM_STREAM_FIRST_CHUNK_TIMEOUT_MS, 120000),
    /** 흘려 받는 모델 호출의 중간 기록 간격 (ms) — 이만큼 지난 뒤 처음 온 조각에서 받은 양을 적는다 */
    STREAM_REPORT_INTERVAL_MS: 2 * 60 * 1000,
    /**
     * 내부 모델 스트리밍 채팅: 첫 청크 뒤 청크 사이 유휴 상한 (ms). 0 = 끔. 에이전트 작업의 TURN_STREAM_IDLE_MS 와 같은 값이다 —
     * 추론과 도구 인자도 청크로 오며, 5,145토큰을 쓰는 290초 동안 간격은 4초 미만이었다(2026-10-05 실측). env override: LLM_STREAM_IDLE_TIMEOUT_MS
     */
    STREAM_IDLE_TIMEOUT_MS: readNonNegativeMs(process.env.LLM_STREAM_IDLE_TIMEOUT_MS, 60000),
    /** 관리자 게이트웨이 모델 상태 카드의 `/model/info` 조회 타임아웃 (ms) — 느리면 카드가 실패 사유를 보인다 */
    GATEWAY_MODEL_STATUS_TIMEOUT_MS: Number(process.env.LLM_GATEWAY_MODEL_STATUS_TIMEOUT_MS) || 5000,
    /**
     * Deep Research 최종 보고서 생성 타임아웃 (ms).
     *
     * 보고서 프롬프트는 분석 3000~5000 words 를 요구하는 **의도된 장문**이라
     * 로컬 retired-chat-model 에서 29,000자(≈15K 토큰) · 1,615초가 실측된다(2026-09-13 라이브).
     * 900000(15분)은 이 설계와 맞지 않았고, 그동안 드러나지 않은 이유는 호출부가 `signal` 을 넘기지
     * 않아 **타임아웃이 실제로 작동하지 않았기** 때문이다(SDK timeout 은 스트리밍 시작 후 해제됨).
     * signal 배선과 함께 실측 위로 올린다 — 이 값은 stall 상한이며 정상 경로에선 닿지 않는다.
     * env override: REPORT_GENERATION_TIMEOUT_MS
     */
    REPORT_GENERATION_TIMEOUT_MS: Number(process.env.REPORT_GENERATION_TIMEOUT_MS) || 2400000,
} as const;

// ============================================
// DB 연결 풀 타임아웃
// ============================================

/**
 * PostgreSQL 연결 풀 타임아웃 설정
 * unified-database.ts에서 참조
 */
export const DB_POOL_TIMEOUTS = {
    /** SQL statement 타임아웃 (ms) */
    STATEMENT_TIMEOUT_MS: Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 30000,
    /** 유휴 클라이언트 타임아웃 (ms) */
    IDLE_TIMEOUT_MS: Number(process.env.DB_IDLE_TIMEOUT_MS) || 30000,
    /** 연결 획득 타임아웃 (ms) */
    CONNECTION_TIMEOUT_MS: Number(process.env.DB_CONNECTION_TIMEOUT_MS) || 10000,
    /** 헬스체크 ping 타임아웃 (ms) */
    HEALTH_PING_TIMEOUT_MS: Number(process.env.DB_HEALTH_PING_TIMEOUT_MS) || 2000,
} as const;

// ============================================
// 정리(Cleanup) 주기
// ============================================

/**
 * 백그라운드 정리 스케줄러 주기
 */
export const CLEANUP_INTERVALS = {
    /** 문서 스토어 정리 주기 (ms) — 10분 */
    DOCUMENT_STORE_MS: 10 * 60 * 1000,
    /** Deep Research 세션 정리 대기 (ms) — 5분 */
    RESEARCH_SESSION_MS: 5 * 60 * 1000,
    /** Analytics 세션 정리 주기 (ms) — 1시간 */
    ANALYTICS_SESSION_MS: 60 * 60 * 1000,
    /** 토큰 정리 초기 지연 (ms) — 5초 */
    TOKEN_CLEANUP_DELAY_MS: 5 * 1000,
    /** 토큰 정리 반복 주기 (ms) — 1시간 */
    TOKEN_CLEANUP_INTERVAL_MS: 60 * 60 * 1000,
    /** 유지보수 스윕 공통 주기 (ms) — 6시간 (task-sandbox workspace·업로드 보존·아티팩트 실행 TTL) */
    MAINTENANCE_SWEEP_MS: 6 * 60 * 60 * 1000,
    /** 다른 프로세스가 바꾼 관리자 설정을 확인하는 주기 (ms) — 30초 */
    SETTINGS_FOLLOW_MS: 30 * 1000,
} as const;

/**
 * 푸시 알림 (APNs) 관련 시간 값
 * services/NativePushService.ts에서 참조
 */
export const PUSH_TIMEOUTS = {
    /** APNs provider JWT 재사용 창 (ms) — Apple 유효기간 상한 60분에서 10분 버퍼를 둔 50분 */
    APNS_TOKEN_REFRESH_WINDOW_MS: 50 * 60 * 1000,
} as const;

// ============================================
// 모니터링 임계값
// ============================================

/**
 * 알림 시스템 기본 임계값
 */
export const ALERT_THRESHOLDS = {
    /** 응답 시간 경고 임계값 (ms) */
    RESPONSE_TIME_MS: 5000,
    /** 에러율 경고 임계값 (%) */
    ERROR_RATE_DEGRADED_PERCENT: 5,
    /** Analytics 24시간 윈도우 (ms) */
    ANALYTICS_24H_MS: 24 * 60 * 60 * 1000,
} as const;

// ============================================
// WebSocket 타임아웃
// ============================================

/**
 * WebSocket 연결 관련 타임아웃
 */
export const WEBSOCKET_TIMEOUTS = {
    /** 하트비트 주기 (ms) — 30초 */
    HEARTBEAT_INTERVAL_MS: 30000,
    /**
     * 소켓이 끊긴 뒤 진행 중 생성을 유지하는 유예 (ms) — 기본 5분.
     * 탭 백그라운드·앱 전환으로 끊긴 클라이언트가 이 안에 `resume` 하면 이어받고, 없으면 abort.
     */
    STREAM_DETACH_GRACE_MS: Number(process.env.WS_STREAM_DETACH_GRACE_MS) || 5 * 60 * 1000,
    /** 서버가 꺼질 때 멈춘 답이 저장되기를 기다리는 상한 (ms) */
    STREAM_STOP_WAIT_MS: 3000,
    /** detach 상태에서 생성이 끝났을 때 결과 스냅샷을 보관하는 시간 (ms) — 늦은 재연결용, 기본 2분 */
    STREAM_RESULT_RETENTION_MS: Number(process.env.WS_STREAM_RESULT_RETENTION_MS) || 2 * 60 * 1000,
} as const;

// ============================================
// WebSocket 연결 제한
// ============================================

/**
 * WebSocket 연결 수, 속도 제한, 인증 관련 상수
 * sockets/handler.ts에서 참조
 */
export const WS_LIMITS = {
    /**
     * WebSocket 프레임 최대 페이로드 (bytes). ws 는 maxPayload>0 일 때만 프레임 단위로 검사한다.
     * 기본 128MB — 거대 프레임이 char 검사(MAX_MESSAGE_CHARS, 64MB) 이전에 서버 메모리를
     * 무제한 점유하는 OOM/DoS 를 ws 계층에서 1차 차단한다. base64 첨부(1 byte/char)가 64MB char
     * 한도를 통과할 때의 바이트 크기를 넉넉히 상회하므로 정상 첨부는 거부되지 않는다.
     * 무제한이 필요하면 WS_MAX_PAYLOAD_BYTES=0, 다른 상한은 바이트 수로 재설정한다.
     */
    MAX_PAYLOAD_BYTES: process.env.WS_MAX_PAYLOAD_BYTES !== undefined ? Number(process.env.WS_MAX_PAYLOAD_BYTES) : 128 * 1024 * 1024,
    /**
     * 단일 메시지 문자열 최대 길이(chars). MAX_PAYLOAD_BYTES(0=무제한 sentinel)와 별개로,
     * 메시지 핸들러가 raw.length 로 거대 텍스트 프레임을 즉시 거부하는 가드.
     * 주의: raw 는 message+files+images(base64) 전체 JSON payload 이므로, 파일/이미지 첨부
     * 용량이 이 값에 합산된다. 첨부 제한 완화를 위해 기본 64MB(chars). base64 이미지 수 MB·
     * 대용량 텍스트 첨부를 수용한다(최종 컨텍스트 적합화는 LLMClient context-fit 안전망이 담당).
     */
    MAX_MESSAGE_CHARS: parseInt(process.env.WS_MAX_MESSAGE_CHARS || String(64 * 1024 * 1024), 10),
    /** detach 된 스트림이 재생용으로 쌓아 두는 비-토큰 이벤트 버퍼 상한 (bytes) — 기본 4MB */
    DETACHED_STREAM_BUFFER_MAX_BYTES: Number(process.env.WS_DETACHED_STREAM_BUFFER_MAX_BYTES) || 4 * 1024 * 1024,
    /**
     * 스트림 이벤트 링버퍼 개수 상한(F19.11) — 비-토큰 이벤트를 attached 중에도 남겨 `resume{afterSeq}` 차등 재생에 쓴다.
     * 바이트 상한은 DETACHED_STREAM_BUFFER_MAX_BYTES 공유. 0 이면 detach 동안만 쌓는 종전 동작(롤백 스위치).
     */
    STREAM_EVENT_RING_MAX: process.env.WS_STREAM_EVENT_RING_MAX !== undefined && process.env.WS_STREAM_EVENT_RING_MAX !== ''
        ? Math.max(0, Number(process.env.WS_STREAM_EVENT_RING_MAX) || 0) : 2000,
    /** 인증 완료 전(연결 콜백의 await 구간) 도착한 프레임을 모아 두는 개수 상한 — 정상 첫 프레임은 hello 처럼 작다 */
    EARLY_BUFFER_MAX_FRAMES: Number(process.env.WS_EARLY_BUFFER_MAX_FRAMES) || 8,
    /** 같은 버퍼의 총 바이트 상한 — 기본 1MB. 인증 전 연결이 메모리를 점유하지 못하게 막는다 */
    EARLY_BUFFER_MAX_BYTES: Number(process.env.WS_EARLY_BUFFER_MAX_BYTES) || 1024 * 1024,
    /** 사용자당 최대 동시 WebSocket 연결 수 */
    MAX_CONNECTIONS_PER_USER: Number(process.env.WS_MAX_CONNECTIONS_PER_USER) || 5,
    /** 연결 속도 제한 윈도우 (ms) — 기본 60초 */
    CONNECTION_RATE_WINDOW_MS: Number(process.env.WS_CONNECTION_RATE_WINDOW_MS) || 60 * 1000,
    /** IP당 윈도우 내 최대 연결 시도 수 */
    CONNECTION_RATE_MAX_PER_IP: Number(process.env.WS_CONNECTION_RATE_MAX_PER_IP) || 30,
    /** 사용자당 윈도우 내 최대 연결 시도 수 */
    CONNECTION_RATE_MAX_PER_USER: Number(process.env.WS_CONNECTION_RATE_MAX_PER_USER) || 15,
    /** 인증 토큰 만료 경고 윈도우 (ms) — 기본 2분 */
    AUTH_EXPIRY_WARNING_WINDOW_MS: Number(process.env.WS_AUTH_EXPIRY_WARNING_WINDOW_MS) || 2 * 60 * 1000,
    /** 토큰 만료 경고 중복 방지 쿨다운 (ms) — 기본 60초 */
    AUTH_EXPIRY_WARNING_COOLDOWN_MS: Number(process.env.WS_AUTH_EXPIRY_WARNING_COOLDOWN_MS) || 60 * 1000,
    /** 메시지 빈도 제한 윈도우 (ms) — 기본 10초 */
    MESSAGE_RATE_WINDOW_MS: Number(process.env.WS_MESSAGE_RATE_WINDOW_MS) || 10 * 1000,
    /** 윈도우 내 최대 메시지 수 — 기본 30개 */
    MESSAGE_RATE_MAX_PER_WINDOW: Number(process.env.WS_MESSAGE_RATE_MAX_PER_WINDOW) || 30,
    /**
     * Backpressure 임계 (bytes). bufferedAmount 가 이 값을 초과한 클라이언트는
     * broadcast 시 skip 됨 — 슬로우 클라이언트가 이벤트 루프/메모리 점유 방지.
     * 기본 1MB — 일반 cluster_event 메시지 (~수 KB) 수십 개가 큐에 쌓인 수준.
     */
    BROADCAST_BACKPRESSURE_THRESHOLD_BYTES: Number(process.env.WS_BROADCAST_BACKPRESSURE_THRESHOLD_BYTES) || 1 * 1024 * 1024,
    /**
     * 위 임계를 N회 연속 초과한 클라이언트는 강제 종료 (terminate). 0 = 종료 안 함.
     * 기본 5회 — 일시적 네트워크 spike 는 허용, 만성적 stall 은 정리.
     */
    BROADCAST_BACKPRESSURE_TERMINATE_AFTER: Number(process.env.WS_BROADCAST_BACKPRESSURE_TERMINATE_AFTER) || 5,
    /**
     * 채팅 스트림 송신 백프레셔 임계 (bytes). 스트림을 받는 소켓의 bufferedAmount 가 이 값을 넘으면
     * 그 소켓을 끊고 스트림은 detach 한다 — 생성은 유예(STREAM_DETACH_GRACE_MS) 동안 이어지고 재연결 시
     * 스냅샷으로 잇는다. 느린 클라이언트 하나가 서버 메모리를 계속 차지하는 것을 막는다.
     * 기본 8MB — 토큰 프레임(수백 B)이 수만 개 밀린 수준이라 정상 클라이언트는 닿지 않는다. 0 이면 검사 안 함(롤백).
     */
    STREAM_BACKPRESSURE_THRESHOLD_BYTES: process.env.WS_STREAM_BACKPRESSURE_THRESHOLD_BYTES !== undefined && process.env.WS_STREAM_BACKPRESSURE_THRESHOLD_BYTES !== ''
        ? Math.max(0, Number(process.env.WS_STREAM_BACKPRESSURE_THRESHOLD_BYTES) || 0) : 8 * 1024 * 1024,
    /** artifact_chunk 스트리밍 throttle 윈도우(ms) — 토큰 단위 delta 를 합쳐 메시지 폭주 방지. */
    ARTIFACT_CHUNK_FLUSH_MS: parseInt(process.env.WS_ARTIFACT_CHUNK_FLUSH_MS || '50', 10),
} as const;

// ============================================
// MCP 외부 도구 실행 제한
// ============================================

export const MCP_EXTERNAL_TOOL_LIMITS = {
    /** 외부 도구 실행 타임아웃 (ms) — 30초 */
    EXECUTION_TIMEOUT_MS: Number(process.env.MCP_EXTERNAL_TOOL_TIMEOUT_MS) || 30_000,
    /** 외부 도구 출력 최대 크기 (bytes) — 1MB */
    MAX_OUTPUT_SIZE: Number(process.env.MCP_EXTERNAL_TOOL_MAX_OUTPUT_SIZE) || 1024 * 1024,
    /** stdio MCP 자식 stderr 보관 끝부분 (자) — 예기치 않은 종료 사유로 로그·instance 이력에 남긴다 */
    STDERR_TAIL_MAX_CHARS: Number(process.env.MCP_EXTERNAL_STDERR_TAIL_MAX_CHARS) || 2000,
    /** 기본 post 훅(audit-timing)이 경고를 남기는 도구 호출 소요 시간(ms) — MCP_SLOW_TOOL_WARN_MS */
    SLOW_TOOL_WARN_MS: Number(process.env.MCP_SLOW_TOOL_WARN_MS) || 15_000,
} as const;

/**
 * 사용자 MCP 풀 유휴 회수 (2026-10-23 R6).
 *
 * 채팅도 진행 중 작업도 없고 마지막 활동(connect·도구 호출)이 TTL 을 넘긴 사용자의 풀(per_session 포함)을
 * 닫는다 — 로그아웃 없이 떠난 사용자의 자식 프로세스가 무기한 남던 누수를 막는다. 다음 채팅·작업의
 * ensureUserServers 가 멱등으로 다시 띄우는 것은 자동 실행(auto_spawn) 서버뿐이다 — 수동 [연결] 서버는 사용자가
 * 다시 연결해야 하고, 회수 뒤 다시 뜰 때까지 설정 화면 목록에는 '연결 끊김'으로 보인다.
 * 모든 환경에서 기본 ON(30분), 0 이면 끈다.
 */
export const USER_POOL_IDLE_TTL_MS = parseInt(process.env.MCP_USER_POOL_IDLE_TTL_MS || '1800000', 10);
/** 유휴 회수 스윕 주기(ms) */
export const USER_POOL_IDLE_SWEEP_MS = 60_000;

/** 채팅 턴이 도구 목록을 만들기 전에 사용자 서버가 뜨기를 기다리는 상한(ms) — 띄우기를 시작한 때부터 잰다. 0 이면 기다리지 않는다. */
export const MCP_CHAT_START_WAIT_MS = parseInt(process.env.MCP_CHAT_START_WAIT_MS || '5000', 10);

/**
 * 전역 MCP 서버 자동 재연결 (2026-09-30).
 *
 * 재부팅 직후 앱이 Docker 보다 먼저 떠서, 부팅 때 붙은 전역 서버(샌드박스 컨테이너)가 Docker 재기동과
 * 함께 끊긴 뒤 다시 붙지 않았다 — 유저풀은 LifecycleSupervisor 가 다시 띄우지만 전역 registry 엔
 * 복구 경로가 없었다. 부팅 연결 실패·예기치 않은 종료 모두 지수 백오프로 재시도한다.
 * MAX_ATTEMPTS=0 이면 끈다. STABLE_MS 이상 붙어 있던 연결이 끊기면 시도 횟수를 초기화한다
 * (open-design 처럼 유휴 종료하는 서버가 상한에 누적되지 않게, 곧바로 죽는 서버는 상한에서 멈춘다).
 */
export const MCP_GLOBAL_RECONNECT = {
    BASE_DELAY_MS: parseInt(process.env.MCP_GLOBAL_RECONNECT_BASE_DELAY_MS || '5000', 10),
    MAX_DELAY_MS: parseInt(process.env.MCP_GLOBAL_RECONNECT_MAX_DELAY_MS || '60000', 10),
    MAX_ATTEMPTS: parseInt(process.env.MCP_GLOBAL_RECONNECT_MAX_ATTEMPTS || '10', 10),
    STABLE_MS: parseInt(process.env.MCP_GLOBAL_RECONNECT_STABLE_MS || '60000', 10),
} as const;

/** 수동 연결 요청이 시작을 기다리는 시간(ms) — 넘으면 202 로 답하고 시작은 이어진다. 0 이면 끝까지 기다린다 */
export const MCP_CONNECT_REQUEST_WAIT_MS = parseInt(process.env.MCP_CONNECT_REQUEST_WAIT_MS || '20000', 10);

/**
 * HTTP 서버 keep-alive (2026-08-27 운영 실측).
 *
 * Node 의 기본 keepAliveTimeout 은 5초라, Caddy(리버스 프록시)가 풀에 둔 유휴 업스트림 커넥션을
 * Node 가 먼저 닫아 버리면 다음 요청이 `ERR_CONNECTION_CLOSED` 로 실패한다 — 브라우저에서
 * 30초 주기 배지 폴링의 두 번째 배치가 매번 실패하던 원인. 프록시의 유휴 상한(Caddy 기본 90초)
 * 보다 길게 잡아 "닫는 쪽은 항상 프록시" 가 되게 한다. headersTimeout 은 이보다 커야 한다(Node 규칙).
 */
export const HTTP_SERVER_TIMEOUTS = {
    KEEP_ALIVE_MS: parseInt(process.env.HTTP_KEEP_ALIVE_TIMEOUT_MS || '100000', 10),
    HEADERS_MS: parseInt(process.env.HTTP_HEADERS_TIMEOUT_MS || '101000', 10),
} as const;

/** SSE 응답이 이만큼 조용하면 주석 줄을 보낸다(utils/sse-keep-alive). 앞단 프록시의 유휴 상한(Next 120초·Cloudflare 125초)보다 충분히 짧게. */
export const SSE_KEEP_ALIVE = { IDLE_MS: 15_000 } as const;
