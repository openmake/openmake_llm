/**
 * 중단(abort)으로 끝난 스트림 처리 — stream-parser 보조 (파일 크기 가드로 분리).
 *
 * signal 이 중단되면 스트림은 끝난 것처럼 빠져나오므로, 그때의 tool call 버퍼는 잘린 인자일 수 있다.
 * 깨진 호출이 {} 인자로 강등돼 실제 실행되지 않도록 호출부는 tool call(텍스트 툴콜 복구 포함)을
 * 버리고, 결과에 `aborted: true` 만 표시한다.
 *
 * @module llm/stream-abort
 */
import { createLogger } from '../utils/logger';
import type { UsageMetrics } from './types';

const log = createLogger('StreamParser');

/** 스트림이 중단으로 끝났는지 판정 — 중단이면 버릴 부분 tool call 수를 경고로 남긴다. */
export function isAbortedStream(signal: AbortSignal | undefined, pendingToolCalls: number): boolean {
    if (signal?.aborted !== true) return false;
    if (pendingToolCalls > 0) log.warn(`[StreamParser] 중단된 스트림 — 부분 tool call ${pendingToolCalls}건 폐기`);
    return true;
}

/** 중단된 스트림 결과에 `aborted: true` 를 싣는다 — 정상 종료면 결과를 그대로 돌려준다(필드 없음). */
export function markAborted<T extends object>(aborted: boolean, result: T): T & { aborted?: true } {
    return aborted ? { ...result, aborted: true as const } : result;
}

/** 상한(call-limits)이 호출을 끊을 때의 까닭 — 사용자의 중지·무응답과 가른다 */
export const CALL_LIMIT_REACHED = new DOMException('Call limit reached.', 'AbortError');

interface StreamEnd { aborted?: true; metrics?: { finish_reason?: string } }

/**
 * 답이 다 오기 전에 끊겼는가. 끝 이유가 이미 왔으면 답은 다 받은 것이다(뒤처리를 하지 않는 상류가 연결만 붙잡은 경우).
 * 도구를 부르며 끝난 답은 중단 때 그 호출을 버렸으므로 온전하지 않다.
 */
export function isCutAnswer(out: StreamEnd): boolean {
    const finish = out.metrics?.finish_reason;
    return out.aborted === true && (!finish || finish === 'tool_calls');
}

/** 다 오기 전에 끊긴 답이면 던진다. SDK 는 본문 도중의 중단을 오류 없이 끝내므로, 그대로 두면 받은 데까지가 끝난 답으로 쓰인다. */
export function rejectCutAnswer<T extends StreamEnd>(out: T, onCut?: (cut: T) => void): T {
    if (isCutAnswer(out)) {
        onCut?.(out);
        throw new DOMException('Request was aborted.', 'AbortError');
    }
    return out;
}

/** 답을 받다가 끝나지 못한 호출이 남긴 것 — 사용량은 답의 끝에 오므로 대개 없다. 쓴 토큰을 어림하는 데만 쓴다. */
export interface CutAttempt {
    /** 받은 글·추론·도구 호출 조각 */
    text: string;
    /** 받은 청크 수 — 청크를 알려 주지 않는 클라이언트는 0 */
    chunks: number;
    metrics?: UsageMetrics;
}

const RECEIVED = Symbol('receivedText');

/** 답을 받다가 난 오류에 받은 데까지를 붙인다 — 받은 것을 돌려줄 길이 오류뿐인 클라이언트용. 로그와 응답에 나가지 않게 열거되지 않는 칸에 둔다. */
export function withReceivedText<E extends Error>(err: E, text: string | undefined): E {
    return text ? Object.defineProperty(err, RECEIVED, { value: text }) : err;
}

/** 위에서 붙인 글 — 없으면 빈 글 */
export function receivedTextOf(err: unknown): string {
    return (err as { [RECEIVED]?: string } | undefined)?.[RECEIVED] ?? '';
}

/** 끊긴 답에서 받은 것을 모은다. 아무것도 오지 않았으면 null — 모델이 일을 시작했는지 알 수 없다. */
export function cutAttemptOf(cut: { content?: string; thinking?: string; droppedToolText?: string; metrics?: UsageMetrics } | undefined, chunks: number): CutAttempt | null {
    const text = `${cut?.thinking ?? ''}${cut?.content ?? ''}${cut?.droppedToolText ?? ''}`;
    return text || chunks > 0 ? { text, chunks, ...(cut?.metrics && { metrics: cut.metrics }) } : null;
}
