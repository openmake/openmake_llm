/**
 * ============================================================
 * ModelRoleResolver — 역할(role)→실행 LLMClient 해석 (3단 폴백)
 * ============================================================
 *
 * Role-based Multi-Agent Orchestration 의 정책 진입점.
 * 역할별 모델을 아래 우선순위로 해석해 실행용 LLMClient 를 만든다.
 *
 *   ① 사용자별 매핑 (model_assignments scope=userId, userId 필요)
 *      — 외부 provider fullId 허용. 그 사용자의 BYOK 키(user_external_api_keys)로
 *        OpenAI 호환 경로를 선택해 LLMClient 를 생성.
 *   ② 전역 DB 매핑 (model_assignments scope=__global__ — Admin UI, 60s 캐시. 외부 fullId 는
 *      서버 공용 키(server_external_api_keys) 필요)
 *   ③ 전역 env (OMK_<ROLE>_MODEL — 외부 fullId 는 서버 공용 키 필요)
 *   ④ LLM_DEFAULT_MODEL (로컬 default)
 *
 * 폴백 정책 = fail-open: 상위 티어 해석 실패(키 삭제·만료·비활성, anthropic sdk,
 * lookup 오류 등)는 throw 하지 않고 사유를 degraded 에 기록한 뒤 다음 티어로
 * 내려간다. 역할 경유 호출은 백그라운드(부팅 복구·스케줄러)에서도 돌기 때문에
 * 여기서 죽으면 안 된다. (사용자가 채팅에서 명시 선택한 모델의 실패는 기존
 * provider-gate 경로가 에러를 노출 — 이 모듈과 무관.)
 *
 * 외부 provider 는 현 카탈로그 전부가 openai-compatible 이므로 LLMClient
 * (OpenAI SDK thin wrapper) 를 baseUrl/apiKey 오버라이드로 재사용한다.
 * anthropic sdkType 은 LLMClient 로 호출 불가 → 로컬 폴백 (카탈로그 복귀 시
 * IProvider 어댑터 경로로 확장).
 *
 * 참고: LLMClient.chat() 의 model-pool(context-fit) 라우팅은 model 이
 * MODEL_POOL_CONFIG.defaultModel 과 같을 때만 동작하므로 외부 모델엔 자동으로
 * 적용되지 않는다 — 외부는 provider 자체 한도에 의존.
 *
 * @module services/model-role-resolver
 */

import { getConfig } from '../config';
import {
    ModelRole,
    getModelForRole,
    hasRoleEnvOverride,
    isExternalFullId,
    toLocalModelTag,
} from '../config/model-roles';
import { EXTERNAL_PROVIDER_CATALOG } from '../config/external-providers';
import { createClient, LLMClient } from '../llm';
import { externalClientTiming, throttleExternalClient } from '../llm/external-throttle';
import {
    createExternalProviderInstance,
    buildOAuthSessionPersist,
} from '../providers/provider-router';
import { createProviderRoleClient } from '../providers/chatgpt-oauth/role-client';
import { ExternalKeysRepository } from '../data/repositories/external-keys-repo';
import { UserModelRolesRepository } from '../data/repositories/user-model-roles-repo';
import { ServerExternalKeysRepository } from '../data/repositories/server-external-keys-repo';
import { GlobalModelRolesRepository } from '../data/repositories/global-model-roles-repo';
import { getPool } from '../data/models/unified-database';
import { checkServerKeyBudget, recordServerKeyUsage } from './server-key-quota';
import { createLogger } from '../utils/logger';
import { recordLlmCost } from './cost/cost-ledger-service';
import { recordByokCallUsage } from './cost/byok-usage';
import { roleTransport } from './role-transport';
import type { ToolScopeBase } from './external-tool-evidence';
import type { LLMConfig } from '../llm/types';

const logger = createLogger('ModelRoleResolver');

/**
 * BYOK 역할 클라이언트의 사용량 훅 — 호출 1건에 원장 이벤트 1건 + 사용량 표 1행, 금액은 원장이 매긴 값(recordByokCallUsage).
 * API 키·OAuth 두 경로가 같은 훅을 쓴다. 공급자가 준 확정 비용이 있으면 원장·사용량 표가 그 값을 쓴다.
 */
function byokRoleUsageHook(repo: ExternalKeysRepository, userId: string, providerId: string, role: ModelRole): NonNullable<LLMConfig['onUsage']> {
    return (u) => {
        void recordByokCallUsage(repo, {
            userId, providerId, modelId: u.model, inputTokens: u.promptTokens, outputTokens: u.completionTokens,
            directCostUsdMicros: u.costUsdMicros, feature: `role:${role}`,
        }).catch(() => { /* 관측 실패 무시 */ });
    };
}

/** 사용자별 역할→모델 매핑 조회 인터페이스 (실구현: user-model-roles-repo) */
export interface UserModelRoleLookup {
    /** 매핑된 fullId ('local-llm:tag' | 'openrouter:model' | 로컬 태그) 또는 null */
    getRoleModel(userId: string, role: ModelRole): Promise<string | null>;
}

interface RoleClientResolution {
    client: LLMClient;
    role: ModelRole;
    /** 해석된 모델 fullId (로컬은 'local-llm:<tag>' 로 정규화) */
    fullId: string;
    providerId: string;
    modelId: string;
    /** 어느 티어에서 해석됐는지 — user(사용자 매핑) / global(전역 env) / default */
    source: 'user' | 'global' | 'default';
    /** 상위 티어 해석 실패로 폴백이 발생한 경우 그 사유 (관측/audit 용) */
    degraded?: string;
    /** 외부 API 키 경로의 도구 판정 범위 — 비밀 없음(키는 지문만). 로컬·OAuth 경로는 없다(외부 하네스 P1) */
    toolScope?: ToolScopeBase;
}

interface ResolveRoleClientOptions {
    /** 사용자별 매핑·BYOK 키 소유자. 미지정 시 전역/기본 티어만 사용. */
    userId?: string;
    /** 사용자별 매핑 조회 — 미주입 시 사용자 티어 스킵 (PR2 에서 실 repo 연결) */
    userMappingLookup?: UserModelRoleLookup;
    /** 외부 BYOK 키 저장소 — 미주입 시 외부 모델 매핑은 폴백 처리 */
    externalKeysRepo?: ExternalKeysRepository;
    /**
     * 서버 공용 키 저장소 — 전역(env/DB) 티어의 외부 fullId 실행용.
     * 미주입 시 전역 외부 fullId 는 종전대로 로컬 강등. (사용자 티어와 무관 —
     * 운영자 opt-in 2중:
     * 전역 매핑 설정 + 서버 키 등록)
     */
    serverKeysRepo?: ServerExternalKeysRepository;
    /** 전역 DB 매핑(Admin UI, L3) 저장소 — 미주입 시 env 전역 티어로 직행 */
    globalRolesRepo?: GlobalModelRolesRepository;
}

/**
 * 전역 DB 매핑 캐시 — per-call DB 조회 방지. TTL 내 변경은 최대 TTL 만큼 지연 반영
 * (같은 프로세스의 admin API 변경은 clearGlobalRolesCache 로 즉시 반영).
 */
const GLOBAL_ROLES_CACHE_TTL_MS = parseInt(process.env.GLOBAL_MODEL_ROLES_CACHE_TTL_MS || '60000', 10);
let globalRolesCache: { map: Map<string, string>; fetchedAt: number } | null = null;

export function clearGlobalRolesCache(): void {
    globalRolesCache = null;
}

async function getGlobalDbRole(repo: GlobalModelRolesRepository, role: ModelRole): Promise<string | null> {
    const now = Date.now();
    if (!globalRolesCache || now - globalRolesCache.fetchedAt > GLOBAL_ROLES_CACHE_TTL_MS) {
        try {
            const rows = await repo.list();
            globalRolesCache = { map: new Map(rows.map((r) => [r.role, r.fullModelId])), fetchedAt: now };
        } catch (err) {
            // DB 장애 — fail-open (env/default 티어로). 캐시가 있으면 stale 사용.
            logger.warn(`전역 DB 매핑 조회 실패: ${err instanceof Error ? err.message : String(err)}`);
            if (!globalRolesCache) return null;
        }
    }
    return globalRolesCache.map.get(role) ?? null;
}

/** 서버 전체 배정에 적힌 모델(DB → 역할 env → 기본 모델) — 사용자 매핑은 보지 않고 클라이언트도 만들지 않는다. 없으면 빈 문자열 */
export async function assignedGlobalModel(role: ModelRole, repo: GlobalModelRolesRepository): Promise<string> {
    return (await getGlobalDbRole(repo, role)) ?? getModelForRole(role);
}

function catalogEntry(providerId: string) {
    return EXTERNAL_PROVIDER_CATALOG.find((p) => p.id === providerId);
}

/** 로컬 모델 태그로 실행 클라이언트 구성 (base config = LiteLLM proxy) */
function buildLocalResolution(
    role: ModelRole,
    tag: string,
    source: RoleClientResolution['source'],
    userId: string | undefined,
    degraded: string | undefined,
): RoleClientResolution {
    return {
        client: createClient({ model: tag, userId }),
        role,
        fullId: `local-llm:${tag}`,
        providerId: 'local-llm',
        modelId: tag,
        source,
        degraded,
    };
}

/**
 * 사용자 매핑의 외부 fullId 를 BYOK 키로 실행 클라이언트화.
 * 실패 시 throw 하지 않고 실패 사유 문자열을 반환한다 (fail-open 폴백용).
 */
async function tryBuildExternalResolution(
    role: ModelRole,
    fullId: string,
    userId: string,
    externalKeysRepo: ExternalKeysRepository | undefined,
): Promise<RoleClientResolution | string> {
    const idx = fullId.indexOf(':');
    const providerId = fullId.slice(0, idx);
    const modelId = fullId.slice(idx + 1);
    if (!modelId) return `'${fullId}' 모델 id 누락`;

    if (!externalKeysRepo) return `externalKeysRepo 미주입 — '${providerId}' 사용 불가`;

    const entry = catalogEntry(providerId);
    if (!entry) return `카탈로그에 없는 provider '${providerId}'`;
    if (entry.sdkType !== 'openai-compatible') {
        return `provider '${providerId}' sdkType '${entry.sdkType}' 은 role 실행 미지원 (openai-compatible 만)`;
    }

    const keyRow = await externalKeysRepo.getByUserAndProvider(userId, providerId, { includeDisabled: true });
    if (!keyRow) return `'${providerId}' API 키 미등록`;
    if (!keyRow.enabled) return `'${providerId}' API 키가 꺼져 있습니다`;

    const plaintextKey = await externalKeysRepo.decryptKey(userId, providerId);
    if (!plaintextKey) return `'${providerId}' 키 복호화 실패`;

    // OAuth provider(ChatGPT 등)는 baseUrl+Bearer 규약이 아니라 provider 계층이
    // 호출 규약(세션·Responses API)을 갖는다. LLMClient 로 직결하면 Cloudflare 403
    // 이 나고 조용히 로컬 폴백되어 배정이 무시된다 (2026-07-26 라이브 확인).
    if (keyRow.authMethod === 'oauth') {
        try {
            const provider = createExternalProviderInstance(
                keyRow,
                plaintextKey,
                buildOAuthSessionPersist(externalKeysRepo, userId, providerId),
            );
            return {
                // provider 스로틀(세마포어·429 백오프·실행 힌트) — 이 어댑터는 createClient 를 거치지 않으므로 여기서 감싼다
                // ("감싸는 곳은 createClient 한 곳" 원칙의 명시 예외, 중첩 아님). 어댑터 derive() 는 자신을 돌려주고 프록시가 그것을 프록시로 바꾼다.
                client: throttleExternalClient(createProviderRoleClient({
                    provider, modelId, userId,
                    // BYOK 사용량 귀속 — API 키 provider(아래 createClient 분기)와 동일 규약.
                    // 이 어댑터는 LLMClient 본체를 우회하므로 훅을 명시 전달해야 기록된다.
                    onUsage: byokRoleUsageHook(externalKeysRepo, userId, providerId, role),
                }), providerId),
                role,
                fullId,
                providerId,
                modelId,
                source: 'user',
            };
        } catch (err) {
            return `'${providerId}' OAuth role 클라이언트 생성 실패: ${err instanceof Error ? err.message : String(err)}`;
        }
    }

    const baseUrl = keyRow.baseUrl || entry.defaultBaseUrl;
    const { gateway, toolScope } = roleTransport(`user:${userId}`, fullId, baseUrl, plaintextKey);
    return {
        client: createClient({
            baseUrl, apiKey: plaintextKey, model: modelId, userId, providerId, gateway,
            ...externalClientTiming(getConfig().llmTimeout),
            // 외부 BYOK 는 로컬 vLLM 용량을 쓰지 않으므로 토큰 쿼터 면제 (정책: LLMConfig.quotaExempt)
            quotaExempt: true,
            // BYOK 사용량 귀속 — 비용 대시보드(external_provider_usage) 반영 (fire-and-forget)
            onUsage: byokRoleUsageHook(externalKeysRepo, userId, providerId, role),
        }),
        role,
        fullId,
        providerId,
        modelId,
        source: 'user',
        toolScope,
    };
}

/**
 * 전역 티어의 외부 fullId 를 서버 공용 키로 실행 클라이언트화.
 * 실패 시 실패 사유 문자열 반환 (fail-open 폴백용). 상한(hard gate) 포함.
 */
async function tryBuildServerKeyResolution(
    role: ModelRole,
    fullId: string,
    userId: string | undefined,
    serverKeysRepo: ServerExternalKeysRepository,
): Promise<RoleClientResolution | string> {
    const idx = fullId.indexOf(':');
    const providerId = fullId.slice(0, idx);
    const modelId = fullId.slice(idx + 1);
    if (!modelId) return `'${fullId}' 모델 id 누락`;

    const entry = catalogEntry(providerId);
    if (!entry) return `카탈로그에 없는 provider '${providerId}'`;
    if (entry.sdkType !== 'openai-compatible') {
        return `provider '${providerId}' sdkType '${entry.sdkType}' 은 role 실행 미지원`;
    }

    const row = await serverKeysRepo.get(providerId);
    if (!row) return `서버 공용 키 미등록 ('${providerId}')`;
    if (!row.isActive) return `서버 공용 키 비활성 ('${providerId}')`;

    const budgetReason = await checkServerKeyBudget(
        providerId, row.dailyTokenLimit, row.monthlyTokenLimit, Date.now(),
    );
    if (budgetReason) return budgetReason;

    const plaintextKey = await serverKeysRepo.decryptKey(providerId);
    if (!plaintextKey) return `서버 키 복호화 실패 ('${providerId}')`;

    const baseUrl = row.baseUrl || entry.defaultBaseUrl;
    const { gateway, toolScope } = roleTransport('global', fullId, baseUrl, plaintextKey);
    return {
        client: createClient({
            baseUrl, apiKey: plaintextKey, model: modelId, userId, providerId, gateway,
            ...externalClientTiming(getConfig().llmTimeout),
            // 외부 provider — 로컬 쿼터 면제 (서버 키 자체 상한은 recordServerKeyUsage 가 별도 관리)
            quotaExempt: true,
            // 서버 키 사용량 귀속(운영자 비용 뷰) + 상한 카운터 누적
            onUsage: (u) => {
                // 서버 키 사용량 표(server_external_key_usage)에는 금액 열이 없다 — 금액은 원장만(확정 비용이 있으면 그 값)
                void recordLlmCost({ userId, model: `${providerId}:${u.model}`, external: true, costOwner: 'server', promptTokens: u.promptTokens, completionTokens: u.completionTokens, directCostUsdMicros: u.costUsdMicros, ctx: { feature: `role:${role}` } });
                void serverKeysRepo.recordUsage({
                    providerId, modelId: u.model, role, callerUserId: userId,
                    inputTokens: u.promptTokens, outputTokens: u.completionTokens,
                });
                void recordServerKeyUsage(providerId, u.promptTokens + u.completionTokens, Date.now());
            },
        }),
        role,
        fullId,
        providerId,
        modelId,
        source: 'global',
        // 전역은 서버 공용 키로만 판정한다 — 사용자 키의 관찰과 섞이지 않는다
        toolScope,
    };
}

/**
 * 역할에 대한 실행 LLMClient 를 3단 폴백으로 해석한다.
 * 어떤 경우에도 throw 하지 않고 최소한 로컬 default 클라이언트를 반환한다
 * (LLM_DEFAULT_MODEL 미설정 등 전역 설정 오류는 기존 경로와 동일하게
 * 호출 시점 에러로 드러난다).
 */
export async function resolveRoleClient(
    role: ModelRole,
    opts: ResolveRoleClientOptions = {},
): Promise<RoleClientResolution> {
    const cfg = getConfig();
    const degradedReasons: string[] = [];

    // ① 사용자별 매핑
    if (opts.userId && opts.userMappingLookup) {
        let mapped: string | null = null;
        try {
            mapped = await opts.userMappingLookup.getRoleModel(opts.userId, role);
        } catch (err) {
            degradedReasons.push(`사용자 매핑 조회 실패: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (mapped) {
            if (isExternalFullId(mapped)) {
                const result = await tryBuildExternalResolution(role, mapped, opts.userId, opts.externalKeysRepo)
                    .catch((err) => `외부 클라이언트 구성 실패: ${err instanceof Error ? err.message : String(err)}`);
                if (typeof result !== 'string') return result;
                degradedReasons.push(result);
            } else {
                const tag = toLocalModelTag(mapped);
                if (tag) {
                    return buildLocalResolution(role, tag, 'user', opts.userId, undefined);
                }
                degradedReasons.push(`사용자 매핑 값 해석 불가: '${mapped}'`);
            }
        }
    }

    // ② 전역 DB 매핑 (Admin UI, L3 — Phase B). env 전역보다 우선.
    if (opts.globalRolesRepo) {
        const dbGlobal = await getGlobalDbRole(opts.globalRolesRepo, role);
        if (dbGlobal) {
            if (isExternalFullId(dbGlobal)) {
                if (opts.serverKeysRepo) {
                    const result = await tryBuildServerKeyResolution(role, dbGlobal, opts.userId, opts.serverKeysRepo)
                        .catch((err) => `서버 키 해석 실패: ${err instanceof Error ? err.message : String(err)}`);
                    if (typeof result !== 'string') {
                        if (degradedReasons.length > 0) result.degraded = degradedReasons.join(' → ');
                        return result;
                    }
                    degradedReasons.push(result);
                } else {
                    degradedReasons.push(`전역 DB 매핑 외부 fullId '${dbGlobal}' — 서버 키 저장소 미주입`);
                }
            } else {
                const dbTag = toLocalModelTag(dbGlobal);
                if (dbTag) {
                    const degraded = degradedReasons.length > 0 ? degradedReasons.join(' → ') : undefined;
                    return buildLocalResolution(role, dbTag, 'global', opts.userId, degraded);
                }
                degradedReasons.push(`전역 DB 매핑 값 해석 불가: '${dbGlobal}'`);
            }
        }
    }

    // ③ 전역 env / ④ 로컬 default — getModelForRole 이 두 티어를 합쳐 처리
    const globalValue = getModelForRole(role);
    const source: RoleClientResolution['source'] = hasRoleEnvOverride(role) ? 'global' : 'default';
    let tag = toLocalModelTag(globalValue);
    if (!tag) {
        // 전역 티어의 외부 fullId — 서버 공용 키가 등록돼 있으면 그 키로 실행 (Phase A).
        if (opts.serverKeysRepo) {
            const result = await tryBuildServerKeyResolution(role, globalValue, opts.userId, opts.serverKeysRepo)
                .catch((err) => `서버 키 해석 실패: ${err instanceof Error ? err.message : String(err)}`);
            if (typeof result !== 'string') {
                if (degradedReasons.length > 0) result.degraded = degradedReasons.join(' → ');
                return result;
            }
            degradedReasons.push(result);
        } else {
            degradedReasons.push(`전역 role 의 외부 fullId '${globalValue}' — 서버 키 저장소 미주입`);
        }
        tag = cfg.llmDefaultModel;
    }

    const degraded = degradedReasons.length > 0 ? degradedReasons.join(' → ') : undefined;
    if (degraded) {
        logger.warn(`role '${role}' 해석 폴백 (user=${opts.userId ?? '-'}): ${degraded}`);
        // audit 기록 (fire-and-forget) — 사용자 매핑이 조용히 무시되는 것을 관측 가능하게.
        // CRITICAL_ACTIONS 미포함이므로 alert 없이 이력만 남는다.
        void (async () => {
            try {
                const { getAuditService } = await import('./AuditService');
                await getAuditService().logAudit({
                    action: 'model_role_fallback',
                    userId: opts.userId,
                    resourceType: 'model_role',
                    details: { role, reason: degraded },
                });
            } catch { /* audit 실패는 해석 결과에 영향 없음 */ }
        })();
    }
    return buildLocalResolution(role, tag, source, opts.userId, degraded);
}

/**
 * 배정된 모델 fullId 를 실행 클라이언트로 해석 — Custom Agent 모델(user_agents.model)
 * 등 "role 이 아닌 정의 단위" 배정용. 외부 fullId 는 그 사용자의 BYOK 키로 실행,
 * 실패는 로컬 default 로 fail-open (degraded 사유 반환).
 */
export async function resolveAssignedModelClient(
    fullId: string,
    userId: string,
): Promise<{ client: LLMClient; fullId: string; degraded?: string }> {
    const cfg = getConfig();
    const localFallback = (degraded: string) => {
        logger.warn(`배정 모델 '${fullId}' 해석 폴백 (user=${userId}): ${degraded}`);
        return {
            client: createClient({ model: cfg.llmDefaultModel, userId }),
            fullId: `local-llm:${cfg.llmDefaultModel}`,
            degraded,
        };
    };

    if (isExternalFullId(fullId)) {
        try {
            const repo = new ExternalKeysRepository(getPool());
            const result = await tryBuildExternalResolution('spawn', fullId, userId, repo);
            if (typeof result !== 'string') {
                return { client: result.client, fullId };
            }
            return localFallback(result);
        } catch (err) {
            return localFallback(`외부 클라이언트 구성 실패: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    const tag = toLocalModelTag(fullId) ?? cfg.llmDefaultModel;
    return { client: createClient({ model: tag, userId }), fullId: `local-llm:${tag}` };
}

/**
 * 소비처 편의 진입점 — 사용자 매핑/외부 키 repo 를 DB pool 로 자동 구성해
 * resolveRoleClient 를 호출한다. 플래그 OFF·userId 없음·pool 미초기화(부팅 초기)
 * 는 전역/기본 티어로 자연 폴백 (fail-open).
 */
export async function resolveRoleClientForUser(
    role: ModelRole,
    userId?: string,
): Promise<RoleClientResolution> {
    const opts: ResolveRoleClientOptions = { userId };
    try {
        const pool = getPool();
        // 서버 키·전역 DB 매핑 티어는 사용자 티어와 무관 (운영자 opt-in)
        opts.serverKeysRepo = new ServerExternalKeysRepository(pool);
        opts.globalRolesRepo = new GlobalModelRolesRepository(pool);
        if (userId) {
            opts.userMappingLookup = new UserModelRolesRepository(pool);
            opts.externalKeysRepo = new ExternalKeysRepository(pool);
        }
    } catch (err) {
        // pool 미초기화(부팅 초기) 등 — 전역 env/default 티어만으로 진행 (fail-open)
        logger.warn(`role '${role}' repo 구성 실패 — 전역 티어 폴백: ${err instanceof Error ? err.message : String(err)}`);
    }
    return resolveRoleClient(role, opts);
}
