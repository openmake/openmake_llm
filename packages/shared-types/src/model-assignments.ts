/**
 * 모델 배정 API 계약 (2026-09-24) — 역할별·기능별 모델을 합친 슬롯 단위 배정.
 * 사용자: GET/PUT/DELETE /api/users/me/model-assignments[/:slot] · 관리자 전역: /api/admin/model-assignments[/:slot].
 * 응답은 공통 `{ success, data }` 봉투 안의 data 모양이다.
 */

export type ModelSlotGroup = "agents" | "quality" | "multimodal";
export type ModelSlotKind = "text" | "modality";

export interface ModelSlotInfo {
  id: string;
  group: ModelSlotGroup;
  /** text = 채팅 가능 모델에서 고른다 · modality = 전체 모델 목록 */
  kind: ModelSlotKind;
  /** 이 슬롯을 읽는 기존 역할·기능(표시·안내용) */
  roles: string[];
  capabilities: string[];
  /** 저장 가능한 파라미터 키(예: temperature, dimensions) — 없으면 빈 배열 */
  paramKeys: string[];
  /** 실행 가능 여부 — 어댑터가 없는 기능이거나 소유 add-on 이 꺼져 있으면 false */
  available: boolean;
}

export interface ModelSlotAssignment {
  slot: string;
  fullId: string;
  params: Record<string, unknown>;
  updatedAt: string;
}

/**
 * 임베딩 모델(text.embed)의 최근 상태. 답한 서버 프로세스의 메모리 값이라 재시작하면 unknown 부터다.
 * - unknown: 부른 적이 없다(또는 최근 24시간 동안) · ok: 마지막 호출이 성공했다
 * - blocked: 사용자가 고쳐야 풀린다(키 거절·403·404) · resting: 저절로 풀릴 수 있다(429·답 없음·그 밖의 실패)
 * - filling: 도구 목록을 뒤에서 채우는 중
 * - budget_exhausted: 오늘 남은 호출로 목록을 다 채울 수 없다 · too_large: 목록이 서버의 하루 한도나 캐시 상한보다 크다
 */
export type EmbedModelState =
  "unknown" | "ok" | "blocked" | "resting" | "filling" | "budget_exhausted" | "too_large";

export type EmbedModelProblemReason =
  "key_rejected" | "forbidden" | "not_found" | "rate_limited" | "timeout" | "upstream_error";

export interface EmbedModelStatus {
  state: EmbedModelState;
  /** blocked·resting 일 때만 */
  reason: EmbedModelProblemReason | null;
  /** blocked·resting 은 마지막 성공 뒤 처음 실패한 때, filling 은 채우기 시작한 때(ISO) */
  since: string | null;
  /** 이때까지 부르지 않는다(ISO, 늘 앞으로 올 시각) — blocked·resting 에서 null 이면 다음에 쓸 때 다시 부른다. budget_exhausted 는 예산이 새로 시작하는 때 */
  until: string | null;
  /** 마지막으로 도구를 고를 때 본 목록 가운데 임베딩한 수 — 최근 24시간 동안 고른 적이 없으면 null */
  fill: { done: number; total: number } | null;
  /** 도구 목록을 채우는 데 쓴 호출(첫 호출부터 24시간) — fill 이 없거나, 서버가 가진 모델이라 하루 한도가 없으면 null */
  budget: { used: number; limit: number } | null;
}

/**
 * 모델을 정하지 못하거나 쓸 수 없는 까닭 — 실효(`ModelSlotEffective.code`)와 배정 거절(`ModelAssignmentRefusal.reason`)이 같은 이름을 쓴다.
 * 서버의 글(`error`·`message`)은 한국어뿐이라, 화면은 이 코드와 `ModelSlotErrorParams` 로 제 언어의 글을 만들고 모르는 코드일 때만 서버의 글을 보인다.
 */
export type ModelSlotErrorCode =
  /** 배정이 없다 */
  | "CAPABILITY_UNASSIGNED"
  /** 관리자가 이 기능을 꺼 두었다 — 배정해도 돌지 않는다 */
  | "CAPABILITY_DISABLED"
  /** 서버가 모르는 제공자이거나 모델 id 를 읽을 수 없다 */
  | "CAPABILITY_PROVIDER_UNKNOWN"
  /** 이 서버가 그 제공자를 부르지 못한다 — `oauth` 면 OAuth 연결이라서다 */
  | "CAPABILITY_PROVIDER_NOT_GATEWAY"
  | "CAPABILITY_KEY_MISSING"
  | "CAPABILITY_KEY_INACTIVE"
  /** 서버 공용 키의 하루·한 달 토큰 상한을 다 썼다 */
  | "CAPABILITY_KEY_BUDGET"
  /** 배정을 읽지 못했다 — 잠시 뒤 다시 하면 될 수 있다 */
  | "CAPABILITY_LOOKUP_FAILED"
  /** 이 제공자나 모델은 그 기능·자리에 쓸 수 없다 */
  | "CAPABILITY_UNSUPPORTED"
  /** 키에 사용자 지정 주소가 있어 게이트웨이로 부를 수 없다 */
  | "CAPABILITY_CUSTOM_ENDPOINT";

/** 까닭의 글에 넣을 값 — 모르거나 필요 없는 것은 생략한다 */
export interface ModelSlotErrorParams {
  /** 제공자 id(예: openrouter) */
  provider?: string;
  /** 문제가 된 키의 주인 — user 는 본인의 키, server 는 관리자가 고치는 서버 공용 키 */
  keyOwner?: "user" | "server";
  /** CAPABILITY_PROVIDER_NOT_GATEWAY 가 OAuth 연결 때문일 때만 true — API 키로 등록하면 풀린다 */
  oauth?: true;
}

/** 서버 모델의 갈래 — 대화 · 임베딩 · 기능 전용(음악·이미지 등) */
export type ServerModelKind = "chat" | "embedding" | "capability";

export type ModelAssignmentRefusalReason =
  | ModelSlotErrorCode
  /** 서버 모델의 갈래(`modelKind`)가 자리가 받는 갈래(`acceptedKinds`)가 아니다 */
  | "MODEL_KIND_MISMATCH"
  /** 모델 id 가 비었거나 읽을 수 없다 */
  | "MODEL_ID_INVALID"
  /** 서버(게이트웨이)에 없는 서버 모델이다 */
  | "MODEL_NOT_SERVED"
  /** 확인 호출에 `timeoutSeconds` 안에 답하지 않았다 */
  | "MODEL_TIMEOUT"
  /** 확인 호출이 실패했다 — 이 키로는 쓸 수 없다 */
  | "MODEL_CALL_FAILED"
  /** 도구가 필요한 자리인데 이 키·경로에서 도구 호출을 받지 않는다 */
  | "TOOLS_UNSUPPORTED";

/** PUT 이 `ASSIGNMENT_INVALID`·`MODEL_KIND_MISMATCH` 로 거절할 때의 `error.details` — 옛 역할·기능 배정 API 의 400 에도 같은 모양으로 싣는다 */
export interface ModelAssignmentRefusal extends ModelSlotErrorParams {
  reason: ModelAssignmentRefusalReason;
  timeoutSeconds?: number;
  /** MODEL_CALL_FAILED 에만 — 공급자가 준 글(자격증명은 가림). 준 것이 없으면 생략 */
  detail?: string;
  /** MODEL_KIND_MISMATCH 에만 */
  acceptedKinds?: ServerModelKind[];
  modelKind?: ServerModelKind;
}

export interface ModelSlotEffective {
  slot: string;
  /** 지금 실제로 쓰이는 모델 — 해석 실패면 null */
  fullId: string | null;
  source: "user" | "global" | "default" | "none";
  /** 모델을 정하지 못한 까닭의 한국어 글 — 옛 화면용. 있으면 code 도 있다 */
  error?: string;
  code?: ModelSlotErrorCode;
  errorParams?: ModelSlotErrorParams;
  /** actor-byok — 외부 모델을 실행하는 사용자 본인의 키로 돌린다(사용자 문맥 없는 관리자 전역 화면에서 키 검사 없이 배정만 보인다). 생략 = 사용자 키가 필요 없음(서버 모델·서버 공용 키) */
  keyPolicy?: "actor-byok";
  /** text.embed 슬롯의 개인 화면에만 — 생략 = 옛 서버·관리자 전역 화면·모델을 정하지 못함 */
  status?: EmbedModelStatus;
}

/** GET 응답 — slots 는 화면 순서 */
export interface ModelAssignmentsResponse {
  slots: ModelSlotInfo[];
  assignments: ModelSlotAssignment[];
  effective: ModelSlotEffective[];
}

/** PUT 입력 */
export interface ModelAssignmentInput {
  model: string;
  params?: Record<string, unknown>;
}
