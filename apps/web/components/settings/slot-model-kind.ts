import type { ModelSlotInfo } from "@openmake/shared-types";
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

/**
 * 서버가 모르는 갈래(rerank 등)라 어느 자리에 골라도 저장이 거절되는 모델인가. 목록에는 까닭과 함께 보이되 고를 수 없게 한다.
 * 꺼 둠·응답 없음 같은 다른 까닭은 서버가 저장을 받으므로(나중에 살아나면 그대로 쓰인다) 막지 않는다. 옛 서버는 까닭의 코드를 주지 않아 전처럼 고를 수 있다.
 */
export const isUnassignable = ({ available, unavailableCode }: Pick<ModelEntry, "available" | "unavailableCode">): boolean =>
  available === false && unavailableCode === "unsupported_kind";
