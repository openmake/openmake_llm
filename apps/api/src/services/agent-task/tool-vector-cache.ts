/**
 * 도구 벡터 캐시와 뒤에서 이어 채우기 — 임베딩 선별(tool-selector-embedding)이 쓴다.
 *
 * MCP 서버를 많이 연결한 사용자는 도구가 천 개를 넘어 목록 전체를 임베딩하는 데 1분 가까이 걸린다. 작업 시작을 그만큼 늦출 수 없으므로
 * 채우기는 작업의 기한과 따로 돈다: 작업은 기한까지만 기다리고, 채우기는 끝까지 가서 다음 작업이 쓴다.
 * - 같은 행위자·모델의 채우기는 하나뿐이다. 도는 동안 온 작업은 새로 부르지 않고 모자란 것만 보탠다(함께 시작한 작업들이 같은 묶음을 저마다 임베딩하지 않게).
 * - 한 채우기는 묶음을 하나씩 보내고, 프로세스 전체로는 EMBED_FILL_CONCURRENCY 개까지만 돈다.
 * - 실패하면 멈춘다. 끝난 묶음은 남고, 다음 작업이 남은 것부터 다시 시작한다. 막힌 모델(403·404·429)은 text-embed 가, 답이 없는 모델은 여기가 잠시 쉬게 한다.
 * - 원장에는 성공한 호출마다 바로 한 행을 적는다 — 채우는 도중 프로세스가 내려가도 이미 나간 비용이 빠지지 않는다. 귀속은 채우기를 시작한 작업이다.
 *
 * 캐시는 프로세스 메모리에만 있고(재시작하면 다시 채운다) 열쇠는 임베딩한 글 자체다. 이름이 같고 설명이 다른 도구(사용자마다 다른 서버)가
 * 서로를 밀어내지 않고, 글이 같으면 사용자가 달라도 나눠 쓴다.
 *
 * @module services/agent-task/tool-vector-cache
 */
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { CAPABILITY_LIMITS } from '../../config/capabilities';
import { ledgerOwnerOfTarget } from '../../config/cost-kinds';
import { Semaphore } from '../../llm/external-throttle';
import { recordCost } from '../cost/cost-ledger-service';
import { QueueTimeoutError } from '../orchestrator/http-call';
import { embedTexts, logTextEmbedFailure, EmbedSkippedError, type TextEmbedTarget } from '../orchestrator/text-embed';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskToolEmbed');

/** 한 번에 보내는 도구 수 */
const BATCH_SIZE = 64;

/** `${modelKey}\u0000${글}` → 길이를 1 로 맞춘 벡터. Map 순서가 곧 오래 안 쓴 순서다 */
const vectors = new Map<string, Float32Array>();
const vectorKey = (te: TextEmbedTarget, text: string): string => `${te.modelKey}\u0000${text}`;

/** 길이를 1 로 맞춘 벡터 — 코사인이 내적이 되고, number[] 의 절반 크기다. 영벡터는 그대로 둔다(내적 0) */
export function unitVector(vec: readonly number[]): Float32Array {
    const norm = Math.sqrt(vec.reduce((sum, x) => sum + x * x, 0));
    return Float32Array.from(vec, (x) => (norm === 0 ? 0 : x / norm));
}

/** 캐시에 있는 벡터(쓴 것으로 표시한다) */
export function cachedVector(te: TextEmbedTarget, text: string): Float32Array | undefined {
    const key = vectorKey(te, text);
    const vec = vectors.get(key);
    if (vec) { vectors.delete(key); vectors.set(key, vec); }
    return vec;
}

function store(te: TextEmbedTarget, text: string, vec: readonly number[]): void {
    vectors.set(vectorKey(te, text), unitVector(vec));
    while (vectors.size > AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS) vectors.delete(vectors.keys().next().value as string);
}

/** 답이 없던 대상 — 채우기 열쇠 → 다시 부를 시각(ms) */
const stalledUntil = new Map<string, number>();
const fillKey = (te: TextEmbedTarget): string => `${te.actorUserId ?? ''}\u0000${te.modelKey}`;

export function noteStalled(te: TextEmbedTarget): void {
    const now = Date.now();
    for (const [k, until] of stalledUntil) if (now >= until) stalledUntil.delete(k);
    stalledUntil.set(fillKey(te), now + CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS);
}

/** 최근 답이 없던 대상이면 부르지 않고 던진다 */
export function throwIfStalled(te: TextEmbedTarget): void {
    if (Date.now() < (stalledUntil.get(fillKey(te)) ?? 0)) {
        throw new EmbedSkippedError(`임베딩 모델 '${te.target.model}' 이 최근 기한 안에 답하지 않아 잠시 부르지 않습니다`);
    }
}

/** 임베딩하고, 성공하면 원장에 한 행 적는다(kind search.embed, unit call). 입력 토큰은 공급자가 줬을 때만 싣는다 */
export async function embedRecorded(te: TextEmbedTarget, texts: string[], opts: { timeoutMs: number; signal?: AbortSignal }): Promise<number[][]> {
    let usage: { promptTokens: number } | undefined;
    const out = await embedTexts(te, texts, { ...opts, onUsage: (u) => { usage = u; } });
    if (te.actorUserId) {
        recordCost({
            userId: te.actorUserId, kind: 'search.embed', unit: 'call', rateKey: te.target.model, quantity: 1,
            costOwner: ledgerOwnerOfTarget(te.target.costOwner), ctx: { feature: 'agent_task_tool_select' },
            ...(usage ? { meta: usage } : {}),
        });
    }
    return out;
}

interface Fill {
    /** 아직 임베딩하지 않은 글 — 묶음은 끝난 뒤에 뺀다(보내는 중인 글을 다른 작업이 다시 보태지 않게) */
    pending: Set<string>;
    done: Promise<void>;
    /** 끝나기를 기다리는 작업 수 — 0 이면 실패를 알릴 곳이 없으므로 채우기가 직접 적는다 */
    watchers: number;
}

/** 도는 채우기 — 행위자·모델마다 하나 */
const fills = new Map<string, Fill>();
const fillSlots = new Semaphore(Math.max(1, AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_FILL_CONCURRENCY));

async function runFill(te: TextEmbedTarget, fill: Fill): Promise<void> {
    const release = await fillSlots.acquire();
    const startedAt = Date.now();
    let filled = 0;
    try {
        while (fill.pending.size > 0) {
            const batch = [...fill.pending].slice(0, BATCH_SIZE);
            const vecs = await embedRecorded(te, batch, { timeoutMs: AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_BATCH_TIMEOUT_MS });
            batch.forEach((text, i) => { store(te, text, vecs[i]); fill.pending.delete(text); });
            filled += batch.length;
        }
        if (fill.watchers === 0) logger.info(`[ToolEmbed] 도구 ${filled}개의 임베딩을 뒤에서 마쳤다(${Date.now() - startedAt}ms) — 다음 작업부터 쓴다`);
    } catch (e) {
        // 차례를 기다리다 끝난 것은 모델 탓이 아니다
        if ((e as { name?: unknown } | null)?.name === 'TimeoutError' && !(e instanceof QueueTimeoutError)) noteStalled(te);
        if (fill.watchers === 0) logTextEmbedFailure(logger, `[ToolEmbed] 도구 임베딩을 뒤에서 채우다 멈췄다(${filled}개 끝남, ${fill.pending.size}개 남음)`, e);
        throw e;
    } finally {
        fills.delete(fillKey(te)); // 위 반복문이 끝난 것과 이 줄 사이에 await 가 없어 그사이 보탠 글이 사라지지 않는다
        release();
    }
}

/**
 * 모자란 글을 채우고 끝나기를 signal 까지만 기다린다 — signal 이 먼저면 그 사유를 던지고 채우기는 계속 돈다.
 * 채우기가 실패하면 그 오류를 던진다.
 */
export async function fillVectors(te: TextEmbedTarget, missing: readonly string[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    let fill = fills.get(fillKey(te));
    if (fill) {
        for (const text of missing) fill.pending.add(text);
    } else {
        fill = { pending: new Set(missing), done: Promise.resolve(), watchers: 0 };
        fills.set(fillKey(te), fill);
        fill.done = runFill(te, fill);
        fill.done.catch(() => undefined); // 기다리는 작업이 모두 떠난 뒤의 실패 — runFill 이 이미 적었다
    }
    fill.watchers++;
    let onAbort!: () => void;
    try {
        await Promise.race([
            fill.done,
            new Promise<never>((_, reject) => { onAbort = () => reject(signal.reason); signal.addEventListener('abort', onAbort, { once: true }); }),
        ]);
    } finally {
        signal.removeEventListener('abort', onAbort);
        fill.watchers--;
    }
}

/** 테스트용 초기화 */
export function clearToolVectorCache(): void {
    vectors.clear();
    stalledUntil.clear();
    fills.clear();
}
