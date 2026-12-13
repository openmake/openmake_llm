/**
 * ============================================================
 * Environment Schema - Zod 기반 환경 변수 스키마
 * ============================================================
 * 환경 변수 타입 강제, 기본값 주입, 프로덕션 추가 제약 검증을
 * 위한 스키마를 정의합니다.
 *
 * @module config/env.schema
 */

import { z } from 'zod';
import { SERVER_CONFIG } from './constants';
import { DEFAULT_CONFIG } from './env-defaults';
import { LLM_TIMEOUT_MAX_MS } from './timeouts';
import { smtpPort } from './alert-smtp';

// Language configuration types
/** 지원 언어 코드 — 응답 언어 env(DEFAULT_RESPONSE_LANGUAGE 등)와 요청의 설정 언어 입구 정규화(chat/language-policy normalizeLanguagePreference)가 함께 쓴다 */
export const supportedLanguageSchema = z.enum([
    'ko', 'en', 'ja', 'zh', 'es', 'fr', 'de', 'pt', 'ru', 'ar',
    'hi', 'it', 'nl', 'sv', 'da', 'no', 'fi', 'th', 'vi', 'tr'
]);

// dev/test 외 모든 환경 (production, staging, uat, qa, ...) 은 시크릿 강제 — token-crypto.ts SAFE_TO_SKIP_ENVS 와 일관.
// staging/uat/qa 가 누락된 white-list 였던 기존 enum 은 deploy 시 silent token plaintext 위험을 만들었음.
const nodeEnvSchema = z.enum(['development', 'test', 'production', 'staging', 'uat', 'qa']);
const SAFE_ENVS_FOR_MISSING_SECRETS = new Set(['development', 'test']);
function isUnsafeEnv(env: string | undefined): boolean {
    return !SAFE_ENVS_FOR_MISSING_SECRETS.has(env ?? '');
}
const logLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);

/**
 * BLACKLIST_FAIL_MODE(블랙리스트 DB 조회 실패 시 refresh 처리) 파생 — 명시값('open'/'safe')은 그대로 쓰고,
 * 미설정이면 NODE_ENV=production 은 'safe'(거부: 탈취 refresh 재사용 창 봉쇄), 그 밖은 'open'(통과).
 */
export function resolveBlacklistFailMode(raw: string | undefined, nodeEnv: string | undefined): 'open' | 'safe' {
    if (raw === 'open' || raw === 'safe') return raw;
    return nodeEnv === 'production' ? 'safe' : 'open';
}

const booleanFromString = (defaultValue: boolean) =>
    z.preprocess((value) => {
        if (typeof value === 'boolean') {
            return value;
        }
        if (typeof value === 'string') {
            const normalized = value.trim().toLowerCase();
            if (normalized === 'true') {
                return true;
            }
            if (normalized === 'false') {
                return false;
            }
        }
        return value;
    }, z.boolean().default(defaultValue));

const nonNegativeIntWithDefault = (defaultValue: number) =>
    z.coerce.number().int().min(0).default(defaultValue);

const positiveIntWithDefault = (defaultValue: number) =>
    z.coerce.number().int().positive().default(defaultValue);

/** 백분율 목표(0 초과 100 미만, 소수 허용) — 미설정·빈값은 undefined(코드 기본값) */
const percentTargetOptional = z.preprocess(
    (v) => (v === undefined || v === '' ? undefined : Number(v)),
    z.number().gt(0).lt(100).optional(),
);

export const envSchema = z
    .object({
        // Core
        NODE_ENV: nodeEnvSchema.default('development'),
        PORT: positiveIntWithDefault(SERVER_CONFIG.DEFAULT_PORT),
        SERVER_HOST: z.string().default('0.0.0.0'),
        // API 수신 바인드 주소(2026-11-07 점검) — 미설정이면 env-defaults 의 0.0.0.0. SERVER_HOST(표시용)와 별개.
        LISTEN_HOST: z.string().optional(),
        DATABASE_URL: z.string().default('postgresql://localhost:5432/openmake_llm'),

        // Auth
        JWT_SECRET: z.string().default(''),
        ADMIN_PASSWORD: z.string().default(''),
        DEFAULT_ADMIN_EMAIL: z.string().default('admin@localhost'),
        ADMIN_EMAILS: z.string().default(''),
        API_KEY_PEPPER: z.string().default(''),
        API_KEY_MAX_PER_USER: positiveIntWithDefault(5),
        // OAuth 토큰 AES-256-GCM 키 — 64자리 hex (openssl rand -hex 32).
        // dev/test 외 모든 환경 (production, staging, uat, qa) 에서 필수 — superRefine 검증.
        TOKEN_ENCRYPTION_KEY: z.string().default(''),

        // Security — Blacklist Policy. 기본값은 스키마가 아니라 resolveBlacklistFailMode(NODE_ENV 따라)가 정한다
        BLACKLIST_FAIL_MODE: z.enum(['open', 'safe']).optional(),

        // Security — CSRF Double-Submit Cookie policy (additive)
        // off: disabled / warn: log mismatches, allow / enforce: 403 on mismatch
        // default 'enforce' — 프론트가 X-CSRF-Token 을 자동 주입(@openmake/api-client). 완화 필요 시 warn.
        CSRF_PROTECTION: z.enum(['off', 'warn', 'enforce']).default('enforce'),

        // Storage backend for rate-limiter and OAuth state (additive; default preserves single-instance)
        // memory: per-instance in-memory (current behavior) / redis: shared across instances
        STORAGE_BACKEND: z.enum(['memory', 'redis']).default('memory'),
        // Redis connection URL — required when STORAGE_BACKEND=redis
        REDIS_URL: z.string().default(''),

        // Knowledge 수집 worker — inprocess: API 가 poller 를 띄운다(기본) / external: 별도 프로세스(PM2 openmake-knowledge-worker)가 처리.
        // 실제 claim 권한은 DB knowledge_worker_mode 단일 행이 정한다(이 값과 다르면 그 소비자는 집지 않는다).
        KNOWLEDGE_WORKER_MODE: z.enum(['inprocess', 'external']).default('inprocess'),
        // 별도 worker 프로세스의 /health 포트(127.0.0.1) — 0 이면 열지 않는다
        KNOWLEDGE_WORKER_HEALTH_PORT: z.coerce.number().int().min(0).max(65535).default(0),

        // OAuth
        GOOGLE_CLIENT_ID: z.string().default(''),
        GOOGLE_CLIENT_SECRET: z.string().default(''),
        GITHUB_CLIENT_ID: z.string().default(''),
        GITHUB_CLIENT_SECRET: z.string().default(''),
        KAKAO_CLIENT_ID: z.string().default(''),
        KAKAO_CLIENT_SECRET: z.string().default(''),
        OAUTH_REDIRECT_URI: z.string().default(DEFAULT_CONFIG.oauthRedirectUri),
        /** 원격 MCP OAuth 콜백 origin 강제 (선택) — config/mcp-oauth.ts */
        MCP_OAUTH_REDIRECT_BASE: z.string().url().optional(),

        // CORS
        CORS_ORIGINS: z.string().default(DEFAULT_CONFIG.corsOrigins),

        // LLM Backend (vLLM via LiteLLM proxy)
        LLM_BASE_URL: z.url().default(DEFAULT_CONFIG.llmBaseUrl),
        LLM_API_KEY: z.string().default(DEFAULT_CONFIG.llmApiKey),
        LLM_DEFAULT_MODEL: z.string().min(1).default('qwen3.8-flash-next'),
        LLM_TIMEOUT: positiveIntWithDefault(120000).refine((value) => value <= LLM_TIMEOUT_MAX_MS, {
            message: `LLM_TIMEOUT must be between 1 and ${LLM_TIMEOUT_MAX_MS} milliseconds`,
        }),
        LLM_WARMUP_TIMEOUT_MS: positiveIntWithDefault(10000).refine((value) => value <= 60000, {
            message: 'LLM_WARMUP_TIMEOUT_MS must be between 1 and 60000 milliseconds',
        }),
        LLM_HOURLY_TOKEN_LIMIT: nonNegativeIntWithDefault(300000),
        /** 로컬 브리지 — 같은 deviceId 재등록 때 기존 연결의 생존 확인 대기(ms) (config/local-bridge.ts) */
        LOCAL_BRIDGE_REREGISTER_PROBE_MS: positiveIntWithDefault(5000),
        QUOTA_FAIL_MODE: z.enum(['open', 'closed']).optional(),
        QUOTA_EXCEEDED_ACTION: z.enum(['reject', 'degrade']).optional(),
        USER_MONTHLY_COST_BUDGET_MICROS: nonNegativeIntWithDefault(0),
        QUOTA_DEGRADE_MODEL_MAP: z.string().optional(),
        /** MCP·워크플로(F13/F16, 2026-09-17) — 관리자 UI 실시간 조정 대상 */
        MCP_TOOL_LIST_STALE_MS: nonNegativeIntWithDefault(600_000),
        AGENT_TASK_HITL_PARK_ON_TIMEOUT: z.enum(['true', 'false']).optional(),
        AGENT_TASK_QUEUE_PRIORITY_MAX: nonNegativeIntWithDefault(10),
        /** 로컬 vLLM 스케줄링 필드(PR-13, 기본 OFF) — 관리자 UI 그룹 llm 에서 실시간 조정 */
        LLM_PREFIX_CACHE_SALT_MODE: z.enum(['off', 'user']).optional(),
        LLM_PRIORITY_ENABLED: z.enum(['true', 'false']).optional(),
        /** SLO 목표(F24.8, 145) — 관리자 UI 그룹 slo 에서 실시간 조정 */
        SLO_CHAT_AVAILABILITY_TARGET: percentTargetOptional,
        SLO_CHAT_TTFT_P95_MS: nonNegativeIntWithDefault(15_000),
        SLO_AGENT_TASK_SUCCESS_TARGET: percentTargetOptional,
        SLO_EVAL_PASS_TARGET: percentTargetOptional,
        LLM_WEEKLY_TOKEN_LIMIT: nonNegativeIntWithDefault(5000000),
        /** 외부 모델 정책 JSON(Control Plane 기초) — 파싱은 config/external-model-policy, 형식 검증은 registry */
        EXTERNAL_MODEL_POLICY: z.string().optional(),
        /** 로컬 브라우저 사이트 허용 목록 JSON(Companion P2) — 승인 없이 입력을 허용할 사이트. 형식 검증은 registry */
        BROWSER_SITE_POLICY: z.string().optional(),
        /** 확장 원본 정책(M2, 기본 켜짐) — 해석·검증은 config/extension-source-policy · system-settings-registry */
        EXTENSION_SOURCE_POLICY_ENFORCED: z.string().optional(),
        EXTENSION_ARBITRARY_URL_INSTALL: z.string().optional(),
        EXTENSION_SOURCE_POLICY: z.string().optional(),
        /** 확장 MCP 서버 정책(§8-3, 기본 켜짐) — 해석·검증은 config/extension-mcp-server-policy · system-settings-registry */
        EXTENSION_MCP_SERVER_POLICY_ENFORCED: z.string().optional(),
        EXTENSION_MCP_SERVER_POLICY: z.string().optional(),
        /** 확장 카탈로그 주기 동기화(M4, opt-in) — 해석은 config/env, 검증은 system-settings-registry */
        EXTENSION_CATALOG_AUTO_SYNC_ENABLED: z.string().optional(),
        EXTENSION_CATALOG_SYNC_INTERVAL_MS: z.string().optional(),
        /**
         * vLLM `extra_body.reasoning_effort` 전송 활성화 (opt-in 기본).
         *
         * 기본 'false' — vLLM 이 `--reasoning-parser deepseek_r1|qwen3|...` 없이 가동된
         * 환경에서 unknown body param 거절을 방지하기 위함. 사용 모델/서버가 reasoning
         * 을 지원하면 .env 에서 'true' 로 명시 활성화.
         */
        LLM_ENABLE_REASONING_EFFORT: z.string().default('false'),
        /**
         * thinking 요약 헤드라인 (클로드 웹식) — 생각 종료 시 'summary' role 모델이
         * 한 줄 요약을 생성해 WS thinking_summary 이벤트로 전송. 'false' 면 헤드라인 없이
         * 타임라인 UI 만 표시 (요약 LLM 호출 없음).
         */
        THINKING_SUMMARY_ENABLED: z.string().default('true'),
        /** Tail 라우팅 셰도우 모드 — 게이트 결정 계산/적재만, 실행 무변경 (기본 false). */
        TAIL_ROUTING_SHADOW_ENABLED: z.string().default('false'),
        /**
         * Tail 라우팅 Stage 2B — factual tail(모델이 틀릴 법하고 사실 검증 가능) 판정 시
         * web_search 를 강제 포함 + 첫 턴 tool_choice 강제(그라운딩). 셰도우로 tail 농축
         * 확인 후 활성화할 것. 발동 여부는 routing_shadow_decisions.grounding_fired 에 적재.
         */
        TAIL_ROUTING_STAGE2B_ENABLED: z.string().default('false'),
        SEARCH_SEMANTIC_RERANK_SHADOW: z.string().default('false'),
        SEARCH_SEMANTIC_RERANK_ENABLED: z.string().default('true'),
        /**
         * LiteLLM 통합 게이트웨이로 inference 를 라우팅할 외부 provider id 콤마 목록
         * (예: 'openrouter,ollama-cloud,nvidia'). 빈값(기본) = 전부 direct.
         * OAuth provider(chatgpt)는 목록과 무관하게 direct 유지.
         */
        LLM_GATEWAY_PROVIDERS: z.string().optional(),
        LLM_ROLE_GATEWAY_CANARY: z.string().optional(),
        LLM_ROLE_GATEWAY_PROVIDERS: z.string().optional(),
        /**
         * Qwen3 등 reasoning 모델의 `extra_body.chat_template_kwargs.enable_thinking` 토글.
         *
         * reasoning 모델은 `enable_thinking` 기본값에 따라 매 응답 reasoning 을 발생시켜
         * GB10 (Grace Blackwell, ~1 PF FP4) 환경에서 컴퓨트 한계로 TTFB 8s+ 가 발생할 수 있음.
         *
         * 기본 'true' (DISABLE thinking by default) — 명시적 think 옵션이 있을 때만 활성화.
         * 측정: reasoning 모델 + GB10 기준 TTFB 8.2s → 3.1s 단축 (62%).
         */
        LLM_DISABLE_THINKING_BY_DEFAULT: z.string().default('false'),
        // LLM_EMBEDDING_MODEL / LLM_EMBEDDING_BASE_URL: 2026-05-19 제거 (vector cache/semantic router 폐기)

        // Logging
        LOG_LEVEL: logLevelSchema.default('info'),

        // External
        GOOGLE_API_KEY: z.string().default(''),
        GOOGLE_CSE_ID: z.string().default(''),
        GITHUB_TOKEN: z.string().default(''),
        // 확장·스킬 git 설치의 서버 공용 GitHub 토큰 — 사용자 토큰이 없을 때만, 공개 저장소에만 쓴다(git-fetcher)
        GIT_INGEST_GITHUB_TOKEN: z.string().default(''),
        VAPID_PUBLIC_KEY: z.string().default(''),
        VAPID_PRIVATE_KEY: z.string().default(''),
        VAPID_SUBJECT: z.string().optional(),
        APNS_KEY_ID: z.string().default(''),
        APNS_TEAM_ID: z.string().default(''),
        APNS_PRIVATE_KEY: z.string().default(''),
        // 운영자 알림 webhook (Slack/Discord incoming) — severity 별 URL 우선, 없으면 단일 URL fallback
        OPERATOR_WEBHOOK_URL: z.string().default(''),
        OPERATOR_WEBHOOK_URL_CRITICAL: z.string().default(''),
        OPERATOR_WEBHOOK_URL_WARNING: z.string().default(''),
        OPERATOR_WEBHOOK_URL_INFO: z.string().default(''),
        // 운영자 알림 메일(SMTP) — 포트가 비었거나 잘못되면 메일 채널만 비활성화한다.
        SMTP_HOST: z.string().default(''),
        SMTP_PORT: smtpPort.transform(Number).optional().catch(undefined),
        SMTP_USER: z.string().default(''),
        SMTP_PASSWORD: z.string().default(''),
        ALERT_EMAIL_TO: z.string().default(''),

        // Database Pool
        DB_POOL_MAX: positiveIntWithDefault(20),
        DB_POOL_MIN: nonNegativeIntWithDefault(5),

        // Limits and storage
        DOCUMENT_TTL_HOURS: positiveIntWithDefault(1),
        MAX_UPLOADED_DOCUMENTS: positiveIntWithDefault(100),
        MAX_CONVERSATION_SESSIONS: positiveIntWithDefault(1000),
        SESSION_TTL_DAYS: positiveIntWithDefault(30),
        USER_DATA_PATH: z.string().default('./data/users'),

        // Swagger
        SWAGGER_BASE_URL: z.string().default(''),

        // Language Policy
        ENABLE_DYNAMIC_RESPONSE_LANGUAGE: booleanFromString(true),
        DEFAULT_RESPONSE_LANGUAGE: supportedLanguageSchema.default('ko'),
        LANGUAGE_DETECTION_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.7),
        LANGUAGE_FALLBACK_LANGUAGE: supportedLanguageSchema.default('en'),

        // Cookie Security (HTTPS 없이 production 운영 시 false)
        COOKIE_SECURE: booleanFromString(false),

        // HTTPS 없는 production 환경에서 COOKIE_SECURE=false 를 허용하는 명시적 opt-out.
        // 기본 false — 운영자가 리스크를 인지하고 .env 에 직접 true 로 설정해야만 가드 통과.
        ALLOW_INSECURE_COOKIES: booleanFromString(false),

        // Security — Trusted Proxies (쉼표 구분 문자열, 기본: loopback,linklocal,uniquelocal)
        TRUSTED_PROXIES: z.string().optional(),

    })
    .superRefine((data, ctx) => {
        const canary = data.LLM_ROLE_GATEWAY_CANARY?.trim();
        const roles = data.LLM_ROLE_GATEWAY_PROVIDERS?.trim();
        if (canary && (roles || !/^[a-z0-9-]+:[A-Za-z0-9_-]+$/.test(canary) ||
            !data.LLM_GATEWAY_PROVIDERS?.split(',').some(id => id.trim() === canary.split(':')[0]))) {
            ctx.addIssue({ code: 'custom', path: ['LLM_ROLE_GATEWAY_CANARY'],
                message: 'Specify one chat provider:userId and leave LLM_ROLE_GATEWAY_PROVIDERS empty' });
        }
        if ((roles || canary) &&
            (!data.LLM_API_KEY.trim() || data.LLM_API_KEY.trim() === DEFAULT_CONFIG.llmApiKey)) {
            ctx.addIssue({ code: 'custom', path: ['LLM_API_KEY'], message: 'Role gateway requires a configured master key' });
        }
        // dev/test 가 아닌 모든 환경 (production, staging, uat, qa, ...) 에서 시크릿 강제.
        // 화이트리스트 (production 만 검사) 패턴은 staging silent fallback 위험을 만들어 사용 안 함.
        if (!isUnsafeEnv(data.NODE_ENV)) {
            return;
        }

        if (!data.JWT_SECRET || data.JWT_SECRET.length < 32) {
            ctx.addIssue({
                code: 'custom',
                path: ['JWT_SECRET'],
                message: `JWT_SECRET must be at least 32 characters in ${data.NODE_ENV} environment`,
            });
        }

        if (!data.API_KEY_PEPPER || data.API_KEY_PEPPER.trim() === '') {
            ctx.addIssue({
                code: 'custom',
                path: ['API_KEY_PEPPER'],
                message: `API_KEY_PEPPER is required in ${data.NODE_ENV} environment for API key hashing security`,
            });
        }

        // TOKEN_ENCRYPTION_KEY: 누락 시 OAuth 토큰 평문 저장 → DB 백업 노출 시 자격증명 유출.
        // token-crypto.ts assertTokenEncryptionKeyForProduction 와 동일 규칙 — 부팅 더 빠른 시점에서 검출.
        if (!data.TOKEN_ENCRYPTION_KEY || data.TOKEN_ENCRYPTION_KEY.length === 0) {
            ctx.addIssue({
                code: 'custom',
                path: ['TOKEN_ENCRYPTION_KEY'],
                message: `TOKEN_ENCRYPTION_KEY is required in ${data.NODE_ENV} environment (openssl rand -hex 32). OAuth tokens are stored plaintext without it.`,
            });
        } else if (data.TOKEN_ENCRYPTION_KEY.length !== 64) {
            ctx.addIssue({
                code: 'custom',
                path: ['TOKEN_ENCRYPTION_KEY'],
                message: `TOKEN_ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes). Current length: ${data.TOKEN_ENCRYPTION_KEY.length}`,
            });
        }
    });
