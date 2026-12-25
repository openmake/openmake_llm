import type { ModelSlotInfo } from "@openmake/shared-types";
import { apiErrorCode } from "@/lib/error-text";
import type { ModelEntry } from "@/lib/models-api";
import { EMBED_SLOT_ID } from "./model-assignments-constants";

/** 결과물을 만들어 내는 자리 — 채팅 모델로는 돌지 않는다 */
const GENERATIVE_SLOTS: ReadonlySet<string> = new Set(["image.generate", "image.edit", "music.generate", "video.generate", "audio.speech"]);

/**
 * 이 자리에서 고를 수 있는 갈래인가 — 서버가 저장할 때 보는 것(`config/model-slots` 의 `slotKindMismatch`)과 같은 규칙이다.
 * 갈래를 모르면 거르지 않는다. 다만 임베딩 자리는 갈래를 모르는 서버 모델을 서버가 거절한다. capability 는 어느 기능인지까지는 알려 주지 않아, 음악 모델이 이미지 자리에도 남는다.
 */
export function fitsSlot(slot: Pick<ModelSlotInfo, "id" | "kind">, { kind, provider }: Pick<ModelEntry, "kind" | "provider">): boolean {
  if (!kind) return slot.id !== EMBED_SLOT_ID || provider !== "local-llm";
  if (slot.id === EMBED_SLOT_ID) return kind === "embedding";
  if (kind === "embedding") return false;
  if (slot.kind === "text") return kind === "chat";
  return kind !== "chat" || !GENERATIVE_SLOTS.has(slot.id);
}

/** 서버가 갈래 때문에 저장을 거절했는가 — 갈래를 모르고 고른 때에 생긴다 */
export const isKindMismatch = (e: unknown): boolean => apiErrorCode(e) === "MODEL_KIND_MISMATCH";
