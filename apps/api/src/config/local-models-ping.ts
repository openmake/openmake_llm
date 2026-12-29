/**
 * 로컬 모델 프로브의 게이트웨이 호출 — 모델마다 한 번 보내 살아 있는지·도구를 받는지·컨텍스트가 얼마인지 잰다.
 *
 * 상태를 갖지 않는다. 언제 부르고 결과를 카탈로그에 어떻게 적는지는 `config/local-models.ts` 가 맡는다.
 *
 * @module config/local-models-ping
 */
import { MODEL_PROBE } from './model-defaults';
import { fetchVllmContextLength } from './local-models-discovery';
import { GATEWAY_NO_RETRY_HEADERS } from '../llm/gateway-headers';

/** 모델 호출 probe 요청 헤더 — 게이트웨이 Router 재시도를 끈다(probe 실패 한 번이 upstream 여러 번이 되지 않게). */
function probeHeaders(apiKey: string | undefined): Record<string, string> {
    return { 'Content-Type': 'application/json', ...GATEWAY_NO_RETRY_HEADERS, ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
}

/** 컨텍스트 프로브용 max_tokens — 어떤 모델도 수용하지 못할 값이어야 상한이 오류로 드러난다. */
const CONTEXT_PROBE_MAX_TOKENS = 99_999_999;

/** DGX는 모델 메타데이터에서 한도를 읽고, 메타데이터가 없으면 기존 호환 프로브를 사용한다. */
export async function probeContextLength(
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
        // DGX에서는 모델 목록 조회 실패를 잘못된 생성 요청으로 대체하지 않는다.
        if (process.env.LLM_CONTEXT_METADATA_ONLY === 'true') {
            return await fetchVllmContextLength(baseUrl, apiKey, modelId, controller.signal);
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
const TOOL_PROBE_DEFINITION = {
    type: 'function' as const,
    function: {
        name: 'omk_capability_probe',
        description: 'internal capability probe — do not call',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
};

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
export async function probeToolCalling(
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

/**
 * 단일 chat 모델 connectivity ping — 1 token completion 호출.
 * 200 응답 + completion content/reasoning 있으면 가용.
 * 500 / timeout / connection error 면 미가용.
 */
export async function pingChatModel(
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
export async function pingEmbeddingModel(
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
