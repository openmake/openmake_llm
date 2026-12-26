/**
 * REST 오류의 까닭 — `error.details.reason`. 글(`error.message`)은 한국어라, 화면은 이 코드로 제 언어의 글을 만든다.
 * 읽는 차례는 `details.reason` → `error.code` → `error.message` 다. `error.code` 는 갈래(401 이면 UNAUTHORIZED)라 까닭이 여럿일 수 있다.
 * 코드는 늘어난다 — 모르는 코드면 글을 보인다. 모델을 고르거나 쓸 수 없는 까닭은 `model-assignments` 에 따로 있다.
 */

/** 로그인 · 가입 · 비밀번호 */
export type AuthErrorReason =
  | "EMAIL_PASSWORD_REQUIRED"
  | "EMAIL_INVALID"
  | "EMAIL_ALREADY_REGISTERED"
  /** 비밀번호가 규칙에 맞지 않는다 — 어긴 규칙은 `rules`, 최소 길이는 `minLength` */
  | "PASSWORD_POLICY"
  /** 만 `minAge` 세 미만은 법정대리인의 이메일이 있어야 한다 */
  | "GUARDIAN_EMAIL_REQUIRED"
  /** 만 `minAge` 세부터 가입할 수 있다 — 보호자 확인 절차가 없는 소셜 가입 */
  | "MINIMUM_AGE_REQUIRED"
  | "REGISTRATION_FAILED"
  /** 이메일이나 비밀번호가 틀렸다 — 잠긴 계정도 같다(계정이 있는지 드러내지 않는다) */
  | "INVALID_CREDENTIALS"
  /** 비밀번호 변경에 현재 비밀번호와 새 비밀번호가 모두 있어야 한다 */
  | "PASSWORDS_REQUIRED"
  | "CURRENT_PASSWORD_INCORRECT";

export type ApiErrorReason =
  | AuthErrorReason
  /** 로그인하지 않았다 */
  | "AUTH_REQUIRED"
  /** API 키가 없거나 올바르지 않다. API 키의 코드 넷은 로컬 브리지가 연결을 닫는 사유(`api_key_invalid` 등)와 같은 이름이다 */
  | "API_KEY_INVALID"
  | "API_KEY_EXPIRED"
  | "API_KEY_INACTIVE"
  /** API 키 주인의 계정이 비활성이거나 없다 */
  | "ACCOUNT_DISABLED"
  /** API 키에 이 기능의 권한이 없다 — 필요한 권한은 `scope`(`*` 는 전체 권한) */
  | "API_KEY_SCOPE_REQUIRED"
  /** 이 사용자가 볼 수 없거나 할 수 없다 */
  | "ACCESS_DENIED"
  /** 요청의 값이 형식에 맞지 않는다 — 어느 값인지는 `fields` */
  | "INVALID_FIELDS"
  /** 기다리던 승인이 없다 — 이미 답했거나 시간이 지났다 */
  | "APPROVAL_NOT_FOUND"
  | "ORGANIZATION_NOT_FOUND"
  /** 작업이 이미 돌고 있거나 대기·승인 대기 중이다 */
  | "TASK_ALREADY_RUNNING"
  | "TASK_ALREADY_COMPLETED"
  /** 이어서 할 지점(체크포인트)이 남아 있지 않다 */
  | "TASK_NOT_RESUMABLE"
  /** 이 서버는 사용자 컴퓨터에서 작업을 돌리는 기능을 꺼 두었다 */
  | "LOCAL_EXECUTOR_DISABLED"
  /** 작업을 돌릴 사용자 컴퓨터가 연결돼 있지 않다 */
  | "LOCAL_DEVICE_NOT_CONNECTED"
  /** 작업에 보낸 지시가 아직 반영되지 않은 채 너무 많이 쌓였다 */
  | "TASK_INSTRUCTIONS_FULL"
  | "RESEARCH_SESSION_NOT_FOUND"
  | "RESEARCH_ALREADY_RUNNING"
  /** 짧은 동안 너무 자주 불렀다 — `retryAfter` 초 뒤에 풀린다 */
  | "TOO_MANY_REQUESTS"
  /** 하루 채팅 횟수(`limit`)를 다 썼다 — `retryAfter` 초 뒤에 풀린다 */
  | "DAILY_CHAT_LIMIT"
  | "SKILL_MONTHLY_LIMIT"
  /** 토큰이나 비용 한도를 다 썼다 — 어느 한도인지는 `quotaType`, 쓴 양은 `used`, 한도는 `limit` */
  | "QUOTA_EXCEEDED"
  /** 만들 수 있는 API 키의 수를 다 썼다 */
  | "API_KEY_LIMIT"
  /** 동시에 열 수 있는 실시간 화면의 수를 넘었다 */
  | "LIVE_VIEW_LIMIT";

export type PasswordRule = "length" | "uppercase" | "lowercase" | "digit" | "special";

/** 형식에 맞지 않는 값 하나 */
export interface InvalidField {
  /** 값의 자리(예: `email`, `items.0.name`). 요청 전체의 일이면 '' */
  field: string;
  /** 검증기(zod)의 코드 — `too_small`, `too_big`, `invalid_type`, `invalid_format`, `invalid_value` 등 */
  issue: string;
  minimum?: number;
  maximum?: number;
}

/** 다 쓴 한도 — `cost_monthly`·`org_cost_monthly` 의 `used`·`limit` 은 USD 의 백만분의 1, 나머지는 토큰이다. `both` 는 시간·주 한도를 모두 넘은 것 */
export type QuotaLimitType = "hourly" | "weekly" | "both" | "org_monthly" | "cost_monthly" | "org_cost_monthly";

export interface ApiErrorReasonDetails {
  reason: ApiErrorReason;
  /** 다시 해 볼 수 있을 때까지 남은 초 */
  retryAfter?: number;
  limit?: number;
  quotaType?: QuotaLimitType;
  used?: number;
  /** 한도를 늘려 달라는 승인 요청을 대신 올렸으면 그 id */
  approvalRequestId?: string;
  /** `API_KEY_SCOPE_REQUIRED` 가 요구하는 권한 */
  scope?: string;
  rules?: PasswordRule[];
  minLength?: number;
  minAge?: number;
  fields?: InvalidField[];
}

/** `MCP_CONNECT_FAILED`(MCP 서버에 연결하지 못함)의 `error.details` */
export interface McpConnectFailureDetails {
  /** 원인의 갈래(`auth_required`, `timeout`, `process_exited` 등) — MCP 서버 목록의 연결 오류 코드와 같다 */
  connectCode: string;
  /** 상대가 준 글(`error.message` 에 든 것과 같다). 준 것이 없으면 생략. 연결 전에 우리 서버의 설정이 잘못된 것을 알았으면 그 진단(한국어)이다 */
  detail?: string;
}

/** `MCP_CATALOG_INVALID`(카탈로그에 넣을 내용이 형식에 맞지 않음)의 `error.details` */
export interface McpCatalogInvalidDetails {
  /** 어느 값이 어떻게 틀렸는지 — 검증기의 글(규칙에 따라 한국어일 수 있다) */
  detail: string;
}
