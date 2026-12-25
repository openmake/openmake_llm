/**
 * ============================================================
 * 레이트 리미터 설정 중앙 관리
 * ============================================================
 * 각 API 영역별 레이트 리밋 수치를 정의합니다.
 * 환경변수로 오버라이드할 수 있습니다.
 *
 * @module config/rate-limits
 */

import { boolEnvDefault } from './secure-defaults';

// ============================================
// 공통 윈도우 크기
// ============================================

/** 15분 윈도우 (ms) */
const WINDOW_15M = 15 * 60 * 1000;
/** 1분 윈도우 (ms) */
const WINDOW_1M = 60 * 1000;

// ============================================
// 레이트 리밋 프리셋
// ============================================

/**
 * 일반 API 레이트 리밋
 */
export const RL_GENERAL = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_GENERAL_IP) || 100,
    // 로그인 사용자 예산. 웹은 화면 로드마다 ~20건 + 열린 탭마다 배지 폴링 ~8건/분을 쓰므로
    // 200 이면 탭 두세 개로 소진돼 설정 조회가 429 로 실패하고 빈 화면(기본값)이 보였다.
    userLimit: Number(process.env.RL_GENERAL_USER) || 1000,
    chatLimit: Number(process.env.RL_GENERAL_CHAT) || 60,
    chatStreamLimit: Number(process.env.RL_GENERAL_CHAT_STREAM) || 40,
    researchLimit: Number(process.env.RL_GENERAL_RESEARCH) || 15,
    uploadLimit: Number(process.env.RL_GENERAL_UPLOAD) || 25,
} as const;

/**
 * 인증 관련 레이트 리밋
 */
export const RL_AUTH = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_AUTH_IP) || 500,
    providersLimit: Number(process.env.RL_AUTH_PROVIDERS) || 500,
    loginLimit: Number(process.env.RL_AUTH_LOGIN) || 8,
    registerLimit: Number(process.env.RL_AUTH_REGISTER) || 6,
} as const;

/**
 * 로그인 확인(GET /api/auth/me) 레이트 리밋 — 사용자 몫과, 로그인한 적 없는 요청이 나눠 쓰는 주소 몫. 액세스 토큰이 만료됐어도 서명이 맞는
 * refresh 쿠키가 있으면 사용자(와 주소)로 센다(middlewares/auth-me-limiter).
 */
export const RL_AUTH_ME = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_AUTH_ME_IP) || 500,
    userLimit: Number(process.env.RL_AUTH_ME) || 200,
} as const;

/**
 * 토큰 갱신(POST /api/auth/refresh) 레이트 리밋(보안 점검 H-1) — 한 사람이 한 주소에서 부르는 횟수다. 정상 클라이언트는 액세스
 * 토큰(15분)이 만료될 때만 부르고 탭끼리는 잠금으로 한 번만 부르므로, 세션 상한(5개)이 한 주소에 모두 있어도 창마다 열 번 안팎이다.
 * 서명이 맞는 refresh 가 없는 요청은 주소로만 센다(같은 공유기 뒤의 만료된 화면들이 나눠 쓰므로 넉넉하게).
 */
export const RL_AUTH_REFRESH = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_AUTH_REFRESH_IP) || 300,
    userLimit: Number(process.env.RL_AUTH_REFRESH_USER) || 60,
} as const;

/**
 * 로그인 실패 계정 잠금(W3 S7) — IP 가 아닌 계정 단위. 연속 THRESHOLD 회 틀리면 LOCK_MS 동안 로그인 거부.
 * 기본 ON, NODE_ENV 가 development·test 일 때만 기본 OFF —`AUTH_LOCKOUT_ENABLED=true|false` 로 명시 가능.
 */
export const AUTH_LOCKOUT = {
    ENABLED: boolEnvDefault(process.env.AUTH_LOCKOUT_ENABLED, true),
    THRESHOLD: Number(process.env.AUTH_LOCKOUT_THRESHOLD) || 10,
    LOCK_MS: Number(process.env.AUTH_LOCKOUT_MS) || 15 * 60_000,
} as const;

/**
 * 채팅 API 레이트 리밋
 */
export const RL_CHAT = {
    windowMs: WINDOW_1M,
    ipLimit: Number(process.env.RL_CHAT_IP) || 30,
    userLimit: Number(process.env.RL_CHAT_USER) || 45,
    streamLimit: Number(process.env.RL_CHAT_STREAM) || 20,
    chatLimit: Number(process.env.RL_CHAT_CHAT) || 30,
} as const;

/**
 * 채팅 읽기 — `/api/chat/*` 의 GET·HEAD(대화 목록·폴더·메시지·대기 중인 승인 등). 화면 한 쪽을 열 때마다 세 건쯤 나가
 * 채팅 예산(RL_CHAT)과 함께 세면 화면을 빨리 넘기기만 해도 전송이 429 로 막힌다. 모델을 부르지 않는 DB 조회라 넉넉하게 둔다.
 */
export const RL_CHAT_READ = {
    windowMs: WINDOW_1M,
    ipLimit: Number(process.env.RL_CHAT_READ_IP) || 120,
    userLimit: Number(process.env.RL_CHAT_READ_USER) || 300,
} as const;

/**
 * 익명 대화 이어받기(`POST /api/chat/sessions/claim`) — 웹이 로그인한 화면을 불러올 때마다 한 번 부른다. 전송(RL_CHAT)과 따로 센다.
 * 남의 익명 대화 id 를 대입해 보는 것을 막는 한도이기도 해 읽기(RL_CHAT_READ)보다 낮게 둔다. 비로그인은 어차피 401 이라 더 낮다.
 */
export const RL_SESSION_CLAIM = {
    windowMs: WINDOW_1M,
    ipLimit: Number(process.env.RL_SESSION_CLAIM_IP) || 30,
    userLimit: Number(process.env.RL_SESSION_CLAIM_USER) || 60,
} as const;

/**
 * 메시지 첨부 이미지 받기(225 — `GET /api/chat/sessions/:sid/messages/:mid/images/:n`). 다시 연 대화의 썸네일이라 한 화면에서
 * 수십 건이 한꺼번에 나간다 — 채팅 예산(RL_CHAT)에서 빼고 따로 센다(썸네일 때문에 채팅 전송이 429 로 막히지 않게).
 * 이미지는 로그인 사용자 대화에만 있어 IP 예산(비로그인 — 어차피 403)은 작게 둔다.
 */
export const RL_MESSAGE_IMAGES = {
    windowMs: WINDOW_1M,
    ipLimit: Number(process.env.RL_MESSAGE_IMAGES_IP) || 60,
    userLimit: Number(process.env.RL_MESSAGE_IMAGES_USER) || 600,
} as const;

/**
 * Research API 레이트 리밋.
 *
 * ipLimit/userLimit 은 endpointRules 에 안 걸리는 요청(주로 **GET 히스토리 조회** —
 * 세션 목록/상세/스텝)의 기본 한도다. 조회는 빈번(페이지 진입·세션 클릭마다 호출)하므로
 * 관대하게 둔다. 비용 높은 **실행(POST)** 은 researchLimit/deepLimit(endpointRules)로 별도 제한.
 * (구 ip=10/user=15/15분은 조회까지 묶어, 세션 몇 번만 클릭해도 429 → 히스토리가 사라졌다.)
 */
export const RL_RESEARCH = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_RESEARCH_IP) || 60,
    userLimit: Number(process.env.RL_RESEARCH_USER) || 120,
    researchLimit: Number(process.env.RL_RESEARCH_RESEARCH) || 10,
    deepLimit: Number(process.env.RL_RESEARCH_DEEP) || 6,
} as const;

/**
 * 에이전트 작업 레이트 리밋 (Docker 샌드박스 spawn + LLM 루프 — 비용 최상급).
 *
 * ipLimit/userLimit 은 endpointRules 미매칭 요청(HITL 승인·resume 등 액션)의 기본 한도.
 * 생성(POST /api/agent-tasks)만 createLimit 으로 보수적으로 별도 제한한다.
 * GET/HEAD(목록·상세 폴링)는 리미터 제외 — 프론트 진행 폴링이 빈번해 묶으면 429 로
 * 진행 표시가 죽는다(research 리미터와 동일 정책).
 *
 * createLimit(15분 10건)은 **사용자(액터)별** 예산이다 — 같은 사무실 IP 를 쓰는 사용자끼리 나눠 쓰지 않으므로
 * 사용자 수(100명)와 무관하다(2026-10-05 검토). 사용자당 동시 실행이 1건(AGENT_TASK_QUEUE_USER_MAX)이고 작업 하나가
 * 보통 1분 이상이라 한 사람이 15분에 실제로 끝낼 수 있는 양과 비슷하다. 올리면 전역 동시 2건인 대기열만 길어진다
 * (100명 × 10건 = 15분에 최대 1000건 유입). 연속 시험처럼 더 필요하면 RL_AGENT_TASK_CREATE 로 조정한다.
 */
export const RL_AGENT_TASK = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_AGENT_TASK_IP) || 60,
    userLimit: Number(process.env.RL_AGENT_TASK_USER) || 120,
    createLimit: Number(process.env.RL_AGENT_TASK_CREATE) || 10,
} as const;

/**
 * 공유 브라우저 넘겨받기 — 조작(입력)은 작업 예산과 나눠 쓰면 몇 분 만에 막히므로 전용 예산을 둔다.
 * 입력은 사용자·작업당 1초, 그 밖의 쓰기(넘겨받기·돌려주기)는 사용자당 1분 기준이다.
 */
export const RL_BROWSER_SESSION_INPUT = {
    windowMs: 1000,
    limit: Number(process.env.RL_BROWSER_SESSION_INPUT) || 20,
} as const;
export const RL_BROWSER_SESSION_WRITE = {
    windowMs: 60_000,
    limit: Number(process.env.RL_BROWSER_SESSION_WRITE) || 60,
} as const;

/** `/api/agent-tasks` 아래에서 본 넘겨받기 경로 — 에이전트 작업 예산에서 뺀다(전용 예산을 쓴다) */
export const BROWSER_SESSION_PATH = /^\/[^/]+\/browser-session(?:\/|$)/;

/**
 * 대용량 업로드 레이트 리밋
 */
export const RL_UPLOAD = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_UPLOAD_IP) || 20,
    userLimit: Number(process.env.RL_UPLOAD_USER) || 30,
    uploadLimit: Number(process.env.RL_UPLOAD_UPLOAD) || 20,
} as const;

/**
 * 청크 업로드 레이트 리밋 — 파일 하나가 청크 수십 개(예: 1GB = 32MB×32)로 쪼개져
 * 오므로 일반 업로드보다 훨씬 높은 요청 수를 허용해야 한다(15분 창 기준 약 9GB 분량).
 */
export const RL_CHUNK_UPLOAD = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_CHUNK_UPLOAD_IP) || 300,
    userLimit: Number(process.env.RL_CHUNK_UPLOAD_USER) || 300,
} as const;

/**
 * 웹 검색 레이트 리밋 (외부 API 호출 — 비용 높음)
 */
export const RL_WEB_SEARCH = {
    windowMs: WINDOW_1M,
    ipLimit: Number(process.env.RL_WEB_SEARCH_IP) || 5,
    userLimit: Number(process.env.RL_WEB_SEARCH_USER) || 10,
    searchLimit: Number(process.env.RL_WEB_SEARCH_SEARCH) || 5,
} as const;

/**
 * 메모리 API 레이트 리밋
 */
export const RL_MEMORY = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_MEMORY_IP) || 50,
    userLimit: Number(process.env.RL_MEMORY_USER) || 100,
    createLimit: Number(process.env.RL_MEMORY_CREATE) || 30,
    deleteLimit: Number(process.env.RL_MEMORY_DELETE) || 20,
} as const;

/**
 * MCP 레이트 리밋 (AI 도구 호출 — 비용 높음)
 */
export const RL_MCP = {
    windowMs: WINDOW_15M,
    // Phase 6/7/8 MCP 사용자 격리 도입 후 frontend 가 페이지 진입 시
    // GET catalog/servers/instances + start/stop 등 다수 endpoint 호출
    // → 사전 20/40 한도가 너무 빡빡해서 429 빈발. 운영 정상 사용 패턴 고려해 확대.
    ipLimit: Number(process.env.RL_MCP_IP) || 200,
    userLimit: Number(process.env.RL_MCP_USER) || 400,
    mcpLimit: Number(process.env.RL_MCP_MCP) || 200,
    toolCallLimit: Number(process.env.RL_MCP_TOOL_CALL) || 30,
} as const;

/**
 * Skill Creator (Phase 1) 레이트 리밋
 *
 * LLM 호출은 비용 높음 + draft 상한이 50/user 라 도배 자체는 불가능하지만
 * 단시간 burst 차단을 위한 이중 제한 (월간 quota + 시간당 burst).
 *
 * 역할별 차등 (남용 방지):
 *   - user / admin 순으로 점진 완화
 *   - 미들웨어가 req.user.role 보고 동적으로 결정
 *
 * 적용: POST /api/agents/skills/auto-create
 */
// 주의: express-rate-limit MemoryStore 는 windowMs <= 2^31-1 (≈24.85일) 만 허용.
// 30일 windowMs 는 setTimeout 32-bit overflow 발생 → 보수적으로 20일로 설정.
// (월간 quota 의미는 그대로 보존, limits 도 동일).
export const RL_SKILL_CREATE = {
    windowMs: 20 * 24 * 60 * 60 * 1000,  // 20일 (max 24.85일 미만)
    limits: {
        user: Number(process.env.RL_SKILL_CREATE_USER) || 50,
        admin: Number(process.env.RL_SKILL_CREATE_ADMIN) || 1000,
    },
} as const;

export const RL_SKILL_CREATE_SHORT = {
    windowMs: 60 * 60 * 1000,  // 1시간 burst 방어
    limits: {
        user: Number(process.env.RL_SKILL_CREATE_SHORT_USER) || 10,
        admin: Number(process.env.RL_SKILL_CREATE_SHORT_ADMIN) || 50,
    },
} as const;

/**
 * 확장 설치 레이트 리밋 — 계획 한 건마다 원본 저장소를 읽는다. 연결 상태 조회(GET)는 세지 않는다.
 */
export const RL_INSTALL = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_INSTALL_IP) || 120,
    userLimit: Number(process.env.RL_INSTALL_USER) || 120,
    planLimit: Number(process.env.RL_INSTALL_PLAN) || 40,
} as const;

/**
 * API 키 관리 레이트 리밋
 */
export const RL_API_KEY_MGMT = {
    windowMs: WINDOW_15M,
    // settings/api-keys 페이지 진입 시 GET 다수 호출 + NAT 환경에서 IP 공유.
    // 한도 5~20배 확대 (RL_MCP 와 동일 패턴). mutation 은 보수적 유지.
    ipLimit: Number(process.env.RL_API_KEY_MGMT_IP) || 200,
    userLimit: Number(process.env.RL_API_KEY_MGMT_USER) || 400,
    /** GET (count/list) 전용 — settings 페이지 진입마다 호출되므로 mutation 보다 훨씬 관대 */
    readLimit: Number(process.env.RL_API_KEY_MGMT_READ) || 600,
    createLimit: Number(process.env.RL_API_KEY_MGMT_CREATE) || 20,
    deleteLimit: Number(process.env.RL_API_KEY_MGMT_DELETE) || 20,
} as const;

/**
 * 리미터가 API 키를 찾아보는 일의 한도(middlewares/known-api-key).
 * TTL_MS: 찾은 결과를 기억하는 시간이자 모르는 키를 세는 창, 살아 있는 키의 목록을 다시 읽는 간격 — 끈 키가 제 몫을 더 갖는 시간의 상한이기도 하다.
 * UNKNOWN_PER_IP: 창마다 한 IP 가 모르는 키로 일으킬 수 있는 조회 수(살아 있는 키는 세지 않는다). MAX_ENTRIES: 기억하는 키·IP 의 수, 읽어 두는 목록의 길이.
 * LIST_RETRY_MS: 목록을 읽지 못했을 때 다시 읽기까지 물러서는 시간.
 */
export const API_KEY_LOOKUP = {
    TTL_MS: WINDOW_1M,
    LIST_RETRY_MS: 10_000,
    UNKNOWN_PER_IP: 20,
    MAX_ENTRIES: 5_000,
} as const;

/**
 * API 키 값 다시 확인 레이트 리밋 — 사용자당 짧은 창. 비밀번호 실패 횟수는 아래 REAUTH 가 따로 센다.
 */
export const RL_API_KEY_REVEAL = {
    windowMs: WINDOW_1M,
    ipLimit: Number(process.env.RL_API_KEY_REVEAL_IP) || 5,
    userLimit: Number(process.env.RL_API_KEY_REVEAL_USER) || 5,
} as const;

/**
 * 민감한 값 확인 전 재인증(auth/reauth) — 사용자당 FAILURE_WINDOW_MS 안에 MAX_FAILURES 회 틀리면 창이 끝날 때까지 거절.
 * OAUTH_LOGIN_WINDOW_MS: OAuth 로그인을 마친 지 이 시간 안이면 비밀번호 대신 인정한다.
 */
export const REAUTH = {
    MAX_FAILURES: Number(process.env.REAUTH_MAX_FAILURES) || 5,
    FAILURE_WINDOW_MS: Number(process.env.REAUTH_FAILURE_WINDOW_MS) || WINDOW_15M,
    OAUTH_LOGIN_WINDOW_MS: Number(process.env.REAUTH_OAUTH_LOGIN_WINDOW_MS) || 5 * 60_000,
} as const;

/**
 * 푸시 알림 레이트 리밋
 */
export const RL_PUSH = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_PUSH_IP) || 15,
    userLimit: Number(process.env.RL_PUSH_USER) || 30,
    subscribeLimit: Number(process.env.RL_PUSH_SUBSCRIBE) || 5,
} as const;

/**
 * Admin API 레이트 리밋
 */
export const RL_ADMIN = {
    windowMs: WINDOW_1M,
    ipLimit: Number(process.env.RL_ADMIN_IP) || 100,
    userLimit: Number(process.env.RL_ADMIN_USER) || 150,
} as const;

/**
 * RSI 클라이언트 레이트 리밋 — 증거는 묶음(최대 100건)으로 올리므로 따로 더 좁힌다. 한 사용자가 15분에 3,000건까지다.
 */
export const RL_RSI = {
    windowMs: WINDOW_15M,
    ipLimit: Number(process.env.RL_RSI_IP) || 240,
    userLimit: Number(process.env.RL_RSI_USER) || 120,
    evidenceLimit: Number(process.env.RL_RSI_EVIDENCE) || 30,
    /** 관리자 한 명이 비평 모델을 부르는 일(직접 쓰기·비평 돌리기·판정). 하루 예산(RSI_MANUAL_CRITIQUE_DAILY_TOKENS)과 따로 건다 */
    critiqueLimit: Number(process.env.RL_RSI_CRITIQUE) || 20,
} as const;

/**
 * GET /metrics 스크레이프 레이트 리밋(#1477) — IP 당 1분 창. 스크레이퍼는 보통 15~60초 주기라 60회면 정상 scrape 를
 * 막지 않고, 인증 실패 반복도 같은 예산을 쓴다. 신원(JWT·API 키)은 보지 않는다 — 블랙리스트 DB 조회가 없게.
 */
export const RL_METRICS = {
    windowMs: WINDOW_1M,
    ipLimit: Number(process.env.RL_METRICS_IP) || 60,
} as const;

/**
 * CSP 위반 보고 수신(POST CSP_REPORT.PATH) — IP 당 1분 창. 인증이 없는 공개 수신이라 신원(JWT·API 키)은 보지 않는다.
 * 화면 하나를 열 때 보고는 많아야 몇 건(Reporting API 는 묶어서 보낸다)이라 60회면 정상 사용을 막지 않는다. 넘으면 429 —
 * 브라우저는 보고 실패를 사용자에게 보이지 않는다.
 */
export const RL_CSP_REPORT = {
    windowMs: WINDOW_1M,
    ipLimit: 60,
} as const;

/**
 * GDPR Article 20 데이터 export 레이트 리밋.
 *
 * 적용: GET /api/users/me/export
 * 비용: 5개 카테고리 SELECT 병렬 + JSON 직렬화 (사용자 데이터 ~MB 단위)
 * 정책: 시간당 사용자별 N회 — 정상 사용 충분, 악용/실수 반복 방어
 */
export const RL_GDPR_EXPORT = {
    windowMs: 60 * 60 * 1000,  // 1시간
    limits: {
        user: Number(process.env.RL_EXPORT_USER) || 5,
        admin: Number(process.env.RL_EXPORT_ADMIN) || 100,
    },
} as const;

// ============================================
// 32-bit signed int invariant (module-load 검증)
// ============================================
// express-rate-limit MemoryStore + Node.js setTimeout 은 32-bit signed int (2^31-1 ≈ 24.85일)
// 까지의 windowMs 만 안전하게 처리. 초과 시 setTimeout 이 1ms 로 truncate 되어 rate limit
// 가 비정상 동작 (TimeoutOverflowWarning + ValidationError).
//
// 본 단언은 module import 시점에 실행되어 deploy 단계 회귀 (2026-05-22 windowMs=30일 사고)
// 의 재발을 차단. dev/prod/test 환경 모두에서 boot 시점에 즉시 throw 하므로 운영 서버
// 첫 로그 라인 전에 발견 가능.
//
// 새 RL_* config 추가 시 아래 배열에 포함시키면 자동 검증됨.
const SAFE_32BIT_MS = 2_147_483_647;
const _windowMsInvariant = [
    { name: 'RL_GENERAL', cfg: RL_GENERAL },
    { name: 'RL_AUTH', cfg: RL_AUTH },
    { name: 'RL_AUTH_ME', cfg: RL_AUTH_ME },
    { name: 'RL_AUTH_REFRESH', cfg: RL_AUTH_REFRESH },
    { name: 'RL_CHAT', cfg: RL_CHAT },
    { name: 'RL_CHAT_READ', cfg: RL_CHAT_READ },
    { name: 'RL_SESSION_CLAIM', cfg: RL_SESSION_CLAIM },
    { name: 'RL_MESSAGE_IMAGES', cfg: RL_MESSAGE_IMAGES },
    { name: 'RL_RESEARCH', cfg: RL_RESEARCH },
    { name: 'RL_AGENT_TASK', cfg: RL_AGENT_TASK },
    { name: 'RL_BROWSER_SESSION_INPUT', cfg: RL_BROWSER_SESSION_INPUT },
    { name: 'RL_BROWSER_SESSION_WRITE', cfg: RL_BROWSER_SESSION_WRITE },
    { name: 'RL_UPLOAD', cfg: RL_UPLOAD },
    { name: 'RL_CHUNK_UPLOAD', cfg: RL_CHUNK_UPLOAD },
    { name: 'RL_WEB_SEARCH', cfg: RL_WEB_SEARCH },
    { name: 'RL_MEMORY', cfg: RL_MEMORY },
    { name: 'RL_MCP', cfg: RL_MCP },
    { name: 'RL_API_KEY_MGMT', cfg: RL_API_KEY_MGMT },
    { name: 'RL_API_KEY_REVEAL', cfg: RL_API_KEY_REVEAL },
    { name: 'RL_SKILL_CREATE', cfg: RL_SKILL_CREATE },
    { name: 'RL_SKILL_CREATE_SHORT', cfg: RL_SKILL_CREATE_SHORT },
    { name: 'RL_INSTALL', cfg: RL_INSTALL },
    { name: 'RL_PUSH', cfg: RL_PUSH },
    { name: 'RL_ADMIN', cfg: RL_ADMIN },
    { name: 'RL_RSI', cfg: RL_RSI },
    { name: 'RL_METRICS', cfg: RL_METRICS },
    { name: 'RL_CSP_REPORT', cfg: RL_CSP_REPORT },
    { name: 'RL_GDPR_EXPORT', cfg: RL_GDPR_EXPORT },
];
for (const { name, cfg } of _windowMsInvariant) {
    if (cfg.windowMs > SAFE_32BIT_MS) {
        throw new Error(
            `[rate-limits invariant] ${name}.windowMs=${cfg.windowMs} > 2^31-1 (${SAFE_32BIT_MS}). ` +
            `express-rate-limit MemoryStore + setTimeout 의 32-bit signed int 제약 초과. ` +
            `windowMs 를 24일 이하로 조정하거나 Redis store 로 교체하세요.`
        );
    }
}

/**
 * 테스트 전용 — invariant 에 등록된 RL_* 이름 목록 반환.
 * 신규 RL_* 가 invariant 등록에서 누락되는 회귀를 jest 로 차단.
 */
export function getRegisteredInvariantNames(): string[] {
    return _windowMsInvariant.map(e => e.name);
}
