/**
 * @module services/model-assignment-validation
 * @description 모델 배정 값(fullId) 검증 — 사용자 역할 매핑·Custom Agent 모델 공용 규칙.
 *
 * 규칙 (user-model-roles PUT 과 동일):
 *   - 외부 fullId: 카탈로그 존재 + openai-compatible + 그 사용자의 BYOK 키 등록·활성 필수
 *   - 로컬 태그: LiteLLM /v1/models 대조 (서버 무응답 시 fail-open — 저장 유지 정책)
 *
 * @returns 받지 않는 까닭(model-assignment-refusal), 통과 시 null
 */
import { getPool } from '../data/models/unified-database';
import { ExternalKeysRepository } from '../data/repositories/external-keys-repo';
import { EXTERNAL_PROVIDER_CATALOG } from '../config/external-providers';
import { isExternalFullId, toLocalModelTag } from '../config/model-roles';
import {
    createExternalProviderInstance,
    buildOAuthSessionPersist,
} from '../providers/provider-router';
import { summarizeProviderError, upstreamErrorText } from '../providers/provider-error-summary';
import { createClient } from '../llm';
import { createLogger } from '../utils/logger';
import { MODEL_PROBE } from '../config/model-defaults';
import { externalToolPolicy } from '../config/runtime-limits';
import { ServerExternalKeysRepository } from '../data/repositories/server-external-keys-repo';
import { roleTransport } from './role-transport';
import { lookup, type ToolScopeBase } from './external-tool-evidence';
import { refuseAssignment, type AssignmentRefusal } from './model-assignment-refusal';

const logger = createLogger('ModelAssignmentValidation');

/** 배정 시점 실호출 probe 타임아웃 (ms) — env override */
const ASSIGNMENT_PROBE_TIMEOUT_MS = Number(process.env.MODEL_ASSIGNMENT_PROBE_TIMEOUT_MS) || 20000;

/** 로컬 모델 미존재 오류 메시지에 안내할 로컬 태그 최대 개수 */
const LOCAL_TAG_HINT_MAX = 10;

async function validateExternalAssignment(userId: string, fullId: string): Promise<AssignmentRefusal | null> {
    const idx = fullId.indexOf(':');
    const providerId = fullId.slice(0, idx);
    const modelId = fullId.slice(idx + 1);
    const mine = { provider: providerId, keyOwner: 'user' } as const;
    if (!modelId) return refuseAssignment('MODEL_ID_INVALID', `모델 id 가 비어 있습니다: '${fullId}'`);

    const entry = EXTERNAL_PROVIDER_CATALOG.find((p) => p.id === providerId);
    if (!entry) return refuseAssignment('CAPABILITY_PROVIDER_UNKNOWN', `카탈로그에 없는 provider: '${providerId}'`, { provider: providerId });
    if (entry.sdkType !== 'openai-compatible') {
        return refuseAssignment('CAPABILITY_UNSUPPORTED', `provider '${providerId}' (sdkType=${entry.sdkType}) 는 모델 배정을 지원하지 않습니다`, { provider: providerId });
    }

    const keysRepo = new ExternalKeysRepository(getPool());
    const keyRow = await keysRepo.getByUserAndProvider(userId, providerId, { includeDisabled: true });
    if (!keyRow) return refuseAssignment('CAPABILITY_KEY_MISSING', `'${providerId}' API 키를 먼저 등록하세요`, mine);
    if (!keyRow.enabled) return refuseAssignment('CAPABILITY_KEY_INACTIVE', `'${providerId}' API 키가 꺼져 있습니다`, mine);

    // 실호출 probe — /models 카탈로그에 있어도 계정별로 추론이 404/403 인 모델이 있다
    // (NVIDIA 무료티어 등). 실제 역할 수행 불가 모델을 배정 시점에 거부한다.
    //
    // provider 별 호출 규약 차이(OAuth 세션·Responses API 등)는 공용 팩토리가 흡수한다 —
    // 직접 LLMClient 를 조립하면 ChatGPT(OAuth) 처럼 base_url+Bearer 규약이 아닌
    // provider 가 Cloudflare 403 으로 떨어진다 (2026-07-26 라이브에서 확인).
    const plaintextKey = await keysRepo.decryptKey(userId, providerId);
    if (!plaintextKey) return refuseAssignment('CAPABILITY_KEY_MISSING', `'${providerId}' 키 복호화 실패`, mine);
    const abort = new AbortController();
    try {
        const provider = createExternalProviderInstance(
            keyRow,
            plaintextKey,
            keyRow.authMethod === 'oauth'
                ? buildOAuthSessionPersist(keysRepo, userId, providerId)
                : undefined,
        );
        const timer = setTimeout(() => abort.abort(), ASSIGNMENT_PROBE_TIMEOUT_MS);
        timer.unref?.();
        try {
            await provider.streamChat(
                {
                    messages: [{ role: 'user', content: 'ping' }],
                    modelId,
                    maxTokens: MODEL_PROBE.MAX_TOKENS,
                    abortSignal: abort.signal,
                },
                {},
            );
        } finally {
            clearTimeout(timer);
        }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn(`모델 배정 probe 실패 (${fullId}): ${abort.signal.aborted ? `응답 없음(${ASSIGNMENT_PROBE_TIMEOUT_MS}ms)` : msg}`);
        // 중단은 이 확인의 시간 상한뿐이다 — "호출 중단" 대신 무엇이 일어났는지 알린다
        if (abort.signal.aborted) {
            const timeoutSeconds = Math.round(ASSIGNMENT_PROBE_TIMEOUT_MS / 1000);
            return refuseAssignment('MODEL_TIMEOUT', `'${fullId}' 모델이 ${timeoutSeconds}초 안에 응답하지 않아 배정하지 않았습니다. 잠시 뒤 다시 시도하거나 다른 모델을 선택하세요`, { provider: providerId, timeoutSeconds });
        }
        const detail = summarizeProviderError(upstreamErrorText(err));
        return refuseAssignment('MODEL_CALL_FAILED', `'${fullId}' 모델은 현재 이 API 키로 응답하지 않습니다 (역할 수행 불가): ${summarizeProviderError(msg)}`, { ...mine, ...(detail ? { detail } : {}) });
    }
    return null;
}

async function validateLocalAssignment(tag: string): Promise<AssignmentRefusal | null> {
    try {
        const client = createClient();
        const { models } = await client.listModels();
        if (models.length > 0 && !models.some((m) => m.name === tag)) {
            // 게이트웨이 목록엔 외부 provider 의 `provider/model` 항목이 수백 개 섞여 있어 전부 실으면
            // 400 본문이 수십 KB 가 된다 — 로컬 태그(슬래시 없음)만 상한까지 안내한다.
            const localTags = models.map((m) => m.name).filter((n) => !n.includes('/'));
            const listed = localTags.slice(0, LOCAL_TAG_HINT_MAX);
            const rest = localTags.length - listed.length;
            const hint = listed.join(', ') + (rest > 0 ? ` 외 ${rest}개` : '');
            return refuseAssignment('MODEL_NOT_SERVED', `LLM 서버에 없는 로컬 모델: '${tag}' (사용 가능: ${hint})`);
        }
    } catch (err) {
        logger.warn(`로컬 모델 검증 스킵 (LLM 서버 무응답): ${err instanceof Error ? err.message : String(err)}`);
    }
    return null;
}

/** Custom Agent 모델(user_agents.model)의 슬롯 이름 — EXTERNAL_TOOL_REQUIRED_SLOTS 에 적으면 배정 보호 대상이 된다 */
export const CUSTOM_AGENT_TOOL_SLOT = 'custom-agent';

/** 배정 검사가 볼 판정 범위 — 슬롯이 실제로 도는 경로(LLMClient 전송 경로)와 같게 만든다. 키가 없거나 OAuth 면 null(판정 없음) */
async function assignmentToolScope(fullId: string, owner: 'global' | { userId: string }): Promise<ToolScopeBase | null> {
    const providerId = fullId.slice(0, fullId.indexOf(':'));
    const entry = EXTERNAL_PROVIDER_CATALOG.find((p) => p.id === providerId);
    if (!entry || entry.sdkType !== 'openai-compatible') return null;
    if (owner === 'global') {
        // 전역 배정은 서버 공용 키로만 확인한다 — 사용자 키의 관찰을 빌려 쓰지 않는다
        const repo = new ServerExternalKeysRepository(getPool());
        const row = await repo.get(providerId);
        const key = row?.isActive ? await repo.decryptKey(providerId) : null;
        if (!row || !key) return null;
        return roleTransport('global', fullId, row.baseUrl || entry.defaultBaseUrl, key).toolScope;
    }
    const repo = new ExternalKeysRepository(getPool());
    const row = await repo.getByUserAndProvider(owner.userId, providerId, { includeDisabled: true });
    if (!row || row.authMethod === 'oauth') return null;
    const key = await repo.decryptKey(owner.userId, providerId);
    if (!key) return null;
    return roleTransport(`user:${owner.userId}`, fullId, row.baseUrl || entry.defaultBaseUrl, key).toolScope;
}

/**
 * 도구 필수 슬롯 배정 보호(외부 하네스 P1) — enforce 이고 운영자가 EXTERNAL_TOOL_REQUIRED_SLOTS 에 적은 슬롯일 때만,
 * 같은 경로(주인·키·엔드포인트·전송 방식)에서 미지원이 관찰된 외부 모델의 **신규·변경** 배정을 사유·대안과 함께 거절한다.
 * 기존 값 재저장·판정 미확정·목록에 없는 슬롯·내부 모델은 통과한다(미확정 배정은 실행 시 보호).
 * current 는 정책이 켜져 있을 때만 부른다 — 기본(off)에서는 DB 를 더 읽지 않는다.
 */
export async function toolContractReason(p: {
    slot: string; fullId: string; owner: 'global' | { userId: string }; current?: () => Promise<string | null | undefined>;
}): Promise<AssignmentRefusal | null> {
    const policy = externalToolPolicy();
    if (policy.mode !== 'enforce' || !policy.requiredSlots.includes(p.slot) || !isExternalFullId(p.fullId)) return null;
    if (p.current && (await p.current()) === p.fullId) return null;
    const base = await assignmentToolScope(p.fullId, p.owner);
    if (!base) return null;
    const now = Date.now();
    const unsupported = [false, true].some((stream) => lookup({ ...base, stream, choice: 'implicit-auto' }, now) === 'unsupported');
    if (!unsupported) return null;
    logger.warn(`도구 필수 슬롯 배정 거절: slot=${p.slot} model=${p.fullId} (같은 경로 미지원 관찰)`);
    return refuseAssignment('TOOLS_UNSUPPORTED',
        `'${p.fullId}' 모델은 이 키·경로에서 자동 도구 선택을 받지 않아 도구가 필요한 '${p.slot}' 슬롯에 배정하지 않았습니다. 도구 호출을 지원하는 다른 모델(내부 기본 모델 등)을 선택하세요`,
        { provider: p.fullId.slice(0, p.fullId.indexOf(':')), keyOwner: p.owner === 'global' ? 'server' : 'user' });
}

/** fullId 배정 검증 단일 진입점 — 받지 않는 까닭 또는 null(통과) */
export async function validateModelAssignment(userId: string, fullId: string): Promise<AssignmentRefusal | null> {
    if (isExternalFullId(fullId)) {
        return validateExternalAssignment(userId, fullId);
    }
    const tag = toLocalModelTag(fullId);
    return tag ? validateLocalAssignment(tag) : refuseAssignment('MODEL_ID_INVALID', `해석 불가한 모델 id: '${fullId}'`);
}
