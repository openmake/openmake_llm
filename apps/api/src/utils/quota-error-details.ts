/** 한도 초과 오류의 `error.details` — REST(error-handler)와 OpenAI 호환 응답(routes/openai-compat-quota-error)이 같은 값을 싣는다. */
import type { ApiErrorReasonDetails } from '@openmake/shared-types';
import type { QuotaExceededError } from '../errors/quota-exceeded.error';
import { because } from './api-response';

export function quotaExceededDetails(err: QuotaExceededError): ApiErrorReasonDetails {
    return because('QUOTA_EXCEEDED', {
        quotaType: err.quotaType,
        used: err.used,
        limit: err.limit,
        retryAfter: err.retryAfterSeconds,
        ...(err.approvalRequestId ? { approvalRequestId: err.approvalRequestId } : {}),
    });
}
