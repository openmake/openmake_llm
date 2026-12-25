/**
 * Agent Task 동적 도구 서브셋팅 — 임베딩 모드 (Phase 5-4).
 *
 * 키워드 오버랩(2-A) 대신 `text.embed` 배정 모델 임베딩 코사인 유사도로 목표 관련 도구를 선별한다.
 * 어휘가 달라도 의미가 통하는 도구(예: "일정 잡아줘" → calendar 도구)를 잡는 것이 목적.
 *
 * 모델은 행위자(costUserId)의 text.embed 배정(개인 → 전역)으로 정하고, 외부 모델은 그 사용자의 키로만 돈다(text-embed).
 * 도구 텍스트(name+description) 벡터는 tool-vector-cache 에 남아, 다 채워진 뒤에는 작업마다 목표 1건만 임베딩한다.
 * 목록이 커서 기한 안에 다 채우지 못하면 이 작업은 키워드로 고르고, 남은 도구는 뒤에서 이어 채운다(임베딩 선별을 켠 서버만). 일부만 채워진 동안에는
 * 임베딩으로 고르지 않는다 — 먼저 채워진 도구만 견주면 그쪽으로 치우친다.
 * 미배정·키 없음·실패/타임아웃은 키워드 모드로 폴백(절대 throw 하지 않음). 막힌 모델(HTTP 403 등)과 답이 없는 모델은 잠시 부르지
 * 않는다 — 작업마다 같은 실패를 되풀이하거나 시작을 기한만큼 늦추지 않게(EMBED_FAILURE_MEMO_MS).
 *
 * @module services/agent-task/tool-selector-embedding
 */
import type { ToolDefinition } from '../../llm/types';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { selectRelevantTools, type SelectToolsOptions } from './tool-selector';
import { cachedVector, embedRecorded, fillsInBackground, fillVectors, noteStalled, noteToolList, throwIfStalled, unitVector, type Deadline } from './tool-vector-cache';
import { CapabilityUnavailableError } from '../orchestrator/capability-resolver';
import { QueueTimeoutError } from '../orchestrator/http-call';
import { resolveTextEmbed, logTextEmbedFailure, EmbedSkippedError } from '../orchestrator/text-embed';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskToolEmbed');

const isTimeout = (e: unknown): boolean => (e as { name?: unknown } | null)?.name === 'TimeoutError';

/** 후보가 캐시보다 많다고 이미 알렸는지 — 작업마다 같은 줄이 쌓이지 않게 프로세스당 한 번 */
let warnedTooMany = false;

/** 작업의 기한 — 지나면 signal 을 TimeoutError 로 끊는다. 다 쓰면 clear 한다 */
function startDeadline(ms: number): Deadline & { clear(): void } {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(Object.assign(new Error(`임베딩 선별 타임아웃(${ms}ms)`), { name: 'TimeoutError' })), ms);
    timer.unref?.();
    return { signal: ctl.signal, endsAt: Date.now() + ms, clear: () => clearTimeout(timer) };
}

/** 신호를 받지 않는 일을 기한까지만 기다린다 — 늦게 끝나거나 실패한 것은 버린다 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        work.then(resolve, reject);
    });
}

/** 폴백 이유를 로그에 남긴다 — 배정이 없는 것은 실패가 아니라 설정 상태이고, 기한 초과는 어디서 시간을 썼는지 적는다. */
function logFallback(e: unknown, deadlineMs: number, stage: 'resolve' | 'fill' | 'goal', tools: number): void {
    if (e instanceof CapabilityUnavailableError && e.code === 'CAPABILITY_UNASSIGNED') {
        logTextEmbedFailure(logger, '[ToolEmbed] 임베딩 모델이 없어 작업 도구를 낱말로 고른다', e);
        return;
    }
    const where = stage === 'goal'
        ? `도구 ${tools}개는 임베딩돼 있고 목표를 임베딩하는 중${e instanceof QueueTimeoutError ? ', 공급자 차례를 기다리는 중이었음' : ''}`
        : '모델 배정과 키를 찾는 중 — 임베딩은 부르지 않음';
    // 채우는 중에 던져진 시간 초과는 이 작업의 기한이 아니라 채우는 호출의 것이다
    logTextEmbedFailure(logger, '[ToolEmbed] 임베딩 선별 실패 — 키워드 폴백', isTimeout(e) && stage !== 'fill' ? new Error(`기한 ${deadlineMs}ms 초과(${where})`) : e);
}

/** 길이를 1 로 맞춘 두 벡터의 코사인 */
function cosine(a: Float32Array, b: Float32Array): number {
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
    return dot;
}

function toolText(t: ToolDefinition): string {
    return `${t.function.name}: ${(t.function.description ?? '').slice(0, 300)}`;
}

/**
 * 임베딩 기반 top-K 도구 선별. 유사도 임계 미만은 예산이 남아도 제외(무관 도구 미주입 원칙 유지).
 * 임베딩 실패/타임아웃 시 키워드 모드(selectRelevantTools)로 폴백.
 */
export async function selectRelevantToolsEmbedding(
    goal: string,
    catalog: ToolDefinition[],
    opts: SelectToolsOptions,
): Promise<ToolDefinition[]> {
    if (opts.budget <= 0) return [];
    const exclude = opts.exclude ?? new Set<string>();
    const candidates = catalog.filter((t) => !exclude.has(t.function.name));
    if (candidates.length === 0) return [];

    const deadlineMs = AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_TIMEOUT_MS;
    const texts = [...new Set(candidates.map(toolText))];
    const max = AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS;
    if (texts.length > max) {
        // 다 담지 못하면 채울 때마다 앞의 것이 밀려나 끝나지 않는다 — 비용만 쓰므로 부르지 않는다. 고르는 방법이 이미 정해졌으니
        // 모델 해석(DB 조회·키 풀기)은 기다리지 않고, 설정 화면에 보일 기록만 뒤에서 남긴다.
        void resolveTextEmbed(opts.costUserId).then((te) => noteToolList(te, texts.length, texts.length)).catch(() => undefined);
        if (!warnedTooMany) logger.warn(`[ToolEmbed] 도구 후보 ${texts.length}개가 벡터 캐시 상한 ${max}개보다 많아 낱말로 고른다(AGENT_TASK_DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS)`);
        warnedTooMany = true;
        return selectRelevantTools(goal, catalog, opts);
    }
    let stage: 'resolve' | 'fill' | 'goal' = 'resolve';
    // 한 기한을 이 작업의 모든 기다림이 나눠 쓴다 — 지나면 진행 중인 목표 임베딩이 실제로 끊긴다.
    const deadline = startDeadline(deadlineMs);
    try {
        // 해석(DB 조회·키 복호화)도 기한 안이다. 해석이 기한을 다 썼으면 부르지 않는다 — 모델 탓이 아니므로 쉬게 하지도 않는다.
        const te = await untilAborted(resolveTextEmbed(opts.costUserId), deadline.signal);
        const missing = texts.filter((text) => !cachedVector(te, text));
        noteToolList(te, texts.length, missing.length); // 쉬는 중이어도 남긴다 — 설정 화면이 진행을 보인다
        throwIfStalled(te);
        stage = 'fill';
        if (missing.length > 0 && !(await fillVectors(te, missing, texts.length, deadline))) {
            const ready = texts.filter((text) => cachedVector(te, text)).length;
            logger.info(`[ToolEmbed] 도구 ${texts.length}개 가운데 ${ready}개 임베딩됨 — 이번에는 낱말로 고르고 나머지는 ${fillsInBackground() ? '뒤에서' : '다음 실행이'} 이어 채운다`);
            return selectRelevantTools(goal, catalog, opts);
        }
        // 다른 사용자의 목록이 그사이 밀어냈으면 부분 결과로 고르지 않는다
        const toolVecs = candidates.map((t) => cachedVector(te, toolText(t)));
        if (toolVecs.some((v) => !v)) throw new EmbedSkippedError('도구 벡터가 캐시에서 밀려났습니다');
        stage = 'goal';
        let goalVec: Float32Array;
        try {
            goalVec = unitVector((await embedRecorded(te, [goal.slice(0, 512)], { timeoutMs: deadlineMs, signal: deadline.signal }))[0]);
        } catch (e) {
            // 기한을 통째로 쓰고도 답이 없을 때만 쉰다 — 앞에서 채우느라 남은 시간이 적었거나 차례를 기다린 것은 모델 탓이 아니다
            if (deadline.signal.aborted && missing.length === 0 && !(e instanceof QueueTimeoutError)) noteStalled(te);
            throw e;
        }
        return candidates
            .map((t, i) => ({ t, sim: cosine(goalVec, toolVecs[i]!) }))
            .filter((x) => x.sim >= AGENT_TASK_LIMITS.DYNAMIC_TOOLS_EMBED_MIN_SIM)
            .sort((a, b) => b.sim - a.sim || a.t.function.name.localeCompare(b.t.function.name))
            .slice(0, opts.budget)
            .map((x) => x.t);
    } catch (e) {
        logFallback(e, deadlineMs, stage, texts.length);
        return selectRelevantTools(goal, catalog, opts);
    } finally {
        deadline.clear();
    }
}
