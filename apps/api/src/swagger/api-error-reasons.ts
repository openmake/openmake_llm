/**
 * 오류의 까닭 코드(`error.details.reason`) — 계약 문서의 설명에 적는 목록. 값의 출처는 `@openmake/shared-types` 의 `ApiErrorReason` 이다.
 * 코드가 늘어도 생성된 클라이언트가 응답을 못 읽지 않도록 닫힌 enum 으로 두지 않는다. 두 목록이 같은지는 시험(api-error-reasons)이 본다.
 */
export const SWAGGER_API_ERROR_REASONS: Readonly<Record<string, string>> = {
    EMAIL_PASSWORD_REQUIRED: '이메일과 비밀번호가 모두 있어야 한다',
    EMAIL_INVALID: '이메일 형식이 아니다',
    EMAIL_ALREADY_REGISTERED: '이미 등록된 이메일',
    PASSWORD_POLICY: '비밀번호 규칙에 맞지 않는다 — rules(length·uppercase·lowercase·digit·special)와 minLength',
    GUARDIAN_EMAIL_REQUIRED: 'minAge 세 미만은 법정대리인 이메일이 있어야 한다',
    REGISTRATION_FAILED: '가입을 마치지 못했다',
    INVALID_CREDENTIALS: '이메일이나 비밀번호가 틀렸다(잠긴 계정도 같다)',
    PASSWORDS_REQUIRED: '현재 비밀번호와 새 비밀번호가 모두 있어야 한다',
    CURRENT_PASSWORD_INCORRECT: '현재 비밀번호가 틀렸다',
    AUTH_REQUIRED: '로그인하지 않았다',
    ACCESS_DENIED: '볼 수 없거나 할 수 없다',
    INVALID_FIELDS: '요청의 값이 형식에 맞지 않는다 — fields 에 { field, issue, minimum?, maximum? }',
    APPROVAL_NOT_FOUND: '기다리던 승인이 없다(이미 답했거나 만료)',
    ORGANIZATION_NOT_FOUND: '조직이 없다',
    TASK_ALREADY_RUNNING: '작업이 이미 돌고 있거나 대기 중이다',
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

export const API_ERROR_DETAILS_DESCRIPTION = '까닭의 코드와 값. 아래 경우에는 `reason` 이 있다 — 화면은 `message`(한국어) 대신 이 코드로 제 언어의 글을 만들 수 있다. '
    + '코드는 늘어날 수 있다: 모르는 값이면 `message` 를 보인다. '
    + Object.entries(SWAGGER_API_ERROR_REASONS).map(([code, meaning]) => `${code}: ${meaning}`).join(' · ');
