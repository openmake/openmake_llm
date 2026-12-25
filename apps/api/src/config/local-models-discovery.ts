/**
 * 로컬 모델 자동 발견 — 게이트웨이 `/model/info` 선별 규칙 (순수 함수 + fetch).
 *
 * 카탈로그 상태(_cached)는 `config/local-models.ts` 가 소유하고, 이 모듈은 상태를 갖지 않는다
 * (파일 크기 게이트로 분리). 규칙·배경은 local-models.ts 헤더 "모델 발견" 참고.
 *
 * @module config/local-models-discovery
 */
import type { GatewayFailureCode } from '@openmake/shared-types';
import type { LocalModelEntry } from './local-models';

/** 게이트웨이 `/model/info` 한 항목 — 발견에 필요한 필드만 */
export interface GatewayModelInfoEntry {
    model_name: string;
    litellm_params?: { model?: string; api_base?: string };
    model_info?: { mode?: string };
}

/** role='capability'(채팅 아님) 로 분류하는 LiteLLM `model_info.mode` */
const NON_CHAT_MODES: ReadonlySet<string> = new Set([
    'image_generation', 'embedding', 'rerank', 'audio_transcription', 'audio_speech', 'moderation',
]);

/** id 패턴만으로 역할을 정하는 안전망 — `/model/info` 가 mode 를 비워 두는 커스텀 배포용 */
const EMBEDDING_ID_PATTERNS = ['bge', 'embed', 'embedding'];
// ⚠️ acestep(음악 생성)은 `/v1/chat/completions` 를 받지만 호출 한 번이 곧 음악 생성이다 —
//    role='capability' 로 분류해 프로브 ping 대상에서 빼야 한다(`local-models.ts` 프로브 루프).
// ⚠️ jev-decision(의사결정 어댑터)은 글을 쓰지 않고 선택지 logprob 만 낸다 — 채팅 목록에 뜨면 안 된다(`config/decision.ts`).
const NON_CHAT_ID_PATTERNS = ['rerank', 'sdxl', 'stable-diffusion', 'dall-e', 'dalle', 'whisper', 'tts', 'clip', 'acestep', 'jev-decision'];

function upstreamBasename(model: string | undefined): string | undefined {
    if (!model) return undefined;
    const i = model.indexOf('/');
    return i >= 0 ? model.slice(i + 1) : model;
}

/**
 * `/model/info` 응답에서 로컬 카탈로그 엔트리를 고른다 (순수 함수).
 *   - provider prefix(`openrouter/*` 등) 가 있는 항목 제외 → 로컬만
 *   - `mode`/id 패턴으로 role 을 정한다: 임베딩 → 'embedding', 그 밖의 비채팅(음악·이미지·STT 등)
 *     → 'capability'(기능별 배정 전용, 프로브 ping 제외), 나머지 → 'chat'. **버리지 않는다** —
 *     채팅 목록에서 빼는 일은 `getLocalChatModels()` 와 `role-model-filter` 가 맡는다.
 *   - 같은 upstream(`litellm_params.model` + `api_base`) 을 가리키는 alias 는 하나로 접는다.
 *     정식 이름 = upstream 모델명과 같은 model_name (없으면 첫 항목)
 *     나머지 이름은 정식 엔트리의 `aliases` — 옛 ID 요청을 정식 ID 로 해석한다(`local-model-alias`)
 *   - 이름이 같고 주소가 다른 배포(주·예비 서버)는 앱에 모델 하나다 — 어느 서버로 갈지는 게이트웨이가 정한다.
 *   - `prev` 에 같은 id 가 있으면 프로브 실측치(가용성·능력·컨텍스트)를 보존한다
 *     (호출부가 현재 카탈로그 + 정적 기본 카탈로그를 합쳐 넘긴다)
 */
export function selectLocalEntriesFromModelInfo(
    data: ReadonlyArray<GatewayModelInfoEntry>,
    prev: ReadonlyArray<LocalModelEntry> = [],
): LocalModelEntry[] {
    const groups = new Map<string, GatewayModelInfoEntry[]>();
    for (const e of data) {
        const name = e.model_name;
        if (!name || name.includes('/')) continue;
        const key = `${e.litellm_params?.model ?? name}|${e.litellm_params?.api_base ?? ''}`;
        const g = groups.get(key);
        if (g) g.push(e); else groups.set(key, [e]);
    }
    const out: LocalModelEntry[] = [];
    for (const g of groups.values()) {
        const canonical = g.find((e) => e.model_name === upstreamBasename(e.litellm_params?.model)) ?? g[0];
        const id = canonical.model_name;
        const lower = id.toLowerCase();
        const mode = canonical.model_info?.mode;
        const isEmbedding = mode === 'embedding' || EMBEDDING_ID_PATTERNS.some((p) => lower.includes(p));
        // 채팅도 임베딩도 아닌 로컬 모델(음악·이미지·STT 등)은 버리지 않고 capability 전용으로 싣는다 —
        // 기능별 모델 배정 드롭다운의 선택지가 되어야 하기 때문. 채팅 목록에서 빼는 일은
        // getLocalChatModels() 와 role-model-filter 가 맡는다.
        const isCapabilityOnly = !isEmbedding && (
            (!!mode && NON_CHAT_MODES.has(mode)) || NON_CHAT_ID_PATTERNS.some((p) => lower.includes(p))
        );
        const old = prev.find((m) => m.id === id);
        const twin = out.find((m) => m.id === id);
        const aliases = [...new Set([...(twin?.aliases ?? []), ...g.map((e) => e.model_name).filter((n) => n !== id)])];
        if (twin) {
            twin.aliases = aliases.length > 0 ? aliases : undefined;
            continue;
        }
        out.push({
            id,
            displayName: id,
            description: old?.description ?? `로컬 vLLM (${id})`,
            role: isEmbedding ? 'embedding' : isCapabilityOnly ? 'capability' : 'chat',
            contextLength: old?.contextLength,
            contextLengthProbed: old?.contextLengthProbed,
            available: old?.available,
            unavailableReason: old?.unavailableReason,
            unavailableCode: old?.unavailableCode,
            probedCapabilities: old?.probedCapabilities,
            aliases: aliases.length > 0 ? aliases : undefined,
        });
    }
    return out;
}


export type GatewayModelInfoResult =
    | { ok: true; data: GatewayModelInfoEntry[] }
    | { ok: false; reason: string; code: GatewayFailureCode; httpStatus?: number };

/** 게이트웨이 `/model/info` 조회 — 실패는 throw 하지 않고 까닭의 글과 코드로 돌려준다(호출부 fail-open) */
export async function fetchGatewayModelInfo(
    llmBaseUrl: string,
    apiKey: string | undefined,
    timeoutMs: number,
): Promise<GatewayModelInfoResult> {
    const url = llmBaseUrl.replace(/\/$/, '') + '/model/info';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let code: GatewayFailureCode = 'unreachable';
    try {
        const res = await fetch(url, {
            headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
            signal: controller.signal,
        });
        if (!res.ok) return { ok: false, reason: `${url} → ${res.status}`, code: 'http_error', httpStatus: res.status };
        // 본문을 다 받은 뒤의 실패만 "읽을 수 없는 답" 이다 — 받다가 끊기면 닿지 못한 것이다
        const body = await res.text();
        code = 'bad_response';
        const json = JSON.parse(body) as { data?: GatewayModelInfoEntry[] };
        return { ok: true, data: json.data ?? [] };
    } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e), code: controller.signal.aborted ? 'timeout' : code };
    } finally {
        clearTimeout(timer);
    }
}

/** 토큰화에 쓰는 vLLM의 모델 목록에서 같은 모델이 보고하는 실제 문맥 한도를 읽는다. */
export async function fetchVllmContextLength(
    tokenizeUrl: string,
    apiKey: string | undefined,
    modelId: string,
    signal: AbortSignal,
): Promise<number | undefined> {
    try {
        const url = new URL('/v1/models', tokenizeUrl);
        const res = await fetch(url, {
            headers: apiKey ? { Authorization: 'Bearer ' + apiKey } : {},
            signal,
        });
        if (!res.ok) return undefined;
        const body = await res.json() as { data?: Array<{ id: string; max_model_len?: number }> };
        const limit = body.data?.find(model => model.id === modelId)?.max_model_len;
        return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : undefined;
    } catch {
        return undefined;
    }
}
