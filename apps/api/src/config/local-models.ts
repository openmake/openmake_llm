/**
 * ============================================================
 * Local Models Catalog — 서버 PC 의 vLLM/LiteLLM proxy 가 노출하는 모델
 * ============================================================
 *
 * 운영 컨텍스트:
 *   - LLM 은 외부 서버 PC 에서 vLLM/LiteLLM 으로 호스팅
 *   - 클라이언트 PC 는 단일 proxy endpoint (LLM_BASE_URL) 로 호출
 *   - proxy 가 model 명 기반으로 백엔드 라우팅 (server 의 8002/8003)
 *
 * 본 카탈로그는 클라이언트 PC 가 알아야 할 **모델 ID + role + 표시 정보** 만 정의.
 * 실제 endpoint host:port 는 proxy 가 캡슐화 — 클라이언트는 model 명만 사용.
 *
 * 외부화 (No-Hardcoding L2):
 *   - 본 파일이 기본 카탈로그 (개발자 튜닝)
 *   - 환경변수 override: `LLM_LOCAL_MODELS_JSON` (runtime tweaking)
 *
 * 모델 발견 (2026-09-02, 동적):
 *   부팅·주기 프로브가 게이트웨이 `/model/info` 를 읽어 로컬(provider prefix 없는) 모델을
 *   **자동 발견**한다 — alias(`gpt-3.5-turbo` → 같은 upstream) 는 하나로 접고, `mode` 가
 *   이미지/임베딩 등인 항목은 채팅 목록에서 뺀다. DGX 에서 모델을 교체하면 재배포 없이
 *   다음 프로브에 반영된다. 아래 DEFAULT_LOCAL_MODELS 는 게이트웨이에 닿지 못했을 때의
 *   폴백일 뿐이다 (배경: :8002 가 qwen3.8 로 바뀐 뒤 앱이 옛 이름을 계속 표시하던 사고).
 *   끄기: `LLM_LOCAL_MODELS_DISCOVERY=false` (그러면 정적 카탈로그만 사용).
 *   `LLM_LOCAL_MODELS_JSON` 이 있으면 명시 override 라 발견 결과보다 우선한다.
 *
 * 새 모델 추가 가이드:
 *   1. 서버 PC 의 vLLM 에 모델 띄움 (+ LiteLLM model_list 등록) → 다음 프로브에 자동 반영
 *   2. (선택) 모델 프로필 (config/model-profiles.ts) 에 능력·강도·샘플링·라이선스 추가
 *   3. 기본 모델을 바꾸려면 `LLM_DEFAULT_MODEL` — 발견 목록에 없으면 부팅 로그가 경고한다
 *
 * @module config/local-models
 */
import { licenseBlockReason } from './model-profiles';
import { createLogger } from '../utils/logger';
import { MODEL_PROBE } from './model-defaults';
import { fetchGatewayModelInfo, fetchVllmContextLength, selectLocalEntriesFromModelInfo } from './local-models-discovery';
import { resolveLocalModelId } from './local-model-alias';
import { GATEWAY_NO_RETRY_HEADERS } from '../llm/gateway-headers';

const logger = createLogger('LocalModels');

/** 카탈로그(또는 LLM_LOCAL_MODELS_JSON)가 명시적으로 비활성한 모델의 사유 — 프로브가 ping 을 건너뛰는 유일한 조건 */
export const EXPLICIT_DISABLED_REASON = 'explicit disabled';

/**
 * chat: 일반 채팅 / embedding: `/v1/embeddings` 전용 /
 * capability: 채팅이 아닌 기능 전용(음악·이미지·STT 등) — capability 배정에서만 고른다.
 * ⚠️ capability 모델은 **프로브 ping 대상이 아니다**: 호출 한 번이 곧 생성 작업이라
 * (ACE-Step 은 ping 1회 = 곡 1개) 주기 프로브가 GPU 작업을 만들어 버린다.
 */
export const LOCAL_MODEL_ROLES = ['chat', 'embedding', 'capability'] as const;
export type LocalModelRole = (typeof LOCAL_MODEL_ROLES)[number];

export interface LocalModelEntry {
    /** model ID — proxy 가 라우팅 key 로 사용 (LLM_BASE_URL 의 body.model 필드) */
    id: string;
    /** UI 표시 이름 (selector dropdown) */
    displayName: string;
    /** 짧은 설명 — selector 의 보조 텍스트 */
    description: string;
    /** chat: 일반 채팅 / embedding: /v1/embeddings 전용 (selector 에서 분리) */
    role: LocalModelRole;
    /** context window (tokens) — UI 표시 + selector 우선순위 보조 */
    contextLength?: number;
    /** 가용성 — false 면 selector 에서 dimmed (probe 결과 또는 explicit) */
    available?: boolean;
    /** 가용성 실패 사유 — UI tooltip 표시용 */
    unavailableReason?: string;
    /**
     * 부팅 프로브로 **실측한** 능력 (현재 toolCalling 만). 프리셋에 없는 모델로 교체해도
     * 도구가 조용히 전부 꺼지지 않도록 하는 안전망 — 해석 우선순위는
     * `config/model-defaults.resolveModelCapabilities` 참고. 프로브 미실행/실패 시 undefined.
     */
    probedCapabilities?: { toolCalling?: boolean };
    /**
     * `contextLength` 가 부팅 프로브로 **실측**된 값이면 true. 카탈로그 기본값(추정)과
     * 구분해 로그·진단에서 신뢰도를 드러낸다.
     */
    contextLengthProbed?: boolean;
    /** 같은 upstream 을 가리키는 다른 이름(옛 ID·gpt-3.5-turbo 등) — 발견이 채운다. 해석은 `local-model-alias` */
    aliases?: string[];
}

/**
 * 기본 카탈로그 — 로컬 채팅 모델은 실질적으로 **단일** (qwen3.8-flash-next, 262K).
 * 2026-09-02: DGX :8002 가 qwen3.8-flash-next-fp8 로 교체됨(`--served-model-name qwen3.8-flash-next qwen3.6-35b-a3b`
 * — 구 이름은 같은 가중치를 가리키는 호환 alias 라 옛 대화의 model id 도 계속 라우팅된다).
 * UI 표시명은 실제 모델명을 그대로 사용한다 (2026-07-04: 구 'Local LLM' 브랜딩 표기는
 * 멀티 provider 모델 칩/2단계 picker 도입으로 "어느 모델인지" 를 가려서 폐기).
 *
 * gpt-3.5-turbo 는 LiteLLM proxy 의 OpenAI 호환 alias(→ qwen3.6 라우팅)로,
 * 외부 OpenAI SDK 클라이언트 호환 전용이라 앱 UI 카탈로그에는 노출하지 않는다
 * (litellm.config.yaml 에만 존재 · capability preset 은 model-defaults.ts 에 유지).
 *
 * 이미지 생성 모델은 채팅 모델이 아니라 오케스트레이터 `image.generate` capability 배정으로만 호출되므로
 * 본 채팅 카탈로그에 없다 (종전 로컬 이미지 모델은 비상업 라이선스라 2026-09-18 제거 — capabilities.ts 주석 참고).
 * 임베딩 모델 bge-m3 도 여기 적지 않는다 — 게이트웨이 `/model/info` 에서 발견해 role 'embedding' 으로 싣고, 기능 배정 `text.embed` 로만 불린다.
 */
const DEFAULT_LOCAL_MODELS: LocalModelEntry[] = [
    {
        id: 'qwen3.8-flash-next',
        displayName: 'qwen3.8-flash-next',
        description: '로컬 vLLM (Qwen 3.8, 27B dense FP8)',
        role: 'chat',
        contextLength: 262144,
    },
];

let _cached: LocalModelEntry[] | null = null;

/**
 * 환경변수 `LLM_LOCAL_MODELS_JSON` 또는 default 카탈로그 반환.
 * env 가 JSON 배열로 셋팅돼 있으면 그것을 사용 (default 덮어쓰기).
 */
export function getLocalModels(): LocalModelEntry[] {
    if (_cached) return _cached;

    const envJson = process.env.LLM_LOCAL_MODELS_JSON;
    if (envJson) {
        try {
            const parsed = JSON.parse(envJson) as LocalModelEntry[];
            if (Array.isArray(parsed) && parsed.every(m => m.id && m.role && m.displayName)) {
                logger.info(`LLM_LOCAL_MODELS_JSON override: ${parsed.length} models`);
                _cached = parsed;
                return _cached;
            }
            logger.warn('LLM_LOCAL_MODELS_JSON 유효성 실패 — DEFAULT_LOCAL_MODELS 사용');
        } catch (e) {
            logger.warn(`LLM_LOCAL_MODELS_JSON parse 실패 — DEFAULT_LOCAL_MODELS 사용: ${e instanceof Error ? e.message : e}`);
        }
    }

    _cached = DEFAULT_LOCAL_MODELS;
    return _cached;
}

/**
 * 게이트웨이 `/model/info` 로 로컬 모델을 발견해 카탈로그를 갱신한다 (fail-open).
 *   - `LLM_LOCAL_MODELS_JSON`(명시 override) 또는 `LLM_LOCAL_MODELS_DISCOVERY=false` 면 no-op
 *   - 호출 실패·빈 결과면 기존 카탈로그 유지 (정적 폴백 또는 직전 발견 결과)
 *   - `LLM_DEFAULT_MODEL` 이 발견 목록에 없으면 경고 — 기본 모델이 실체와 어긋난 신호
 * @returns 발견해 반영했으면 true
 */
async function discoverLocalModels(
    llmBaseUrl: string,
    apiKey: string | undefined,
    timeoutMs: number = 5000,
): Promise<boolean> {
    if (process.env.LLM_LOCAL_MODELS_JSON) return false;
    if (process.env.LLM_LOCAL_MODELS_DISCOVERY === 'false') return false;
    const r = await fetchGatewayModelInfo(llmBaseUrl, apiKey, timeoutMs);
    if (!r.ok) {
        logger.warn(`모델 발견 실패 — 카탈로그 유지: ${r.reason}`);
        return false;
    }
    const current = getLocalModels();
    const entries = selectLocalEntriesFromModelInfo(r.data, [...current, ...DEFAULT_LOCAL_MODELS]);
    if (entries.length === 0) {
        logger.warn('모델 발견: 로컬 모델 0개 — 카탈로그 유지');
        return false;
    }
    const before = current.map((m) => m.id).join(',');
    _cached = entries;
    const after = entries.map((m) => `${m.id}(${m.role})`).join(',');
    if (before !== entries.map((m) => m.id).join(',')) {
        logger.info(`모델 발견: 카탈로그 갱신 [${before}] → [${after}]`);
    } else {
        logger.debug(`모델 발견: 변경 없음 [${after}]`);
    }
    const def = process.env.LLM_DEFAULT_MODEL?.trim();
    if (def && !entries.some((m) => m.id === def && m.role === 'chat')) {
        logger.warn(
            `LLM_DEFAULT_MODEL=${def} 이 게이트웨이 로컬 chat 모델에 없음 — 발견된 모델: ` +
            `[${entries.filter((m) => m.role === 'chat').map((m) => m.id).join(',')}]. .env 를 확인할 것`,
        );
    }
    return true;
}

/**
 * 이 모델의 컨텍스트로 아는 값 — 부팅 때 쟀거나 운영자가 `LLM_LOCAL_MODELS_JSON` 에 적은 것. 코드의 기본 카탈로그 값은 짐작이라 돌려주지 않는다.
 */
export function measuredOrDeclaredContext(modelId: string): number | undefined {
    const entry = findLocalModel(modelId);
    const declared = !!process.env.LLM_LOCAL_MODELS_JSON && !!entry && !DEFAULT_LOCAL_MODELS.includes(entry);
    return entry?.contextLength && (entry.contextLengthProbed || declared) ? entry.contextLength : undefined;
}

/** id 로 카탈로그 엔트리 조회 (프로브 실측치 참조용). alias 는 정식 엔트리로. 미등록이면 undefined. */
export function findLocalModel(modelId: string): LocalModelEntry | undefined {
    const id = resolveLocalModelId(modelId);
    return getLocalModels().find((m) => m.id === id);
}


/**
 * chat 역할 모델 반환.
 * @param opts.includeUnavailable true 면 available=false 모델도 포함 (UI dimmed 표시용)
 */
export function getLocalChatModels(opts: { includeUnavailable?: boolean } = {}): LocalModelEntry[] {
    return getLocalModels().filter(m => {
        if (m.role !== 'chat') return false;
        if (opts.includeUnavailable) return true;
        return m.available !== false;
    });
}

/** 모델 호출 probe 요청 헤더 — 게이트웨이 Router 재시도를 끈다(probe 실패 한 번이 upstream 여러 번이 되지 않게). */
function probeHeaders(apiKey: string | undefined): Record<string, string> {
    return { 'Content-Type': 'application/json', ...GATEWAY_NO_RETRY_HEADERS, ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
}

/**
 * 단일 chat 모델 connectivity ping — 1 token completion 호출.
 * 200 응답 + completion content/reasoning 있으면 가용.
 * 500 / timeout / connection error 면 미가용.
 */
/**
 * 도구 호출 지원 실측 — 더미 도구 1개를 붙여 1-token 요청을 보낸다.
 *
 * 목적: 모델을 교체했을 때 모델 프로필(`config/model-profiles.ts`) 접두어에 안 걸리면 보수적 기본값
 * (toolCalling=false)으로 떨어져 **채팅의 MCP 도구가 통째로 사라지던** 문제(과거 실사고)를
 * 자동으로 막는다. 200 이면 지원, 도구 관련 4xx 면 미지원으로 본다.
 *
 * 판정 불가(네트워크 오류·타임아웃·5xx)는 `undefined` — 호출부가 프리셋/기본값을 유지한다
 * (일시 오류로 능력을 잘못 낮추지 않는다).
 */
/** DGX는 모델 메타데이터에서 한도를 읽고, 메타데이터가 없으면 기존 호환 프로브를 사용한다. */
async function probeContextLength(
    baseUrl: string,
    apiKey: string | undefined,
    modelId: string,
    timeoutMs: number,
): Promise<number | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const { LLM_TOKENIZE_URL, LLM_TOKENIZE_API_KEY } = process.env;
        if (LLM_TOKENIZE_URL) {
            const limit = await fetchVllmContextLength(LLM_TOKENIZE_URL, LLM_TOKENIZE_API_KEY ?? apiKey, modelId, controller.signal);
            if (limit !== undefined) return limit;
        }
        const res = await fetch(baseUrl.replace(/\/$/, '') + '/v1/chat/completions', {
            method: 'POST',
            headers: probeHeaders(apiKey),
            body: JSON.stringify({
                model: modelId,
                messages: [{ role: 'user', content: 'hi' }],
                max_tokens: CONTEXT_PROBE_MAX_TOKENS,
                stream: false,
                chat_template_kwargs: { enable_thinking: false },
            }),
            signal: controller.signal,
        });
        // 200 이면 상한을 알 수 없다(요청이 그대로 수용됨) — 판정 보류.
        if (res.ok) return undefined;
        const body = await res.text();
        const m = body.match(/max_model_len=(?:max_total_tokens=)?(\d+)/)
            ?? body.match(/maximum context length is (\d+)/i);
        const n = m ? parseInt(m[1], 10) : NaN;
        return Number.isFinite(n) && n > 0 ? n : undefined;
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 도구 지원 프로브용 더미 도구 — 모델이 호출할 이유가 없는 최소 스키마.
 * (실제 호출 여부가 아니라 **요청이 수용되는지**만 본다.)
 */
/** 컨텍스트 프로브용 max_tokens — 어떤 모델도 수용하지 못할 값이어야 상한이 오류로 드러난다. */
const CONTEXT_PROBE_MAX_TOKENS = 99_999_999;

const TOOL_PROBE_DEFINITION = {
    type: 'function' as const,
    function: {
        name: 'omk_capability_probe',
        description: 'internal capability probe — do not call',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
};

async function probeToolCalling(
    baseUrl: string,
    apiKey: string | undefined,
    modelId: string,
    timeoutMs: number,
): Promise<boolean | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(baseUrl.replace(/\/$/, '') + '/v1/chat/completions', {
            method: 'POST',
            headers: probeHeaders(apiKey),
            body: JSON.stringify({
                model: modelId,
                messages: [{ role: 'user', content: 'hi' }],
                max_tokens: MODEL_PROBE.MAX_TOKENS,
                stream: false,
                chat_template_kwargs: { enable_thinking: false },
                tools: [TOOL_PROBE_DEFINITION],
                tool_choice: 'auto',
            }),
            signal: controller.signal,
        });
        if (res.ok) return true;
        // 4xx = 요청 형태 거절 → 도구 미지원으로 판정. 5xx/기타는 판정 보류.
        if (res.status >= 400 && res.status < 500) return false;
        return undefined;
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
    }
}

async function pingChatModel(
    baseUrl: string,
    apiKey: string | undefined,
    modelId: string,
    timeoutMs: number,
): Promise<{ ok: boolean; reason?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(baseUrl.replace(/\/$/, '') + '/v1/chat/completions', {
            method: 'POST',
            headers: probeHeaders(apiKey),
            body: JSON.stringify({
                model: modelId,
                messages: [{ role: 'user', content: 'hi' }],
                max_tokens: MODEL_PROBE.MAX_TOKENS,
                stream: false,
                // thinking 모델은 reasoning 으로 토큰 소비 → enable_thinking=false 강제
                chat_template_kwargs: { enable_thinking: false },
            }),
            signal: controller.signal,
        });
        if (!res.ok) {
            return { ok: false, reason: `HTTP ${res.status}` };
        }
        // 200 이면 가용 — content 가 비었더라도 backend 도달 자체가 검증됨
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 단일 embedding 모델 connectivity ping — 1 string embedding 호출.
 */
async function pingEmbeddingModel(
    baseUrl: string,
    apiKey: string | undefined,
    modelId: string,
    timeoutMs: number,
): Promise<{ ok: boolean; reason?: string; timedOut?: boolean }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.(); // 예비를 기다리는 1분이 프로세스의 종료를 붙잡지 않게
    try {
        const res = await fetch(baseUrl.replace(/\/$/, '') + '/v1/embeddings', {
            method: 'POST',
            headers: probeHeaders(apiKey),
            body: JSON.stringify({ model: modelId, input: 'hi' }),
            signal: controller.signal,
        });
        if (!res.ok) {
            return { ok: false, reason: `HTTP ${res.status}` };
        }
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e), timedOut: controller.signal.aborted };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 프로브의 차례와, 모델마다 마지막으로 값을 정한 차례 — 예비를 기다리는 핑은 다음 프로브보다 늦게 끝날 수 있다(주기가 70초보다 짧을 때).
 * 먼저 시작한 핑의 결과가 나중 프로브가 정한 값을 덮지 않게 한다.
 */
let probeRound = 0;
const settledRound = new Map<string, number>();

/**
 * 서버 PC proxy 의 실제 가용성 검증 — 2단계 probe.
 *
 * Stage 1: `/v1/models` 호출 → 등록된 모델 ID 매칭 (빠른 fail)
 * Stage 2: 매칭된 모델 별 1-token chat/embedding ping → backend 실제 connectivity 검증
 *
 * Stage 1 만으로는 부족한 이유:
 *   - LiteLLM/vLLM proxy 의 `/v1/models` 는 config 기반 model 등록만 반환
 *   - backend vLLM 인스턴스 미가동이어도 model 명은 list 에 노출
 *   - 클라이언트가 "모델 있는 줄 알고" 호출 → 500 InternalServerError
 *
 * Stage 2 가 connectivity 까지 검증해 실제 호출 가능한 모델만 카탈로그 활성화.
 *
 * 비용:
 *   - chat ping: model 수 × 1 request × max_tokens=1 ≈ 모델당 수십 ms
 *   - embedding ping: 1 string × 1024-dim 응답 ≈ 수십 ms
 *   - 전체: 5-6 모델 × ~50ms = 시작 시 ~300ms (병렬화 시 ~50ms)
 *
 * 동작:
 *   - probe 미가용 (네트워크 timeout, proxy 미가용): 카탈로그 그대로 유지 (보수적)
 *   - Stage 2 ping 실패한 모델: available=false (demote) — 다음 주기에 다시 ping 해 회복(up) 가능
 *   - 카탈로그의 explicit available=false 모델: ping 시도조차 안 함 (운영자가 명시적 비활성)
 *
 * @param llmBaseUrl proxy base URL (예: http://<llm-host>:13401)
 * @param apiKey proxy API key (LLM_API_KEY)
 * @param timeoutMs ping 호출 timeout (default 8초)
 */
export async function probeLocalModelAvailability(
    llmBaseUrl: string,
    apiKey: string | undefined,
    timeoutMs: number = 8000,
): Promise<{ probed: boolean; available: string[]; missing: string[]; skipped: string[] }> {
    // Stage 0: 게이트웨이에서 로컬 모델 발견 — 정적 카탈로그는 폴백 (실패해도 진행)
    await discoverLocalModels(llmBaseUrl, apiKey, Math.min(timeoutMs, 5000));

    // Stage 1: /v1/models 빠른 fail
    const modelsUrl = llmBaseUrl.replace(/\/$/, '') + '/v1/models';
    const stage1Controller = new AbortController();
    const stage1Timer = setTimeout(() => stage1Controller.abort(), Math.min(timeoutMs, 5000));
    let proxyIds: Set<string>;
    try {
        const res = await fetch(modelsUrl, {
            headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
            signal: stage1Controller.signal,
        });
        if (!res.ok) {
            logger.warn(`probe stage1 ${modelsUrl} → ${res.status}, 카탈로그 변경 없음`);
            return { probed: false, available: [], missing: [], skipped: [] };
        }
        const json = await res.json() as { data?: Array<{ id: string }> };
        proxyIds = new Set((json.data || []).map(m => m.id));
    } catch (e) {
        logger.warn(`probe stage1 실패 — 카탈로그 변경 없음: ${e instanceof Error ? e.message : e}`);
        return { probed: false, available: [], missing: [], skipped: [] };
    } finally {
        clearTimeout(stage1Timer);
    }

    // Stage 2: chat/embedding 별 1-token ping (병렬)
    const list = getLocalModels();
    const skipped: string[] = [];
    const pingTargets: LocalModelEntry[] = [];
    const round = ++probeRound;
    const settle = (model: LocalModelEntry, r: { ok: boolean; reason?: string }): void => {
        if ((settledRound.get(model.id) ?? 0) > round) return;
        settledRound.set(model.id, round);
        model.available = r.ok;
        model.unavailableReason = r.ok ? undefined : r.reason || 'unknown';
    };
    for (const m of list) {
        // 건너뛰는 것은 카탈로그가 **명시적으로** 비활성한 모델뿐이다. 직전 프로브·런타임 fallback 이
        // demote 한 모델(사유가 있음)은 매 주기 다시 ping 해야 회복된다 — 그렇지 않으면 일시 abort 1회로
        // 재시작 전까지 영구 '사용 불가' 가 된다(2026-09-03 qwen3.8-flash-next 6시간 실측).
        if (m.available === false && (!m.unavailableReason || m.unavailableReason === EXPLICIT_DISABLED_REASON)) {
            m.unavailableReason = EXPLICIT_DISABLED_REASON;
            skipped.push(m.id);
            continue;
        }
        // capability 전용 모델(음악·이미지 등) — ping 이 곧 생성 작업이라 프로브 대상이 아니다.
        // 가용성은 건드리지 않는다: 게이트웨이 라우트 존재 여부로 판단할 수 없고(pass-through 는
        // /v1/models 에 안 뜬다), 실패는 실행 시점에 명시적으로 드러난다.
        if (m.role === 'capability') {
            skipped.push(m.id);
            continue;
        }
        // 가중치 라이선스가 서비스 사용을 막는 모델 — ping 하지 않고 비가용으로 둔다 (config/model-profiles.ts)
        const licenseReason = licenseBlockReason(m.id);
        if (licenseReason) {
            m.available = false;
            m.unavailableReason = licenseReason;
            skipped.push(m.id);
            continue;
        }
        const inProxy = proxyIds.has(m.id)
            || Array.from(proxyIds).some(pid => pid.split(':')[0] === m.id);
        if (!inProxy) {
            settle(m, { ok: false, reason: 'proxy 카탈로그 미등록' });
            skipped.push(m.id);
            continue;
        }
        pingTargets.push(m);
    }

    const pingResults = await Promise.all(pingTargets.map(async m => {
        if (m.role === 'embedding') {
            return { model: m, result: await pingEmbeddingModel(llmBaseUrl, apiKey, m.id, timeoutMs) };
        }
        const result = await pingChatModel(llmBaseUrl, apiKey, m.id, timeoutMs);
        // 살아 있는 chat 모델만 능력·컨텍스트를 실측 — 죽은 모델에 추가 요청을 낭비하지 않는다.
        if (result.ok) {
            const [toolCalling, ctx] = await Promise.all([
                probeToolCalling(llmBaseUrl, apiKey, m.id, timeoutMs),
                probeContextLength(llmBaseUrl, apiKey, m.id, timeoutMs),
            ]);
            if (toolCalling !== undefined) m.probedCapabilities = { toolCalling };
            if (ctx !== undefined) {
                m.contextLength = ctx;
                m.contextLengthProbed = true;
            }
        }
        return { model: m, result };
    }));

    const available: string[] = [];
    const missing: string[] = [];
    for (const { model, result } of pingResults) {
        if ('timedOut' in result && result.timedOut) {
            // 주 임베딩 서버가 멈춰도 게이트웨이가 예비로 답할 수 있다 — 지금 값은 두고 예비까지 기다려 정한다
            void pingEmbeddingModel(llmBaseUrl, apiKey, model.id, MODEL_PROBE.EMBED_STANDBY_TIMEOUT_MS).then((r) => settle(model, r));
            // 정해질 때까지는 지금 값대로 센다 — 기다리는 동안을 DOWN 으로 적으면 예비가 답하는 모델이 주기마다 DOWN·UP 을 되풀이한다
            if (model.available === false) missing.push(`${model.id} (아직 답 없음 — 더 기다린다)`);
            else available.push(model.id);
            continue;
        }
        settle(model, result);
        if (result.ok) available.push(model.id);
        else {
            missing.push(`${model.id} (${result.reason})`);
        }
    }
    const toolProbe = pingTargets
        .filter(m => m.probedCapabilities?.toolCalling !== undefined || m.contextLengthProbed)
        .map(m => {
            const parts: string[] = [];
            if (m.probedCapabilities?.toolCalling !== undefined) parts.push(`tools=${m.probedCapabilities.toolCalling}`);
            if (m.contextLengthProbed) parts.push(`ctx=${m.contextLength}`);
            return `${m.id}:${parts.join(',')}`;
        });
    logger.info(
        `probe 완료: available=${available.length} [${available.join(',')}] ` +
        `missing=${missing.length} [${missing.join(' | ')}] ` +
        `skipped=${skipped.length} [${skipped.join(',')}]` +
        (toolProbe.length ? ` | 능력 실측 [${toolProbe.join(',')}]` : ''),
    );
    return { probed: true, available, missing, skipped };
}

/**
 * 동일 model 의 동시 reprobe 방지용 in-flight 가드.
 * N 개 concurrent fallback 이 같은 model 에 대해 N 개 reprobe 를 동시에
 * 실행하는 것을 방지 (advisor 함정 1).
 */
const inflightReprobes = new Set<string>();

/**
 * 단일 모델 재검사 — fast-fail/connection-error 로 runtime demote 된 모델이
 * 즉시 회복(예: 운영자가 backend 재기동) 했는지 확인 + 카탈로그 promote.
 *
 * 호출 의도: `tryFallbackAfterFailure` 에서 demote 직후 fire-and-forget.
 * 다음 polling cycle (5분) 까지 stale 상태로 남는 것을 줄여, false positive
 * (일시적 slow → fast-fail) 회복을 단축한다.
 *
 * Promotion 정책 (advisor 함정 3):
 *   - `unavailableReason` 이 `"runtime:"` prefix 일 때만 promote 가능
 *   - 그 외 (config 기본값 `available: false`, "explicit disabled",
 *     "proxy 카탈로그 미등록", startup probe 의 "HTTP 5xx" 등) 는 운영자/probe
 *     관할 — 단일 ping 성공만으로 운영자 의도를 뒤집지 않음
 *
 * 부수효과 (모두 동기 카탈로그 mutation):
 *   - ping 성공 + runtime-demote → `available=true`, `unavailableReason=undefined`
 *   - ping 실패 → `unavailableReason` 만 갱신 (이미 false)
 *   - 가드 충돌 (이미 in-flight) / config-demote → no-op
 */
export async function reprobeSingleModel(
    modelId: string,
    baseUrl: string,
    apiKey: string | undefined,
    timeoutMs: number = 5000,
): Promise<void> {
    if (inflightReprobes.has(modelId)) return;

    const entry = getLocalModels().find(m => m.id === modelId);
    if (!entry) return;

    // config-demote 또는 startup-probe-demote 는 promote 권한 없음 — early return
    const reason = entry.unavailableReason ?? '';
    if (entry.available === false && !reason.startsWith('runtime:')) {
        return;
    }

    inflightReprobes.add(modelId);
    try {
        const r = entry.role === 'embedding'
            ? await pingEmbeddingModel(baseUrl, apiKey, modelId, timeoutMs)
            : await pingChatModel(baseUrl, apiKey, modelId, timeoutMs);
        if (r.ok) {
            entry.available = true;
            entry.unavailableReason = undefined;
            logger.info(`[Reprobe] ${modelId} UP — promote (was: ${reason || 'n/a'})`);
        } else {
            // 여전히 down — reason 만 갱신 (available 은 이미 false)
            entry.unavailableReason = `runtime: ${r.reason || 'reprobe-failed'}`;
            logger.debug(`[Reprobe] ${modelId} still DOWN — ${r.reason}`);
        }
    } finally {
        inflightReprobes.delete(modelId);
    }
}
