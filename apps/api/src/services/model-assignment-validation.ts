/**
 * @module services/model-assignment-validation
 * @description 모델 배정 값(fullId) 검증 — 사용자 역할 매핑·Custom Agent 모델 공용 규칙.
 *
 * 규칙 (user-model-roles PUT 과 동일):
 *   - 외부 fullId: 카탈로그 존재 + openai-compatible + 그 사용자의 BYOK 키 등록·활성 필수
 *   - 로컬 태그: LiteLLM /v1/models 대조 (서버 무응답 시 fail-open — 저장 유지 정책)
 *
 * @returns 실패 사유 문자열, 통과 시 null
 */
import { getPool } from '../data/models/unified-database';
import { ExternalKeysRepository } from '../data/repositories/external-keys-repo';
import { EXTERNAL_PROVIDER_CATALOG } from '../config/external-providers';
import { isExternalFullId, toLocalModelTag } from '../config/model-roles';
import {
    createExternalProviderInstance,
    buildOAuthSessionPersist,
} from '../providers/provider-router';
import { summarizeProviderError } from '../providers/provider-error-summary';
import { createClient } from '../llm';
import { createLogger } from '../utils/logger';
import { MODEL_PROBE } from '../config/model-defaults';

const logger = createLogger('ModelAssignmentValidation');

/** 배정 시점 실호출 probe 타임아웃 (ms) — env override */
const ASSIGNMENT_PROBE_TIMEOUT_MS = Number(process.env.MODEL_ASSIGNMENT_PROBE_TIMEOUT_MS) || 20000;

/** 로컬 모델 미존재 오류 메시지에 안내할 로컬 태그 최대 개수 */
const LOCAL_TAG_HINT_MAX = 10;

async function validateExternalAssignment(userId: string, fullId: string): Promise<string | null> {
    const idx = fullId.indexOf(':');
    const providerId = fullId.slice(0, idx);
    const modelId = fullId.slice(idx + 1);
    if (!modelId) return `모델 id 가 비어 있습니다: '${fullId}'`;

    const entry = EXTERNAL_PROVIDER_CATALOG.find((p) => p.id === providerId);
    if (!entry) return `카탈로그에 없는 provider: '${providerId}'`;
    if (entry.sdkType !== 'openai-compatible') {
        return `provider '${providerId}' (sdkType=${entry.sdkType}) 는 모델 배정을 지원하지 않습니다`;
    }

    const keysRepo = new ExternalKeysRepository(getPool());
    const keyRow = await keysRepo.getByUserAndProvider(userId, providerId, { includeDisabled: true });
    if (!keyRow) return `'${providerId}' API 키를 먼저 등록하세요`;
    if (!keyRow.enabled) return `'${providerId}' API 키가 꺼져 있습니다`;

    // 실호출 probe — /models 카탈로그에 있어도 계정별로 추론이 404/403 인 모델이 있다
    // (NVIDIA 무료티어 등). 실제 역할 수행 불가 모델을 배정 시점에 거부한다.
    //
    // provider 별 호출 규약 차이(OAuth 세션·Responses API 등)는 공용 팩토리가 흡수한다 —
    // 직접 LLMClient 를 조립하면 ChatGPT(OAuth) 처럼 base_url+Bearer 규약이 아닌
    // provider 가 Cloudflare 403 으로 떨어진다 (2026-07-26 라이브에서 확인).
    const plaintextKey = await keysRepo.decryptKey(userId, providerId);
    if (!plaintextKey) return `'${providerId}' 키 복호화 실패`;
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
            return `'${fullId}' 모델이 ${Math.round(ASSIGNMENT_PROBE_TIMEOUT_MS / 1000)}초 안에 응답하지 않아 배정하지 않았습니다. 잠시 뒤 다시 시도하거나 다른 모델을 선택하세요`;
        }
        return `'${fullId}' 모델은 현재 이 API 키로 응답하지 않습니다 (역할 수행 불가): ${summarizeProviderError(msg)}`;
    }
    return null;
}

async function validateLocalAssignment(tag: string): Promise<string | null> {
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
            return `LLM 서버에 없는 로컬 모델: '${tag}' (사용 가능: ${hint})`;
        }
    } catch (err) {
        logger.warn(`로컬 모델 검증 스킵 (LLM 서버 무응답): ${err instanceof Error ? err.message : String(err)}`);
    }
    return null;
}

/** fullId 배정 검증 단일 진입점 — 실패 사유 문자열 또는 null(통과) */
export async function validateModelAssignment(userId: string, fullId: string): Promise<string | null> {
    if (isExternalFullId(fullId)) {
        return validateExternalAssignment(userId, fullId);
    }
    const tag = toLocalModelTag(fullId);
    return tag ? validateLocalAssignment(tag) : `해석 불가한 모델 id: '${fullId}'`;
}
