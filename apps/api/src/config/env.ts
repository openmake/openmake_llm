/**
 * ============================================================
 * Environment Config - .env 로딩/검증/캐싱
 * ============================================================
 * 환경 변수 및 .env 파일을 병합하여 타입 안전한 설정 객체를
 * 생성하고, 런타임 검증과 싱글톤 캐싱을 제공합니다.
 *
 * @module config/env
 */

import * as fs from 'fs';
import * as path from 'path';
import { envSchema, resolveBlacklistFailMode } from './env.schema';
import { parseEnvFile } from './env-file';
import { validateConfig } from './env-validate';
import { DEFAULT_CONFIG } from './env-defaults';
import type { SupportedLanguageCode } from '../chat/language-policy';

export interface EnvConfig {
    // Node
    nodeEnv: string;

    // Server
    port: number;
    serverHost: string;
    /** API 수신 바인드 주소 (LISTEN_HOST, 기본 0.0.0.0) */
    listenHost: string;

    // Database
    databaseUrl: string;
    dbPoolMax: number;
    dbPoolMin: number;

    // Auth
    jwtSecret: string;
    adminPassword: string;
    defaultAdminEmail: string;
    adminEmails: string;

    // OAuth
    googleClientId: string;
    googleClientSecret: string;
    githubClientId: string;
    githubClientSecret: string;
    kakaoClientId: string;
    kakaoClientSecret: string;
    oauthRedirectUri: string;
    /** 원격 MCP OAuth 콜백의 origin 강제 (선택). 미설정 시 OAUTH_REDIRECT_URI 의 origin 에서 유도 */
    mcpOAuthRedirectBase?: string;

    // CORS
    corsOrigins: string;

    // LLM Backend (vLLM via LiteLLM proxy)
    llmBaseUrl: string;
    llmApiKey: string;
    llmDefaultModel: string;
    llmTimeout: number;
    llmWarmupTimeoutMs: number;
    llmHourlyTokenLimit: number;
    /** 쿼터 저장소 장애 시 open(통과)|closed(503) — F25 PR-2 */
    quotaFailMode: 'open' | 'closed';
    /** 로컬 쿼터 초과 시 reject(429)|degrade(QUOTA_DEGRADE_MODEL_MAP 으로 재해석) — F25 PR-3a */
    quotaExceededAction: 'reject' | 'degrade';
    /** 사용자 월 비용 예산(USD micros, 0=무제한) — F25 PR-4 */
    userMonthlyCostBudgetMicros: number;
    /** 외부 MCP 도구 목록 stale 판정(ms, 0=끔) — listChanged 미광고 서버의 안전망(F13.12) */
    mcpToolListStaleMs: number;
    /** ask_human·mcp_elicit 승인 만료를 거절 대신 주차(paused)로 — F16.7 */
    agentTaskHitlParkOnTimeout: boolean;
    /** 관리자가 줄 수 있는 큐 우선순위 상한 — F16.6 */
    agentTaskQueuePriorityMax: number;
    /** 로컬 vLLM prefix cache 격리 — off|user(사용자별 cache_salt). UX·게이트웨이 PR-13 */
    llmPrefixCacheSaltMode: 'off' | 'user';
    /** 로컬 vLLM 요청에 요청 클래스별 priority 싣기(DGX --scheduling-policy priority 필요) — PR-13 */
    llmPriorityEnabled: boolean;
    /** SLO 목표(F24.8) — 백분율(0~100, config/slo 가 비율로 환산), TTFT 는 p95 임계(ms). 미설정은 config/slo 기본값 */
    sloChatAvailabilityTargetPct?: number;
    sloChatTtftP95Ms: number;
    sloAgentTaskSuccessTargetPct?: number;
    sloEvalPassTargetPct?: number;
    /** 강등 맵 JSON (글롭 → 대체 fullId) */
    quotaDegradeModelMap: string;
    llmWeeklyTokenLimit: number;
    /** 외부 모델 정책 원문(JSON, Control Plane 기초) — config/external-model-policy 가 파싱 */
    externalModelPolicy: string;
    /** 로컬 브라우저 사이트 허용 목록 원문(JSON {allow,deny}) — @openmake/config parseBrowserSitePolicy 가 파싱 */
    browserSitePolicy: string;
    /** 확장 원본 정책(M2) 강제 — 기본 true(false = 검사 없음). config/extension-source-policy 가 읽는다 */
    extensionSourcePolicyEnforced: boolean;
    /** 확장 설치 미리보기(M1b) — config/extension-install-preview */
    extensionInstallPreviewEnabled: boolean;
    /** OCI 레지스트리 확장 설치(P8) — config/extension-oci(기본 OFF) */
    extensionOciInstallEnabled: boolean;
    /** 조직 소유 확장 설치(P8, 212) — config/extension-org-owned(기본 OFF) */
    extensionOrgOwnedInstallEnabled: boolean;
    /** 확장 Custom Agent 출처 표시·제거 시 승인 전 에이전트 이름 정리(P8) — config/extension-agent-provenance (기본 OFF) */
    extensionAgentBundleProvenance: boolean;
    /** 확장 번들 원격 MCP 관리 등록(P8) — config/extension-remote-mcp (기본 OFF) */
    extensionRemoteMcpEnabled: boolean;
    /** 조직 확장 배포 모드(§8-1) — 항목별 default_off/default_on/required + 그룹 덮어쓰기 + 자동 설치 조정(기본 OFF) */
    extensionOrgDeploymentModesEnabled: boolean;
    /** 관리자 확장 현황(M3) — 현황·정책 미리보기 라우트와 /admin/extensions 화면(기본 OFF) */
    extensionAdminInventoryEnabled: boolean;
    /** `GET /api/addons` 가 모든 add-on 의 켜짐을 라우트 게이트와 같은 판정(env × DB 상태 × 프로세스 준비)으로 답한다(opt-in, config/addon-list-state) */
    addonListReflectDbState: boolean;
    quotaUserOverridesEnabled: boolean;
    quotaOrgGrantsEnabled: boolean;
    quotaOrgBucketEnabled: boolean;
    storageGeneratedDailySnapshotEnabled: boolean;
    /** 'allow'(기본) · 'catalog-only' — 강제 ON 일 때만 의미 */
    extensionArbitraryUrlInstall: 'allow' | 'catalog-only';
    /** 전역 확장 원본 규칙 원문(JSON {allow?,deny?}) — 빈 값 = 전역 층 없음 */
    extensionSourcePolicy: string;
    /** 확장 MCP 서버 정책(§8-3) 강제 — 기본 true(false = 검사 없음). config/extension-mcp-server-policy 가 읽는다 */
    extensionMcpServerPolicyEnforced: boolean;
    /** 전역 MCP 서버 매처 원문(JSON {allow?,deny?}) — 빈 값 = 전역 층 없음 */
    extensionMcpServerPolicy: string;
    /** 확장 카탈로그 주기 동기화(M4) — 기본 false(수동 동기화만). config/extension-catalog-sync 가 읽는다 */
    extensionCatalogAutoSyncEnabled: boolean;
    /** 주기 동기화 간격(ms) — 기본 6시간 */
    extensionCatalogSyncIntervalMs: number;
    /** 확장 카탈로그 정적 색인(index.json) 우선 동기화(M6) — 기본 false(종전 방식) */
    extensionCatalogIndexEnabled: boolean;
    /** vLLM `--reasoning-parser` 미설정 환경 등에서 extra_body.reasoning_effort 거절 방지 토글. */
    llmEnableReasoningEffort: boolean;
    /** 사용자별 역할→모델 매핑(model_assignments scope=userId) 사용 토글 (기본 false=전역 env/default 만). */
    userModelRolesEnabled: boolean;
    /** thinking 요약 헤드라인 생성 토글 (기본 true — 'summary' role 모델 1회 호출). */
    thinkingSummaryEnabled: boolean;
    /** Tail 라우팅 셰도우 모드 — 게이트 결정을 계산/적재만 하고 실행은 바꾸지 않음 (기본 false). */
    tailRoutingShadowEnabled: boolean;
    /** Tail 라우팅 Stage 2B — factual tail 판정 시 web_search 결정적 주입(그라운딩) (기본 false). */
    tailRouting2bEnabled: boolean;
    /** 웹검색 의미 리랭킹 셰도우 — text.embed 배정 모델 임베딩 리랭킹 결과를 로깅만 하고 실행은 안 바꿈 (기본 false). */
    searchSemanticRerankShadow: boolean;
    /** 웹검색 의미 리랭킹 실제 적용 — text.embed 배정 모델 임베딩으로 상위 소스 순서를 재정렬 (기본 true, critical-path 지연 — 끄기는 false). */
    searchSemanticRerankEnabled: boolean;
    /**
     * LiteLLM 통합 게이트웨이로 inference 를 라우팅할 외부 provider id 목록
     * (콤마 구분). 빈값(기본) = 전부 direct 호출. provider별 롤백은 목록에서
     * 해당 id 제거 + 재시작. OAuth(chatgpt)는 목록에 있어도 direct 유지
     * (게이트웨이 이전 ADR — LiteLLM 의 공용 device 인증으로는 사용자별 격리 불가).
     */
    llmGatewayProviders: string[];

    // Log
    logLevel: 'debug' | 'info' | 'warn' | 'error';

    // External services
    googleApiKey: string;
    googleCseId: string;
    /** 네이버 검색 API 일일 호출 한도(무료 한도 가드, 0=무제한) */
    githubToken: string;
    /** 확장·스킬 git 설치의 서버 공용 GitHub 토큰(GIT_INGEST_GITHUB_TOKEN) — 비인증 한도(IP당 시간 60회) 회피, 공개 저장소에만 사용 */
    gitIngestGithubToken: string;

    // Documents
    documentTtlHours: number;
    maxUploadedDocuments: number;

    // Conversations
    maxConversationSessions: number;
    sessionTtlDays: number;

    // User data
    userDataPath: string;

    // Push notifications (VAPID)
    vapidPublicKey: string;
    vapidPrivateKey: string;
    vapidSubject: string;

    // 운영자 알림 webhook (monitoring/alerts) — severity 별 URL 우선, 없으면 단일 URL fallback
    operatorWebhookUrl: string;
    operatorWebhookUrlCritical: string;
    operatorWebhookUrlWarning: string;
    operatorWebhookUrlInfo: string;

    // Swagger
    swaggerBaseUrl: string;

    // API Key Service
    apiKeyPepper: string;
    apiKeyMaxPerUser: number;
    /** OAuth 토큰 AES-256-GCM 키 (64자리 hex). dev/test 외 환경에서 필수 — env.schema.ts superRefine 검증. */
    tokenEncryptionKey: string;

    // Cookie Security (HTTPS 없이 production 운영 시 false로 설정)
    cookieSecure: boolean;

    // HTTPS 없는 production 환경에서 cookieSecure=false 를 명시적으로 허용 (opt-out)
    allowInsecureCookies: boolean;

    // Language Policy
    enableDynamicResponseLanguage: boolean;
    defaultResponseLanguage: SupportedLanguageCode;
    languageDetectionMinConfidence: number;
    languageFallbackLanguage: SupportedLanguageCode;

    // Security — Trusted Proxies
    trustedProxies: string[];

    // Security — Blacklist Policy
    blacklistFailMode: 'open' | 'safe';

    // Security — CSRF Double-Submit Cookie policy
    csrfProtection: 'off' | 'warn' | 'enforce';

    // Storage — shared backend for rate-limiter and OAuth state
    storageBackend: 'memory' | 'redis';
    redisUrl: string;

    // Knowledge 수집 worker — 이 API 프로세스가 수집 poller 를 띄우는가(inprocess) 아니면 별도 프로세스에 맡기는가(external)
    knowledgeWorkerMode: 'inprocess' | 'external';
    /** 별도 worker 프로세스의 /health 포트(127.0.0.1) — 0 이면 열지 않는다 */
    knowledgeWorkerHealthPort: number;
}

/**
 * system_settings(DB) overlay — admin 시스템 설정이 env 보다 우선한다.
 * services/system-settings-service 가 부팅 후·설정 변경 시 applySettingsOverlay 로 주입.
 * config 모듈은 DB 를 직접 import 하지 않는다 (순환 의존 차단, late-binding).
 */
let settingsOverlay: Record<string, string> = {};

/** DB 설정 overlay 교체 + 캐시 무효화 — 이후 getConfig() 호출자부터 새 값 반영 */
export function applySettingsOverlay(overlay: Record<string, string>): void {
    settingsOverlay = { ...overlay };
    resetConfig();
}

/**
 * 임의 설정 키의 현재 값 — DB overlay(system_settings) > process.env > .env 파일.
 * typed config(`getConfig()`)에 필드가 없는 키, 즉 **add-on 이 기여한 설정**(addon-host/contributions)을 읽는 길이다.
 * 호출마다 읽으므로 관리자 설정의 런타임 변경이 바로 닿는다(requiresRestart=false 계약).
 */
export function readSettingValue(key: string): string | undefined {
    return settingsOverlay[key] ?? readRawEnvValue(key);
}

/** overlay 를 제외한 env 원값 (process.env > .env 파일) — 설정 출처(env/기본값) 판별용 */
export function readRawEnvValue(key: string): string | undefined {
    const envPath = path.resolve(process.cwd(), '.env');
    const projectEnvPath = path.resolve(__dirname, '../../.env');
    const fileEnv = parseEnvFile(fs.existsSync(envPath) ? envPath : projectEnvPath);
    return process.env[key] || fileEnv[key] || undefined;
}

export function loadConfig(): EnvConfig {
    // 프로젝트 루트에서 .env 파일 찾기
    const envPath = path.resolve(process.cwd(), '.env');
    const projectEnvPath = path.resolve(__dirname, '../../.env');

    // 환경변수 우선순위: DB overlay(system_settings) > process.env > .env 파일 > 기본값
    const fileEnv = parseEnvFile(fs.existsSync(envPath) ? envPath : projectEnvPath);

    const env = (key: string): string | undefined =>
        settingsOverlay[key] ?? (process.env[key] || fileEnv[key]);

    const parsedResult = envSchema.safeParse({
        NODE_ENV: env('NODE_ENV'),
        PORT: env('PORT'),
        SERVER_HOST: env('SERVER_HOST'),
        LISTEN_HOST: env('LISTEN_HOST'),
        DATABASE_URL: env('DATABASE_URL'),
        JWT_SECRET: env('JWT_SECRET'),
        ADMIN_PASSWORD: env('ADMIN_PASSWORD'),
        DEFAULT_ADMIN_EMAIL: env('DEFAULT_ADMIN_EMAIL'),
        ADMIN_EMAILS: env('ADMIN_EMAILS'),
        GOOGLE_CLIENT_ID: env('GOOGLE_CLIENT_ID'),
        GOOGLE_CLIENT_SECRET: env('GOOGLE_CLIENT_SECRET'),
        GITHUB_CLIENT_ID: env('GITHUB_CLIENT_ID'),
        GITHUB_CLIENT_SECRET: env('GITHUB_CLIENT_SECRET'),
        KAKAO_CLIENT_ID: env('KAKAO_CLIENT_ID'),
        KAKAO_CLIENT_SECRET: env('KAKAO_CLIENT_SECRET'),
        OAUTH_REDIRECT_URI: env('OAUTH_REDIRECT_URI'),
        MCP_OAUTH_REDIRECT_BASE: env('MCP_OAUTH_REDIRECT_BASE'),
        DB_POOL_MAX: env('DB_POOL_MAX'),
        DB_POOL_MIN: env('DB_POOL_MIN'),
        CORS_ORIGINS: env('CORS_ORIGINS'),
        LLM_BASE_URL: env('LLM_BASE_URL'),
        LLM_API_KEY: env('LLM_API_KEY'),
        LLM_DEFAULT_MODEL: env('LLM_DEFAULT_MODEL'),
        LLM_TIMEOUT: env('LLM_TIMEOUT'),
        LLM_WARMUP_TIMEOUT_MS: env('LLM_WARMUP_TIMEOUT_MS'),
        LLM_HOURLY_TOKEN_LIMIT: env('LLM_HOURLY_TOKEN_LIMIT'),
        QUOTA_FAIL_MODE: env('QUOTA_FAIL_MODE'),
        QUOTA_EXCEEDED_ACTION: env('QUOTA_EXCEEDED_ACTION'),
        USER_MONTHLY_COST_BUDGET_MICROS: env('USER_MONTHLY_COST_BUDGET_MICROS'),
        QUOTA_DEGRADE_MODEL_MAP: env('QUOTA_DEGRADE_MODEL_MAP'),
        MCP_TOOL_LIST_STALE_MS: env('MCP_TOOL_LIST_STALE_MS'),
        AGENT_TASK_HITL_PARK_ON_TIMEOUT: env('AGENT_TASK_HITL_PARK_ON_TIMEOUT'),
        AGENT_TASK_QUEUE_PRIORITY_MAX: env('AGENT_TASK_QUEUE_PRIORITY_MAX'),
        LLM_PREFIX_CACHE_SALT_MODE: env('LLM_PREFIX_CACHE_SALT_MODE'),
        LLM_PRIORITY_ENABLED: env('LLM_PRIORITY_ENABLED'),
        SLO_CHAT_AVAILABILITY_TARGET: env('SLO_CHAT_AVAILABILITY_TARGET'),
        SLO_CHAT_TTFT_P95_MS: env('SLO_CHAT_TTFT_P95_MS'),
        SLO_AGENT_TASK_SUCCESS_TARGET: env('SLO_AGENT_TASK_SUCCESS_TARGET'),
        SLO_EVAL_PASS_TARGET: env('SLO_EVAL_PASS_TARGET'),
        LLM_WEEKLY_TOKEN_LIMIT: env('LLM_WEEKLY_TOKEN_LIMIT'),
        EXTERNAL_MODEL_POLICY: env('EXTERNAL_MODEL_POLICY'),
        BROWSER_SITE_POLICY: env('BROWSER_SITE_POLICY'),
        EXTENSION_SOURCE_POLICY_ENFORCED: env('EXTENSION_SOURCE_POLICY_ENFORCED'),
        EXTENSION_INSTALL_PREVIEW_ENABLED: env('EXTENSION_INSTALL_PREVIEW_ENABLED'),
        EXTENSION_OCI_INSTALL_ENABLED: env('EXTENSION_OCI_INSTALL_ENABLED'),
        EXTENSION_ORG_OWNED_INSTALL_ENABLED: env('EXTENSION_ORG_OWNED_INSTALL_ENABLED'),
        EXTENSION_AGENT_BUNDLE_PROVENANCE: env('EXTENSION_AGENT_BUNDLE_PROVENANCE'),
        EXTENSION_ORG_DEPLOYMENT_MODES_ENABLED: env('EXTENSION_ORG_DEPLOYMENT_MODES_ENABLED'),
        EXTENSION_ADMIN_INVENTORY_ENABLED: env('EXTENSION_ADMIN_INVENTORY_ENABLED'),
        EXTENSION_REMOTE_MCP_ENABLED: env('EXTENSION_REMOTE_MCP_ENABLED'),
        ADDON_LIST_REFLECT_DB_STATE: env('ADDON_LIST_REFLECT_DB_STATE'),
        QUOTA_USER_OVERRIDES_ENABLED: env('QUOTA_USER_OVERRIDES_ENABLED'),
        QUOTA_ORG_GRANTS_ENABLED: env('QUOTA_ORG_GRANTS_ENABLED'),
        QUOTA_ORG_BUCKET_ENABLED: env('QUOTA_ORG_BUCKET_ENABLED'),
        STORAGE_GENERATED_DAILY_SNAPSHOT_ENABLED: env('STORAGE_GENERATED_DAILY_SNAPSHOT_ENABLED'),
        EXTENSION_ARBITRARY_URL_INSTALL: env('EXTENSION_ARBITRARY_URL_INSTALL'),
        EXTENSION_SOURCE_POLICY: env('EXTENSION_SOURCE_POLICY'),
        EXTENSION_MCP_SERVER_POLICY_ENFORCED: env('EXTENSION_MCP_SERVER_POLICY_ENFORCED'),
        EXTENSION_MCP_SERVER_POLICY: env('EXTENSION_MCP_SERVER_POLICY'),
        EXTENSION_CATALOG_AUTO_SYNC_ENABLED: env('EXTENSION_CATALOG_AUTO_SYNC_ENABLED'),
        EXTENSION_CATALOG_SYNC_INTERVAL_MS: env('EXTENSION_CATALOG_SYNC_INTERVAL_MS'),
        EXTENSION_CATALOG_INDEX_ENABLED: env('EXTENSION_CATALOG_INDEX_ENABLED'),
        LLM_ENABLE_REASONING_EFFORT: env('LLM_ENABLE_REASONING_EFFORT'),
        USER_MODEL_ROLES_ENABLED: env('USER_MODEL_ROLES_ENABLED'),
        THINKING_SUMMARY_ENABLED: env('THINKING_SUMMARY_ENABLED'),
        TAIL_ROUTING_SHADOW_ENABLED: env('TAIL_ROUTING_SHADOW_ENABLED'),
        TAIL_ROUTING_STAGE2B_ENABLED: env('TAIL_ROUTING_STAGE2B_ENABLED'),
        SEARCH_SEMANTIC_RERANK_SHADOW: env('SEARCH_SEMANTIC_RERANK_SHADOW'),
        SEARCH_SEMANTIC_RERANK_ENABLED: env('SEARCH_SEMANTIC_RERANK_ENABLED'),
        LLM_GATEWAY_PROVIDERS: env('LLM_GATEWAY_PROVIDERS'),
        LLM_DISABLE_THINKING_BY_DEFAULT: env('LLM_DISABLE_THINKING_BY_DEFAULT'),
        LOG_LEVEL: env('LOG_LEVEL'),
        GOOGLE_API_KEY: env('GOOGLE_API_KEY'),
        GOOGLE_CSE_ID: env('GOOGLE_CSE_ID'),
        GITHUB_TOKEN: env('GITHUB_TOKEN'),
        GIT_INGEST_GITHUB_TOKEN: env('GIT_INGEST_GITHUB_TOKEN'),
        DOCUMENT_TTL_HOURS: env('DOCUMENT_TTL_HOURS'),
        MAX_UPLOADED_DOCUMENTS: env('MAX_UPLOADED_DOCUMENTS'),
        MAX_CONVERSATION_SESSIONS: env('MAX_CONVERSATION_SESSIONS'),
        SESSION_TTL_DAYS: env('SESSION_TTL_DAYS'),
        USER_DATA_PATH: env('USER_DATA_PATH'),
        VAPID_PUBLIC_KEY: env('VAPID_PUBLIC_KEY'),
        VAPID_PRIVATE_KEY: env('VAPID_PRIVATE_KEY'),
        VAPID_SUBJECT: env('VAPID_SUBJECT'),
        OPERATOR_WEBHOOK_URL: env('OPERATOR_WEBHOOK_URL'),
        OPERATOR_WEBHOOK_URL_CRITICAL: env('OPERATOR_WEBHOOK_URL_CRITICAL'),
        OPERATOR_WEBHOOK_URL_WARNING: env('OPERATOR_WEBHOOK_URL_WARNING'),
        OPERATOR_WEBHOOK_URL_INFO: env('OPERATOR_WEBHOOK_URL_INFO'),
        SWAGGER_BASE_URL: env('SWAGGER_BASE_URL'),
        API_KEY_PEPPER: env('API_KEY_PEPPER'),
        API_KEY_MAX_PER_USER: env('API_KEY_MAX_PER_USER'),
        TOKEN_ENCRYPTION_KEY: env('TOKEN_ENCRYPTION_KEY'),

        // Language Policy
        ENABLE_DYNAMIC_RESPONSE_LANGUAGE: env('ENABLE_DYNAMIC_RESPONSE_LANGUAGE'),
        DEFAULT_RESPONSE_LANGUAGE: env('DEFAULT_RESPONSE_LANGUAGE'),
        LANGUAGE_DETECTION_MIN_CONFIDENCE: env('LANGUAGE_DETECTION_MIN_CONFIDENCE'),
        LANGUAGE_FALLBACK_LANGUAGE: env('LANGUAGE_FALLBACK_LANGUAGE'),

        // Cookie Security
        COOKIE_SECURE: env('COOKIE_SECURE'),
        ALLOW_INSECURE_COOKIES: env('ALLOW_INSECURE_COOKIES'),

        // Security — Trusted Proxies
        TRUSTED_PROXIES: env('TRUSTED_PROXIES'),

        // Security — Blacklist Policy
        BLACKLIST_FAIL_MODE: env('BLACKLIST_FAIL_MODE'),

        // Security — CSRF Protection
        CSRF_PROTECTION: env('CSRF_PROTECTION'),

        // Storage backend
        STORAGE_BACKEND: env('STORAGE_BACKEND'),
        REDIS_URL: env('REDIS_URL'),

        // Knowledge 수집 worker 모드
        KNOWLEDGE_WORKER_MODE: env('KNOWLEDGE_WORKER_MODE'),
        KNOWLEDGE_WORKER_HEALTH_PORT: env('KNOWLEDGE_WORKER_HEALTH_PORT'),
    });

    if (!parsedResult.success) {
        const details = parsedResult.error.issues
            .map((issue) => {
                const field = issue.path.join('.') || 'root';
                return `- ${field}: ${issue.message}`;
            })
            .join('\n');
        throw new Error(`Environment configuration validation failed:\n${details}`);
    }

    const parsed = parsedResult.data;

    return {
        // Node
        nodeEnv: parsed.NODE_ENV ?? DEFAULT_CONFIG.nodeEnv,

        // Server
        port: parsed.PORT ?? DEFAULT_CONFIG.port,
        serverHost: parsed.SERVER_HOST ?? DEFAULT_CONFIG.serverHost,
        listenHost: parsed.LISTEN_HOST ?? DEFAULT_CONFIG.listenHost,

        // Database
        databaseUrl: parsed.DATABASE_URL ?? DEFAULT_CONFIG.databaseUrl,
        dbPoolMax: parsed.DB_POOL_MAX ?? DEFAULT_CONFIG.dbPoolMax,
        dbPoolMin: parsed.DB_POOL_MIN ?? DEFAULT_CONFIG.dbPoolMin,

        // Auth
        jwtSecret: parsed.JWT_SECRET ?? DEFAULT_CONFIG.jwtSecret,
        adminPassword: parsed.ADMIN_PASSWORD ?? DEFAULT_CONFIG.adminPassword,
        defaultAdminEmail: parsed.DEFAULT_ADMIN_EMAIL ?? DEFAULT_CONFIG.defaultAdminEmail,
        adminEmails: parsed.ADMIN_EMAILS ?? DEFAULT_CONFIG.adminEmails,

        // OAuth
        googleClientId: parsed.GOOGLE_CLIENT_ID ?? DEFAULT_CONFIG.googleClientId,
        googleClientSecret: parsed.GOOGLE_CLIENT_SECRET ?? DEFAULT_CONFIG.googleClientSecret,
        githubClientId: parsed.GITHUB_CLIENT_ID ?? DEFAULT_CONFIG.githubClientId,
        githubClientSecret: parsed.GITHUB_CLIENT_SECRET ?? DEFAULT_CONFIG.githubClientSecret,
        kakaoClientId: parsed.KAKAO_CLIENT_ID ?? DEFAULT_CONFIG.kakaoClientId,
        kakaoClientSecret: parsed.KAKAO_CLIENT_SECRET ?? DEFAULT_CONFIG.kakaoClientSecret,
        oauthRedirectUri: parsed.OAUTH_REDIRECT_URI ?? DEFAULT_CONFIG.oauthRedirectUri,
        mcpOAuthRedirectBase: parsed.MCP_OAUTH_REDIRECT_BASE || undefined,

        // CORS
        corsOrigins: parsed.CORS_ORIGINS ?? DEFAULT_CONFIG.corsOrigins,

        // LLM Backend (vLLM via LiteLLM proxy)
        llmBaseUrl: parsed.LLM_BASE_URL ?? DEFAULT_CONFIG.llmBaseUrl,
        llmApiKey: parsed.LLM_API_KEY ?? DEFAULT_CONFIG.llmApiKey,
        llmDefaultModel: parsed.LLM_DEFAULT_MODEL ?? DEFAULT_CONFIG.llmDefaultModel,
        llmTimeout: parsed.LLM_TIMEOUT ?? DEFAULT_CONFIG.llmTimeout,
        llmWarmupTimeoutMs: parsed.LLM_WARMUP_TIMEOUT_MS ?? DEFAULT_CONFIG.llmWarmupTimeoutMs,
        llmHourlyTokenLimit: parsed.LLM_HOURLY_TOKEN_LIMIT ?? DEFAULT_CONFIG.llmHourlyTokenLimit,
        quotaFailMode: parsed.QUOTA_FAIL_MODE ?? DEFAULT_CONFIG.quotaFailMode,
        quotaExceededAction: parsed.QUOTA_EXCEEDED_ACTION ?? DEFAULT_CONFIG.quotaExceededAction,
        userMonthlyCostBudgetMicros: parsed.USER_MONTHLY_COST_BUDGET_MICROS ?? DEFAULT_CONFIG.userMonthlyCostBudgetMicros,
        quotaDegradeModelMap: parsed.QUOTA_DEGRADE_MODEL_MAP ?? DEFAULT_CONFIG.quotaDegradeModelMap,
        mcpToolListStaleMs: parsed.MCP_TOOL_LIST_STALE_MS ?? DEFAULT_CONFIG.mcpToolListStaleMs,
        agentTaskHitlParkOnTimeout: parsed.AGENT_TASK_HITL_PARK_ON_TIMEOUT === undefined ? DEFAULT_CONFIG.agentTaskHitlParkOnTimeout : parsed.AGENT_TASK_HITL_PARK_ON_TIMEOUT === 'true',
        agentTaskQueuePriorityMax: parsed.AGENT_TASK_QUEUE_PRIORITY_MAX ?? DEFAULT_CONFIG.agentTaskQueuePriorityMax,
        llmPrefixCacheSaltMode: parsed.LLM_PREFIX_CACHE_SALT_MODE ?? DEFAULT_CONFIG.llmPrefixCacheSaltMode,
        llmPriorityEnabled: parsed.LLM_PRIORITY_ENABLED === undefined ? DEFAULT_CONFIG.llmPriorityEnabled : parsed.LLM_PRIORITY_ENABLED === 'true',
        sloChatAvailabilityTargetPct: parsed.SLO_CHAT_AVAILABILITY_TARGET,
        sloChatTtftP95Ms: parsed.SLO_CHAT_TTFT_P95_MS ?? DEFAULT_CONFIG.sloChatTtftP95Ms,
        sloAgentTaskSuccessTargetPct: parsed.SLO_AGENT_TASK_SUCCESS_TARGET,
        sloEvalPassTargetPct: parsed.SLO_EVAL_PASS_TARGET,
        llmWeeklyTokenLimit: parsed.LLM_WEEKLY_TOKEN_LIMIT ?? DEFAULT_CONFIG.llmWeeklyTokenLimit,
        externalModelPolicy: parsed.EXTERNAL_MODEL_POLICY ?? DEFAULT_CONFIG.externalModelPolicy,
        browserSitePolicy: parsed.BROWSER_SITE_POLICY ?? DEFAULT_CONFIG.browserSitePolicy,
        // 확장 원본 정책(M2) — 알 수 없는 값은 기본값(종전 동작). 부팅을 막지 않게 스키마는 문자열로 받는다
        extensionSourcePolicyEnforced: parsed.EXTENSION_SOURCE_POLICY_ENFORCED === undefined ? DEFAULT_CONFIG.extensionSourcePolicyEnforced : parsed.EXTENSION_SOURCE_POLICY_ENFORCED !== 'false',
        extensionInstallPreviewEnabled: parsed.EXTENSION_INSTALL_PREVIEW_ENABLED === undefined ? DEFAULT_CONFIG.extensionInstallPreviewEnabled : parsed.EXTENSION_INSTALL_PREVIEW_ENABLED === 'true',
        extensionOciInstallEnabled: parsed.EXTENSION_OCI_INSTALL_ENABLED === undefined ? DEFAULT_CONFIG.extensionOciInstallEnabled : parsed.EXTENSION_OCI_INSTALL_ENABLED === 'true',
        extensionOrgOwnedInstallEnabled: parsed.EXTENSION_ORG_OWNED_INSTALL_ENABLED === undefined ? DEFAULT_CONFIG.extensionOrgOwnedInstallEnabled : parsed.EXTENSION_ORG_OWNED_INSTALL_ENABLED === 'true',
        extensionAgentBundleProvenance: parsed.EXTENSION_AGENT_BUNDLE_PROVENANCE === undefined ? DEFAULT_CONFIG.extensionAgentBundleProvenance : parsed.EXTENSION_AGENT_BUNDLE_PROVENANCE === 'true',
        extensionRemoteMcpEnabled: parsed.EXTENSION_REMOTE_MCP_ENABLED === undefined ? DEFAULT_CONFIG.extensionRemoteMcpEnabled : parsed.EXTENSION_REMOTE_MCP_ENABLED === 'true',
        extensionOrgDeploymentModesEnabled: parsed.EXTENSION_ORG_DEPLOYMENT_MODES_ENABLED === 'true',
        extensionAdminInventoryEnabled: parsed.EXTENSION_ADMIN_INVENTORY_ENABLED === undefined ? DEFAULT_CONFIG.extensionAdminInventoryEnabled : parsed.EXTENSION_ADMIN_INVENTORY_ENABLED === 'true',
        addonListReflectDbState: parsed.ADDON_LIST_REFLECT_DB_STATE === undefined ? DEFAULT_CONFIG.addonListReflectDbState : parsed.ADDON_LIST_REFLECT_DB_STATE === 'true',
        quotaUserOverridesEnabled: parsed.QUOTA_USER_OVERRIDES_ENABLED === undefined ? DEFAULT_CONFIG.quotaUserOverridesEnabled : parsed.QUOTA_USER_OVERRIDES_ENABLED === 'true',
        quotaOrgGrantsEnabled: parsed.QUOTA_ORG_GRANTS_ENABLED === undefined ? DEFAULT_CONFIG.quotaOrgGrantsEnabled : parsed.QUOTA_ORG_GRANTS_ENABLED === 'true',
        quotaOrgBucketEnabled: parsed.QUOTA_ORG_BUCKET_ENABLED === undefined ? DEFAULT_CONFIG.quotaOrgBucketEnabled : parsed.QUOTA_ORG_BUCKET_ENABLED === 'true',
        storageGeneratedDailySnapshotEnabled: parsed.STORAGE_GENERATED_DAILY_SNAPSHOT_ENABLED === undefined ? DEFAULT_CONFIG.storageGeneratedDailySnapshotEnabled : parsed.STORAGE_GENERATED_DAILY_SNAPSHOT_ENABLED === 'true',
        extensionArbitraryUrlInstall: parsed.EXTENSION_ARBITRARY_URL_INSTALL === 'catalog-only' ? 'catalog-only' : DEFAULT_CONFIG.extensionArbitraryUrlInstall,
        extensionSourcePolicy: parsed.EXTENSION_SOURCE_POLICY ?? DEFAULT_CONFIG.extensionSourcePolicy,
        // 확장 MCP 서버 정책(§8-3) — 'true' 만 켠다(그 외 기본값 = 검사 없음)
        extensionMcpServerPolicyEnforced: parsed.EXTENSION_MCP_SERVER_POLICY_ENFORCED === undefined ? DEFAULT_CONFIG.extensionMcpServerPolicyEnforced : parsed.EXTENSION_MCP_SERVER_POLICY_ENFORCED !== 'false',
        extensionMcpServerPolicy: parsed.EXTENSION_MCP_SERVER_POLICY ?? DEFAULT_CONFIG.extensionMcpServerPolicy,
        // 확장 카탈로그 주기 동기화(M4) — 'true' 만 켠다, 간격은 양의 정수만(그 외 기본값)
        extensionCatalogAutoSyncEnabled: parsed.EXTENSION_CATALOG_AUTO_SYNC_ENABLED === 'true',
        // 확장 카탈로그 정적 색인 우선 동기화(M6) — 'true' 만 켠다
        extensionCatalogIndexEnabled: parsed.EXTENSION_CATALOG_INDEX_ENABLED === 'true',
        extensionCatalogSyncIntervalMs: /^\d+$/.test(parsed.EXTENSION_CATALOG_SYNC_INTERVAL_MS ?? '') && Number(parsed.EXTENSION_CATALOG_SYNC_INTERVAL_MS) > 0
            ? Number(parsed.EXTENSION_CATALOG_SYNC_INTERVAL_MS)
            : DEFAULT_CONFIG.extensionCatalogSyncIntervalMs,
        llmEnableReasoningEffort: (parsed.LLM_ENABLE_REASONING_EFFORT ?? 'false').toLowerCase() === 'true',
        userModelRolesEnabled: (parsed.USER_MODEL_ROLES_ENABLED ?? 'false').toLowerCase() === 'true',
        thinkingSummaryEnabled: (parsed.THINKING_SUMMARY_ENABLED ?? 'true').toLowerCase() === 'true',
        tailRoutingShadowEnabled: (parsed.TAIL_ROUTING_SHADOW_ENABLED ?? 'false').toLowerCase() === 'true',
        tailRouting2bEnabled: (parsed.TAIL_ROUTING_STAGE2B_ENABLED ?? 'false').toLowerCase() === 'true',
        searchSemanticRerankShadow: (parsed.SEARCH_SEMANTIC_RERANK_SHADOW ?? 'false').toLowerCase() === 'true',
        searchSemanticRerankEnabled: (parsed.SEARCH_SEMANTIC_RERANK_ENABLED ?? 'true').toLowerCase() !== 'false',
        llmGatewayProviders: (parsed.LLM_GATEWAY_PROVIDERS ?? '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),

        // Log
        logLevel: parsed.LOG_LEVEL ?? DEFAULT_CONFIG.logLevel,

        // External services
        googleApiKey: parsed.GOOGLE_API_KEY ?? DEFAULT_CONFIG.googleApiKey,
        googleCseId: parsed.GOOGLE_CSE_ID ?? DEFAULT_CONFIG.googleCseId,
        githubToken: parsed.GITHUB_TOKEN ?? DEFAULT_CONFIG.githubToken,
        gitIngestGithubToken: parsed.GIT_INGEST_GITHUB_TOKEN ?? DEFAULT_CONFIG.gitIngestGithubToken,

        // Documents
        documentTtlHours: parsed.DOCUMENT_TTL_HOURS ?? DEFAULT_CONFIG.documentTtlHours,
        maxUploadedDocuments: parsed.MAX_UPLOADED_DOCUMENTS ?? DEFAULT_CONFIG.maxUploadedDocuments,

        // Conversations
        maxConversationSessions: parsed.MAX_CONVERSATION_SESSIONS ?? DEFAULT_CONFIG.maxConversationSessions,
        sessionTtlDays: parsed.SESSION_TTL_DAYS ?? DEFAULT_CONFIG.sessionTtlDays,

        // User data
        userDataPath: parsed.USER_DATA_PATH ?? DEFAULT_CONFIG.userDataPath,

        // VAPID
        vapidPublicKey: parsed.VAPID_PUBLIC_KEY ?? DEFAULT_CONFIG.vapidPublicKey,
        vapidPrivateKey: parsed.VAPID_PRIVATE_KEY ?? DEFAULT_CONFIG.vapidPrivateKey,
        vapidSubject: parsed.VAPID_SUBJECT ?? DEFAULT_CONFIG.vapidSubject,

        // Operator webhook
        operatorWebhookUrl: parsed.OPERATOR_WEBHOOK_URL ?? DEFAULT_CONFIG.operatorWebhookUrl,
        operatorWebhookUrlCritical: parsed.OPERATOR_WEBHOOK_URL_CRITICAL ?? DEFAULT_CONFIG.operatorWebhookUrlCritical,
        operatorWebhookUrlWarning: parsed.OPERATOR_WEBHOOK_URL_WARNING ?? DEFAULT_CONFIG.operatorWebhookUrlWarning,
        operatorWebhookUrlInfo: parsed.OPERATOR_WEBHOOK_URL_INFO ?? DEFAULT_CONFIG.operatorWebhookUrlInfo,

        // Swagger
        swaggerBaseUrl: parsed.SWAGGER_BASE_URL ?? DEFAULT_CONFIG.swaggerBaseUrl,

        // API Key Service
        apiKeyPepper: parsed.API_KEY_PEPPER ?? DEFAULT_CONFIG.apiKeyPepper,
        apiKeyMaxPerUser: parsed.API_KEY_MAX_PER_USER ?? DEFAULT_CONFIG.apiKeyMaxPerUser,
        tokenEncryptionKey: parsed.TOKEN_ENCRYPTION_KEY ?? DEFAULT_CONFIG.tokenEncryptionKey,

        // Language Policy
        enableDynamicResponseLanguage: parsed.ENABLE_DYNAMIC_RESPONSE_LANGUAGE ?? DEFAULT_CONFIG.enableDynamicResponseLanguage,
        defaultResponseLanguage: parsed.DEFAULT_RESPONSE_LANGUAGE ?? DEFAULT_CONFIG.defaultResponseLanguage,
        languageDetectionMinConfidence: parsed.LANGUAGE_DETECTION_MIN_CONFIDENCE ?? DEFAULT_CONFIG.languageDetectionMinConfidence,
        languageFallbackLanguage: parsed.LANGUAGE_FALLBACK_LANGUAGE ?? DEFAULT_CONFIG.languageFallbackLanguage,

        // Cookie Security
        cookieSecure: parsed.COOKIE_SECURE ?? DEFAULT_CONFIG.cookieSecure,
        allowInsecureCookies: parsed.ALLOW_INSECURE_COOKIES ?? DEFAULT_CONFIG.allowInsecureCookies,

        // Security — Trusted Proxies
        trustedProxies: parsed.TRUSTED_PROXIES?.split(',').map((p: string) => p.trim()) || DEFAULT_CONFIG.trustedProxies,

        // Security — Blacklist Policy
        blacklistFailMode: resolveBlacklistFailMode(parsed.BLACKLIST_FAIL_MODE, parsed.NODE_ENV ?? DEFAULT_CONFIG.nodeEnv),

        // Security — CSRF Protection
        csrfProtection: parsed.CSRF_PROTECTION ?? DEFAULT_CONFIG.csrfProtection,

        // Storage backend
        storageBackend: parsed.STORAGE_BACKEND ?? DEFAULT_CONFIG.storageBackend,
        redisUrl: parsed.REDIS_URL ?? DEFAULT_CONFIG.redisUrl,

        // Knowledge 수집 worker 모드
        knowledgeWorkerMode: parsed.KNOWLEDGE_WORKER_MODE ?? DEFAULT_CONFIG.knowledgeWorkerMode,
        knowledgeWorkerHealthPort: parsed.KNOWLEDGE_WORKER_HEALTH_PORT ?? DEFAULT_CONFIG.knowledgeWorkerHealthPort,
    };
}

// 싱글톤 설정 인스턴스
let cachedConfig: EnvConfig | null = null;

export function getConfig(): EnvConfig {
    if (!cachedConfig) {
        cachedConfig = loadConfig();
        // 설정 검증
        validateConfig(cachedConfig);
    }
    return cachedConfig;
}

export function resetConfig(): void {
    cachedConfig = null;
}
