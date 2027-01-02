/**
 * 흘려 받는 모델 호출에서 무엇이 얼마나 왔는지 — 종류별 글자 수와 출력 토큰 어림을 기록에 남긴다. 내용은 남기지 않는다.
 *
 * 화면에 나가지 않는 것(도구 인자, 붙들어 둔 글, 내용 없는 조각)도 센다. 오래 이어지는 호출은 받는 동안에도 한 줄씩 남긴다:
 * 앞 기록에서 STREAM_REPORT_INTERVAL_MS 가 지난 뒤 처음 온 조각에서 적는다. 조각이 오지 않는 동안은 적지 않는다(그때는 무응답 감시가 끊는다).
 * `held` 는 그 조각을 읽기 전의 상태로 가르므로, 붙들기 시작하거나 푸는 조각 하나는 다른 쪽에 셀 수 있다.
 *
 * @module llm/stream-tally
 */
import { LLM_TIMEOUTS } from '../config/timeouts';
import { createLogger } from '../utils/logger';
import { estimateTokens } from './model-pool';

const logger = createLogger('LlmStream');

/** 조각 하나가 나른 것 — OpenAI 호환 스트림의 delta */
export interface StreamDelta {
    content?: string | null;
    reasoning?: string | null;
    reasoning_content?: string | null;
    tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
}

export type StreamEnd = 'complete' | 'cut' | 'failed';

export interface StreamTally {
    /** 조각이 왔다. `held` — 글로 새어 나온 도구 호출이라 본문을 내보내지 않고 붙들고 있다 */
    note(delta: StreamDelta | undefined, held?: boolean): void;
    /** 지금까지 받은 출력 토큰 어림 — 상류가 사용량을 알려 주지 못한 호출에 쓴다 */
    tokens(): number;
    end(how: StreamEnd): void;
}

/** 어림할 글을 이만큼 모아 센다 — 조각마다 세면 올림이 쌓인다 */
const ESTIMATE_BLOCK_CHARS = 2000;

export function createStreamTally(p: { model: string; requestClass?: string }): StreamTally {
    const startedAt = Date.now();
    let reportedAt = startedAt;
    let counted = 0;
    let pending = '';
    const n = { chunks: 0, thinking: 0, text: 0, toolArgs: 0, held: 0, empty: 0 };

    const tokens = (): number => counted + estimateTokens(pending);
    const line = (state: string, now: number): string =>
        `${state} model=${p.model} class=${p.requestClass ?? 'unspecified'} ms=${now - startedAt} chunks=${n.chunks} tokens~${tokens()} `
        + `chars: thinking=${n.thinking} text=${n.text} tool_args=${n.toolArgs} held=${n.held} empty_chunks=${n.empty}`;

    return {
        note(delta, held = false) {
            n.chunks += 1;
            const thinking = delta?.reasoning ?? delta?.reasoning_content ?? '';
            const text = delta?.content ?? '';
            const args = (delta?.tool_calls ?? []).map((c) => (c.function?.name ?? '') + (c.function?.arguments ?? '')).join('');
            n.thinking += thinking.length;
            n.toolArgs += args.length;
            if (held) n.held += text.length; else n.text += text.length;
            const all = thinking + text + args;
            if (!all) n.empty += 1;
            pending += all;
            if (pending.length >= ESTIMATE_BLOCK_CHARS) { counted += estimateTokens(pending); pending = ''; }
            const now = Date.now();
            if (now - reportedAt < LLM_TIMEOUTS.STREAM_REPORT_INTERVAL_MS) return;
            reportedAt = now;
            logger.info(line('receiving', now));
        },
        tokens,
        end(how) {
            const now = Date.now();
            // 짧게 잘 끝난 호출은 수치 표로 충분하다
            const quiet = how === 'complete' && now - startedAt < LLM_TIMEOUTS.STREAM_REPORT_INTERVAL_MS;
            logger[quiet ? 'debug' : 'info'](line(how, now));
        },
    };
}
