/**
 * 답 생성 중단 요청 — 입력창 밖(좁은 화면의 아티팩트 시트 머리 등)에서 입력창 "중단"과 같은 동작을 부른다.
 * 소켓은 `useChatSocket` 하나가 갖고 있어(두 번 부르면 소켓이 둘) 직접 부르지 않고 window 이벤트로 넘긴다 —
 * 소켓 훅이 구독해 자기 `abort()` 를 부른다(lib/agent-task-change.ts 와 같은 느슨한 연결).
 */
export const GENERATION_STOP_EVENT = "omk:generation-stop";

export function requestGenerationStop(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(GENERATION_STOP_EVENT));
}

/** 구독 — 반환값으로 해제(useEffect cleanup 에 그대로 돌려준다) */
export function onGenerationStopRequest(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = () => handler();
  window.addEventListener(GENERATION_STOP_EVENT, listener);
  return () => window.removeEventListener(GENERATION_STOP_EVENT, listener);
}
