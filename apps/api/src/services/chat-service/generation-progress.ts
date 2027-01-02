/**
 * 모델은 보내고 있는데 화면에 나오는 글이 없는 동안의 알림 — 도구 인자, 확인 전이라 붙들어 둔 글, 내용 없는 조각.
 * 무엇을 만드는 중인지만 알리고 내용은 싣지 않는다. 조용한 구간마다 한 번, 그 사이 도구 호출이 시작되면 한 번 더 보낸다.
 * 모델이 아무것도 보내지 않는 동안에는 알리지 않는다(무응답은 providers/stream-stall-watchdog 이 본다).
 *
 * @module services/chat-service/generation-progress
 */
import type { ChatStreamCallbacks } from '../../providers/i-provider';
import { GENERATION_PROGRESS_QUIET_MS } from '../../config/runtime-limits-thinking';
import { createLogger } from '../../utils/logger';

const logger = createLogger('GenerationProgress');

/** WS system_event 의 type — metadata.making 이 'tool'(도구 호출) 또는 'answer'(그 밖) */
export const GENERATION_PROGRESS_EVENT = 'generation_progress';

type Notify = (event: { type: string; message: string; metadata?: Record<string, unknown> }) => void;

export interface GenerationProgress {
    /** 화면으로 나가는 글을 지켜본다 — 글이나 추론이 나가면 조용한 구간이 끝난다 */
    track(onToken: (token: string, thinking?: string) => void): (token: string, thinking?: string) => void;
    /** 모델 호출 하나에 걸 콜백 — 호출마다 새로 받는다. onToolCall 은 도구 호출이 시작됐을 때 함께 부를 것 */
    call(onToolCall?: () => void): Pick<ChatStreamCallbacks, 'onChunk' | 'onToolCallStart'>;
}

export function createGenerationProgress(notify: Notify | undefined): GenerationProgress {
    let quietSince: number | null = null;
    let making: 'answer' | 'tool' = 'answer';
    let told: 'answer' | 'tool' | null = null;
    const reset = () => { quietSince = null; told = null; };
    return {
        track: (onToken) => (token, thinking) => {
            if (token || thinking) reset();
            onToken(token, thinking);
        },
        call(onToolCall) {
            reset();
            making = 'answer';
            return {
                onChunk() {
                    quietSince ??= Date.now();
                    if (told === making || Date.now() - quietSince < GENERATION_PROGRESS_QUIET_MS) return;
                    told = making;
                    // 알림은 곁들이는 것이다 — 보내지 못해도 이 조각의 처리와 답은 이어진다
                    try {
                        notify?.({ type: GENERATION_PROGRESS_EVENT, message: '', metadata: { making } });
                    } catch (e) { logger.warn('진행 알림을 보내지 못했다:', e); }
                },
                onToolCallStart() {
                    making = 'tool';
                    onToolCall?.();
                },
            };
        },
    };
}
