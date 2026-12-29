/**
 * @module services/orchestrator/http-call
 * @description executor 공통 호출 경계 — 모든 capability 호출은 이 함수를 통해서만 나간다.
 *  - provider 세마포어 슬롯을 **본문 소비까지** 잡는다(withProviderSlot 이 fetch 헤더 수신만 감싸 body 읽기 전에
 *    풀리던 갭 — Codex 검토 2026-09-12)
 *  - 취소 전파: ctx.signal + 타임아웃을 하나의 signal 로 합친다
 *  - 응답 본문 크기 상한(JSON·바이너리 공통)
 *  - provider 가 돌려준 외부 URL 재다운로드는 SSRF 고정 fetch(safeFetch) + content-type·크기 검증
 */
import { noteProviderBlock, withProviderSlot } from '../../llm/external-throttle';
import { GATEWAY_NO_RETRY_HEADERS } from '../../llm/gateway-headers';
import { safeFetch } from '../../security/ssrf-guard';
import type { CapabilityTarget } from './capability-resolver';
import { classifyLlmError, recordLlmRequestMetric } from '../../llm/request-metrics';

import { isProviderKeyRejection, KEY_REJECTION_SCAN_CHARS } from '../../config/provider-key-rejection';
import { parseTemporaryBlock } from '../../config/provider-temporary-block';
import { CAPABILITY_HTTP_ERROR_LOG } from '../../config/capabilities';

export const HTTP_CALL_LIMITS = {
    /** JSON 응답 본문 상한 (b64 이미지 포함 — 1024² PNG ≈ 3MB×1.37) */
    JSON_MAX_BYTES: parseInt(process.env.ORCHESTRATOR_JSON_MAX_BYTES || String(24 * 1024 * 1024), 10),
    /** 바이너리 응답(오디오·영상 다운로드) 상한 */
    BINARY_MAX_BYTES: parseInt(process.env.ORCHESTRATOR_BINARY_MAX_BYTES || String(64 * 1024 * 1024), 10),
} as const;

/**
 * HTTP 실패의 진단 정보 — **로그 전용**(사용자·모델에 가는 message 와 별개). upstream 본문 앞부분(공백 정리, CAPABILITY_HTTP_ERROR_LOG.BODY_CHARS)과
 * 원인 단서 헤더(retry-after·x-ratelimit-*). 출력할 때 로거의 자격증명 마스킹(redactSecrets)을 지난다.
 */
export interface HttpCallErrorDetail {
    bodyHead: string;
    hintHeaders: Record<string, string>;
}

export class HttpCallError extends Error {
    /**
     * HTTP 응답 실패에만 — 로그에 upstream 사유를 남길 때 쓴다(message 는 앞 160자로 그대로).
     * 열거되지 않는 속성이라 오류 객체를 JSON 으로 옮기는 곳(응답·저장)에는 실리지 않는다.
     */
    declare readonly detail?: HttpCallErrorDetail;

    /** keyRejected: provider 가 API 키를 거절(401·무효 키 본문) — 호출부가 문구 매칭 대신 이 값으로 판정한다 */
    constructor(
        message: string,
        public readonly status?: number,
        public readonly kind: 'http' | 'size' | 'aborted' | 'type' = 'http',
        public readonly keyRejected: boolean = false,
        detail?: HttpCallErrorDetail,
    ) {
        super(message);
        if (detail) Object.defineProperty(this, 'detail', { value: detail, enumerable: false });
    }
}

/** PURE: 실패 응답의 진단 정보 — 본문 앞부분(공백 한 칸으로)과 단서 헤더(이름 소문자, 값 상한) */
export function httpErrorDetail(buf: Buffer, headers?: Pick<Headers, 'forEach'>): HttpCallErrorDetail {
    const max = CAPABILITY_HTTP_ERROR_LOG.BODY_CHARS;
    // 바이트로 넉넉히 읽은 뒤(utf8 한 글자 최대 4바이트) 글자 수로 자른다
    const bodyHead = buf.toString('utf8', 0, max * 4).replace(/\s+/g, ' ').trim().slice(0, max);
    const hintHeaders: Record<string, string> = {};
    headers?.forEach((value, name) => {
        if (CAPABILITY_HTTP_ERROR_LOG.HINT_HEADER_PATTERN.test(name)) {
            hintHeaders[name.toLowerCase()] = value.slice(0, CAPABILITY_HTTP_ERROR_LOG.HEADER_VALUE_CHARS);
        }
    });
    return { bodyHead, hintHeaders };
}

/**
 * 실행 차례(provider 슬롯·전역 Gate)를 기다리다 시간 제한에 걸림 — 요청을 내보내기 전이다.
 * name 이 'TimeoutError' 라 기존 시간 초과 판정은 그대로 타고, executor 가 이 클래스로 사유를 `timeout_queued` 로 구분한다.
 * message 는 signal.reason 의 message 그대로(계측 error_code 가 바뀌지 않게).
 */
export class QueueTimeoutError extends Error {
    /** 요청을 보내지 않았다 — 슬롯을 늦게 놓을 이유가 없다(external-throttle) */
    readonly requestNotSent = true;
    constructor(message: string) {
        super(message);
        this.name = 'TimeoutError';
    }
}

function isTimeoutAbort(signal: AbortSignal): boolean {
    return signal.aborted && (signal.reason as { name?: unknown } | undefined)?.name === 'TimeoutError';
}

/** 시간 초과로 중단된 signal 의 대기 중 시간 초과 오류 */
export function queueTimeoutError(signal: AbortSignal): QueueTimeoutError {
    return new QueueTimeoutError(String((signal.reason as { message?: unknown } | undefined)?.message ?? 'timeout'));
}

export function combineSignals(...signals: Array<AbortSignal | undefined>): AbortSignal {
    const list = signals.filter((s): s is AbortSignal => !!s);
    if (list.length === 1) return list[0];
    return AbortSignal.any(list);
}

async function readCapped(res: Response, maxBytes: number): Promise<Buffer> {
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > maxBytes) {
        await res.body?.cancel().catch(() => undefined); // 연결·슬롯을 붙잡지 않는다
        throw new HttpCallError(`응답이 너무 큽니다 (${declared}B > ${maxBytes}B)`, res.status, 'size');
    }
    const reader = res.body?.getReader();
    if (!reader) return Buffer.from(await res.arrayBuffer());
    const chunks: Uint8Array[] = []; let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) { await reader.cancel().catch(() => undefined); throw new HttpCallError(`응답이 너무 큽니다 (>${maxBytes}B)`, res.status, 'size'); }
        chunks.push(value);
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

interface CallOptions {
    method?: 'GET' | 'POST';
    /** JSON 본문(문자열화) 또는 FormData */
    body?: Record<string, unknown> | FormData;
    timeoutMs: number;
    signal?: AbortSignal;
    /** 기본 target.baseUrl + target.endpoint. 상태 조회 등 다른 경로면 지정 */
    url?: string;
    /** 'gateway'(fetch) | 'direct'(safeFetch — provider 직결 예외) 자동: target.transport */
}

function fetchFor(target: CapabilityTarget): (url: string, init: RequestInit) => Promise<Response> {
    return target.transport === 'direct' ? (u, i) => safeFetch(u, i) : (u, i) => fetch(u, i);
}

function buildInit(target: CapabilityTarget, opts: CallOptions, signal: AbortSignal): RequestInit {
    const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
    // 게이트웨이 재시도 끄기 — capability 호출은 조용히 재시도하지 않는다(llm/gateway-headers)
    const base = target.transport === 'gateway' ? { ...GATEWAY_NO_RETRY_HEADERS, ...target.headers } : { ...target.headers };
    return {
        method: opts.method ?? (opts.body ? 'POST' : 'GET'),
        headers: isForm ? base : { 'Content-Type': 'application/json', ...base },
        body: opts.body === undefined ? undefined : (isForm ? (opts.body as FormData) : JSON.stringify(opts.body)),
        signal,
    };
}

/** capability 호출 셰도우 계측(F06.2 G0, 158) — 모델·provider 별 총 시간·오류. 결과·실패에 영향 없음 */
async function measured<T>(target: CapabilityTarget, run: () => Promise<T>): Promise<T> {
    const startedAt = Date.now();
    const base = { model: target.model, providerId: target.providerId, requestClass: 'fanout' as const, costOwner: target.costOwner };
    try {
        const out = await run();
        recordLlmRequestMetric({ ...base, totalMs: Date.now() - startedAt });
        return out;
    } catch (err) {
        const errorCode = err instanceof HttpCallError
            ? (err.kind === 'http' && err.status ? `http_${err.status}` : err.kind)
            : classifyLlmError(err);
        recordLlmRequestMetric({ ...base, totalMs: Date.now() - startedAt, errorCode });
        throw err;
    }
}

/**
 * HTTP 실패 문구 — 종합 모델이 이 문구로 사용자에게 사유를 알린다.
 * 키 거절은 본문 앞 160자에 사유가 없을 수 있어 따로 판정하고, 무엇을 해야 하는지까지 적는다
 * (같은 키로 다시 시도하면 provider 가 차단 시간을 늘리는 경우가 있다 — hasa 실측).
 * 문구와 별개로 본문 앞부분·단서 헤더를 detail 에 싣는다(로그 전용 — 문구는 바꾸지 않는다).
 */
function httpFailure(target: CapabilityTarget, status: number, buf: Buffer, headers?: Headers): HttpCallError {
    const text = buf.toString('utf8', 0, KEY_REJECTION_SCAN_CHARS);
    const detail = httpErrorDetail(buf, headers);
    const block = parseTemporaryBlock(status, text);
    if (block) noteProviderBlock(target.providerId, block, upstreamKeyOf(target)); // 재시도는 하지 않는다 — 풀릴 때까지 다음 호출만 미룬다
    if (isProviderKeyRejection(status, text)) {
        return new HttpCallError(
            `HTTP ${status} provider '${target.providerId}' 가 API 키를 거절했습니다(무효 또는 만료). 설정 > 외부 API 키에서 '${target.providerId}' 키를 새 키로 교체해야 합니다. 같은 키로 다시 시도하지 마세요.`,
            status, 'http', true, detail,
        );
    }
    return new HttpCallError(`HTTP ${status} ${text.slice(0, 160).replace(/\s+/g, ' ')}`, status, 'http', false, detail);
}

/** 호출 조절 단위가 되는 upstream 키 — 게이트웨이 경유는 `x-api-key`(Authorization 은 게이트웨이 master), 직결은 Authorization */
function upstreamKeyOf(target: CapabilityTarget): string | undefined {
    return target.headers['x-api-key'] ?? (target.transport === 'direct' ? target.headers.Authorization?.replace(/^Bearer\s+/i, '') : undefined);
}

/**
 * provider 슬롯 안에서 실행. 슬롯 대기·호출 전 검사는 중단 사유를 보지 않고 '취소됨' 을 던지므로(공유 Semaphore — 채팅 경로와 같이 써서 무변경),
 * 타임아웃으로 중단됐으면 signal 의 TimeoutError 로 바꿔 던진다 — executor 가 사용자 취소([cancelled])와 구분해 [timeout] 으로 기록한다.
 * 슬롯을 얻으면 이벤트 루프를 한 번 양보한 뒤 신호를 다시 본다 — 같은 시각에 만료되는 대기자가 앞 작업이 놓은 슬롯으로
 * 요청을 한 번 내보내고 끊기지 않게. 요청 전에 시간 제한에 걸린 경우(슬롯 대기 중·양보 뒤)만 QueueTimeoutError,
 * 들어올 때 이미 중단됐거나 fn 이 시작된 뒤(fetch·본문 읽기 중)의 시간 초과는 signal.reason 그대로다.
 * 만료 시각이 ms 단위로 어긋나면 요청이 나간 뒤 끊길 수 있다(그때 사유는 `timeout`).
 * 가짜 타이머로 이 경로를 시험하면 setImmediate 가 막힌다.
 */
async function inProviderSlot<T>(target: CapabilityTarget, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    const abortedOnEntry = signal.aborted;
    let started = false;
    try {
        return await withProviderSlot(target.providerId, async () => {
            if (!abortedOnEntry) {
                await new Promise<void>((r) => setImmediate(r));
                if (isTimeoutAbort(signal)) throw queueTimeoutError(signal); // 요청 미전송 — 슬롯은 withProviderSlot 이 놓는다
            }
            started = true;
            return fn();
        }, signal, upstreamKeyOf(target), 'fanout');
    } catch (err) {
        if (err instanceof QueueTimeoutError) throw err;
        if (isTimeoutAbort(signal)) {
            if (!abortedOnEntry && !started) throw queueTimeoutError(signal);
            throw signal.reason;
        }
        throw err;
    }
}

/** JSON 응답 호출 — 슬롯 안에서 본문까지 읽는다. 실패는 HttpCallError(status·앞 160자, 키 거절은 전용 문구) */
export async function callJson<T>(target: CapabilityTarget, opts: CallOptions): Promise<T> {
    const signal = combineSignals(opts.signal, AbortSignal.timeout(opts.timeoutMs));
    return measured(target, () => inProviderSlot(target, signal, async () => {
        if (signal.aborted) throw new HttpCallError('취소됨', undefined, 'aborted');
        const res = await fetchFor(target)(opts.url ?? `${target.baseUrl}${target.endpoint}`, buildInit(target, opts, signal));
        const buf = await readCapped(res, HTTP_CALL_LIMITS.JSON_MAX_BYTES);
        if (!res.ok) throw httpFailure(target, res.status, buf, res.headers);
        try { return JSON.parse(buf.toString('utf8')) as T; } catch { throw new HttpCallError('JSON 파싱 실패', res.status, 'type'); }
    }));
}

/** 바이너리 응답 호출(TTS 등) — content-type 과 함께 반환 */
export async function callBinary(target: CapabilityTarget, opts: CallOptions): Promise<{ bytes: Buffer; contentType: string }> {
    const signal = combineSignals(opts.signal, AbortSignal.timeout(opts.timeoutMs));
    return measured(target, () => inProviderSlot(target, signal, async () => {
        if (signal.aborted) throw new HttpCallError('취소됨', undefined, 'aborted');
        const res = await fetchFor(target)(opts.url ?? `${target.baseUrl}${target.endpoint}`, buildInit(target, opts, signal));
        if (!res.ok) {
            const buf = await readCapped(res, 64 * 1024);
            throw httpFailure(target, res.status, buf, res.headers);
        }
        const bytes = await readCapped(res, HTTP_CALL_LIMITS.BINARY_MAX_BYTES);
        return { bytes, contentType: (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() };
    }));
}

/**
 * provider 가 응답에 넣어 준 외부 URL(이미지 url·영상 artifact)을 받아 온다 — 항상 SSRF 고정 fetch,
 * 허용 content-type 접두(`image/`·`video/`·`audio/`)와 크기 상한 검증. 게이트웨이(loopback) URL 도 같은 경로.
 */
export async function downloadProviderUrl(url: string, opts: { timeoutMs: number; signal?: AbortSignal; allowTypes: readonly string[]; headers?: Record<string, string>; maxBytes?: number }): Promise<{ bytes: Buffer; contentType: string }> {
    const signal = combineSignals(opts.signal, AbortSignal.timeout(opts.timeoutMs));
    const res = await safeFetch(url, { headers: opts.headers, signal });
    if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new HttpCallError(`다운로드 실패 (HTTP ${res.status}): ${url}`, res.status);
    }
    const contentType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    // Content-Type 부재도 거부 — 헤더가 없으면 허용목록 검사가 통째로 건너뛰어지던 갭 (2026-09-13 보안 점검)
    if (!contentType || !opts.allowTypes.some((t) => contentType.startsWith(t))) {
        await res.body?.cancel().catch(() => undefined);
        throw new HttpCallError(`허용되지 않는 응답 형식 ${contentType || '(없음)'} (${url})`, res.status, 'type');
    }
    const bytes = await readCapped(res, opts.maxBytes ?? HTTP_CALL_LIMITS.BINARY_MAX_BYTES);
    return { bytes, contentType };
}

/** chat/completions 응답에서 텍스트만 뽑는다 */
export function extractChatText(json: unknown): string {
    const j = json as { choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }> };
    const raw = j.choices?.[0]?.message?.content;
    return (typeof raw === 'string' ? raw : (raw ?? []).map((b) => b.text ?? '').join('')).trim();
}

/** chat/completions 응답 첫 선택지의 finish_reason("stop"·"length" 등) — 없으면 undefined */
export function extractFinishReason(json: unknown): string | undefined {
    const r = (json as { choices?: Array<{ finish_reason?: unknown }> } | null)?.choices?.[0]?.finish_reason;
    return typeof r === 'string' ? r : undefined;
}

/** chat/completions 응답의 usage — 없으면 undefined */
export function extractUsage(json: unknown): { promptTokens?: number; completionTokens?: number } | undefined {
    const u = (json as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage;
    if (!u) return undefined;
    return { ...(typeof u.prompt_tokens === 'number' ? { promptTokens: u.prompt_tokens } : {}), ...(typeof u.completion_tokens === 'number' ? { completionTokens: u.completion_tokens } : {}) };
}
