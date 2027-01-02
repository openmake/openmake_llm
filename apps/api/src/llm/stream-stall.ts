/**
 * 흘려 받는 모델 호출의 무응답 감시 — 첫 조각, 그리고 조각 사이가 시한을 넘게 조용하면 요청을 끊고 UPSTREAM_TIMEOUT 으로 끝낸다.
 *
 * 살아 있다는 신호는 글이 아니라 조각이다 — 추론, 도구 인자, 내용 없는 조각도 센다. 전체 시간은 재지 않으므로 오래 생각하거나 길게 쓰는
 * 호출은 조각이 오는 한 끊지 않는다. 여기서 다시 시도하지는 않는다. 에이전트 작업의 도구 턴은 재시도까지 하는 감시를 따로 둔다(agent-task/role-client).
 *
 * @module llm/stream-stall
 */
import { LLM_TIMEOUTS } from '../config/timeouts';
import { createStallWatchdog } from '../providers/stream-stall-watchdog';
import { ProviderError } from '../providers/provider-errors';
import { createLogger } from '../utils/logger';
import { isCutAnswer } from './stream-abort';

const logger = createLogger('LlmStreamStall');

/** 시한(ms). 0 = 그 단계는 감시하지 않는다 */
export interface StreamStallLimits {
    firstChunkMs: number;
    idleMs: number;
}

/**
 * PURE: 기본 시한. 내부 모델의 첫 조각은 입력을 다 읽은 뒤에 오므로 입력 크기만큼 늘린다.
 * 외부 모델은 추론을 흘리지 않는 곳이 있어 조각 사이를 더 길게 둔다.
 */
export function defaultStallLimits(p: { external: boolean; inputTokens: number }): StreamStallLimits {
    if (p.external) return { firstChunkMs: LLM_TIMEOUTS.EXTERNAL_FIRST_CHUNK_TIMEOUT_MS, idleMs: LLM_TIMEOUTS.EXTERNAL_STREAM_IDLE_TIMEOUT_MS };
    const first = LLM_TIMEOUTS.STREAM_FIRST_CHUNK_TIMEOUT_MS;
    return {
        firstChunkMs: first > 0 ? first + Math.round((p.inputTokens / 1000) * LLM_TIMEOUTS.FAST_FAIL_PREFILL_MS_PER_1K_TOKENS) : 0,
        idleMs: LLM_TIMEOUTS.STREAM_IDLE_TIMEOUT_MS,
    };
}

/** `call` 을 감시하며 부른다. `limits` 가 없으면 그대로 부른다. 받은 조각마다 `onChunk` 를 불러야 한다. */
export async function withStallWatch<T extends Parameters<typeof isCutAnswer>[0]>(
    limits: StreamStallLimits | undefined,
    p: { model: string; signal?: AbortSignal },
    call: (signal: AbortSignal | undefined, onChunk: () => void) => Promise<T>,
): Promise<T> {
    if (!limits) return call(p.signal, () => undefined);
    const watch = createStallWatchdog({ firstChunkMs: limits.firstChunkMs, idleMs: limits.idleMs, ...(p.signal && { callerSignal: p.signal }) });
    let chunks = 0;
    const timeout = (phase: 'first_chunk' | 'idle', cause?: unknown): ProviderError => {
        const limitMs = phase === 'first_chunk' ? limits.firstChunkMs : limits.idleMs;
        logger.warn(`모델이 조용해 호출을 끊었다 model=${p.model} phase=${phase} limitMs=${limitMs} chunks=${chunks}`);
        return new ProviderError('UPSTREAM_TIMEOUT', `모델 무응답 시한 초과 (${phase}, ${limitMs}ms)`, cause);
    };
    try {
        const result = await call(watch.signal, () => { chunks += 1; watch.touch(); });
        // 끊긴 스트림은 오류 없이 끝난다. 끝 이유까지 온 답은 다 받은 것이다 — 상류가 연결만 붙잡고 있었다
        const phase = watch.stalled();
        if (phase && isCutAnswer(result)) throw timeout(phase);
        return result;
    } catch (err) {
        const phase = watch.stalled();
        throw phase && !(err instanceof ProviderError) ? timeout(phase, err) : err;
    } finally {
        watch.dispose();
    }
}
