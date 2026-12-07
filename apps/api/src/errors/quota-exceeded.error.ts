/**
 * ============================================================
 * QuotaExceededError - API 할당량 초과 에러
 * ============================================================
 *
 * 사용자 토큰 한도(시간·주)나 월 예산(조직 토큰·비용)이 초과되었을 때 발생합니다.
 * HTTP 429 Too Many Requests 응답으로 클라이언트에 전달되며,
 * 사용량(used), 한도(limit), 재시도 대기 시간(retryAfterSeconds) 정보를 포함합니다.
 * retryAfterSeconds 는 throw 처가 그 한도의 버킷이 넘어가는 시각(UTC)까지 남은 초로 계산해 넘긴다.
 *
 * @module errors/quota-exceeded.error
 * @throws HTTP 429 Too Many Requests
 * @see llm/user-quota.ts - 사용량 추적 및 할당량 검사(이 에러의 유일한 throw 처)
 */
/**
 * 한도 종류 — 'org_monthly' = 조직 월 예산(127) — 청구 대상 조직의 월 버킷이 organizations.monthly_token_budget 을 넘음.
 * cost_* 는 USD micros, 나머지는 토큰. 런타임 목록은 사용자 안내 로케일의 누락 검사에 쓴다.
 */
export const QUOTA_TYPES = ['hourly', 'weekly', 'both', 'org_monthly', 'cost_monthly', 'org_cost_monthly'] as const;
export type QuotaType = typeof QUOTA_TYPES[number];

/** 한도 종류별 used·limit 의 단위 — 비용 예산(136)은 원장과 같은 USD micros */
export const QUOTA_TYPE_UNIT: Record<QuotaType, 'tokens' | 'usd_micros'> = {
    hourly: 'tokens',
    weekly: 'tokens',
    both: 'tokens',
    org_monthly: 'tokens',
    cost_monthly: 'usd_micros',
    org_cost_monthly: 'usd_micros',
};

/** 버킷 윈도우 — 그 한도가 풀리는 시점(버킷 경계)을 정한다 */
export type QuotaWindow = 'hourly' | 'weekly' | 'monthly';

/** 한도 종류별 윈도우 — 'both'(시간·주 모두 초과)는 늦게 풀리는 주 버킷을 따른다 */
export const QUOTA_TYPE_WINDOW: Record<QuotaType, QuotaWindow> = {
    hourly: 'hourly',
    weekly: 'weekly',
    both: 'weekly',
    org_monthly: 'monthly',
    cost_monthly: 'monthly',
    org_cost_monthly: 'monthly',
};

/** API 응답용 영문 오류 문구의 단위 표기 */
const QUOTA_UNIT_LABEL: Record<'tokens' | 'usd_micros', string> = {
    tokens: 'tokens',
    usd_micros: 'USD micros',
};

export class QuotaExceededError extends Error {
    public readonly quotaType: QuotaType;
    public readonly used: number;
    public readonly limit: number;
    public readonly retryAfterSeconds: number;
    /** 초과 승인 요청(135)이 생성·존재하면 그 id — 프론트가 '승인 대기 중' 을 안내한다 */
    public approvalRequestId?: string;

    /** @param retryAfterSeconds 이 한도의 버킷 경계까지 남은 초 — llm/user-quota 의 secondsUntilQuotaReset */
    constructor(quotaType: QuotaType, used: number, limit: number, retryAfterSeconds: number) {
        // 단위는 **토큰**(비용 예산은 USD micros) — user-quota.ts 가 llmHourlyTokenLimit/llmWeeklyTokenLimit(토큰 수)로
        // 검사한다. 예전 문구가 "requests used" 라 요청 수로 읽혀, 업스트림 프로바이더의
        // 요청 쿼터 초과로 오진하기 쉬웠다. 이 문구는 REST·OpenAI 호환 API 응답에 그대로 실린다.
        const message = `API quota exceeded (${quotaType}): ${used}/${limit} ${QUOTA_UNIT_LABEL[QUOTA_TYPE_UNIT[quotaType]]} used`;
        super(message);
        this.name = 'QuotaExceededError';
        this.quotaType = quotaType;
        this.used = used;
        this.limit = limit;
        this.retryAfterSeconds = retryAfterSeconds;
    }
}
