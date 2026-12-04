import type { ChatRole, WsChatRequest } from "@openmake/shared-types";

/** 요청 하나(현재 턴 + history)의 이미지 상한 — 서버 FILE_ATTACH_LIMITS.MAX_IMAGES 기본값과 같은 값(서버가 다시 검증) */
export const CHAT_MAX_IMAGES = 20;

type WireHistory = NonNullable<WsChatRequest["history"]>;

/**
 * 요청에 다시 실을 수 있는 이미지 — 이번 브라우저에서 붙인 data URL 만.
 * 다시 연 대화의 이미지는 서버가 돌려준 같은 출처 경로(`/api/chat/sessions/…/images/n`, 말풍선 표시용)라 모델에 다시 싣지 않는다 —
 * 종전에도 다시 연 대화에는 이미지가 없어 이력으로 나가지 않았다(서버도 그 경로를 버린다).
 */
export function inlineImages(images: readonly string[] | undefined): string[] | undefined {
  if (!images) return undefined;
  const inline = images.filter((src) => src.startsWith("data:"));
  return inline.length > 0 ? inline : undefined;
}

/**
 * 채팅 기록을 WS history 로 바꾼다(멀티턴 vision). 표시 전용 안내(notice)는 뺀다.
 * 이미지는 최신 메시지부터 남은 예산 안에서 메시지 단위로 통째로 싣고, 넘치는 오래된 메시지는 이미지 없이 보낸다.
 * 다시 연 대화의 이미지(같은 출처 경로)는 싣지 않는다(`inlineImages`).
 */
export function toWireHistory(
  history: ReadonlyArray<{ role: ChatRole; content: string; images?: string[]; notice?: boolean }>,
  currentImages: number,
  maxImages = CHAT_MAX_IMAGES,
): WireHistory {
  let budget = Math.max(0, maxImages - currentImages);
  const out: WireHistory = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.notice) continue;
    const images = inlineImages(m.images);
    const n = images?.length ?? 0;
    if (n > 0 && n <= budget) {
      budget -= n;
      out.push({ role: m.role, content: m.content, images });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out.reverse();
}
