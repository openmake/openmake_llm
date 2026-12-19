/**
 * text.embed capability 임베딩 — 도구 선별(에이전트 작업·딥리서치)과 웹검색 의미 리랭킹이 쓴다.
 * 모델은 행위자의 `text.embed` 배정(개인 → 전역)으로만 정한다(코드·env 기본값 없음). 외부 모델은 키 정책
 * actor-byok 에 따라 행위자의 키로만 돈다. 호출은 http-call 경계(공급자 슬롯·계측·게이트웨이 재시도 끄기·기한 중단)를 지난다.
 * 사용자 키를 공급자가 거절하면 (사용자, 공급자, 키 지문) 을 TTL 동안 기억해 그 사이 호출을 막는다 — 키를 교체하면 풀린다
 * (knowledge-runtime 의 거절 메모와 별개 — add-on 경계 때문에 합치지 않는다).
 *
 * @module services/orchestrator/text-embed
 */
import { createHash } from 'crypto';
import { resolveCapabilityTarget, CapabilityUnavailableError, type CapabilityTarget } from './capability-resolver';
import { callJson, HttpCallError } from './http-call';
import { CAPABILITY_HTTP_ERROR_LOG, CAPABILITY_LIMITS } from '../../config/capabilities';
import { createLogger } from '../../utils/logger';

const logger = createLogger('TextEmbed');

export interface TextEmbedTarget {
    target: CapabilityTarget;
    /** 벡터 캐시 키 — 같은 모델·같은 차원끼리만 비교한다 */
    modelKey: string;
    /** 해석에 쓴 행위자 — 사용자 키 거절 메모의 주인 */
    actorUserId?: string;
}

/** 행위자의 text.embed 배정(개인 → 전역)을 해석한다. 미배정·키 문제는 CapabilityUnavailableError. */
export async function resolveTextEmbed(actorUserId?: string): Promise<TextEmbedTarget> {
    const target = await resolveCapabilityTarget('text.embed', actorUserId);
    return { target, modelKey: `${target.fullId}|${target.params.dimensions ?? ''}`, actorUserId };
}

/** 이미 경고한 설정 상태(호출처 접두 × 해석기 코드) — 미배정 환경에서 요청마다 경고가 쌓이지 않게 */
const warnedUnavailable = new Set<string>();

/** upstream 본문을 남긴 시각 — `${호출처}\u0000${상태}\u0000${본문 지문}` → ms. 같은 오류가 몰려도 본문은 TTL 에 한 번만 */
const loggedBodyAt = new Map<string, number>();

/** 이번 실패에 upstream 본문을 실을지 — 같은 (호출처, 상태, 본문) 을 TTL 안에 이미 실었으면 false. 기억은 상한 안에서 오래된 것부터 지운다 */
function shouldLogBody(prefix: string, status: number | undefined, bodyHead: string, now: number): boolean {
    const ttl = CAPABILITY_HTTP_ERROR_LOG.BODY_REPEAT_TTL_MS;
    const key = `${prefix}\u0000${status ?? ''}\u0000${createHash('sha256').update(bodyHead).digest('hex').slice(0, 16)}`;
    const at = loggedBodyAt.get(key);
    if (at !== undefined && now - at < ttl) return false;
    for (const [k, t] of loggedBodyAt) if (now - t >= ttl) loggedBodyAt.delete(k);
    while (loggedBodyAt.size >= CAPABILITY_HTTP_ERROR_LOG.BODY_REPEAT_MEMO_MAX) {
        const oldest = loggedBodyAt.keys().next().value;
        if (oldest === undefined) break;
        loggedBodyAt.delete(oldest);
    }
    loggedBodyAt.delete(key);
    loggedBodyAt.set(key, now);
    return true;
}

/** HTTP 실패의 진단 꼬리 — 상태·단서 헤더는 매번, upstream 본문 앞부분은 같은 본문이면 TTL 에 한 번(그 사이는 생략 표시) */
function httpFailureTail(prefix: string, err: HttpCallError, now: number): string {
    const detail = err.detail;
    if (!detail) return '';
    const headers = Object.entries(detail.hintHeaders).map(([k, v]) => `${k}=${v}`).join(', ');
    const parts = [`upstream status=${err.status ?? '?'}`];
    if (headers) parts.push(`headers: ${headers}`);
    if (detail.bodyHead) {
        parts.push(shouldLogBody(prefix, err.status, detail.bodyHead, now)
            ? `body: ${detail.bodyHead}`
            : `body: (같은 본문을 최근 ${Math.round(CAPABILITY_HTTP_ERROR_LOG.BODY_REPEAT_TTL_MS / 60_000)}분 안에 기록함)`);
    }
    return ` | ${parts.join(' | ')}`;
}

/**
 * 임베딩 실패 로그 — 설정 상태(CapabilityUnavailableError: 미배정·키 없음)는 호출처·코드별로 프로세스당 한 번만 warn,
 * 그 뒤는 debug. 그 밖의 실패는 매번 warn. HTTP 실패면 upstream 상태·단서 헤더(retry-after·x-ratelimit-*)·본문 앞부분
 * (HttpCallError.detail — 오류 문구는 앞 160자에서 잘린다)을 덧붙인다. 출력은 로거의 자격증명 마스킹(redactForLog)을 지난다.
 */
export function logTextEmbedFailure(log: ReturnType<typeof createLogger>, prefix: string, err: unknown): void {
    const msg = `${prefix}: ${err instanceof Error ? err.message : String(err)}`;
    if (err instanceof CapabilityUnavailableError) {
        const k = `${prefix}\u0000${err.code}`;
        if (warnedUnavailable.has(k)) { log.debug(msg); return; }
        warnedUnavailable.add(k);
    }
    log.warn(err instanceof HttpCallError ? `${msg}${httpFailureTail(prefix, err, Date.now())}` : msg);
}

/** 테스트용 — 본문 기록 기억 초기화 */
export function clearTextEmbedFailureLogMemo(): void {
    loggedBodyAt.clear();
}

/** `${userId}\u0000${providerId}\u0000${키 지문}` → 거절 기록 시각(ms) */
const rejectedAt = new Map<string, number>();
/**
 * 키 지문 = 해석된 인증 헤더의 SHA-256 앞 16자(평문 키는 메모에 남기지 않는다). 해석은 매 호출 키를 새로 복호화하므로
 * 사용자가 키를 교체하면 지문이 달라져 TTL 안이라도 다시 시도하고, 같은 키는 계속 막는다.
 */
function keyFingerprint(headers: Record<string, string>): string {
    const canonical = JSON.stringify(Object.keys(headers).sort().map((k) => [k, headers[k]]));
    return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}
const memoKey = (userId: string, target: CapabilityTarget): string =>
    `${userId}\u0000${target.providerId}\u0000${keyFingerprint(target.headers)}`;

function isRejected(key: string, now: number): boolean {
    const at = rejectedAt.get(key);
    if (at === undefined) return false;
    if (now - at < CAPABILITY_LIMITS.EMBED_KEY_REJECT_MEMO_MS) return true;
    rejectedAt.delete(key);
    return false;
}

function noteRejected(key: string, now: number): void {
    for (const [k, at] of rejectedAt) if (now - at >= CAPABILITY_LIMITS.EMBED_KEY_REJECT_MEMO_MS) rejectedAt.delete(k);
    rejectedAt.set(key, now);
}

/** 테스트용 초기화 */
export function clearTextEmbedKeyRejections(): void {
    rejectedAt.clear();
}

interface EmbeddingResponse {
    data?: Array<{ index?: number; embedding?: number[] }>;
    /** 공급자 사용량(OpenAI 호환) — 있으면 onUsage 로 넘겨 원장 meta 에 남긴다(공급자 청구 대조용) */
    usage?: { prompt_tokens?: unknown };
}

/**
 * 한 번 호출로 임베딩 — 입력 순서 보장(data[].index 정렬), 개수·빈 벡터 검증, params.dimensions 전달. 재시도 없음.
 * 사용자 키 대상이면 호출 직전에 거절 메모를 보고(적중 → 호출 없이 throw), 거절당하면 메모를 남기고 throw.
 */
export async function embedTexts(
    t: TextEmbedTarget,
    texts: string[],
    /** onUsage: 성공한 호출에서 공급자가 입력 토큰 수를 주면 한 번 부른다(없으면 부르지 않는다 — 0 으로 간주하지 않는다) */
    opts: { timeoutMs: number; signal?: AbortSignal; onUsage?: (u: { promptTokens: number }) => void },
): Promise<number[][]> {
    const { target } = t;
    const key = target.costOwner === 'user' && t.actorUserId ? memoKey(t.actorUserId, target) : undefined;
    if (key && isRejected(key, Date.now())) {
        throw new HttpCallError(`'${target.providerId}' 공급자가 API 키를 거절했습니다(최근 기록) — 설정 → 외부 API 키에서 키를 교체하세요`, 401, 'http', true);
    }
    const body: Record<string, unknown> = { model: target.model, input: texts };
    if (target.params.dimensions) body.dimensions = Number(target.params.dimensions);
    let json: EmbeddingResponse;
    try {
        json = await callJson<EmbeddingResponse>(target, { body, timeoutMs: opts.timeoutMs, signal: opts.signal });
    } catch (err) {
        if (key && err instanceof HttpCallError && err.keyRejected) {
            noteRejected(key, Date.now());
            logger.warn(`임베딩 키 거절 기록: user=${t.actorUserId} provider=${target.providerId} — ${CAPABILITY_LIMITS.EMBED_KEY_REJECT_MEMO_MS}ms 동안 호출하지 않는다`);
        }
        throw err;
    }
    const data = json.data ?? [];
    const out: number[][] = new Array(texts.length);
    for (let i = 0; i < data.length; i++) {
        const idx = typeof data[i].index === 'number' ? (data[i].index as number) : i;
        const vec = data[i].embedding;
        if (!Array.isArray(vec) || vec.length === 0) throw new Error('임베딩 응답에 벡터가 없습니다');
        out[idx] = vec;
    }
    for (let i = 0; i < texts.length; i++) if (!out[i]) throw new Error('임베딩 응답 개수가 입력과 다릅니다');
    const promptTokens = json.usage?.prompt_tokens;
    if (typeof promptTokens === 'number' && Number.isFinite(promptTokens) && promptTokens >= 0) {
        try { opts.onUsage?.({ promptTokens }); } catch { /* 관측 훅 실패는 결과에 영향 없음 */ }
    }
    return out;
}
