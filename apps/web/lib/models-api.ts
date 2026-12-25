import type { DefaultModelSelection } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import type { ModelAvailability } from "@/lib/model-unavailable";

/** /api/models 의 모델 1건 (로컬 vLLM 또는 등록된 외부 LLM provider). */
export interface ModelEntry extends ModelAvailability {
  name: string;
  modelId: string;
  description?: string;
  provider: string; // 'local-llm' | providerId(외부, 예: 'openrouter')
  isFree?: boolean;
  /** 채팅에 쓸 수 있다(`chatOnly=1` 이 남기는 모델) — 옛 서버에는 없다 */
  chatCapable?: boolean;
  /** 대화형 자리에 배정할 수 있다(`usableOnly=1` 이 남기는 모델) — 옛 서버에는 없다 */
  roleAssignable?: boolean;
  available?: boolean;
  capabilities?: Record<string, unknown>;
  /** 서버 모델(local-llm)의 갈래 — capability 는 음악·이미지 등 기능 전용. 외부 모델과 옛 서버에는 없다(모른다) */
  kind?: "chat" | "embedding" | "capability";
}

export interface ModelsPayload {
  defaultModel: string;
  models: ModelEntry[];
  /** 기능별 배정 `image.generate` 의 해석 결과(fullId). 채팅 모델 아님. 미배정·해석 실패 시 null. */
  imageModel?: string | null;
  /**
   * 저장된 기본 모델 판정(서버) — 컴포저가 이 `effective` 를 store 에 적용한다(lib/default-model-sync).
   * 로그인 사용자의 선호·키 조회 실패면 null, 구 API 면 없음 — 둘 다 store 유지.
   */
  defaultModelSelection?: DefaultModelSelection | null;
}

/**
 * GET /api/models — 로컬 vLLM 모델 + 인증 사용자가 등록한 외부 LLM(OpenRouter 등 openai-compatible)
 * provider 의 모델을 합산한 통합 목록.
 */
export async function fetchModels(opts?: { usableOnly?: boolean; chatOnly?: boolean; basic?: boolean }): Promise<ModelsPayload> {
  // usableOnly: 채팅 불가(임베딩/이미지)·20B 이하 제외 — 역할/에이전트 모델 배정 드롭다운.
  // chatOnly:   채팅 불가만 제외 — 컴포저·설정의 기본 모델 선택(소형 외부 모델도 선택 가능해야 함).
  // basic:      모두 받되 고르는 화면이 쓰지 않는 필드(설명·능력·가격)를 뺀다.
  const qs = opts?.usableOnly ? "?usableOnly=1" : opts?.chatOnly ? "?chatOnly=1" : opts?.basic ? "?fields=basic" : "";
  const res = await ApiClient.get<{ success: boolean; data: ModelsPayload }>(
    `/api/models${qs}`,
  );
  return { ...res?.data, defaultModel: res?.data?.defaultModel ?? "", models: res?.data?.models ?? [] };
}
