/**
 * @module config/csp-report
 * @description CSP 위반 보고 수신(`POST CSP_REPORT.PATH`, @openmake/config) — 본문 상한·주소 정리 규칙·집계 상한.
 *
 * 웹 화면(apps/web `proxy.ts`)이 `Content-Security-Policy-Report-Only` 로 보고만 받는 단계다. 원문 본문은 남기지 않고,
 * 주소는 query·fragment 를 지우고 id·토큰처럼 보이는 경로 조각을 자리표시로 바꾼 뒤 로그로만 집계한다(DB 없음).
 */

export const CSP_REPORT_LIMITS = {
    /**
     * 본문 상한(바이트) — 위반 보고 1건은 1KB 안팎이고 Reporting API 묶음도 수십 건이면 이 안에 든다. 넘으면 파서가 413.
     * 전용 파서가 `/api/` JSON 파서(1MB)보다 먼저 읽는다(middlewares/setup).
     */
    MAX_BODY_BYTES: 64 * 1024,
    /** 받는 Content-Type — report-uri(`application/csp-report`) · Reporting API(`application/reports+json`) · 일반 JSON. */
    CONTENT_TYPES: ['application/csp-report', 'application/reports+json', 'application/json'],
    /** 요청 하나에서 읽는 보고 수 상한(Reporting API 묶음) — 넘는 것은 버리고 요약의 `dropped` 로 센다. */
    MAX_REPORTS_PER_REQUEST: 50,
    /** 로그에 싣는 문자열 필드 하나의 길이 상한(문자). */
    FIELD_MAX_CHARS: 300,
    /** 주소 원문을 해석하기 전에 자르는 길이(문자) — 거대한 문자열을 URL 파서에 넣지 않는다. */
    RAW_URL_MAX_CHARS: 2048,
    /** 경로 조각 수 상한 — 넘는 뒤쪽은 `…` 하나로 줄인다. */
    MAX_PATH_SEGMENTS: 12,
    /** 줄·열 번호 상한(그보다 크면 버린다). */
    MAX_POSITION: 10_000_000,
} as const;

/** 주소 정리 — 공유 링크·전달 티켓(`?t=`)·게시(`?k=`) 같은 비밀과 사용자 id 가 로그에 남지 않게 한다. */
export const CSP_REPORT_REDACTION = {
    /** id·토큰처럼 보이는 경로 조각 대신 쓰는 자리표시. */
    PLACEHOLDER: ':id',
    /** 줄인 경로 꼬리. */
    TRUNCATED_TAIL: '…',
    /** UUID(대화·작업·공유 id 등). */
    UUID: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    /** 숫자 id. */
    NUMERIC: /^\d+$/,
    /** 토큰 글자(base64url·hex). 긴 불투명 문자열과 숫자·대소문자가 섞인 조각을 가린다. */
    TOKEN_CHARS: /^[A-Za-z0-9_-]+$/,
    UNSPLIT_TOKEN_CHARS: /^[A-Za-z0-9]+$/,
    /** 토큰으로 보는 최소 길이 — 화면 경로 단어(`model-assignments` 17자 등)는 숫자·대문자가 없어 걸리지 않는다. */
    TOKEN_MIN_LENGTH: 16,
    HAS_DIGIT: /\d/,
    HAS_UPPER: /[A-Z]/,
    HAS_LOWER: /[a-z]/,
    /** 퍼센트 인코딩된 조각 — 사용자 입력 글자(이름·검색어)일 수 있어 통째로 자리표시로 바꾼다. */
    ENCODED: /%[0-9A-Fa-f]{2}/,
    /** 출처(origin)로 줄이는 주소 scheme — 나머지 scheme(data·blob·확장 프로그램 등)은 scheme 이름만 남긴다. */
    ORIGIN_SCHEMES: ['http:', 'https:', 'ws:', 'wss:'],
    /**
     * 주소가 아니라 종류를 뜻하는 blocked 값(브라우저가 보내는 키워드) — 그대로 집계 키가 된다.
     * report-uri 의 `blocked-uri`, Reporting API 의 `blockedURL` 둘 다 이 값을 쓴다.
     */
    BLOCKED_KEYWORDS: ['inline', 'eval', 'wasm-eval', 'self', 'data', 'blob', 'trusted-types-policy', 'trusted-types-sink'],
    /** 해석할 수 없는 blocked 값. */
    UNKNOWN: 'unknown',
} as const;

/** 지시어·disposition 값 형식 — 브라우저가 보내는 값만 키에 넣고, 아니면 UNKNOWN 으로 접는다(임의 문자열로 키를 늘리지 못하게). */
export const CSP_REPORT_FIELD_PATTERNS = {
    DIRECTIVE: /^[a-z][a-z-]{1,40}$/,
    DISPOSITIONS: ['enforce', 'report'],
} as const;

/** 메모리 집계 — 새 키는 즉시 1줄, 같은 키 반복은 세었다가 주기마다 요약 1줄. */
export const CSP_REPORT_AGGREGATION = {
    /** 들고 있는 키 수 상한 — 넘으면 새 키는 로그 없이 요약의 `overflow` 로만 센다. */
    MAX_KEYS: 500,
    /** 요약 주기 — 일주일 수집 동안 로그 회전(5MB×5)을 밀어내지 않게 길게 둔다. */
    SUMMARY_INTERVAL_MS: 60 * 60 * 1000,
    /** 요약 한 줄에 싣는 키 수 상한(많이 난 순) — 나머지는 `omittedKeys` 로 센다. */
    SUMMARY_MAX_ENTRIES: 30,
    /** 로그 메시지 접두 — 운영 로그에서 grep 으로 모은다. */
    NEW_KEY_EVENT: 'csp-violation',
    SUMMARY_EVENT: 'csp-summary',
} as const;
