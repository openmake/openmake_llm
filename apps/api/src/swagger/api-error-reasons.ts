/**
 * 오류의 까닭 코드(`error.details.reason`) — 계약 문서에 적는 목록. 값의 출처는 `@openmake/shared-types` 의 `ApiErrorReason` 이다.
 * 두 목록이 같은지는 시험(api-error-reasons)이 본다.
 */
export const SWAGGER_API_ERROR_REASONS: Readonly<Record<string, string>> = {
    EMAIL_PASSWORD_REQUIRED: '이메일과 비밀번호가 모두 있어야 한다',
    EMAIL_INVALID: '이메일 형식이 아니다',
    EMAIL_ALREADY_REGISTERED: '이미 등록된 이메일',
    PASSWORD_POLICY: '비밀번호 규칙에 맞지 않는다 — rules(length·uppercase·lowercase·digit·special)와 minLength',
    GUARDIAN_EMAIL_REQUIRED: 'minAge 세 미만은 법정대리인 이메일이 있어야 한다',
    MINIMUM_AGE_REQUIRED: 'minAge 세부터 가입할 수 있다(소셜 가입)',
    REGISTRATION_FAILED: '가입을 마치지 못했다',
    INVALID_CREDENTIALS: '이메일이나 비밀번호가 틀렸다(잠긴 계정도 같다)',
    PASSWORDS_REQUIRED: '현재 비밀번호와 새 비밀번호가 모두 있어야 한다',
    CURRENT_PASSWORD_INCORRECT: '현재 비밀번호가 틀렸다',
    AUTH_REQUIRED: '로그인하지 않았다',
    API_KEY_INVALID: 'API 키가 없거나 올바르지 않다',
    API_KEY_EXPIRED: 'API 키가 만료됐다',
    API_KEY_INACTIVE: 'API 키를 꺼 두었다',
    ACCOUNT_DISABLED: 'API 키 주인의 계정이 비활성이거나 없다',
    API_KEY_SCOPE_REQUIRED: 'API 키에 이 기능의 권한(scope)이 없다 — scope 가 * 면 전체 권한 키가 필요하다',
    ACCESS_DENIED: '볼 수 없거나 할 수 없다',
    INVALID_FIELDS: '요청의 값이 형식에 맞지 않는다 — fields 에 { field, issue, minimum?, maximum? }',
    APPROVAL_NOT_FOUND: '기다리던 승인이 없다(이미 답했거나 만료)',
    ORGANIZATION_NOT_FOUND: '조직이 없다',
    TASK_ALREADY_RUNNING: '작업이 이미 돌고 있거나 대기 중이다',
    TASK_ALREADY_COMPLETED: '이미 끝난 작업이다',
    TASK_NOT_RESUMABLE: '이어서 할 지점이 남아 있지 않다',
    LOCAL_EXECUTOR_DISABLED: '이 서버는 사용자 컴퓨터에서 돌리는 기능을 꺼 두었다',
    LOCAL_DEVICE_NOT_CONNECTED: '작업을 돌릴 사용자 컴퓨터가 연결돼 있지 않다',
    TASK_INSTRUCTIONS_FULL: '작업에 보낸 지시가 너무 많이 쌓였다',
    RESEARCH_SESSION_NOT_FOUND: '리서치 세션이 없다',
    RESEARCH_ALREADY_RUNNING: '리서치가 이미 돌고 있다',
    TOO_MANY_REQUESTS: '너무 자주 불렀다 — retryAfter 초 뒤에 풀린다',
    DAILY_CHAT_LIMIT: '하루 채팅 횟수(limit)를 다 썼다 — retryAfter',
    SKILL_MONTHLY_LIMIT: '한 달 스킬 생성 횟수를 다 썼다 — retryAfter',
    QUOTA_EXCEEDED: '토큰이나 비용 한도를 다 썼다 — quotaType, retryAfter',
    API_KEY_LIMIT: '만들 수 있는 API 키의 수를 다 썼다',
    LIVE_VIEW_LIMIT: '동시에 열 수 있는 실시간 화면의 수를 넘었다',
};

export const apiErrorReasonDetailsSchema = {
    type: 'object',
    required: ['reason'],
    description: '까닭 코드가 있는 오류의 `error.details`. 화면은 `message`(한국어) 대신 이 코드로 제 언어의 글을 만들 수 있다. 코드에 딸린 값은 코드의 설명에 적었다.',
    properties: {
        reason: {
            type: 'string',
            enum: Object.keys(SWAGGER_API_ERROR_REASONS),
            description: '이 판의 서버가 주는 코드. 늘어날 수 있다 — 모르는 값이면 `message` 를 보인다. '
                + Object.entries(SWAGGER_API_ERROR_REASONS).map(([code, meaning]) => `${code}: ${meaning}`).join(' · '),
        },
        retryAfter: { type: 'integer', minimum: 0, description: '다시 해 볼 수 있을 때까지 남은 초' },
    },
};

/**
 * `error.details` 의 스키마 — 위 모양이거나 그 밖의 값. 둘째 갈래(`{}`)를 빼지 않는다: 까닭 코드가 없는 오류도 details 를 쓰고,
 * 코드가 늘면 목록(enum)이 옛 것인 생성 클라이언트가 오류 응답 전체를 읽지 못한다(둘째 갈래로 읽으면 값은 남는다).
 */
export const apiErrorDetailsSchema = {
    description: '까닭의 코드와 값. 오류에 따라 다르고 없을 수 있다.',
    anyOf: [{ $ref: '#/components/schemas/ApiErrorReasonDetails' }, {}],
};
