/**
 * 도구 벡터 캐시와 뒤에서 이어 채우기 — 임베딩 선별(tool-selector-embedding)이 쓴다.
 *
 * MCP 서버를 많이 연결한 사용자는 도구가 천 개를 넘어 목록 전체를 임베딩하는 데 1분 가까이 걸린다. 작업 시작을 그만큼 늦출 수 없으므로
 * 채우기는 작업의 기한과 따로 돈다: 작업은 기한까지만 기다리고(기한 안에 끝날 수 없으면 기다리지 않는다), 채우기는 끝까지 가서 다음 작업이 쓴다.
 * 임베딩 선별을 켜지 않은 서버(DYNAMIC_TOOLS_MODE=keyword)에서는 뒤에서 채우지 않는다 — 그런 서버에서도 이 선별을 부르는 곳(딥 리서치)이
 * 있는데, 기한이 지나면 채우기도 끊어 사용자의 키로 나가는 호출이 늘지 않게 한다.
 *
 * 호출은 사용자의 키로 나가므로 다음을 지킨다.
 * - 같은 행위자·모델의 채우기는 하나뿐이다. 도는 동안 온 작업은 새로 부르지 않고 모자란 것만 보탠다(함께 시작한 작업들이 같은 묶음을 저마다 임베딩하지 않게).
 * - 행위자·모델마다 하루 EMBED_FILL_DAILY_CALLS 번까지만 부른다. 모자란 것을 다 채울 만큼 남지 않았으면 시작하지 않는다 — 목록이 너무 크거나,
 *   다른 사용자의 도구에 자꾸 밀려나거나, 서버가 설명을 매번 바꿔도 비용이 끝없이 늘지 않는다. 서버가 가진 모델(costOwner local)은
 *   청구되지 않아 훨씬 큰 상한(…_LOCAL)을 둔다 — 몇 사람이 모두가 쓰는 임베딩 서버를 내내 차지하지 않게.
 * - 한 채우기는 묶음을 하나씩 보내고, 기다리는 작업이 없으면 사이를 띄운다(같은 모델·키를 쓰는 검색 재정렬까지 호출 한도에 걸리지 않게).
 *   프로세스 전체로는 EMBED_FILL_CONCURRENCY 개까지, 한 사용자는 하나만 돈다(모델을 바꿔 가며 채워도).
 * - 실패하면 멈춘다. 끝난 묶음은 남고, 다음 작업이 남은 것부터 다시 시작한다. 막힌 모델(403·404·429)은 text-embed 가, 답이 없는 모델은 여기가 잠시 쉬게 한다.
 * - 서버가 종료를 시작하면 멈추고 새로 시작하지 않는다(boot/graceful-shutdown).
 * - 원장에는 공급자가 답한 호출마다 바로 한 행을 적는다 — 채우는 도중 프로세스가 내려가도 이미 나간 비용이 빠지지 않는다. 행에는 사용자와
 *   feature 만 싣는다(어느 작업이 채우기를 시작했는지는 남지 않는다).
 *
 * 캐시·예산은 프로세스 메모리에만 있고(재시작하면 처음부터다) 캐시의 열쇠는 임베딩한 글 자체다. 이름이 같고 설명이 다른 도구(사용자마다 다른 서버)가
 * 서로를 밀어내지 않고, 글이 같으면 사용자가 달라도 나눠 쓴다.
 *
 * @module services/agent-task/tool-vector-cache
 */
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { CAPABILITY_LIMITS } from '../../config/capabilities';
import { ledgerOwnerOfTarget } from '../../config/cost-kinds';
import { Semaphore } from '../../llm/external-throttle';
import { recordCost } from '../cost/cost-ledger-service';
import { HttpCallError, QueueTimeoutError } from '../orchestrator/http-call';
import { isConnectFailure } from '../orchestrator/connect-failure';
import { noteEmbedProblem } from '../orchestrator/embed-health';
import { embedTexts, logTextEmbedFailure, EmbedSkippedError, type TextEmbedTarget } from '../orchestrator/text-embed';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskToolEmbed');

/** 한 번에 보내는 도구 수 */
const BATCH_SIZE = 64;
const DAY_MS = 24 * 60 * 60 * 1000;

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
/** 채우기·예산·쉼의 열쇠 — 행위자와 모델 */
const fillKey = (te: TextEmbedTarget): string => `${te.actorUserId ?? ''}\u0000${te.modelKey}`;

export function noteStalled(te: TextEmbedTarget): void {
    const now = Date.now();
    for (const [k, until] of stalledUntil) if (now >= until) stalledUntil.delete(k);
    const until = now + CAPABILITY_LIMITS.EMBED_FAILURE_MEMO_MS;
    stalledUntil.set(fillKey(te), until);
    noteEmbedProblem(te, { reason: 'timeout', at: now, until });
}

/** 최근 답이 없던 대상이면 부르지 않고 던진다 */
export function throwIfStalled(te: TextEmbedTarget): void {
    if (Date.now() < (stalledUntil.get(fillKey(te)) ?? 0)) {
        throw new EmbedSkippedError(`임베딩 모델 '${te.target.model}' 이 최근 기한 안에 답하지 않아 잠시 부르지 않습니다`);
    }
}

/** 마지막으로 도구를 고를 때 본 목록 — 도는 채우기가 없을 때 진행을 보이는 데 쓴다. 열쇠는 채우기와 같다 */
interface SeenList { total: number; left: number; at: number }
const seenLists = new Map<string, SeenList>();

/** 도구 목록 가운데 아직 임베딩하지 않은 수를 남긴다 */
export function noteToolList(te: TextEmbedTarget, total: number, left: number): void {
    const now = Date.now();
    for (const [k, s] of seenLists) if (now - s.at >= DAY_MS) seenLists.delete(k);
    seenLists.set(fillKey(te), { total, left, at: now });
}

/** 채우기에 쓴 호출 — 첫 호출부터 하루가 지나면 새로 센다 */
interface Spent { since: number; calls: number; warned: boolean }
const spentByKey = new Map<string, Spent>();

function spentOf(te: TextEmbedTarget): Spent {
    const now = Date.now();
    for (const [k, s] of spentByKey) if (now - s.since >= DAY_MS) spentByKey.delete(k);
    let s = spentByKey.get(fillKey(te));
    if (!s) { s = { since: now, calls: 0, warned: false }; spentByKey.set(fillKey(te), s); }
    return s;
}

/** 하루에 부를 수 있는 수를 정하는 설정 */
const dailyCallsKey = (te: TextEmbedTarget): 'DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS_LOCAL' | 'DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS' =>
    te.target.costOwner === 'local' ? 'DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS_LOCAL' : 'DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS';

/** 남은 예산으로 다 채울 수 없으면 부르지 않고 던진다 — 일부만 채운 목록은 쓰지 못하므로 비용만 든다 */
function throwIfOverBudget(te: TextEmbedTarget, tools: number): void {
    const limit = AGENT_TASK_LIMITS[dailyCallsKey(te)];
    const spent = spentOf(te);
    const need = Math.ceil(tools / BATCH_SIZE);
    if (spent.calls + need <= limit) return;
    const why = `도구 ${tools}개를 마저 임베딩하려면 ${need}번 불러야 하는데 하루 한도 ${limit}번 가운데 ${spent.calls}번을 썼다`;
    if (!spent.warned) logger.warn(`[ToolEmbed] ${why} — 하루가 지날 때까지 낱말로 고른다(user=${te.actorUserId ?? ''} model=${te.target.model}, AGENT_TASK_${dailyCallsKey(te)})`);
    spent.warned = true;
    throw new EmbedSkippedError(why);
}

/**
 * 임베딩하고, 공급자가 답했으면 원장에 한 행 적는다(kind search.embed, unit call). 200 인데 모양이 틀리거나 개수가 모자란 답도 청구됐을 수
 * 있으므로 적는다. 입력 토큰은 공급자가 줬을 때만 싣는다.
 */
export async function embedRecorded(te: TextEmbedTarget, texts: string[], opts: { timeoutMs: number; signal?: AbortSignal }): Promise<number[][]> {
    let answer: { promptTokens?: number } | undefined;
    try {
        return await embedTexts(te, texts, { ...opts, onAnswered: (a) => { answer = a; } });
    } catch (e) {
        if (e instanceof HttpCallError && e.status !== undefined && e.status >= 200 && e.status < 300) answer ??= {}; // 본문이 JSON 이 아니거나 너무 크다
        throw e;
    } finally {
        if (answer && te.actorUserId) {
            recordCost({
                userId: te.actorUserId, kind: 'search.embed', unit: 'call', rateKey: te.target.model, quantity: 1,
                costOwner: ledgerOwnerOfTarget(te.target.costOwner), ctx: { feature: 'agent_task_tool_select' },
                ...(answer.promptTokens !== undefined ? { meta: { promptTokens: answer.promptTokens } } : {}),
            });
        }
    }
}

/** 작업의 기한 — signal 은 endsAt 에 TimeoutError 로 끊긴다 */
export interface Deadline { signal: AbortSignal; endsAt: number }

/** 자기 글이 채워지기를 기다리는 작업 */
interface Waiter { texts: readonly string[]; ready(): void; fail(e: unknown): void }

interface Fill {
    /** 아직 임베딩하지 않은 글 — 묶음은 끝난 뒤에 뺀다(보내는 중인 글을 다른 작업이 다시 보태지 않게) */
    pending: Set<string>;
    waiters: Set<Waiter>;
    stop: AbortController;
    /** 채우는 목록의 도구 수 — 이미 임베딩된 것까지 */
    total: number;
    startedAt: number;
    /** 다른 채우기가 끝나기를 기다리는 중 */
    queued: boolean;
    /** 지금 보낸 호출의 시작(ms) — 보내지 않는 동안은 없다 */
    sentAt?: number;
    /** 기다리지 않고 간 작업이 있다 — 끝나거나 멈춘 것을 채우기가 직접 적는다 */
    left: boolean;
}

/** 도는 채우기 — 행위자·모델마다 하나 */
const fills = new Map<string, Fill>();
let fillSlots = new Semaphore(AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_FILL_CONCURRENCY);
/** 사용자마다 한 자리 — 모델을 바꿔 가며 채우는 한 사람이 위의 자리를 다 차지하지 않게. 그 사용자의 채우기가 없으면 지운다 */
const userSlots = new Map<string, Semaphore>();
const userOf = (te: TextEmbedTarget): string => te.actorUserId ?? '';
function userSlot(te: TextEmbedTarget): Semaphore {
    let slot = userSlots.get(userOf(te));
    if (!slot) { slot = new Semaphore(1); userSlots.set(userOf(te), slot); }
    return slot;
}
/** 모델마다 마지막 묶음에 걸린 시간(ms) — 기한 안에 끝날 수 있는지 어림한다 */
const lastCallMs = new Map<string, number>();
let stopping = false;

/** 기한이 지난 뒤에도 채우는가 — 서버가 임베딩 선별을 켰을 때만 */
export const fillsInBackground = (): boolean => AGENT_TASK_LIMITS.DYNAMIC_TOOLS_MODE === 'embedding';

/** ms 동안 쉰다 — signal 이 끊으면 그 사유를 던진다 */
function pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const onAbort = (): void => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
        timer.unref?.();
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

/** 공급자가 처리하지 않은 것이 분명한 실패 — 부르지 않았거나, 연결하지 못했거나, 한도로 돌려보냈다(429) */
const unprocessed = (e: unknown): boolean =>
    e instanceof EmbedSkippedError || e instanceof QueueTimeoutError || isConnectFailure(e) || (e instanceof HttpCallError && e.status === 429);

/** 채우기 하나를 끝까지 돌린다 — 던지지 않는다(실패는 기다리는 작업에 알리고, 없으면 적는다) */
async function runFill(te: TextEmbedTarget, fill: Fill): Promise<void> {
    const spent = spentOf(te);
    let filled = 0;
    const releases: Array<() => void> = [];
    try {
        releases.push(await userSlot(te).acquire(fill.stop.signal)); // 앞의 것을 기다리는 동안 전체 자리를 쥐지 않는다
        releases.push(await fillSlots.acquire(fill.stop.signal));
        fill.queued = false;
        while (fill.pending.size > 0) {
            const batch = [...fill.pending].slice(0, BATCH_SIZE);
            fill.sentAt = Date.now();
            const vecs = await embedRecorded(te, batch, { timeoutMs: AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_BATCH_TIMEOUT_MS, signal: fill.stop.signal });
            spent.calls++;
            lastCallMs.set(te.modelKey, Date.now() - fill.sentAt);
            fill.sentAt = undefined;
            batch.forEach((text, i) => { store(te, text, vecs[i]); fill.pending.delete(text); });
            filled += batch.length;
            for (const w of [...fill.waiters]) if (!w.texts.some((text) => fill.pending.has(text))) w.ready();
            if (fill.pending.size === 0 || fill.waiters.size > 0) continue;
            if (!fillsInBackground()) return; // 기다리는 실행이 없으면 남은 것은 다음 실행의 몫이다
            await pause(AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_FILL_GAP_MS, fill.stop.signal);
        }
        if (fill.left) logger.info(`[ToolEmbed] 도구 ${filled}개의 임베딩을 뒤에서 마쳤다(${Date.now() - fill.startedAt}ms) — 다음 작업부터 쓴다`);
    } catch (e) {
        // 실패한 호출도 보냈으면 센다 — 공급자가 청구했을 수 있다. 처리하지 않은 것이 분명하면 세지 않는다: 세면 서버가 죽은 동안 작업마다 하루 한도가 닳는다
        if (fill.sentAt !== undefined && !unprocessed(e)) spent.calls++;
        // 답이 없는 모델은 쉬게 한다. 차례를 기다리다 끝난 것은 모델 탓이 아니고, 끝난 묶음이 있는데 기한에 끊은 것은 답이 없는 것이 아니다.
        const cut = fill.stop.signal.aborted;
        if ((e as { name?: unknown } | null)?.name === 'TimeoutError' && !(e instanceof QueueTimeoutError) && !(cut && filled > 0)) noteStalled(te);
        if (!cut && fill.waiters.size === 0) logTextEmbedFailure(logger, `[ToolEmbed] 도구 임베딩을 뒤에서 채우다 멈췄다(${filled}개 끝남, ${fill.pending.size}개 남음)`, e);
        for (const w of [...fill.waiters]) w.fail(e);
    } finally {
        // 위 반복문이 끝난 것과 이 줄 사이에 await 가 없어 그사이 보탠 글이 사라지지 않는다
        if (fills.get(fillKey(te)) === fill) {
            fills.delete(fillKey(te));
            noteToolList(te, fill.total, fill.pending.size);
        }
        for (const release of releases) release();
        if (![...fills.keys()].some((k) => k.startsWith(`${userOf(te)}\u0000`))) userSlots.delete(userOf(te));
    }
}

/** 이 글들이 다 끝나기까지 걸릴 시간(ms)의 어림 — 잰 적이 없으면 지금 호출이 걸린 만큼으로 본다 */
function estimateMs(te: TextEmbedTarget, fill: Fill, texts: readonly string[]): number {
    const mine = new Set(texts);
    let last = 0; let i = 0;
    for (const text of fill.pending) { i++; if (mine.has(text)) last = i; }
    const perCall = Math.max(lastCallMs.get(te.modelKey) ?? 0, fill.sentAt === undefined ? 0 : Date.now() - fill.sentAt);
    return Math.ceil(last / BATCH_SIZE) * perCall;
}

/**
 * 모자란 글을 채운다(total 은 목록 전체의 도구 수). 이 글들이 기한 안에 다 채워지면 true, 아니면 false(뒤에서 이어 채우거나, 뒤에서 채우지 않는 서버면 멈춘다).
 * 채우기가 실패하면 그 오류를, 예산이 모자라거나 서버가 종료 중이면 EmbedSkippedError 를 던진다.
 */
export async function fillVectors(te: TextEmbedTarget, missing: readonly string[], total: number, deadline: Deadline): Promise<boolean> {
    if (stopping) throw new EmbedSkippedError('서버가 종료 중이라 임베딩하지 않습니다');
    const key = fillKey(te);
    throwIfOverBudget(te, new Set([...(fills.get(key)?.pending ?? []), ...missing]).size);
    let fill = fills.get(key);
    if (fill) {
        for (const text of missing) if (!fill.pending.has(text)) { fill.pending.add(text); fill.total++; }
    } else {
        fill = { pending: new Set(missing), waiters: new Set(), stop: new AbortController(), total, startedAt: Date.now(), queued: !fillSlots.free || !userSlot(te).free, left: false };
        fills.set(key, fill);
        void runFill(te, fill);
    }
    const current = fill;
    if (fillsInBackground() && (current.queued || estimateMs(te, current, missing) > deadline.endsAt - Date.now())) {
        current.left = true;
        return false;
    }
    return new Promise<boolean>((resolve, reject) => {
        const leave = (): void => { current.waiters.delete(waiter); deadline.signal.removeEventListener('abort', onAbort); };
        const waiter: Waiter = {
            texts: missing,
            ready: () => { leave(); resolve(true); },
            fail: (e) => { leave(); reject(e); },
        };
        const onAbort = (): void => {
            leave();
            current.left = true;
            if (!fillsInBackground() && current.waiters.size === 0) current.stop.abort(deadline.signal.reason);
            resolve(false);
        };
        current.waiters.add(waiter);
        deadline.signal.addEventListener('abort', onAbort, { once: true });
        if (deadline.signal.aborted) onAbort();
    });
}

export interface ToolListStatus {
    done: number; total: number;
    /** 채우는 중이면 시작한 시각(ms) */
    fillingSince?: number;
    /** 채우기에 쓴 호출과 하루 한도 */
    budget: { used: number; limit: number };
    /** 다 채울 수 없는 까닭 — too_large 는 하루를 기다려도 안 되고, budget 은 resetsAt 에 다시 된다 */
    shortage?: 'too_large' | 'budget';
    resetsAt?: number;
}

/** 이 행위자·모델의 도구 목록이 얼마나 채워졌는지 — 최근 하루 동안 고른 적이 없으면 undefined. 읽기만 한다 */
export function toolListStatus(te: TextEmbedTarget): ToolListStatus | undefined {
    const now = Date.now();
    const key = fillKey(te);
    const fill = fills.get(key);
    const seen = seenLists.get(key);
    if (!fill && (!seen || now - seen.at >= DAY_MS)) return undefined;
    const { total, left } = fill ? { total: fill.total, left: fill.pending.size } : seen!;
    const spent = spentByKey.get(key);
    const live = spent && now - spent.since < DAY_MS ? spent : undefined;
    const limit = AGENT_TASK_LIMITS[dailyCallsKey(te)];
    const status: ToolListStatus = { done: total - left, total, budget: { used: live?.calls ?? 0, limit } };
    if (fill) return { ...status, fillingSince: fill.startedAt };
    const need = Math.ceil(left / BATCH_SIZE);
    if (left > 0 && (need > limit || total > AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS)) return { ...status, shortage: 'too_large' };
    if (live && live.calls + need > limit) return { ...status, shortage: 'budget', resetsAt: live.since + DAY_MS };
    return status;
}

/** 서버 종료 — 도는 채우기를 끊고 새로 시작하지 않는다 */
export function stopToolVectorFills(): void {
    stopping = true;
    for (const fill of fills.values()) fill.stop.abort(new EmbedSkippedError('서버가 종료 중이라 임베딩을 멈춥니다'));
}

/** 테스트용 초기화 */
export function clearToolVectorCache(): void {
    stopToolVectorFills();
    fills.clear();
    fillSlots = new Semaphore(AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_FILL_CONCURRENCY);
    userSlots.clear(); vectors.clear(); stalledUntil.clear(); spentByKey.clear(); seenLists.clear(); lastCallMs.clear();
    stopping = false;
}
