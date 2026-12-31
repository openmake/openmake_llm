import { modelFailure } from './execution-policy';
/**
 * 외부 provider 실행 클라이언트 스로틀 — provider 별 동시 요청 세마포어 + 429 지수 백오프.
 *
 * 왜: 토론(전문가 5명 병렬)·딥리서치(검색/종합 fan-out)가 외부 BYOK 모델로 돌면 무료/개발 키의
 * 분당 한도에 걸려 전문가가 전멸하거나(B.AI 5/5 429) 절반이 빠진다(hasa 3/5 429) — 2026-09-03 실측.
 * OpenAI SDK 의 내장 재시도(짧은 백오프)만으론 부족하다. 호출부(토론 엔진·딥리서치·역할 클라이언트)는
 * 그대로 두고 createClient(llm/client.ts)가 외부 LLMClient(quotaExempt+providerId — model-role-resolver 가 만든다, derive() 파생 포함)를
 * 이 프록시로 감싼다. 감싸는 곳은 createClient 한 곳뿐이다(다시 감싸면 같은 세마포어 중첩 acquire → 동시성 1 provider 교착).
 * 예외: OAuth provider role 어댑터(ProviderRoleClient)는 createClient 를 거치지 않으므로 model-role-resolver 가 직접 감싼다(중첩 아님).
 * 로컬(local-llm)은 LOCAL_LLM_MAX_CONCURRENT>0 일 때만 슬롯을 잡는다(429 재시도 없음) — 그 슬롯을 거치는 운영 호출은
 * 오케스트레이터 capability 호출(withProviderSlot)과 createClient(llm/client.ts)가 만드는 로컬 LLMClient(derive() 파생 포함 — 채팅 본 루프,
 * 에이전트 작업·서브에이전트 턴, 생각 요약·답변 검증 등 보조 호출)다. 슬롯은 chat·generate 한 번 동안만 잡힌다(도구 실행·서브에이전트
 * 동안은 놓는다). `new LLMClient` 직접 생성(라우터·semantic-compactor·인제스트·eval 등)은 거치지 않는다.
 * 슬롯 대기 시간은 에이전트 턴의 무응답 감시·호출 상한에 넣지 않는다(onSlotWait·onSlotAcquired 훅 — role-client). 외부 provider 슬롯도
 * 같은 훅을 부른다. 429 백오프 대기도 모델이 일하지 않는 시간이라 같은 훅으로 알린다(sleep 전 onSlotWait, 깨어난 뒤 onSlotAcquired) —
 * 백오프(최악 Retry-After 90s × 3)가 턴 호출 상한(기본 5분)을 먹어 재시도 호출이 상한에 걸리지 않게. 전체 한계는 작업 signal 이 막는다.
 *
 * 세마포어는 프로세스 전역·provider 단위(rate limit 은 키 단위지만 배포당 키가 사실상 1개).
 */
import { LOCAL_ADMISSION } from '../config/llm-priority';
import { pressureProbe } from './engine-pressure';
import { LocalAdmission } from './local-admission';
import type { LlmRequestClass } from './request-metrics';
import type { LLMClient } from './client';
import { EXTERNAL_PROVIDER_THROTTLE } from '../config/runtime-limits';
import { getProviderCatalogEntry } from '../config/external-providers';
import { createLogger } from '../utils/logger';
import { pacerKey, paceWaitMs, noteSent, noteBlocked, __resetPacerForTest } from './provider-pacer';
import { blockFromError } from './block-headers';
import { isLastingQuotaError } from '../providers/openai-compat-errors';
import type { TemporaryBlock } from '../config/provider-temporary-block';

const logger = createLogger('ExternalThrottle');

export class Semaphore {
    private inflight = 0;
    private waiters: Array<{ resolve: () => void; reject: (e: Error) => void; onAbort?: () => void; signal?: AbortSignal }> = [];
    constructor(readonly limit: number) {}
    get waiting(): number { return this.waiters.length; }
    /** 기다리지 않고 바로 얻을 수 있는가 */
    get free(): boolean { return this.inflight < this.limit; }
    /**
     * 슬롯 획득. signal 이 있으면 대기열에서도 취소된다(항목 제거 + reject) — 포화 상태에서 사용자가 취소해도
     * 선행 요청이 끝날 때까지 턴이 살아남지 않게. 깨어난 뒤에도 aborted 를 재검사한다.
     */
    async acquire(signal?: AbortSignal): Promise<() => void> {
        for (;;) {
            if (signal?.aborted) throw new Error('취소됨');
            if (this.inflight < this.limit) break;
            await new Promise<void>((resolve, reject) => {
                const entry: { resolve: () => void; reject: (e: Error) => void; onAbort?: () => void; signal?: AbortSignal } = { resolve, reject, signal };
                if (signal) {
                    entry.onAbort = () => {
                        const idx = this.waiters.indexOf(entry);
                        if (idx >= 0) this.waiters.splice(idx, 1);
                        reject(new Error('취소됨'));
                    };
                    signal.addEventListener('abort', entry.onAbort, { once: true });
                }
                this.waiters.push(entry);
            });
        }
        this.inflight++;
        return () => {
            this.inflight--;
            const next = this.waiters.shift();
            if (next) {
                if (next.signal && next.onAbort) next.signal.removeEventListener('abort', next.onAbort);
                next.resolve();
            }
        };
    }
}

let localAdmission: LocalAdmission | undefined;
const semaphores = new Map<string, Semaphore>();

/**
 * 외부 스로틀 클라이언트의 SDK 타이밍 설정 — model-role-resolver 가 createClient 에 펼친다.
 * - timeout: 로컬 기준 LLM_TIMEOUT × TIMEOUT_MULTIPLIER. 긴 추론 모델(glm-5.3-flash 청크 요약 ~5분)은
 *   로컬 120s 에 걸린다(2026-09-03 실측: chat-with-timeout 배수를 올려도 SDK 타임아웃 120s×재시도 3회
 *   = 360s 에서 "Request timed out").
 * - maxRetries 0: 429 는 이 모듈이 백오프로 처리하고, 타임아웃을 SDK 가 맹목 재시도하면 세마포어 슬롯을
 *   3배로 점유한다.
 */
export function externalClientTiming(baseTimeoutMs: number): { timeout: number; maxRetries: number } {
    const mult = Math.max(1, EXTERNAL_PROVIDER_THROTTLE.TIMEOUT_MULTIPLIER || 1);
    const base = Number.isFinite(baseTimeoutMs) && baseTimeoutMs > 0 ? baseTimeoutMs : EXTERNAL_PROVIDER_THROTTLE.BASE_TIMEOUT_FALLBACK_MS;
    return { timeout: Math.round(base * mult), maxRetries: 0 };
}

export function providerConcurrency(providerId: string): number {
    const hint = getProviderCatalogEntry(providerId)?.maxConcurrentRequests;
    const n = hint ?? EXTERNAL_PROVIDER_THROTTLE.DEFAULT_CONCURRENCY;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

/** 로컬 LLM 슬롯을 쓰는가 — LOCAL_LLM_MAX_CONCURRENT 가 양수일 때만(0 은 종전대로 무제한). */
function localSlotsEnabled(): boolean {
    return EXTERNAL_PROVIDER_THROTTLE.LOCAL_CONCURRENCY > 0;
}

function semaphoreFor(providerId: string): Semaphore {
    let s = semaphores.get(providerId);
    const limit = providerId === 'local-llm' ? EXTERNAL_PROVIDER_THROTTLE.LOCAL_CONCURRENCY : providerConcurrency(providerId);
    if (!s || s.limit !== limit) { s = new Semaphore(limit); semaphores.set(providerId, s); }
    return s;
}

/**
 * LLMClient 가 아닌 호출(모달리티 도구의 fetch 등)이 같은 provider 세마포어를 공유하기 위한 진입점.
 * 로컬(local-llm)은 LOCAL_LLM_MAX_CONCURRENT>0 일 때만 세마포어를 거치고, 0 이면 그대로 실행. 429 백오프는 하지 않는다 — 비스트림 단발 호출은
 * 호출부가 결과 코드를 그대로 사용자에게 안내한다(조용한 재시도로 이미지 생성이 수 분 늦어지는 것 방지).
 */
export async function withProviderSlot<T>(providerId: string, fn: () => Promise<T>, signal?: AbortSignal, apiKey?: string, kind?: LlmRequestClass): Promise<T> {
    if (providerId === 'local-llm' && !localSlotsEnabled()) return fn();
    const key = pacerKey(providerId, apiKey);
    const release = await acquireTurn(providerId, key, signal, undefined, kind);
    let cooldown = 0;
    try {
        noteSent(providerId, key, Date.now());
        return await fn();
    } catch (err) {
        cooldown = abortCooldownMs(providerId, err, signal);
        throw err;
    } finally { releaseAfter(release, cooldown); }
}

/** capability 호출이 받은 일시 차단 기록 — 같은 키의 다음 호출이 풀릴 때까지 기다린다 */
export function noteProviderBlock(providerId: string, block: TemporaryBlock, apiKey: string | undefined): void {
    noteBlocked(pacerKey(providerId, apiKey), Date.now() + block.retryAfterMs + EXTERNAL_PROVIDER_THROTTLE.BLOCK_WAIT_MARGIN_MS);
    logger.warn(`[${providerId}] 일시 차단 403 (code=${block.code}, 대기=${block.retryAfterMs}ms) — 재시도하지 않음`);
}

/** 호출 조절 때문에 호출자가 허용한 시간보다 오래 기다려야 한다 — 요청은 보내지 않았다 */
export class ProviderPacedError extends Error {
    readonly requestNotSent = true;
    constructor(providerId: string, readonly waitMs: number) {
        super(`'${providerId}' 호출 한도로 ${Math.ceil(waitMs / 1000)}초 기다려야 합니다`);
        this.name = 'ProviderPacedError';
    }
}

/**
 * 슬롯 + 키별 호출 조절 — 조절로 기다리는 동안에는 슬롯을 놓는다(다른 사용자의 키를 막지 않게). 보낼 수 있을 때 슬롯을 쥔 채 돌아온다.
 * maxPaceWaitMs 를 주면 그보다 오래 기다려야 할 때 ProviderPacedError.
 */
async function acquireTurn(providerId: string, key: string | undefined, signal?: AbortSignal, maxPaceWaitMs?: number, kind?: LlmRequestClass): Promise<() => void> {
    for (;;) {
        let release: () => void;
        if (providerId === 'local-llm' && LOCAL_ADMISSION.BULK_LIMIT > 0) {
            const limit = EXTERNAL_PROVIDER_THROTTLE.LOCAL_CONCURRENCY;
            if (!localAdmission || localAdmission.limit !== limit) {
                localAdmission = new LocalAdmission(limit, Math.min(limit, LOCAL_ADMISSION.BULK_LIMIT), LOCAL_ADMISSION.AGING_MS, LOCAL_ADMISSION.BORROW_MS,
                    pressureProbe(process.env.LLM_TOKENIZE_URL, LOCAL_ADMISSION.SHARED_SEQS, fetch,
                        state => logger.info(`local admission pressure=${state} slots=${limit} shared=${LOCAL_ADMISSION.SHARED_SEQS}`)));
            }
            release = await localAdmission.acquire(kind ?? 'unspecified', signal);
            if (signal?.aborted) { release(); throw new Error('취소됨'); }
        } else {
            release = await semaphoreFor(providerId).acquire(signal);
        }
        const wait = paceWaitMs(providerId, key, Date.now());
        if (wait <= 0) return release;
        release();
        if (maxPaceWaitMs !== undefined && wait > maxPaceWaitMs) throw new ProviderPacedError(providerId, wait);
        logger.info(`[${providerId}] 호출 조절 — ${wait}ms 뒤에 보낸다`);
        await sleep(wait, signal);
    }
}

/** 보낸 요청을 끊었으면(호출자 취소·SDK 타임아웃) upstream 이 마저 끝낼 시간 동안 슬롯을 더 쥔다 */
function abortCooldownMs(providerId: string, err: unknown, signal?: AbortSignal): number {
    if (getProviderCatalogEntry(providerId)?.maxConcurrentRequests === undefined) return 0;
    if ((err as { requestNotSent?: unknown } | null)?.requestNotSent === true) return 0;
    const sdkTimeout = (err as { constructor?: { name?: string } } | null)?.constructor?.name === 'APIConnectionTimeoutError';
    return signal?.aborted || sdkTimeout ? EXTERNAL_PROVIDER_THROTTLE.ABORT_COOLDOWN_MS : 0;
}

function releaseAfter(release: () => void, ms: number): void {
    if (ms > 0) setTimeout(release, ms).unref?.();
    else release();
}

/** 테스트용 — 세마포어 상태 초기화 */
export function __resetExternalThrottleForTest(): void { localAdmission = undefined; semaphores.clear(); __resetPacerForTest(); }

export function is429(err: unknown): boolean {
    return modelFailure(err).kind === 'rate_limit';
}

/**
 * Retry-After(초 또는 HTTP-date) → ms. 없거나 파싱 불가면 undefined.
 * ProviderError 로 감싸인 공급자 오류(OAuth role 경로)는 원본 응답이 `cause` 에 있다 — 한 단계만 본다.
 * 에이전트 턴의 호출 한도 대기(agent-task/rate-limit-wait)도 이 값을 존중한다.
 */
export function retryAfterMs(err: unknown): number | undefined {
    type HeaderSource = { headers?: Record<string, string> | { get?: (k: string) => string | null } };
    const e = err as (HeaderSource & { cause?: HeaderSource | null }) | null;
    const headers = e?.headers ?? e?.cause?.headers;
    if (!headers) return undefined;
    const raw = typeof (headers as { get?: unknown }).get === 'function'
        ? (headers as { get: (k: string) => string | null }).get('retry-after')
        : (headers as Record<string, string>)['retry-after'];
    if (!raw) return undefined;
    const secs = Number(raw);
    if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
    const at = Date.parse(raw);
    return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

function backoffMs(attempt: number, err: unknown): number {
    const { RETRY_429_BASE_MS, RETRY_429_MAX_MS, RETRY_AFTER_HEADER_MAX_MS } = EXTERNAL_PROVIDER_THROTTLE;
    const fromHeader = retryAfterMs(err);
    // 서버가 Retry-After 를 주면 그 값을 존중한다(지수 상한보다 커도 — 잘라내면 창이 안 열린 채 재시도해 429 만 소모).
    // 폭주 방지용 별도 상한(RETRY_AFTER_HEADER_MAX_MS)만 둔다.
    if (fromHeader !== undefined) return Math.min(RETRY_AFTER_HEADER_MAX_MS, fromHeader);
    const exp = RETRY_429_BASE_MS * 2 ** attempt;
    const jitter = Math.floor(Math.random() * RETRY_429_BASE_MS * 0.25);
    return Math.min(RETRY_429_MAX_MS, exp + jitter);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(new Error('aborted')); return; }
        const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
        const onAbort = () => { clearTimeout(t); reject(new Error('aborted')); };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/** advancedOptions.signal 위치 — chat(messages, options, onToken, advanced) 은 args[3],
 *  generate(prompt, options, onToken, images, advanced) 는 args[4] */
function signalOf(method: 'chat' | 'generate', args: unknown[]): AbortSignal | undefined {
    const adv = args[method === 'chat' ? 3 : 4] as { signal?: AbortSignal } | undefined;
    return adv?.signal;
}

/** advancedOptions.maxPaceWaitMs — 호출 조절 대기를 이보다 오래 하느니 실패가 나은 호출자(다른 모델로 넘어가는 Planner)가 준다 */
function maxPaceWaitOf(method: 'chat' | 'generate', args: unknown[]): number | undefined {
    return (args[method === 'chat' ? 3 : 4] as { maxPaceWaitMs?: number } | undefined)?.maxPaceWaitMs;
}

/**
 * advancedOptions 의 대기 훅 — signalOf 와 같은 인덱스(chat args[3], generate args[4]).
 * 의미는 "슬롯·429 백오프 대기(모델이 일하지 않는 시간)" 의 시작(onSlotWait)·끝(onSlotAcquired) — 호출자가 이 구간을 호출 상한에서 뺀다.
 */
function slotHooksOf(method: 'chat' | 'generate', args: unknown[]): { onSlotWait?: () => void; onSlotAcquired?: () => void } | undefined {
    return args[method === 'chat' ? 3 : 4] as { onSlotWait?: () => void; onSlotAcquired?: () => void } | undefined;
}

/** 프록시가 노출하는 실행 힌트 — 호출부(딥리서치 fan-out)가 배치 동시성·타임아웃을 맞추는 데 쓴다 */
interface ExternalClientHints {
    providerId: string;
    /** provider 별 동시 요청 상한 — parallelBatch concurrency 를 이 값 이하로 잡아야 대기 시간이 타임아웃에 포함되지 않는다 */
    concurrency: number;
    /** 호출별 타임아웃 배수 */
    timeoutMultiplier: number;
}

export const EXTERNAL_CLIENT_HINTS = Symbol.for('openmake.externalClientHints');

/** 스로틀된 외부 클라이언트면 힌트, 로컬/비스로틀이면 null */
export function getExternalClientHints(client: unknown): ExternalClientHints | null {
    const h = (client as Record<symbol, unknown> | null)?.[EXTERNAL_CLIENT_HINTS];
    return h && typeof h === 'object' ? (h as ExternalClientHints) : null;
}

/**
 * 외부 provider 용 LLMClient 를 세마포어+429 재시도 프록시로 감싼다.
 * `chat`·`generate` 만 가로채고 나머지 속성/메서드는 원본에 그대로 위임(this 는 원본 인스턴스).
 * 로컬(local-llm)은 LOCAL_LLM_MAX_CONCURRENT>0 일 때만 슬롯을 거친다 — 429 재시도·실행 힌트는 붙이지 않는다.
 */
export function throttleExternalClient<T extends LLMClient>(client: T, providerId: string, apiKey?: string): T {
    if (providerId === 'local-llm') return localSlotsEnabled() ? slotOnlyClient(client) : client;
    const sem = semaphoreFor(providerId);
    const key = pacerKey(providerId, apiKey);
    const { RETRY_429_MAX, BLOCK_RETRY_MAX, BLOCK_WAIT_MAX_MS, BLOCK_WAIT_MARGIN_MS } = EXTERNAL_PROVIDER_THROTTLE;

    const wrap = (method: 'chat' | 'generate') => async (...args: unknown[]) => {
        const signal = signalOf(method, args);
        const hooks = slotHooksOf(method, args);
        hooks?.onSlotWait?.();
        const maxPaceWaitMs = maxPaceWaitOf(method, args);
        let release = await acquireTurn(providerId, key, signal, maxPaceWaitMs);
        let held = true;
        let cooldown = 0;
        try {
            hooks?.onSlotAcquired?.();
            let blockRetries = 0;
            for (let attempt = 0; ; ) {
                try {
                    noteSent(providerId, key, Date.now());
                    return await (client[method] as (...a: unknown[]) => Promise<unknown>).apply(client, args);
                } catch (err) {
                    const block = blockFromError(err);
                    if (block) {
                        const wait = block.retryAfterMs + BLOCK_WAIT_MARGIN_MS;
                        noteBlocked(key, Date.now() + wait);
                        const retry = key !== undefined && blockRetries < BLOCK_RETRY_MAX && wait <= BLOCK_WAIT_MAX_MS && !signal?.aborted;
                        logger.warn(`[${providerId}] 일시 차단 403 (code=${block.code}, 대기=${block.retryAfterMs}ms) — ${retry ? `${wait}ms 후 재시도` : '재시도하지 않음'}`);
                        if (!retry) throw err;
                        blockRetries++;
                        // 슬롯을 놓고 차단이 풀릴 때까지 기다린다 — 429 백오프와 같이 호출자의 호출 상한에서 뺀다
                        release(); held = false;
                        hooks?.onSlotWait?.();
                        release = await acquireTurn(providerId, key, signal, maxPaceWaitMs);
                        held = true;
                        hooks?.onSlotAcquired?.();
                        continue;
                    }
                    // 잔액·월 한도 소진 429 는 기다려도 풀리지 않는다 — 백오프로 시간을 쓰지 않고 바로 호출자에게(호출자가 실패·전환을 정한다)
                    if (!is429(err) || isLastingQuotaError(err) || attempt >= RETRY_429_MAX || signal?.aborted) {
                        cooldown = abortCooldownMs(providerId, err, signal);
                        throw err;
                    }
                    const wait = backoffMs(attempt++, err);
                    logger.warn(`[${providerId}] 429 — ${wait}ms 후 재시도 (${attempt}/${RETRY_429_MAX}, 대기열 ${sem.waiting})`);
                    // 백오프 대기는 슬롯 대기와 같은 취급 — 호출자의 호출 상한을 멈췄다가 깨어나면 다시 건다
                    hooks?.onSlotWait?.();
                    await sleep(wait, signal);
                    hooks?.onSlotAcquired?.();
                }
            }
        } finally {
            if (held) releaseAfter(release, cooldown);
        }
    };

    const hints: ExternalClientHints = {
        providerId,
        concurrency: sem.limit,
        timeoutMultiplier: Math.max(1, EXTERNAL_PROVIDER_THROTTLE.TIMEOUT_MULTIPLIER || 1),
    };

    const proxy: T = new Proxy(client, {
        get(target, prop) {
            if (prop === EXTERNAL_CLIENT_HINTS) return hints;
            if (prop === 'chat' || prop === 'generate') return wrap(prop);
            if (prop === 'derive') return identityDerive(target, () => proxy);
            const v = Reflect.get(target, prop, target);
            return typeof v === 'function' ? v.bind(target) : v;
        },
    }) as T;
    return proxy;
}

/**
 * derive 가 같은 인스턴스를 돌려주는 어댑터(OAuth role 클라이언트)면 원본 대신 프록시를 돌려준다 — 안 그러면 에이전트 턴(derive)에서
 * 스로틀이 벗겨진다. 새 인스턴스(LLMClient.derive → createClient 가 이미 감싸 돌려준다)는 그대로 둔다(이중 감싸기 없음).
 */
function identityDerive<T extends LLMClient>(target: T, proxy: () => T): LLMClient['derive'] {
    return (overrides) => {
        const d = target.derive(overrides);
        return d === target ? proxy() : d;
    };
}

/**
 * 로컬 LLM 용 — chat·generate 를 슬롯만 잡고 그대로 실행(429 재시도·힌트 없음). 나머지는 원본에 위임.
 * advancedOptions 의 onSlotWait(대기 시작, 동기)·onSlotAcquired(슬롯을 받아 원본을 부르기 직전)를 부른다 — 호출자가 대기 시간을
 * 턴 감시·호출 상한에서 뺀다.
 */
function slotOnlyClient<T extends LLMClient>(client: T): T {
    const wrap = (method: 'chat' | 'generate') => (...args: unknown[]) => {
        const hooks = args[method === 'chat' ? 3 : 4] as { requestClass?: LlmRequestClass; onSlotWait?: () => void; onSlotAcquired?: () => void } | undefined;
        hooks?.onSlotWait?.();
        return withProviderSlot('local-llm', () => {
            hooks?.onSlotAcquired?.();
            return (client[method] as (...a: unknown[]) => Promise<unknown>).apply(client, args);
        }, signalOf(method, args), undefined, hooks?.requestClass);
    };
    const proxy: T = new Proxy(client, {
        get(target, prop) {
            if (prop === 'chat' || prop === 'generate') return wrap(prop);
            if (prop === 'derive') return identityDerive(target, () => proxy);
            const v = Reflect.get(target, prop, target);
            return typeof v === 'function' ? v.bind(target) : v;
        },
    }) as T;
    return proxy;
}
