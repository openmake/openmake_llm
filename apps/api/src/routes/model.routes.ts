/**
 * ============================================================
 * Model Routes - 모델 정보 API 라우트
 * ============================================================
 *
 * LLM 모델 정보 조회를 위한 REST API 엔드포인트입니다.
 * model-roles 레지스트리 기반으로 실제 사용 중인 로컬 모델을 반환합니다.
 *
 * @module routes/model.routes
 * @description
 * - GET /api/model - 현재 사용 중인 로컬 모델 정보
 * - GET /api/models - 사용 가능한 모델 목록 (model-roles 기반 단일 모델)
 * - GET /api/models/health - 모델 헬스체크 (admin only, 로컬 모델 환경에서는 stub)
 */

import { Router, Request, Response } from 'express';
import { success } from '../utils/api-response';
import { asyncHandler } from '../utils/error-handler';
import { createLogger } from '../utils/logger';
import { getModelForRole } from '../config/model-roles';
import { resolveLocalCapabilities } from '../config/model-defaults';
import { getLocalModels, findLocalModel, LOCAL_MODEL_ROLES, type LocalModelRole } from '../config/local-models';
import { localModelUnavailableCode, markUnavailable, UNSUPPORTED_KIND_REASON, type LocalModelUnavailableCode } from '../config/local-model-unavailable';
import { requireAuth, requireAdmin, optionalAuth } from '../auth';
import { getModelHealthMonitor } from '../services/model-health-monitor';
import { ExternalKeysRepository } from '../data/repositories/external-keys-repo';
import { getPool } from '../data/models/unified-database';
import { buildFullModelId } from '../providers/i-provider';
import { getProviderCatalogEntry, EXTERNAL_PROVIDER_CATALOG } from '../config/external-providers';
import { isRoleAssignableModel, isChatCapableModel } from '../config/role-model-filter';
import { resolveExternalModels } from '../services/external-models-catalog';
import { resolveCapabilityTarget } from '../services/orchestrator/capability-resolver';
import { UserRepository } from '../data/repositories/user-repository';
import { judgeDefaultModelSelection } from '../services/default-model-selection';
import type { DefaultModelSelection } from '@openmake/shared-types';

const router = Router();
const logger = createLogger('ModelRoutes');

/**
 * GET /model
 * 현재 모델 정보 API (프론트엔드 settings.js 호출용)
 * model-roles 레지스트리의 chat 역할 모델을 반환합니다.
 */
router.get('/model', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const modelId = getModelForRole('chat');
    res.json(success({
        model: modelId,
        modelId,
        provider: 'local-llm'
    }));
}));

/**
 * GET /models
 * 사용 가능한 모델 목록 API
 * model-roles 레지스트리의 chat 역할 모델을 반환합니다.
 * capabilities 는 모델 프로필(config/model-profiles.ts)의 가장 긴 prefix 매칭으로 조회합니다.
 */
router.get('/models', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
    type ModelEntry = {
        name: string;
        modelId: string;
        description: string;
        provider: string;
        /** 서버 모델의 갈래 — 모델 배정 화면이 자리에 맞는 것만 보이는 데 쓴다. 외부 모델은 갈래를 몰라 없다 */
        kind?: LocalModelRole;
        /** 채팅에 쓸 수 있는가 — `chatOnly=1` 이 남기는 모델 */
        chatCapable?: boolean;
        /** 대화형 자리(역할·커스텀 에이전트)에 배정할 수 있는가 — `usableOnly=1` 이 남기는 모델 */
        roleAssignable?: boolean;
        capabilities: {
            executionStrategy: 'single';
            thinking: 'off' | 'medium';
            vision: boolean;
            toolCalling: boolean;
            streaming: boolean;
        };
        /** 가용성 — 로컬 모델 startup probe 결과. false 면 UI 에서 dimmed. */
        available?: boolean;
        /** 비가용 사유 — UI tooltip. */
        unavailableReason?: string;
        /** 비가용 사유의 코드 — 화면이 제 언어로 옮긴다 */
        unavailableCode?: LocalModelUnavailableCode;
        isFree?: boolean;
        pricing?: { input: number; output: number };
    };

    /**
     * model id → capability. 실행 경로(local-llm-provider)와 **같은 SoT** 를 쓴다 —
     * UI 표기와 실제 게이팅이 어긋나지 않게 하기 위함(env override·프리셋·부팅 프로브 실측).
     */
    function capsFor(modelId: string) {
        return resolveLocalCapabilities(modelId, findLocalModel(modelId)?.probedCapabilities);
    }

    // Local models catalog — config/local-models.ts (서버 proxy 가 model 명으로 라우팅)
    // 채팅 모델뿐 아니라 로컬 **전체**(임베딩·capability 전용 포함)를 싣는다 — 기능별 모델 배정
    // 드롭다운이 무필터 목록을 써야 하기 때문. 채팅용 화면은 아래 usableOnly/chatOnly 가 거른다.
    // 정렬: 기본 chat 모델 → 나머지 chat → 비채팅 (UI 정렬 호환).
    // unavailable 모델도 포함한다 — UI 가 dimmed 로 표시한다.
    const defaultChat = getModelForRole('chat');
    const localModels = getLocalModels();
    const ordered = [
        ...localModels.filter(m => m.id === defaultChat),
        ...localModels.filter(m => m.id !== defaultChat && m.role === 'chat'),
        ...localModels.filter(m => m.id !== defaultChat && m.role !== 'chat'),
    ];

    /** 서버가 모르는 갈래의 모델 — 어느 자리에도 배정할 수 없다(slotKindMismatch). 기본 대화 모델이어도 같다 */
    const unassignable = new Set<string>();
    const models: ModelEntry[] = ordered.map((m): ModelEntry => {
        const caps = capsFor(m.id);
        const ctxNote = m.contextLength
            ? ` · ${(m.contextLength / 1024).toFixed(0)}K`
            : '';
        // LLM_LOCAL_MODELS_JSON 의 role 은 아무 글이나 될 수 있다(rerank 등)
        const knownKind = LOCAL_MODEL_ROLES.includes(m.role);
        const entry: ModelEntry = {
            name: m.displayName || m.id,
            modelId: buildFullModelId('local-llm', m.id),
            description: `${m.description}${ctxNote}`,
            provider: 'local-llm',
            // 계약에 없는 값이면 싣지 않는다(iOS 는 목록 전체를 읽지 못한다)
            ...(knownKind ? { kind: m.role } : {}),
            capabilities: {
                executionStrategy: 'single',
                thinking: caps.thinking ? 'medium' : 'off',
                vision: caps.vision,
                toolCalling: caps.toolCalling,
                streaming: caps.streaming,
            },
        };
        if (!knownKind) unassignable.add(entry.modelId);
        if (!knownKind && m.id !== defaultChat) {
            // 고르기 전에 알린다. 기본 대화 모델은 배정 없이도 대화에 쓰이므로 쓸 수 없다고 하지 않는다
            markUnavailable(entry, 'unsupported_kind', UNSUPPORTED_KIND_REASON);
        } else if (m.available === false) {
            entry.available = false;
            entry.unavailableReason = m.unavailableReason || 'unavailable';
            entry.unavailableCode = localModelUnavailableCode(m);
        }
        return entry;
    });

    // 인증된 사용자는 외부 provider 키 등록분도 추가.
    // optionalAuth 가 PublicUser(id) 를 req.user 에 부착 — JWT payload(userId)가 아님.
    // 둘 다 체크 (방어적): JWT payload 변형 또는 다른 미들웨어 변형 대응.
    const userObj = req.user as Record<string, unknown> | undefined;
    const userId = userObj
        ? String(userObj.id ?? userObj.userId ?? '') || null
        : null;
    // 저장된 기본 모델 판정 — 비로그인은 자동. 로그인 사용자는 키·선호 조회가 실패하면 null(웹은 store 유지).
    let defaultModelSelection: DefaultModelSelection | null = userId
        ? null
        : { saved: null, effective: 'default', status: 'auto' };
    if (userId) {
        // 꺼진 키도 한 번에 읽는다 — 목록엔 켜진 키만 싣고, 꺼진 키는 기본 모델 판정(key_disabled)에만 쓴다.
        let allKeys: Awaited<ReturnType<ExternalKeysRepository['listByUser']>> | null = null;
        let unusable = new Set<string>();
        try {
            const repo = new ExternalKeysRepository(getPool());
            allKeys = await repo.listByUser(userId, { includeDisabled: true });
            // 실사용 불가로 판정된 모델 제외 (083) — provider 카탈로그는 계정 권한과
            // 무관하게 전체를 주므로, 고르면 실패하는 모델이 셀렉터에 남지 않게 한다.
            unusable = await repo.listUnusableModels(userId).catch(() => new Set<string>());
            for (const keyRow of allKeys.filter((k) => k.enabled)) {
                // openai-compatible 분기: provider 의 /v1/models 호출 (TTL 캐시 + 실패 격리)
                if (keyRow.sdkType === 'openai-compatible' && keyRow.baseUrl) {
                    try {
                        // 캐시(TTL) → 라이브 조회 → fallback (services/external-models-catalog, v1 과 공용)
                        const list = await resolveExternalModels(repo, userId, keyRow);

                        const catalogDisplay = getProviderCatalogEntry(keyRow.providerId)?.displayName ?? keyRow.providerId;
                        if (!list) continue;
                        for (const m of list) {
                            if (unusable.has(`${keyRow.providerId}:${m.id}`)) continue;
                            const caps = m.capabilities;
                            models.push({
                                name: m.displayName,
                                modelId: m.fullId,
                                description: `${catalogDisplay} — BYO key`,
                                provider: keyRow.providerId,
                                capabilities: {
                                    executionStrategy: 'single',
                                    thinking: caps.thinking ? 'medium' : 'off',
                                    vision: !!caps.vision,
                                    toolCalling: !!caps.toolCalling,
                                    streaming: !!caps.streaming,
                                },
                                isFree: m.isFree,
                                pricing: m.pricing,
                            });
                        }
                    } catch (err) {
                        logger.warn(`${keyRow.providerId} /v1/models 조회 실패: ${err instanceof Error ? err.message : err}`);
                    }
                }
            }
        } catch (err) {
            logger.warn(`외부 모델 카탈로그 조회 실패: ${err instanceof Error ? err.message : err}`);
        }
        if (allKeys) {
            try {
                const prefs = await new UserRepository(getPool()).getPreferences(userId);
                defaultModelSelection = judgeDefaultModelSelection({
                    saved: prefs.defaultModel,
                    localModelIds: localModels.map((m) => m.id),
                    externalProviderIds: EXTERNAL_PROVIDER_CATALOG.map((p) => p.id),
                    keys: allKeys,
                    unusable,
                });
            } catch (err) {
                logger.warn(`기본 모델 판정용 선호 조회 실패: ${err instanceof Error ? err.message : err}`);
            }
        }
    }

    // 이미지 생성 모델 — 채팅 모델이 아니라 오케스트레이터 image.generate capability 배정으로 호출.
    // UI 는 이 값으로 "이미지 생성 가능" 표시만 한다 (채팅 셀렉터 옵션 아님). 미배정 시 null.
    const imageModel = await resolveCapabilityTarget('image.generate', userId ?? undefined)
        .then((t) => t.fullId)
        .catch(() => null);

    // 목록 필터 2종 —
    //   usableOnly=1 (역할 배정 드롭다운·커스텀 에이전트): 채팅 불가(임베딩/이미지) + 20B 이하 제외.
    //   chatOnly=1   (컴포저·설정의 기본 모델 선택): 채팅 불가만 제외 — 20B 컷을 여기 적용하면
    //                소형 외부 모델 선택이 목록에서 빠져 컴포저 보정이 기본값으로 되돌린다(2026-09-08).
    // (forRoleAssignment 는 usableOnly 의 하위호환 별칭)
    const usableOnly = req.query.usableOnly === '1' || req.query.forRoleAssignment === '1';
    const chatOnly = req.query.chatOnly === '1';
    // 두 판정을 모델마다 함께 싣는다 — 화면이 목록을 한 번만 받아 셋(전체·채팅·역할)을 만들 수 있게.
    const marked = models.map((m): ModelEntry => ({ ...m, chatCapable: isChatCapableModel(m), roleAssignable: !unassignable.has(m.modelId) && isRoleAssignableModel(m) }));
    const listed = marked.filter((m) => (usableOnly ? m.roleAssignable : !chatOnly || m.chatCapable));
    // fields=basic — 고르는 화면이 쓰지 않는 필드를 뺀다(외부 키가 많으면 모델이 수백 개다). 기본 응답은 그대로다.
    const outModels = req.query.fields === 'basic'
        ? listed.map(({ description: _description, capabilities: _capabilities, pricing: _pricing, ...basic }) => basic)
        : listed;

    res.json(success({
        defaultModel: buildFullModelId('local-llm', defaultChat),
        models: outModels,
        imageModel,
        defaultModelSelection,
    }));
}));

// ============================================================
// Cloud 모델 헬스체크 (ModelHealthMonitor 서비스에 위임)
// ============================================================

/**
 * GET /models/health
 *
 * Cloud 모델 × API Key 매트릭스를 실측 ping합니다.
 *
 * Query:
 *  - full=true   : 모든 키 × 모든 모델 (기본: 현재 활성 키 1개)
 *  - model=<tag> : 특정 모델만 체크
 *  - timeout=<ms>: 개별 요청 타임아웃 (기본 30000, 최대 60000)
 *
 * Auth: requireAuth + requireAdmin (대량 API 호출 비용 방지)
 */
router.get(
    '/models/health',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: Request, res: Response) => {
        const full = req.query.full === 'true';
        const modelFilter = typeof req.query.model === 'string' ? req.query.model : undefined;
        const rawTimeout = Number(req.query.timeout);
        const timeoutMs = Number.isFinite(rawTimeout) ? rawTimeout : undefined;

        try {
            const snapshot = await getModelHealthMonitor().runCheck({
                full,
                model: modelFilter,
                timeoutMs,
            });
            res.json(success(snapshot));
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            logger.warn('헬스체크 실행 실패:', message);
            res.status(503).json({ success: false, error: message });
        }
    }),
);

/**
 * GET /models/health/snapshot
 *
 * 주기 스케줄러가 저장한 최신 스냅샷을 즉시 반환합니다 (ping 안 함).
 * Admin UI의 자동 새로고침에 사용합니다.
 */
router.get(
    '/models/health/snapshot',
    requireAuth,
    requireAdmin,
    asyncHandler(async (_req: Request, res: Response) => {
        const snapshot = getModelHealthMonitor().getSnapshot();
        if (!snapshot) {
            res.json(
                success({
                    available: false,
                    message: '아직 헬스체크 스냅샷이 생성되지 않았습니다. 주기 스케줄러 실행을 기다리거나 /models/health로 즉시 실행하세요.',
                }),
            );
            return;
        }
        res.json(success({ available: true, ...snapshot }));
    }),
);

export default router;
