/**
 * EnvConfig 기본값 — env·system_settings(DB overlay) 가 비어 있을 때 loadConfig 가 쓰는 값.
 * env.ts 가 CI 파일 크기 게이트(600줄)를 넘어 분리했다(2026-09-17). 새 설정 키는 env.ts(인터페이스·파싱)와 함께 여기에 기본값을 둔다.
 *
 * @module config/env-defaults
 */
import { SERVER_CONFIG } from './constants';
import { ROLE_MODEL_FALLBACK_DEFAULT_MODE } from './role-model-fallback';
import { DEFAULT_RSI_CONFIG } from './rsi';
import { UNSET_NODE_ENV } from './secure-defaults';
import type { EnvConfig } from './env';

export const DEFAULT_CONFIG: EnvConfig = {
    // Node
    nodeEnv: UNSET_NODE_ENV,

    // Server
    port: SERVER_CONFIG.DEFAULT_PORT,
    serverHost: '0.0.0.0',
    listenHost: '0.0.0.0',

    // Database
    databaseUrl: 'postgresql://localhost:5432/openmake_llm',
    dbPoolMax: 20,
    dbPoolMin: 5,

    // Auth
    jwtSecret: '',
    adminPassword: '',
    defaultAdminEmail: 'admin@example.com',
    adminEmails: '',

    // OAuth
    googleClientId: '',
    googleClientSecret: '',
    githubClientId: '',
    githubClientSecret: '',
    kakaoClientId: '',
    kakaoClientSecret: '',
    oauthRedirectUri: `http://localhost:${SERVER_CONFIG.DEFAULT_PORT}/api/auth/callback/google`,

    // CORS
    corsOrigins: `http://localhost:${SERVER_CONFIG.DEFAULT_PORT}`,

    // LLM Backend (vLLM via LiteLLM proxy)
    llmBaseUrl: 'http://localhost:4000',
    llmApiKey: 'sk-no-key',
    llmDefaultModel: 'qwen3.8-flash-next',
    llmTimeout: 120000,
    llmWarmupTimeoutMs: 10000,
    llmHourlyTokenLimit: 0, // 0 = 한도 없음
    quotaFailMode: 'open',
    quotaExceededAction: 'reject',
    userMonthlyCostBudgetMicros: 0,
    quotaDegradeModelMap: '',
    mcpToolListStaleMs: 600_000,
    agentTaskHitlParkOnTimeout: false,
    agentTaskQueuePriorityMax: 10,
    llmPrefixCacheSaltMode: 'off',
    llmPriorityEnabled: false,
    sloChatTtftP95Ms: 15_000,
    llmWeeklyTokenLimit: 0, // 0 = 한도 없음
    externalModelPolicy: '',
    browserSitePolicy: '',
    extensionSourcePolicyEnforced: true,
    extensionArbitraryUrlInstall: 'allow',
    roleModelFallbackDefault: ROLE_MODEL_FALLBACK_DEFAULT_MODE,
    extensionSourcePolicy: '',
    extensionMcpServerPolicyEnforced: true,
    extensionMcpServerPolicy: '',
    extensionCatalogAutoSyncEnabled: false,
    extensionCatalogSyncIntervalMs: 6 * 60 * 60 * 1000,
    llmEnableReasoningEffort: false,
    thinkingSummaryEnabled: true,
    tailRoutingShadowEnabled: false,
    tailRouting2bEnabled: false,
    searchSemanticRerankShadow: false,
    searchSemanticRerankEnabled: true,
    llmGatewayProviders: [] as string[],

    // Log
    logLevel: 'info',

    // External services
    googleApiKey: '',
    googleCseId: '',
    githubToken: '',
    gitIngestGithubToken: '',

    // Documents
    documentTtlHours: 1,
    maxUploadedDocuments: 100,

    // Conversations
    maxConversationSessions: 1000,
    sessionTtlDays: 30,

    // User data
    userDataPath: './data/users',

    // VAPID
    vapidPublicKey: '',
    vapidPrivateKey: '',
    vapidSubject: '',   // 연락처(mailto:/https:) — 설치마다 다르므로 기본값 없음. 비면 웹 푸시를 켜지 않는다
    operatorWebhookUrl: '',
    operatorWebhookUrlCritical: '',
    operatorWebhookUrlWarning: '',
    operatorWebhookUrlInfo: '',
    smtpHost: '',
    smtpPort: undefined,
    smtpUser: '',
    smtpPassword: '',
    alertEmailTo: '',

    // Swagger
    swaggerBaseUrl: '',

    // API Key Service
    apiKeyPepper: '',
    apiKeyMaxPerUser: 5,
    tokenEncryptionKey: '',

    // Cookie Security
    cookieSecure: false,
    allowInsecureCookies: false,

    // Language Policy
    enableDynamicResponseLanguage: true,
    defaultResponseLanguage: 'ko',
    languageDetectionMinConfidence: 0.7,
    languageFallbackLanguage: 'en',

    // Security — Trusted Proxies. 기본 loopback 만(W3 S7) — 사설망의 아무 호스트가 X-Forwarded-For 로
    // 클라이언트 IP 를 꾸미지 못하게. 리버스 프록시가 다른 호스트/컨테이너면 TRUSTED_PROXIES 에 그 주소를 명시.
    trustedProxies: ['loopback'],

    // Security — Blacklist Policy. 실제 기본은 env.ts 가 resolveBlacklistFailMode 로 정한다(production 'safe', 그 밖 'open').
    // 이 값은 비운영 기본과 같게 둔 자리표시다.
    blacklistFailMode: 'open' as const,

    // Security — CSRF Double-Submit Cookie. 프론트(@openmake/api-client)가 mutating 요청에
    // X-CSRF-Token 을 자동 주입하고 SSE/WS 도 csrfHeaders 를 붙이므로 기본 'enforce'.
    // 문제 발생 시 CSRF_PROTECTION=warn 으로 즉시 완화 가능.
    csrfProtection: 'enforce' as const,

    // Storage — default memory preserves single-instance in-memory behavior
    storageBackend: 'memory' as const,
    redisUrl: '',

    // Knowledge 수집 worker — 기본은 API 프로세스 안(inprocess), 별도 worker 의 /health 는 열지 않음(0)
    knowledgeWorkerMode: 'inprocess' as const,
    knowledgeWorkerHealthPort: 0,
    rsi: DEFAULT_RSI_CONFIG,
};
