/**
 * 모델 호출 하나의 상한 — 상한 없는 호출은 없다.
 *
 * 부르는 곳마다 적게 하지 않고 모델을 부르는 지점(LLMClient.chat, 외부 공급자의 스트림)이 채운다. 부른 쪽이 더 작은 출력 상한을 주면 그것을 쓴다.
 * 상한에 닿은 호출은 오류가 아니라 길이로 끝난 답이다: 받은 글을 그대로 쓰고 `finish_reason` 은 `length` 다. 시간이나 되풀이로 끝났으면
 * `ended_by` 에 까닭을 적는다. 쓰다 만 도구 호출은 버린다.
 *
 * @module llm/call-limits
 */
import { MODEL_POOL_CONFIG } from '../config/model-pool';
import { MODEL_CALL_LIMITS } from '../config/runtime-limits-model-call';
import { ProviderError } from '../providers/provider-errors';
import { createLogger } from '../utils/logger';
import { CALL_LIMIT_REACHED } from './stream-abort';
import type { DeltaChannel } from './stream-delta';
import type { ModelOptions, UsageMetrics } from './types';

const logger = createLogger('CallLimits');

export type CallEnd = 'length' | NonNullable<UsageMetrics['ended_by']>;

/** 입력 토큰은 어림이라 문맥에 이만큼은 남긴다 — 넘치게 청하면 상류가 요청을 거절한다 */
const CONTEXT_MARGIN_TOKENS = 1024;
const INPUT_ESTIMATE_SCALE = 1.25;

/**
 * PURE: 요청에 실을 출력 상한 — 부른 쪽의 값, 공통 상한, 문맥에 남은 자리 가운데 가장 작은 것.
 * 입력 어림만으로 문맥이 찼으면 남은 자리는 보지 않는다: 부른 쪽의 값은 공통 상한까지만 줄여 싣고, 정하지 않았으면 싣지 않는다.
 * 외부 공급자에는 모델마다 받는 한도가 달라 부른 쪽이 정한 값만 줄이고, 정하지 않았으면 받으면서 센다(createCallLimiter). 문맥을 모르는 모델도 같다.
 *
 * **시간 상한만 걸리는 길**: 싣지 않은 호출을 한 번에 받으면 셀 조각이 없어 길이는 상류의 한도에 맡긴다.
 */
export function withOutputCap(
    options: ModelOptions | undefined, p: { external: boolean; contextTokens: number | undefined; inputTokens: () => number },
): ModelOptions | undefined {
    const cap = MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS;
    if (cap <= 0) return options;
    const asked = options?.num_predict;
    const known = !p.external && p.contextTokens ? p.contextTokens : undefined;
    const room = known === undefined ? 0 : roomFor(known, p.inputTokens());
    if (room <= 0 && asked === undefined) return options;
    const most = Math.min(asked ?? cap, cap, room > 0 ? room : Infinity);
    return most === asked ? options : { ...options, num_predict: most };
}

/** PURE: 요청에 항상 상한을 싣는 공급자의 값 — 공통 상한까지만 */
export function cappedMaxTokens(asked: number): number {
    return MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS > 0 ? Math.min(asked, MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS) : asked;
}

/** 아무것도 받지 못한 채 시간 상한에 닿은 호출의 오류 — 길이로 끝난 답이 아니라 응답이 없는 것이다 */
export const noAnswerInTime = (cause: unknown): ProviderError => new ProviderError('UPSTREAM_TIMEOUT', '모델 호출이 시간 상한 안에 답하지 않음', cause);

function roomFor(contextTokens: number, inputTokens: number): number {
    const left = contextTokens - CONTEXT_MARGIN_TOKENS;
    return Math.floor(Math.max(
        left - inputTokens * INPUT_ESTIMATE_SCALE,
        Math.min(left - inputTokens, MODEL_POOL_CONFIG.routingMaxTokensDefault),
    ));
}

/**
 * PURE: 글의 출력 토큰 어림 — 조각의 경계에 걸친 빈칸만큼은 나눠 받은 방식에 따라 다르다. 상류가 사용량을 주기 전이나 주지 않을 때 쓴다.
 * 한글·한자·가나는 글자마다 0.6, 로마자·숫자·기호는 0.25, 나머지는 0.5 로 세고 이어진 빈칸은 하나로 본다.
 */
export function roughOutputTokens(text: string): number {
    let tokens = 0;
    for (const ch of text.replace(/\s+/g, ' ')) {
        const code = ch.codePointAt(0) ?? 0;
        tokens += code < 0x80 ? 0.25 : (code >= 0x3040 && code <= 0x9FFF) || (code >= 0xAC00 && code <= 0xD7A3) || (code >= 0xFF00 && code <= 0xFFEF) ? 0.6 : 0.5;
    }
    return tokens;
}

const KEY_CHARS = 64;
/** 살펴보는 길이 안에서 토막이 적어도 이만큼 이어져야 되풀이로 본다 */
const MIN_REPEATS = 4;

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
    /** 조각 하나가 나른 글 — 화면에 내보내지 않는 것도 넘긴다. 처리한 뒤에 넘긴다(상한에 닿은 조각의 글도 답이다) */
    note(parts: Partial<Record<DeltaChannel, string>>): void;
    /** 이 상한이 끝낸 호출이면 그 까닭 — 먼저 끝난 까닭이 따로 있으면(중지, 무응답) 비어 있다 */
    end(): CallEnd | undefined;
    /** 받은 출력 토큰의 어림 */
    tokens(): number;
    /** 타이머를 거두고 더는 끝내지 않는다 */
    dispose(): void;
}

/** 상류에 상한을 보냈으면 상류가 정확히 끝낸다 — 그때의 어림은 상류가 지키지 않을 때만 걸리게 넉넉히 둔다 */
const SENT_CAP_SLACK = 1.5;
/** 짧은 상한에서는 어림이 더 크게 어긋난다(구분선이 많은 표 등) */
const SENT_CAP_SLACK_TOKENS = 1_000;

/** 받는 동안의 상한. maxMs 는 그 호출이 일부러 더 길게(또는 짧게) 잡은 시간, sentCap 은 요청에 실은 출력 상한이다. */
export function createCallLimiter(p: { model: string; signal?: AbortSignal; maxMs?: number; sentCap?: number }): CallLimiter {
    const controller = new AbortController();
    const maxMs = p.maxMs ?? MODEL_CALL_LIMITS.MAX_MS;
    const cap = MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS;
    const maxTokens = cap > 0 && p.sentCap !== undefined ? p.sentCap * SENT_CAP_SLACK + SENT_CAP_SLACK_TOKENS : cap;
    const startedAt = Date.now();
    const tails: Record<DeltaChannel, { text: string; unchecked: number }> = {
        reasoning: { text: '', unchecked: 0 }, content: { text: '', unchecked: 0 }, tool: { text: '', unchecked: 0 },
    };
    let tokens = 0;
    let ended: CallEnd | undefined;
    let closed = false;

    const stop = (why: CallEnd): void => {
        if (ended || closed || p.signal?.aborted) return;
        ended = why;
        logger.warn(`상한에 닿아 호출을 끝냈다 by=${why} model=${p.model} ms=${Date.now() - startedAt} tokens~${Math.round(tokens)}`);
        controller.abort(CALL_LIMIT_REACHED);
    };
    const timer = maxMs > 0 ? setTimeout(() => stop('time_limit'), maxMs) : undefined;
    timer?.unref();

    const repeats = (channel: DeltaChannel, text: string): boolean => {
        const span = MODEL_CALL_LIMITS.REPETITION_CHARS;
        if (span <= 0) return false;
        const tail = tails[channel];
        tail.text += text;
        tail.unchecked += text.length;
        if (tail.text.length < span || tail.unchecked < span / 10) return false;
        tail.unchecked = 0;
        tail.text = tail.text.slice(-span);
        return repeatedTailPeriod(tail.text, span, Math.min(MODEL_CALL_LIMITS.REPETITION_MAX_PERIOD_CHARS, Math.floor(span / MIN_REPEATS))) !== null;
    };

    return {
        signal: p.signal ? AbortSignal.any([p.signal, controller.signal]) : controller.signal,
        note(parts) {
            for (const channel of ['reasoning', 'content', 'tool'] as const) {
                const text = parts[channel];
                if (!text || ended || closed) continue;
                tokens += roughOutputTokens(text);
                if (maxTokens > 0 && tokens > maxTokens) stop('length');
                else if (repeats(channel, text)) stop('repetition');
            }
        },
        end: () => ended,
        tokens: () => Math.ceil(tokens),
        dispose: () => { closed = true; clearTimeout(timer); },
    };
}

/** PURE: 상한이 끝낸 답 — 끊긴 답이 아니라 길이로 끝난 답으로 바꾼다. */
export function endedByLimit<T extends { aborted?: true; content: string; metrics?: UsageMetrics }>(out: T, end: CallEnd, tokens: number): T {
    const { aborted: _aborted, ...rest } = out;
    return { ...rest, metrics: limitMetrics(out.metrics, end, tokens) } as T;
}

/** PURE: 사용량은 답의 끝에 오므로 상한이 끝낸 호출에는 없다 — 받은 글의 어림을 따로 적는다. 어림은 수치 기록에만 쓰고 한도와 원장에는 넣지 않는다 */
export function limitMetrics(metrics: UsageMetrics | undefined, end: CallEnd, tokens: number): UsageMetrics {
    return {
        ...metrics, finish_reason: 'length',
        ...(metrics?.completion_tokens === undefined && { estimated_output_tokens: tokens }),
        ...(end !== 'length' && { ended_by: end }),
    };
}
