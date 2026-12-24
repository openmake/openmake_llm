import type { ChatRole, WsChatRequest } from "@openmake/shared-types";

/** 요청 하나(현재 턴 + history)의 이미지 상한 — 서버 FILE_ATTACH_LIMITS.MAX_IMAGES 기본값과 같은 값(서버가 다시 검증) */
export const CHAT_MAX_IMAGES = 20;

type WireHistory = NonNullable<WsChatRequest["history"]>;

/** 서버가 돌려준 저장 이미지 경로 — 다시 연 대화의 메시지 이미지(서버 data/message-image-refs 의 경로와 같은 모양) */
const STORED_IMAGE_PATH = /^\/api\/chat\/sessions\/[^/?#]+\/messages\/\d+\/images\/\d+$/;

/**
 * 이번 브라우저에서 붙인 이미지(data URL)만 — 다시 생성(regenerate)의 현재 턴처럼 서버가 경로를 다시 읽지 않는 자리에 쓴다.
 */
export function inlineImages(images: readonly string[] | undefined): string[] | undefined {
  if (!images) return undefined;
  const inline = images.filter((src) => src.startsWith("data:"));
  return inline.length > 0 ? inline : undefined;
}

/**
 * history 로 다시 실을 이미지 — 이번 브라우저에서 붙인 data URL 과 다시 연 대화의 저장 이미지 경로(`/api/chat/sessions/…/images/n`).
 * 경로는 서버가 요청 세션의 것만 저장 파일에서 읽어 모델에 싣는다(이미지 총량 상한 안에서, 다른 세션 경로는 버린다).
 */
export function historyImages(images: readonly string[] | undefined): string[] | undefined {
  if (!images) return undefined;
  const wire = images.filter((src) => src.startsWith("data:") || STORED_IMAGE_PATH.test(src));
  return wire.length > 0 ? wire : undefined;
}

/**
 * 채팅 기록을 WS history 로 바꾼다(멀티턴 vision). 표시 전용 안내(notice)는 뺀다.
 * 이미지는 최신 메시지부터 남은 예산 안에서 메시지 단위로 통째로 싣고, 넘치는 오래된 메시지는 이미지 없이 보낸다.
 * 다시 연 대화의 이미지(저장 경로)도 싣고 예산을 쓴다(`historyImages`) — 서버가 모델 상한에 맞춰 다시 줄인다.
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
    const images = historyImages(m.images);
    // 본문 없이 중단된 답(생각만 남은 답) — 빈 답을 모델에 다시 보내지 않는다
    if (m.role === "assistant" && !m.content.trim() && !images) continue;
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
