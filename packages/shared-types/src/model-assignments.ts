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

export interface ModelSlotEffective {
  slot: string;
  /** 지금 실제로 쓰이는 모델 — 해석 실패면 null */
  fullId: string | null;
  source: "user" | "global" | "default" | "none";
  error?: string;
  code?: string;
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
