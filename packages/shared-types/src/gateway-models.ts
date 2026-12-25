/**
 * 서버 모델의 가용성과 게이트웨이 상태 — `GET /api/admin/gateway/models` 의 응답과, 모델 목록(`GET /api/models`)도 쓰는 코드.
 * 사유의 글(`unavailableReason`, `reason`)은 한국어이거나 게이트웨이의 원문이라, 화면은 코드로 제 언어의 글을 만들고 모르는 코드면 글을 보인다.
 */

/**
 * disabled: 운영자가 껐다 · license: 가중치의 라이선스가 막는다 · not_served: 게이트웨이에 없다 · unreachable: 불러 봤지만 답하지 않았다(저절로 풀릴 수 있다) ·
 * unsupported_kind: 서버가 모르는 갈래(rerank 등)라 어느 자리에도 배정할 수 없다(모델 목록에만 쓴다)
 */
export type LocalModelUnavailableCode = "disabled" | "license" | "not_served" | "unreachable" | "unsupported_kind";

/** timeout: 제때 답하지 않았다 · http_error: 오류 상태로 답했다(httpStatus) · bad_response: 읽을 수 없는 답이다 · unreachable: 연결하지 못했다 */
export type GatewayFailureCode = "timeout" | "http_error" | "bad_response" | "unreachable";

export interface GatewayModelStatus {
  name: string;
  /** litellm_params.model — 업스트림 모델(`hosted_vllm/…`, `openrouter/*` 등) */
  upstream: string | null;
  mode: string | null;
  /** provider prefix 없는 이름 = 서버 모델 라우트 */
  local: boolean;
  /** 서버 모델 카탈로그의 프로브 결과 — 카탈로그에 없으면 null */
  available: boolean | null;
  unavailableReason: string | null;
  /** available 이 false 일 때만 */
  unavailableCode: LocalModelUnavailableCode | null;
  isDefault: boolean;
}

export type GatewayModelsPayload = { defaultModel: string; models: GatewayModelStatus[] } & (
  | { ok: true }
  | { ok: false; reason: string; reasonCode: GatewayFailureCode; httpStatus?: number }
);
