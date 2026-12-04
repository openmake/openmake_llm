/**
 * 보내지 못한 메시지를 입력창에 되돌릴 때의 병합 규칙 — 채팅 소켓이 열리기를 기다리다 보내지 않고 끝나면(use-chat-socket
 * WS_SEND_WAIT_MS 시간 초과·그 사이 중단·다른 대화로 전환) 컴포저가 보낸 본문·첨부를 입력창에 되돌린다. 기다리는 동안 사용자가 입력창에 새로 쓴 글·붙인 첨부는 지우지 않는다.
 * 순수 함수 — 상태는 컴포저가 쥐고, 되돌릴 시점은 use-chat-socket 이 정한다.
 */

/** 되돌린 본문과 그 사이 새로 쓴 글 사이 — 두 글이 한 문단으로 붙지 않게 빈 줄을 둔다. */
export const RESTORED_TEXT_SEPARATOR = "\n\n";

/**
 * 본문 — 입력창이 비었으면 되돌린 본문, 같은 글이면 입력창 그대로, 다르면 되돌린 본문(먼저 쓴 것) 뒤에 빈 줄을 두고 새 글을 잇는다.
 */
export function mergeRestoredText(restored: string, current: string): string {
  const r = restored.trim();
  const c = current.trim();
  if (!r || c === r) return current;
  if (!c) return restored;
  return `${restored}${RESTORED_TEXT_SEPARATOR}${current}`;
}

/**
 * 첨부 — 되돌린 첨부 뒤에 그 사이 새로 붙인 첨부를 잇는다(같은 id 는 한 번만).
 * 개수 상한으로 자르지 않는다 — 무엇을 뺄지는 사용자가 고르고, 넘친 채 보내면 서버가 거절해 알린다.
 */
export function mergeRestoredAttachments<T extends { id: string }>(restored: readonly T[], current: readonly T[]): T[] {
  const ids = new Set(restored.map((a) => a.id));
  return [...restored, ...current.filter((a) => !ids.has(a.id))];
}
