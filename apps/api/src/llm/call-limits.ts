/**
 * 모델 호출 하나의 상한 — 상한 없는 호출은 없다.
 *
 * 부르는 곳마다 적게 하지 않고 모델을 부르는 지점(LLMClient.chat, 외부 공급자의 스트림)이 채운다. 부른 쪽이 더 작은 출력 상한을 주면 그것을 쓴다.
 * 상한에 닿은 호출은 오류가 아니라 길이로 끝난 답이다: 받은 글을 그대로 쓰고 `finish_reason` 은 `length` 다. 시간이나 되풀이로 끝났으면
 * `ended_by` 에 까닭을 적는다. 쓰다 만 도구 호출은 버린다.
 *
 * @module llm/call-limits
 */
import { MODEL_CALL_LIMITS } from '../config/runtime-limits-model-call';
import { createLogger } from '../utils/logger';
import type { ModelOptions, UsageMetrics } from './types';

const logger = createLogger('CallLimits');

export type CallEnd = 'length' | NonNullable<UsageMetrics['ended_by']>;

/** 입력 토큰은 어림이라 문맥에 이만큼은 남긴다 — 넘치게 청하면 상류가 요청을 거절한다 */
const CONTEXT_MARGIN_TOKENS = 1024;
const INPUT_ESTIMATE_SCALE = 1.25;

/**
 * PURE: 요청에 실을 출력 상한을 채운다.
 * 비어 있을 때는 문맥에 상한만큼 자리가 있는 것이 확실할 때만 채운다 — 자리가 모자라면 문맥이 먼저 끝내고, 모르면 받으면서 센다(createCallLimiter).
 * 외부 공급자에는 받는 이름이 달라 채우지 않는다.
 */
export function withOutputCap(
    options: ModelOptions | undefined, p: { external: boolean; contextTokens: number | undefined; inputTokens: () => number },
): ModelOptions | undefined {
    const cap = MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS;
    if (cap <= 0) return options;
    if (options?.num_predict !== undefined) return options.num_predict > cap ? { ...options, num_predict: cap } : options;
    if (p.external || !p.contextTokens) return options;
    const room = p.contextTokens - p.inputTokens() * INPUT_ESTIMATE_SCALE - CONTEXT_MARGIN_TOKENS;
    return room < cap ? options : { ...options, num_predict: cap };
}

const KEY_CHARS = 64;

/** PURE: 글의 끝 `span` 자가 `maxPeriod` 자 이하 토막의 똑같은 되풀이인가 — 그러면 토막의 길이. 한 글자라도 다르면(번호가 늘어나는 표 등) 아니다. */
export function repeatedTailPeriod(text: string, span: number, maxPeriod: number): number | null {
    if (span <= KEY_CHARS || text.length < span) return null;
    const tail = text.slice(-span);
    const key = tail.slice(-KEY_CHARS);
    const end = span - KEY_CHARS;
    for (let at = tail.lastIndexOf(key, end - 1); at >= 0 && end - at <= maxPeriod; at = at > 0 ? tail.lastIndexOf(key, at - 1) : -1) {
        const period = end - at;
        if (tail.startsWith(tail.slice(period))) return period;
    }
    return null;
}

export interface CallLimiter {
    /** 상류에 넘길 신호 — 상한에 닿거나 호출자가 멈추면 끊긴다 */
    readonly signal: AbortSignal;
    /** 조각 하나가 나른 글(추론·본문·도구 인자) — 화면에 내보내지 않는 것도 넘긴다 */
    note(text: string): void;
    /** 이 상한이 끝낸 호출이면 그 까닭 */
    end(): CallEnd | undefined;
    /** 받은 출력 토큰의 하한 — 글이 든 조각은 적어도 한 토큰이다 */
    tokens(): number;
    dispose(): void;
}

/** 받는 동안의 상한. maxMs 는 그 호출이 일부러 더 길게(또는 짧게) 잡은 시간이다. */
export function createCallLimiter(p: { model: string; signal?: AbortSignal; maxMs?: number }): CallLimiter {
    const controller = new AbortController();
    const maxMs = p.maxMs ?? MODEL_CALL_LIMITS.MAX_MS;
    const startedAt = Date.now();
    let tokens = 0;
    let tail = '';
    let sinceCheck = 0;
    let ended: CallEnd | undefined;

    const stop = (why: CallEnd): void => {
        if (ended || p.signal?.aborted) return;
        ended = why;
        logger.warn(`상한에 닿아 호출을 끝냈다 by=${why} model=${p.model} ms=${Date.now() - startedAt} tokens>=${tokens}`);
        controller.abort();
    };
    const timer = maxMs > 0 ? setTimeout(() => stop('time_limit'), maxMs) : undefined;
    timer?.unref();

    return {
        signal: p.signal ? AbortSignal.any([p.signal, controller.signal]) : controller.signal,
        note(text) {
            if (!text || ended) return;
            tokens += 1;
            if (MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS > 0 && tokens > MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS) { stop('length'); return; }
            const span = MODEL_CALL_LIMITS.REPETITION_CHARS;
            if (span <= 0) return;
            tail += text;
            sinceCheck += text.length;
            if (tail.length < span || sinceCheck < span / 10) return;
            sinceCheck = 0;
            tail = tail.slice(-span);
            if (repeatedTailPeriod(tail, span, MODEL_CALL_LIMITS.REPETITION_MAX_PERIOD_CHARS) !== null) stop('repetition');
        },
        end: () => ended,
        tokens: () => tokens,
        dispose: () => clearTimeout(timer),
    };
}

/** PURE: 상한이 끝낸 답 — 끊긴 답이 아니라 길이로 끝난 답으로 바꾼다 */
export function endedByLimit<T extends { aborted?: true; metrics?: UsageMetrics }>(out: T, end: CallEnd, tokens: number): T {
    const { aborted: _aborted, ...rest } = out;
    return { ...rest, metrics: limitMetrics(out.metrics, end, tokens) } as T;
}

/** PURE: 사용량은 답의 끝에 오므로 상한이 끝낸 호출에는 없다 — 받은 토큰의 하한을 적는다 */
export function limitMetrics(metrics: UsageMetrics | undefined, end: CallEnd, tokens: number): UsageMetrics {
    return {
        ...metrics, completion_tokens: metrics?.completion_tokens ?? tokens, finish_reason: 'length',
        ...(end !== 'length' && { ended_by: end }),
    };
}
