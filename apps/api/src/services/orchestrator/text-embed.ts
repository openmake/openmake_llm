/**
 * text.embed capability 임베딩 — 도구 선별(에이전트 작업·딥리서치)과 웹검색 의미 리랭킹이 쓴다.
 * 모델은 행위자의 `text.embed` 배정(개인 → 전역)으로만 정한다(코드·env 기본값 없음). 외부 모델은 키 정책
 * actor-byok 에 따라 행위자의 키로만 돈다. 호출은 http-call 경계(공급자 슬롯·계측·게이트웨이 재시도 끄기·기한 중단)를 지난다.
 * 사용자 키를 공급자가 거절하면 (사용자, 공급자, 키 지문) 을 TTL 동안 기억해 그 사이 호출을 막는다 — 키를 교체하면 풀린다
 * (knowledge-runtime 의 거절 메모와 별개 — add-on 경계 때문에 합치지 않는다).
 * 게이트웨이는 403 의 사유를 옮기지 않는 일이 많아(상류 error 가 글자인 공급자) 키 거절인지 알 수 없다 — 그 밖의 막힘(403·404·429)도
 * (모델, 키 지문) 으로 더 짧게 기억한다(공급자가 Retry-After 로 더 이른 때를 알려 주면 그때까지만). 기억은 프로세스마다 따로다. 부른 결과는 embed-health 에도 남겨 그 사용자의 설정 화면이 읽는다. 기억 때문에 부르지 않은 것은 EmbedSkippedError 로 던진다.
 *
 * @module services/orchestrator/text-embed
 */
import { createHash } from 'crypto';
import type { EmbedModelProblemReason } from '@openmake/shared-types';
import { resolveCapabilityTarget, CapabilityUnavailableError, type CapabilityTarget } from './capability-resolver';
import { callJson, HttpCallError, QueueTimeoutError } from './http-call';
import { clearEmbedHealth, keyFingerprint, noteEmbedOk, noteEmbedProblem } from './embed-health';
import { retryAfterMs } from '../../llm/external-throttle';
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

/** 최근 실패를 기억하고 있어 **부르지 않고** 던진 오류 — 기억을 만든 실패가 이미 경고로 남았으므로 debug 로만 적는다. */
export class EmbedSkippedError extends HttpCallError {}

/** 행위자의 text.embed 배정(개인 → 전역)을 해석한다. 미배정·키 문제는 CapabilityUnavailableError. */
export async function resolveTextEmbed(actorUserId?: string): Promise<TextEmbedTarget> {
    const target = await resolveCapabilityTarget('text.embed', actorUserId);
    return { target, modelKey: `${target.fullId}|${target.params.dimensions ?? ''}`, actorUserId };
}

/** 이미 알린 설정 상태(호출처 접두 × 해석기 코드) — 미배정 환경에서 요청마다 같은 줄이 쌓이지 않게 */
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
 * 임베딩 실패 로그 — 설정 상태(CapabilityUnavailableError)는 호출처·코드별로 프로세스당 한 번만 알리고 그 뒤는 debug 다. 배정이 없는 것은
 * 고장이 아니므로 info, 배정했는데 키가 없는 것 등은 warn. 최근 실패 기억으로 부르지 않은 것(EmbedSkippedError)은 늘 debug. 그 밖의 실패는 매번 warn. HTTP 실패면 upstream 상태·단서 헤더(retry-after·x-ratelimit-*)·본문 앞부분
 * (HttpCallError.detail — 오류 문구는 앞 160자에서 잘린다)을 덧붙인다. 출력은 로거의 자격증명 마스킹(redactForLog)을 지난다.
 */
export function logTextEmbedFailure(log: ReturnType<typeof createLogger>, prefix: string, err: unknown): void {
    const msg = `${prefix}: ${err instanceof Error ? err.message : String(err)}`;
    if (err instanceof EmbedSkippedError) { log.debug(msg); return; }
    if (err instanceof CapabilityUnavailableError) {
        const k = `${prefix}\u0000${err.code}`;
        if (warnedUnavailable.has(k)) { log.debug(msg); return; }
        warnedUnavailable.add(k);
        if (err.code === 'CAPABILITY_UNASSIGNED') { log.info(msg); return; }
    }
    log.warn(err instanceof HttpCallError ? `${msg}${httpFailureTail(prefix, err, Date.now())}` : msg);
}

/** 테스트용 — 본문 기록 기억 초기화 */
export function clearTextEmbedFailureLogMemo(): void {
    loggedBodyAt.clear();
}

/** `${userId}\u0000${providerId}\u0000${키 지문}` → 거절 기록 시각(ms) */
const rejectedAt = new Map<string, number>();
const memoKey = (userId: string, target: CapabilityTarget): string =>
    `${userId}\u0000${target.providerId}\u0000${keyFingerprint(target.headers)}`;

/** 아직 유효한 거절의 시각 — 없으면 undefined */
function rejectedSince(key: string, now: number): number | undefined {
    const at = rejectedAt.get(key);
    if (at === undefined || now - at < CAPABILITY_LIMITS.EMBED_KEY_REJECT_MEMO_MS) return at;
    rejectedAt.delete(key);
    return undefined;
}

function noteRejected(key: string, now: number): void {
    for (const [k, at] of rejectedAt) if (now - at >= CAPABILITY_LIMITS.EMBED_KEY_REJECT_MEMO_MS) rejectedAt.delete(k);
    rejectedAt.set(key, now);
}

/** `${modelKey}\u0000${키 지문}` → 막힌 상태·시각과 다시 부를 시각(ms). 키 거절과 달리 서버 키·로컬 모델도 기억한다(같은 키를 쓰는 모두가 같은 이유로 막힌다) */
interface Block { at: number; until: number; status: number }
const blocks = new Map<string, Block>();

/** 다시 불러도 한동안 같은 답이 오는 상태(권한 없음·없는 모델·한도) — 입력 탓일 수 있는 400·413·422 와 금방 풀릴 수 있는 5xx 는 기억하지 않는다 */
const BLOCKED_STATUSES: ReadonlyMap<number, EmbedModelProblemReason> = new Map([[403, 'forbidden'], [404, 'not_found'], [429, 'rate_limited']]);
/**
 * 서버가 가진 모델(costOwner local)의 429 는 한도가 아니다 — 게이트웨이가 임베딩 서버 둘을 다 쉬게 하는 동안 주는 답이고, 보내지 않고 바로 돌아온다.
 * 기억하면 서버가 돌아온 뒤에도 모든 사용자가 함께 막히므로 기억하지 않는다.
 */
const isBlocked = (err: unknown, t: CapabilityTarget): err is HttpCallError & { status: number } =>
    err instanceof HttpCallError && err.kind === 'http' && err.status !== undefined && BLOCKED_STATUSES.has(err.status) && !(err.status === 429 && t.costOwner === 'local');
const blockProblem = (b: Block): { reason: EmbedModelProblemReason; at: number; until: number } =>
    ({ reason: BLOCKED_STATUSES.get(b.status) ?? 'upstream_error', at: b.at, until: b.until });

/** 429 는 공급자가 알려 준 대기(Retry-After)와 기억 시간 중 짧은 쪽만 기억한다 — 곧 풀리는 한도를 오래 쉬지 않게 */
function blockMs(err: HttpCallError): number {
    const wait = err.status === 429 ? retryAfterMs({ headers: err.detail?.hintHeaders }) : undefined;
    return Math.min(CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS, wait ?? Infinity);
}

function noteBlocked(key: string, status: number, err: HttpCallError, now: number): Block {
    for (const [k, b] of blocks) if (now >= b.until) blocks.delete(k);
    const block = { at: now, until: now + blockMs(err), status };
    blocks.set(key, block);
    return block;
}

/** 기억하지 않는 실패의 갈래 — 부른 쪽이 끊었거나 차례를 기다리다 끝난 것은 모델의 문제가 아니라서 undefined */
function otherProblem(err: unknown, callerAborted: boolean): EmbedModelProblemReason | undefined {
    if (callerAborted || err instanceof QueueTimeoutError || (err instanceof HttpCallError && err.kind === 'aborted')) return undefined;
    return (err as { name?: unknown } | null)?.name === 'TimeoutError' ? 'timeout' : 'upstream_error';
}

/** 테스트용 초기화 */
export function clearTextEmbedKeyRejections(): void {
    rejectedAt.clear();
    blocks.clear();
    clearEmbedHealth();
}

interface EmbeddingResponse {
    data?: Array<{ index?: number; embedding?: number[] }>;
    /** 공급자 사용량(OpenAI 호환) — 있으면 onAnswered 로 넘겨 원장 meta 에 남긴다(공급자 청구 대조용) */
    usage?: { prompt_tokens?: unknown };
}

/** 응답의 벡터를 입력 순서로 — 비었거나 모자라면 던진다 */
function vectorsOf(json: EmbeddingResponse, count: number): number[][] {
    const data = json.data ?? [];
    const out: number[][] = new Array(count);
    for (let i = 0; i < data.length; i++) {
        const idx = typeof data[i].index === 'number' ? (data[i].index as number) : i;
        const vec = data[i].embedding;
        if (!Array.isArray(vec) || vec.length === 0) throw new Error('임베딩 응답에 벡터가 없습니다');
        out[idx] = vec;
    }
    for (let i = 0; i < count; i++) if (!out[i]) throw new Error('임베딩 응답 개수가 입력과 다릅니다');
    return out;
}

/**
 * 한 번 호출로 임베딩 — 입력 순서 보장(data[].index 정렬), 개수·빈 벡터 검증, params.dimensions 전달. 재시도 없음.
 * 호출 직전에 거절·막힘 메모를 보고(적중 → 호출 없이 EmbedSkippedError), 거절당하거나 막히면 메모를 남기고 throw.
 */
export async function embedTexts(
    t: TextEmbedTarget,
    texts: string[],
    /**
     * onAnswered: 공급자가 200 으로 답하면 한 번 부른다 — 벡터가 틀렸거나 모자라 아래에서 던지더라도(청구됐을 수 있다).
     * promptTokens 는 공급자가 입력 토큰 수를 줬을 때만 있다(없는 것을 0 으로 보지 않는다).
     */
    opts: { timeoutMs: number; signal?: AbortSignal; onAnswered?: (a: { promptTokens?: number }) => void },
): Promise<number[][]> {
    const { target } = t;
    const key = target.costOwner === 'user' && t.actorUserId ? memoKey(t.actorUserId, target) : undefined;
    const rejected = key ? rejectedSince(key, Date.now()) : undefined;
    if (rejected !== undefined) {
        noteEmbedProblem(t, { reason: 'key_rejected', at: rejected, until: rejected + CAPABILITY_LIMITS.EMBED_KEY_REJECT_MEMO_MS });
        throw new EmbedSkippedError(`'${target.providerId}' 공급자가 API 키를 거절했습니다(최근 기록) — 설정 → 외부 API 키에서 키를 교체하세요`, 401, 'http', true);
    }
    const blockKey = `${t.modelKey}\u0000${keyFingerprint(target.headers)}`;
    const blocked = blocks.get(blockKey);
    if (blocked && Date.now() < blocked.until) {
        noteEmbedProblem(t, blockProblem(blocked));
        throw new EmbedSkippedError(`임베딩 모델 '${target.model}' 이 최근 HTTP ${blocked.status} 로 막혀 잠시 부르지 않습니다`, blocked.status);
    }
    const body: Record<string, unknown> = { model: target.model, input: texts };
    if (target.params.dimensions) body.dimensions = Number(target.params.dimensions);
    let json: EmbeddingResponse;
    try {
        json = await callJson<EmbeddingResponse>(target, { body, timeoutMs: opts.timeoutMs, signal: opts.signal });
    } catch (err) {
        if (key && err instanceof HttpCallError && err.keyRejected) {
            const now = Date.now();
            noteRejected(key, now);
            noteEmbedProblem(t, { reason: 'key_rejected', at: now, until: now + CAPABILITY_LIMITS.EMBED_KEY_REJECT_MEMO_MS });
            logger.warn(`임베딩 키 거절 기록: user=${t.actorUserId} provider=${target.providerId} — ${CAPABILITY_LIMITS.EMBED_KEY_REJECT_MEMO_MS}ms 동안 호출하지 않는다`);
        } else if (isBlocked(err, target)) {
            noteEmbedProblem(t, blockProblem(noteBlocked(blockKey, err.status, err, Date.now())));
        } else {
            const reason = otherProblem(err, opts.signal?.aborted === true);
            if (reason) noteEmbedProblem(t, { reason });
        }
        throw err;
    }
    const promptTokens = json.usage?.prompt_tokens;
    const known = typeof promptTokens === 'number' && Number.isFinite(promptTokens) && promptTokens >= 0;
    try { opts.onAnswered?.(known ? { promptTokens } : {}); } catch { /* 관측 훅 실패는 결과에 영향 없음 */ }
    try {
        const vectors = vectorsOf(json, texts.length);
        noteEmbedOk(t);
        return vectors;
    } catch (err) {
        noteEmbedProblem(t, { reason: 'upstream_error' });
        throw err;
    }
}
