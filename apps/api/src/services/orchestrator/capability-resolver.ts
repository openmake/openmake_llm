/**
 * @module services/orchestrator/capability-resolver
 * @description capability(이미지·비전·영상·오디오·임베딩)→실행 대상 해석.
 *
 * "역할&모델"(model-role-resolver — 텍스트 LLM 을 누가 쓰는가)과 별개 축.
 * 결정적 매핑이라 LLM 판단 경계(A형)와 무관.
 *
 * 우선순위: 사용자 오버라이드(model_assignments scope=userId, BYOK 필요)
 *         → 전역 DB(scope='__global__', 외부면 서버 공용 키 필요)
 *         → 코드 기본값(config/capabilities CAPABILITY_DEFAULTS, 보통 로컬)
 *
 * 키 정책(config/capabilities CAPABILITY_KEY_POLICY): actor-byok capability(text.embed)는 배정 출처와 무관하게
 * 외부 모델을 행위자 사용자의 BYOK 로만 실행한다 — 서버 공용 키를 쓰지 않고, 사용자 문맥이 없으면 명시 실패.
 *
 * 불변식 — **호출은 LiteLLM 게이트웨이 하나로만**:
 *  - 로컬: `LLM_BASE_URL` + master key, model = alias 그대로
 *  - 외부: `LLM_GATEWAY_PROVIDERS` 편입 provider 만. model = `<provider>/<model>`,
 *    Authorization = master, `x-api-key` = 사용자/서버 키 (openai-compat-provider 의 헤더 계약과 동일)
 *  - direct 전용 provider(chatgpt OAuth 등)는 배정 자체를 거부한다.
 *  - 예외: jobs-v1 영상(video-runtime 이 describeProviderSupport().direct 로 선언 — hasa)은 게이트웨이가 프록시하지
 *    못하는 커스텀 API 라 사용자 키로 provider 직결(`transport: 'direct'`, 도구가 SSRF 고정 fetch 사용).
 *  - 예외: hasa 이미지 생성·편집(image-runtime 이 같은 방식으로 선언) — 게이트웨이가 이미지 경로의 SDK 재시도를 2 로 고정해
 *    5xx·429 면 upstream 3회를 보내고 끌 방법이 없어(2026-11-11 실측) 직결한다. 한 번 호출 = provider 한 번.
 *  - 로컬 음악 생성(ACE-Step)은 2026-09-23 부터 다른 로컬 capability 와 같은 LiteLLM 경로다(전용 주소 없음).
 *    외부는 Gemini 의 Lyria 만 받는다 — 네이티브 API(`direct.api: 'native'`, 카탈로그 `nativeApi` 의 고정 주소·헤더)로 직결한다.
 *
 * 실패는 조용히 폴백하지 않고 CapabilityUnavailableError(code) 로 명시한다 — 도구가
 * 사용자에게 사유를 안내해야 "이미지가 안 나온다" 가 설정 문제임을 알 수 있다.
 */
import type { ModelSlotErrorCode, ModelSlotErrorParams } from '@openmake/shared-types';
import { getConfig } from '../../config';
import {
    GLOBAL_CAPABILITY_SCOPE,
    CAPABILITY_DEFAULTS,
    CAPABILITY_ENDPOINT,
    CAPABILITY_LIMITS,
    CAPABILITY_LABELS_KO,
    capabilityKeyPolicy,
    disabledCapabilities,
    providerParamDefaults,
    type Capability,
} from '../../config/capabilities';
import { EXTERNAL_PROVIDER_CATALOG } from '../../config/external-providers';
import { isExternalFullId, toLocalModelTag } from '../../config/model-roles';
import { getPool } from '../../data/models/unified-database';
import { CapabilityModelsRepository, type CapabilityModelRow } from '../../data/repositories/capability-models-repo';
import { ExternalKeysRepository } from '../../data/repositories/external-keys-repo';
import { ServerExternalKeysRepository } from '../../data/repositories/server-external-keys-repo';
import { isCustomBaseUrl } from '../../providers/base-url';
import { refuseAssignment, type AssignmentRefusal } from '../model-assignment-refusal';
import { checkServerKeyBudget } from '../server-key-quota';
import { AppError } from '../../utils/error-handler';
import { createLogger } from '../../utils/logger';
import type { DirectTransport } from '../../capability-contract/types';

const logger = createLogger('CapabilityResolver');

/** 내부 전용 문맥은 배정 화면에 오지 않으므로 계약(ModelSlotErrorCode)에 없다 */
export type CapabilityUnavailableCode = ModelSlotErrorCode | 'CAPABILITY_INTERNAL_ONLY';

export class CapabilityUnavailableError extends AppError {
    /** params 는 화면이 제 언어로 까닭을 적는 데 쓰는 값이다 */
    constructor(message: string, code: CapabilityUnavailableCode, public readonly params?: ModelSlotErrorParams) {
        super(message, 400, true, code);
    }
}

/** 실효 모델을 정하지 못한 오류 → 응답에 싣는 까닭. 해석기가 낸 것이 아니면(DB 장애 등) 읽지 못한 것으로 본다 */
export function effectiveFailure(err: unknown): { error: string; code: ModelSlotErrorCode; errorParams?: ModelSlotErrorParams } {
    const error = err instanceof Error ? err.message : String(err);
    if (!(err instanceof CapabilityUnavailableError)) return { error, code: 'CAPABILITY_LOOKUP_FAILED' };
    return { error, code: err.code as ModelSlotErrorCode, ...(err.params ? { errorParams: err.params } : {}) };
}

export interface CapabilityTarget {
    capability: Capability;
    fullId: string;
    providerId: string;
    /** LiteLLM 에 보내는 model 값 (로컬 alias 또는 `<provider>/<model>`) */
    model: string;
    /** 게이트웨이 base URL (끝 슬래시 없음) */
    baseUrl: string;
    /** 엔드포인트 경로 — CAPABILITY_ENDPOINT */
    endpoint: string;
    headers: Record<string, string>;
    params: Record<string, string>;
    source: 'user' | 'global' | 'default';
    /** 비용 주체 — user: 사용자 BYOK(external_provider_usage) · server: 운영자 공용 키(server_external_key_usage + 일/월 상한) · local: 로컬 vLLM(사용자 토큰 쿼터) */
    costOwner: 'user' | 'server' | 'local';
    /** 'gateway'(기본 — 운영자가 정한 주소로 일반 fetch, 로컬 음악 서버 포함) | 'direct' — jobs-v1 영상처럼 사용자 키로 provider 직결(SSRF 고정 fetch) */
    transport: 'gateway' | 'direct';
    /** costOwner=server 일 때 그 키의 상한 — preflight 가 원자적 예약(P04)에 쓴다 */
    serverBudget?: { dailyTokenLimit: number; monthlyTokenLimit: number | null };
}

/** 배정 시점 검증 — 저장 전에 같은 규칙을 적용해 해석 시점 실패를 앞당긴다 */
export async function validateCapabilityAssignment(
    scope: string,
    fullId: string,
    deps: { userKeys?: ExternalKeysRepository; serverKeys?: ServerExternalKeysRepository } = {},
    capability?: Capability,
): Promise<AssignmentRefusal | null> {
    // 소유 handler 의 provider 지원 판정(P06 `describeProviderSupport`) — 기능별 제약은 그 add-on 이 선언한다
    if (capability) {
        const { getCapabilityRegistry } = await import('../../runtime-ports/capability-runtime');
        const support = getCapabilityRegistry().get(capability)?.handler.describeProviderSupport?.({
            fullId, providerId: isExternalFullId(fullId) ? splitFullId(fullId).providerId : 'local-llm', isExternal: isExternalFullId(fullId),
        });
        if (support && !support.supported) return refuseAssignment('CAPABILITY_UNSUPPORTED', support.reason, isExternalFullId(fullId) ? { provider: splitFullId(fullId).providerId } : {});
    }
    if (!isExternalFullId(fullId)) {
        return toLocalModelTag(fullId) ? null : refuseAssignment('MODEL_ID_INVALID', `해석 불가한 모델 id: '${fullId}'`);
    }
    const { providerId, modelId } = splitFullId(fullId);
    const provider = { provider: providerId };
    if (!modelId) return refuseAssignment('MODEL_ID_INVALID', `모델 id 가 비어 있습니다: '${fullId}'`);
    const entry = EXTERNAL_PROVIDER_CATALOG.find((p) => p.id === providerId);
    if (!entry) return refuseAssignment('CAPABILITY_PROVIDER_UNKNOWN', `카탈로그에 없는 provider: '${providerId}'`, provider);
    if (entry.sdkType !== 'openai-compatible') return refuseAssignment('CAPABILITY_UNSUPPORTED', `provider '${providerId}' 는 OpenAI 호환이 아니라 capability 배정을 지원하지 않습니다`, provider);
    if (!getConfig().llmGatewayProviders.includes(providerId)) {
        return refuseAssignment('CAPABILITY_PROVIDER_NOT_GATEWAY', `provider '${providerId}' 는 LiteLLM 게이트웨이에 편입되지 않아 배정할 수 없습니다 (LLM_GATEWAY_PROVIDERS)`, provider);
    }
    let baseUrl: string | null;
    const keyOwner = scope === GLOBAL_CAPABILITY_SCOPE ? 'server' : 'user';
    if (scope === GLOBAL_CAPABILITY_SCOPE) {
        // actor-byok 는 전역 배정도 행위자 사용자의 키로 실행한다 — 서버 공용 키를 요구하지 않는다
        if (capability && capabilityKeyPolicy(capability) === 'actor-byok') return null;
        const repo = deps.serverKeys ?? new ServerExternalKeysRepository(getPool());
        const row = await repo.get(providerId);
        if (!row || !row.isActive) return refuseAssignment(row ? 'CAPABILITY_KEY_INACTIVE' : 'CAPABILITY_KEY_MISSING', `'${providerId}' 서버 공용 키가 등록·활성 상태여야 전역 배정할 수 있습니다`, { ...provider, keyOwner });
        baseUrl = row.baseUrl ?? null;
    } else {
        const repo = deps.userKeys ?? new ExternalKeysRepository(getPool());
        const row = await repo.getByUserAndProvider(scope, providerId, { includeDisabled: true });
        if (!row) return refuseAssignment('CAPABILITY_KEY_MISSING', `'${providerId}' API 키를 먼저 등록하세요`, { ...provider, keyOwner });
        if (!row.enabled) return refuseAssignment('CAPABILITY_KEY_INACTIVE', `'${providerId}' API 키가 꺼져 있습니다 — 켠 뒤 배정하세요`, { ...provider, keyOwner });
        if (row.authMethod === 'oauth') return refuseAssignment('CAPABILITY_PROVIDER_NOT_GATEWAY', `'${providerId}' OAuth 연결은 게이트웨이를 거치지 않아 배정할 수 없습니다`, { ...provider, keyOwner, oauth: true });
        baseUrl = row.baseUrl ?? null;
    }
    // 게이트웨이 api_base 는 서버 통제 값만 쓴다 — 사용자 지정 endpoint 는 direct transport capability 만 받는다
    const direct = capability ? await directTransportFor(capability, fullId, providerId) : null;
    if (!direct && isCustomBaseUrl(providerId, baseUrl)) {
        return refuseAssignment('CAPABILITY_CUSTOM_ENDPOINT', `'${providerId}' 키의 사용자 지정 endpoint 는 capability 배정을 지원하지 않습니다 — 카탈로그 기본 주소로 되돌리거나 다른 모델을 배정하세요`, { ...provider, keyOwner });
    }
    return null;
}

/* ── 전역 캐시 (역할 해석기와 같은 TTL, 같은 프로세스 변경은 즉시 무효화) ── */
let globalCache: { map: Map<Capability, CapabilityModelRow>; fetchedAt: number } | null = null;

export function clearGlobalCapabilityCache(): void {
    globalCache = null;
}

async function getGlobalRow(repo: CapabilityModelsRepository, capability: Capability): Promise<CapabilityModelRow | null> {
    const now = Date.now();
    if (!globalCache || now - globalCache.fetchedAt > CAPABILITY_LIMITS.GLOBAL_CACHE_TTL_MS) {
        try {
            const rows = await repo.listGlobal();
            globalCache = { map: new Map(rows.map((r) => [r.capability, r])), fetchedAt: now };
        } catch (err) {
            logger.warn(`전역 capability 조회 실패 (캐시/기본값 유지): ${err instanceof Error ? err.message : String(err)}`);
            if (!globalCache) return null;
        }
    }
    return globalCache.map.get(capability) ?? null;
}

/** capability 소유 handler 가 선언한 direct transport(P08) — 없으면 게이트웨이 경로 */
async function directTransportFor(capability: Capability, fullId: string, providerId: string): Promise<DirectTransport | null> {
    const { getCapabilityRegistry } = await import('../../runtime-ports/capability-runtime');
    const verdict = getCapabilityRegistry().get(capability)?.handler.describeProviderSupport?.({ fullId, providerId, isExternal: true });
    return verdict?.supported && verdict.direct ? verdict.direct : null;
}

function splitFullId(fullId: string): { providerId: string; modelId: string } {
    const idx = fullId.indexOf(':');
    return { providerId: fullId.slice(0, idx), modelId: fullId.slice(idx + 1) };
}

function gatewayBase(): string {
    return getConfig().llmBaseUrl.replace(/\/+$/, '');
}

function localTarget(capability: Capability, fullId: string, params: Record<string, string>, source: CapabilityTarget['source']): CapabilityTarget {
    const cfg = getConfig();
    const tag = toLocalModelTag(fullId) ?? fullId;
    return {
        capability, fullId, providerId: 'local-llm', model: tag,
        baseUrl: gatewayBase(), endpoint: CAPABILITY_ENDPOINT[capability],
        headers: { Authorization: `Bearer ${cfg.llmApiKey}` },
        params, source, costOwner: 'local', transport: 'gateway',
    };
}

type ServerKeyRow = NonNullable<Awaited<ReturnType<ServerExternalKeysRepository['get']>>>;
interface CheckedExternal {
    providerId: string;
    modelId: string;
    entry: (typeof EXTERNAL_PROVIDER_CATALOG)[number];
    key: { kind: 'user'; userId: string; baseUrl: string | null } | { kind: 'server'; row: ServerKeyRow };
    /** 소유 handler 가 선언한 direct transport — 없으면 게이트웨이 경로 */
    direct: DirectTransport | null;
}

function customEndpointError(providerId: string, capability: Capability, keyOwner: ModelSlotErrorParams['keyOwner']): CapabilityUnavailableError {
    return new CapabilityUnavailableError(
        `'${providerId}' 키에 사용자 지정 endpoint 가 설정되어 있어 ${capability} 에 쓸 수 없습니다 — capability 호출은 카탈로그 기본 주소(게이트웨이)만 지원합니다`,
        'CAPABILITY_CUSTOM_ENDPOINT', { provider: providerId, keyOwner },
    );
}

/**
 * 외부 대상의 카탈로그·게이트웨이·키 **행** 검증(복호화 없음) — externalTarget 과
 * checkCapabilityTargetAvailability 가 같은 규칙을 쓴다. 실패는 CapabilityUnavailableError.
 */
async function checkExternal(
    capability: Capability,
    fullId: string,
    source: CapabilityTarget['source'],
    userId: string | undefined,
    deps: Pick<ResolveDeps, 'userKeys' | 'serverKeys'>,
): Promise<CheckedExternal> {
    const { providerId, modelId } = splitFullId(fullId);
    const [mine, servers] = (['user', 'server'] as const).map((keyOwner) => ({ provider: providerId, keyOwner }));
    const entry = EXTERNAL_PROVIDER_CATALOG.find((p) => p.id === providerId);
    if (!entry) throw new CapabilityUnavailableError(`카탈로그에 없는 provider '${providerId}'`, 'CAPABILITY_PROVIDER_UNKNOWN', { provider: providerId });
    if (!getConfig().llmGatewayProviders.includes(providerId)) {
        throw new CapabilityUnavailableError(`provider '${providerId}' 는 LiteLLM 게이트웨이 미편입 — capability 호출 불가`, 'CAPABILITY_PROVIDER_NOT_GATEWAY', { provider: providerId });
    }
    // direct transport 는 키 행 주소(userBaseUrl)를 그대로 쓴다 — 사용자 지정 endpoint 검사는 게이트웨이 경로에만
    const direct = await directTransportFor(capability, fullId, providerId);
    // 사용자 배정이거나 actor-byok capability 면 행위자 BYOK — 서버 공용 키로 전환하지 않는다
    if (source === 'user' || capabilityKeyPolicy(capability) === 'actor-byok') {
        if (!userId) {
            throw new CapabilityUnavailableError(
                `${capability} 외부 모델은 사용자 키로만 실행됩니다 — 사용자 문맥 없이 '${providerId}' 모델을 부를 수 없습니다`, 'CAPABILITY_KEY_MISSING', mine,
            );
        }
        // 실행 직전 BYOK 상태 검증 — 누락·OAuth(direct 전용) 는 각각 명시 실패. 전역/서버 키로 전환하지 않는다.
        const keyRow = await deps.userKeys.getByUserAndProvider(userId, providerId, { includeDisabled: true });
        if (!keyRow) throw new CapabilityUnavailableError(`'${providerId}' API 키가 등록되어 있지 않아 ${capability} 를 실행할 수 없습니다`, 'CAPABILITY_KEY_MISSING', mine);
        if (!keyRow.enabled) throw new CapabilityUnavailableError(`'${providerId}' API 키가 꺼져 있어 ${capability} 를 실행할 수 없습니다`, 'CAPABILITY_KEY_INACTIVE', mine);
        if (keyRow.authMethod === 'oauth') throw new CapabilityUnavailableError(`'${providerId}' OAuth 연결은 게이트웨이를 거치지 않아 ${capability} 에 쓸 수 없습니다`, 'CAPABILITY_PROVIDER_NOT_GATEWAY', { ...mine, oauth: true });
        if (!direct && isCustomBaseUrl(providerId, keyRow.baseUrl)) throw customEndpointError(providerId, capability, 'user');
        return { providerId, modelId, entry, key: { kind: 'user', userId, baseUrl: keyRow.baseUrl ?? null }, direct };
    }
    // 서버 공용 키 — 역할 경로(model-role-resolver)와 같은 정책: 등록·활성·일/월 상한을 실행 전에 검사(Codex 검토 1, 2026-09-12)
    const row = await deps.serverKeys.get(providerId);
    if (!row) throw new CapabilityUnavailableError(`'${providerId}' 서버 공용 키가 등록되어 있지 않아 ${capability} 를 실행할 수 없습니다`, 'CAPABILITY_KEY_MISSING', servers);
    if (!row.isActive) throw new CapabilityUnavailableError(`'${providerId}' 서버 공용 키가 비활성 상태입니다 (${capability})`, 'CAPABILITY_KEY_INACTIVE', servers);
    if (!direct && isCustomBaseUrl(providerId, row.baseUrl)) throw customEndpointError(providerId, capability, 'server');
    return { providerId, modelId, entry, key: { kind: 'server', row }, direct };
}

async function externalTarget(
    capability: Capability,
    fullId: string,
    params: Record<string, string>,
    source: CapabilityTarget['source'],
    userId: string | undefined,
    deps: ResolveDeps,
): Promise<CapabilityTarget> {
    const cfg = getConfig();
    params = { ...providerParamDefaults(splitFullId(fullId).providerId, capability), ...params };
    const { providerId, modelId, entry, key, direct } = await checkExternal(capability, fullId, source, userId, deps);

    let apiKey: string | null = null;
    let userBaseUrl: string | null = null;
    let serverBudget: CapabilityTarget['serverBudget'];
    if (key.kind === 'user') {
        apiKey = await deps.userKeys.decryptKey(key.userId, providerId);
        userBaseUrl = key.baseUrl;
    } else {
        const { row } = key;
        const budget = await checkServerKeyBudget(providerId, row.dailyTokenLimit, row.monthlyTokenLimit, Date.now());
        if (budget) throw new CapabilityUnavailableError(budget, 'CAPABILITY_KEY_BUDGET', { provider: providerId, keyOwner: 'server' });
        apiKey = await deps.serverKeys.decryptKey(providerId);
        userBaseUrl = row.baseUrl ?? null;
        serverBudget = { dailyTokenLimit: row.dailyTokenLimit, monthlyTokenLimit: row.monthlyTokenLimit };
    }
    const costOwner: CapabilityTarget['costOwner'] = key.kind === 'user' ? 'user' : 'server';
    if (!apiKey) {
        throw new CapabilityUnavailableError(
            `'${providerId}' 키가 없어 ${capability} 모델 '${modelId}' 를 호출할 수 없습니다 (${key.kind === 'user' ? 'BYOK 키' : '서버 공용 키'} 필요)`,
            'CAPABILITY_KEY_MISSING', { provider: providerId, keyOwner: key.kind },
        );
    }
    if (direct) {
        // 게이트웨이가 프록시 못 하는 provider API(소유 handler 가 선언) — 사용자/서버 키로 provider 직결(SSRF 고정 fetch)
        // native: 카탈로그에 고정된 네이티브 주소·인증 헤더만 쓴다(등록 base URL 은 OpenAI 호환 주소용이라 쓰지 않는다)
        if (direct.api === 'native' && !entry.nativeApi) {
            throw new CapabilityUnavailableError(`provider '${providerId}' 는 네이티브 API 직결을 지원하지 않습니다 (${capability})`, 'CAPABILITY_UNSUPPORTED', { provider: providerId });
        }
        const native = direct.api === 'native' ? entry.nativeApi : undefined;
        return {
            capability, fullId, providerId, model: modelId,
            baseUrl: (native ? native.baseUrl : (userBaseUrl || entry.defaultBaseUrl)).replace(/\/+$/, ''),
            endpoint: direct.endpoint,
            headers: native ? { [native.authHeader]: apiKey } : { Authorization: `Bearer ${apiKey}` },
            params, source, costOwner, transport: 'direct', ...(serverBudget ? { serverBudget } : {}),
        };
    }
    return {
        capability, fullId, providerId, model: `${providerId}/${modelId}`,
        baseUrl: gatewayBase(), endpoint: CAPABILITY_ENDPOINT[capability],
        headers: { Authorization: `Bearer ${cfg.llmApiKey}`, 'x-api-key': apiKey },
        params, source, costOwner, transport: 'gateway', ...(serverBudget ? { serverBudget } : {}),
    };
}

interface ResolveDeps {
    models: CapabilityModelsRepository;
    userKeys: ExternalKeysRepository;
    serverKeys: ServerExternalKeysRepository;
}

function defaultDeps(): ResolveDeps {
    const pool = getPool();
    return {
        models: new CapabilityModelsRepository(pool),
        userKeys: new ExternalKeysRepository(pool),
        serverKeys: new ServerExternalKeysRepository(pool),
    };
}

interface PickedAssignment {
    fullId: string;
    params: Record<string, string>;
    source: CapabilityTarget['source'];
}

/**
 * 배정 우선순위(① 사용자 → ② 전역 → ③ 코드 기본값)로 fullId·params 를 고른다 — 키는 보지 않는다. 미배정이면 null.
 * accept 가 거른 배정은 건너뛰고 다음 순위를 본다(내부 전용 해석이 외부 배정을 넘길 때 — resolveCapabilityTarget).
 */
async function pickAssignment(
    capability: Capability, userId: string | undefined, d: Pick<ResolveDeps, 'models'>,
    accept: (fullId: string) => boolean = () => true,
): Promise<PickedAssignment | null> {
    // ① 사용자 오버라이드
    if (userId) {
        let row: CapabilityModelRow | null = null;
        try {
            row = await d.models.get(userId, capability);
        } catch (err) {
            // "설정 없음" 과 "조회 장애" 를 섞지 않는다 — 장애는 명시 실패(다른 자격증명으로 조용히 전환 금지, Codex 검토 2026-09-12)
            throw new CapabilityUnavailableError(
                `${capability} 사용자 배정 조회 실패: ${err instanceof Error ? err.message : String(err)}`, 'CAPABILITY_LOOKUP_FAILED',
            );
        }
        if (row && accept(row.fullId)) return { fullId: row.fullId, params: row.params, source: 'user' };
    }

    // ② 전역 DB
    const global = await getGlobalRow(d.models, capability);
    if (global && accept(global.fullId)) return { fullId: global.fullId, params: global.params, source: 'global' };

    // ③ 코드 기본값 — 외부 fullId(env)는 키 정책을 따른다(actor-byok 면 사용자 키, 그 밖은 서버 키 분기에서 명시 실패)
    const fallback = CAPABILITY_DEFAULTS[capability];
    return fallback && accept(fallback) ? { fullId: fallback, params: {}, source: 'default' } : null;
}

/** 운영자가 끈 capability(`CAPABILITY_DISABLED`)는 배정과 무관하게 거절 — 안내가 "배정하라"로 사용자를 헛걸음시키지 않게 */
function assertCapabilityEnabled(capability: Capability): void {
    if (!disabledCapabilities().has(capability)) return;
    throw new CapabilityUnavailableError(
        `${CAPABILITY_LABELS_KO[capability]}(${capability}) 기능은 이 서버에서 현재 사용할 수 없습니다(관리자가 꺼 둠). 모델을 배정해도 동작하지 않으니 관리자에게 문의하세요.`,
        'CAPABILITY_DISABLED',
    );
}

/**
 * capability의 실행 대상을 해석한다. 미배정·키 없음은 throw(CapabilityUnavailableError) —
 * 호출부는 message 를 그대로 사용자 안내로 쓴다.
 *
 * opts.internalOnly — 반출 내부 전용 문맥(config/egress-policy). 역할 해석(agent-task/role-client `chooseAgentModel`)과 같은 규칙으로
 * 외부 배정은 쓰지 않고 내부(로컬) 모델로 바꾼다: 같은 우선순위에서 외부 배정을 건너뛰고 첫 내부 배정을 쓴다.
 * 내부 배정이 하나도 없으면 외부로 보내지 않고 CAPABILITY_INTERNAL_ONLY 로 실패한다.
 */
export async function resolveCapabilityTarget(
    capability: Capability,
    userId?: string,
    deps: Partial<ResolveDeps> = {},
    opts: { internalOnly?: boolean } = {},
): Promise<CapabilityTarget> {
    assertCapabilityEnabled(capability);
    const d: ResolveDeps = { ...defaultDeps(), ...deps };
    if (opts.internalOnly) {
        const internal = await pickAssignment(capability, userId, d, (fullId) => !isExternalFullId(fullId));
        if (internal) return localTarget(capability, internal.fullId, internal.params, internal.source);
        throw new CapabilityUnavailableError(
            `${capability}: 내부 전용 작업이라 외부 모델로 보낼 수 없는데, 내부(로컬) 모델이 배정되어 있지 않습니다. 관리자에게 내부 모델 배정을 요청하세요.`,
            'CAPABILITY_INTERNAL_ONLY',
        );
    }
    const picked = await pickAssignment(capability, userId, d);
    if (picked) {
        return isExternalFullId(picked.fullId)
            ? externalTarget(capability, picked.fullId, picked.params, picked.source, userId, d)
            : localTarget(capability, picked.fullId, picked.params, picked.source);
    }

    throw new CapabilityUnavailableError(
        `${capability} 모델이 배정되어 있지 않습니다. 설정 → 모델 & 응답 → 모델 배정에서 배정하세요.`,
        'CAPABILITY_UNASSIGNED',
    );
}

export interface CapabilityAssignment {
    fullId: string;
    providerId: string;
    /** 게이트웨이에 보내는 model 값(해석기와 같은 규칙 — 로컬 태그 또는 `<provider>/<model>`) */
    model: string;
    /** 배정 params(외부면 provider 기본 params 를 먼저 깐다 — externalTarget 과 같다) */
    params: Record<string, string>;
    source: CapabilityTarget['source'];
}

/**
 * 지금 배정된 모델만 알려 준다 — 키 행 조회·복호화를 하지 않는다(실행 가능 여부는 checkCapabilityTargetAvailability).
 * 목록 화면·사용자 문맥 없는 관리자 실효 표시가 쓴다. 미배정이면 null, 사용자 배정 조회 장애는 CAPABILITY_LOOKUP_FAILED.
 * direct transport(provider 직결)의 model 표기는 반영하지 않는다(게이트웨이 경로 기준).
 */
export async function describeCapabilityAssignment(
    capability: Capability,
    userId?: string,
    deps: Partial<ResolveDeps> = {},
): Promise<CapabilityAssignment | null> {
    const picked = await pickAssignment(capability, userId, { models: deps.models ?? new CapabilityModelsRepository(getPool()) });
    if (!picked) return null;
    if (!isExternalFullId(picked.fullId)) {
        return { ...picked, providerId: 'local-llm', model: toLocalModelTag(picked.fullId) ?? picked.fullId };
    }
    const { providerId, modelId } = splitFullId(picked.fullId);
    return {
        ...picked, providerId, model: `${providerId}/${modelId}`,
        params: { ...providerParamDefaults(providerId, capability), ...picked.params },
    };
}

/**
 * 설정 화면의 실효 줄 — 사용자 문맥이 없는데(관리자 전역 화면) actor-byok capability 면 실행 주체가 각 사용자라
 * 키를 검사하지 않고 배정만 `keyPolicy: 'actor-byok'` 로 돌려준다. 서버 모델은 누구의 키도 쓰지 않으므로 keyPolicy 가 없다. 그 밖은 resolveCapabilityTarget 과 같다(실패는 throw).
 */
export async function describeEffectiveCapabilityTarget(
    capability: Capability,
    userId?: string,
    deps: Partial<ResolveDeps> = {},
): Promise<{ fullId: string; source: CapabilityTarget['source']; keyPolicy?: 'actor-byok' }> {
    assertCapabilityEnabled(capability);
    if (!userId && capabilityKeyPolicy(capability) === 'actor-byok') {
        const a = await describeCapabilityAssignment(capability, undefined, deps);
        if (!a) {
            throw new CapabilityUnavailableError(`${capability} 모델이 배정되어 있지 않습니다. 설정 → 모델 & 응답 → 모델 배정에서 배정하세요.`, 'CAPABILITY_UNASSIGNED');
        }
        return { fullId: a.fullId, source: a.source, ...(isExternalFullId(a.fullId) ? { keyPolicy: 'actor-byok' as const } : {}) };
    }
    const t = await resolveCapabilityTarget(capability, userId, deps);
    return { fullId: t.fullId, source: t.source };
}

/**
 * 배정을 조회하지 않고 **명시된 fullId** 로 capability 대상을 해석한다.
 * (예: 기록된 임베딩 index 의 provider_ref 로 그 index 와 동일한 모델을 재현할 때)
 * fullId 를 해석할 수 없으면(로컬 태그 아님·카탈로그 밖·키 없음) 조용히 폴백하지 않고 throw 한다.
 * userId 를 주면 사용자 BYOK, 없으면 서버 공용 키(전역) 경로를 쓴다(로컬은 무관). actor-byok capability 는 userId 가 필수다.
 * params 는 그대로 요청에 싣는다(예: 색인이 기록한 `dimensions` — 응답 차원이 색인과 어긋나지 않게).
 */
export async function resolveCapabilityTargetForModel(
    capability: Capability,
    fullId: string,
    userId?: string,
    deps: Partial<ResolveDeps> = {},
    params: Record<string, string> = {},
): Promise<CapabilityTarget> {
    const d: ResolveDeps = { ...defaultDeps(), ...deps };
    if (isExternalFullId(fullId)) {
        return externalTarget(capability, fullId, params, userId ? 'user' : 'global', userId, d);
    }
    if (!toLocalModelTag(fullId)) {
        throw new CapabilityUnavailableError(`해석 불가한 모델 id: '${fullId}'`, 'CAPABILITY_PROVIDER_UNKNOWN');
    }
    return localTarget(capability, fullId, params, 'default');
}

export type CapabilityAvailability = { ok: true } | { ok: false; code: CapabilityUnavailableCode; message: string };

/**
 * 명시된 fullId 를 지금 실행할 수 있는지 — 카탈로그·게이트웨이·키 행(존재·활성·OAuth)만 보고 **복호화하지 않는다**
 * (목록 N개에 키 복호화 N회를 하지 않기 위함). 키 선택 규칙은 resolveCapabilityTargetForModel 과 같다.
 * 서버 공용 키 경로의 일/월 상한은 보지 않는다(실행 시점 검사).
 */
export async function checkCapabilityTargetAvailability(
    capability: Capability,
    fullId: string,
    userId?: string,
    deps: Partial<ResolveDeps> = {},
): Promise<CapabilityAvailability> {
    if (!isExternalFullId(fullId)) {
        return toLocalModelTag(fullId) ? { ok: true } : { ok: false, code: 'CAPABILITY_PROVIDER_UNKNOWN', message: `해석 불가한 모델 id: '${fullId}'` };
    }
    const d: ResolveDeps = { ...defaultDeps(), ...deps };
    try {
        await checkExternal(capability, fullId, userId ? 'user' : 'global', userId, d);
        return { ok: true };
    } catch (err) {
        if (err instanceof CapabilityUnavailableError) return { ok: false, code: err.code as CapabilityUnavailableCode, message: err.message };
        throw err;
    }
}

