/**
 * 모델이 조용해 끊은 호출(UPSTREAM_TIMEOUT)의 OpenAI 호환 오류.
 *
 * 아직 아무것도 보내지 않았으면 504 와 이 본문으로, 흘려 보내던 중이면 `data: {"error": …}` 이벤트로 나간다 — OpenAI SDK 는 둘 다 예외로 올린다.
 * 받은 글은 이미 나갔고, 끝 이유(finish_reason)는 보내지 않는다: 다 쓴 답으로 읽히지 않게 한다.
 *
 * @module routes/openai-compat-timeout-error
 */
import type { Response } from 'express';
import { ProviderError, PROVIDER_ERROR_HTTP_STATUS } from '../providers/provider-errors';

/** PURE: 무응답으로 끊은 오류면 본문, 아니면 null */
export function openAICompatTimeoutEvent(error: unknown): { error: { message: string; type: string; param: null; code: string } } | null {
    if (!(error instanceof ProviderError) || error.code !== 'UPSTREAM_TIMEOUT') return null;
    return { error: { message: 'The model stopped responding before the answer was complete.', type: 'server_error', param: null, code: 'upstream_timeout' } };
}

/** 헤더를 보내기 전이면 504 로 답하고 true. 그 오류가 아니면 아무것도 하지 않고 false */
export function sendOpenAICompatTimeoutError(res: Response, error: unknown): boolean {
    const body = openAICompatTimeoutEvent(error);
    if (body) res.status(PROVIDER_ERROR_HTTP_STATUS.UPSTREAM_TIMEOUT).json(body);
    return body !== null;
}
