/**
 * 확인 대화상자 — 브라우저 확인창(window.confirm) 대신 앱 대화상자로 묻는다. 화면 어디서든
 * `if (!(await confirmDialog({ message }))) return;` 로 부르고, 워크스페이스에 하나 놓인 `ConfirmHost` 가 받아 그린다
 * (토스트 `notify()`/`ToastHost` 와 같은 구조). 브라우저 창은 시안의 모습과 다르고 테마·언어를 따르지 않는다.
 *
 * 훅이 아니라 함수인 이유: 확인을 묻는 곳 중에는 이벤트 처리기 깊숙한 곳이 있다.
 * 동시에 여러 번 부르면 차례로 하나씩 묻는다(브라우저 확인창처럼 한 번에 하나).
 *
 * 호스트가 없으면(워크스페이스 밖 화면·호스트를 그리지 않은 시험) 브라우저 확인창으로 묻는다 — 조용히 true/false 가 되면
 * 지우기 같은 동작이 묻지 않고 실행되거나 아예 막히기 때문이다. 이 폴백이 웹 화면에 남은 유일한 브라우저 확인창이다
 * (가드 `tests/web/no-browser-confirm.test.ts`).
 */

/** danger — 지우기·제거·해제·초기화처럼 되돌리기 어려운 동작(확인 단추가 위험 색, 처음 포커스는 취소) */
export type ConfirmTone = "default" | "danger";

export interface ConfirmRequest {
  /** 머리글(선택) — 없으면 메시지가 대화상자의 이름이 된다 */
  title?: string;
  /** 묻는 말 — 줄바꿈(\n)은 그대로 보인다 */
  message: string;
  /** 확인 단추 글자 — 없으면 공용 "확인". 누른 단추의 글자(예: "삭제")를 넘기면 무엇을 확인하는지 분명해진다 */
  confirmLabel?: string;
  tone?: ConfirmTone;
}

type ConfirmListener = (request: ConfirmRequest) => Promise<boolean>;

let host: ConfirmListener | null = null;

/** 확인을 묻는다 — 확인이면 true, 취소·Esc·바깥 클릭·화면 이동이면 false */
export function confirmDialog(request: ConfirmRequest): Promise<boolean> {
  if (host) return host(request);
  return Promise.resolve(browserConfirm(request));
}

/** 호스트가 없을 때 — 종전과 같은 브라우저 확인창(서버 렌더처럼 창이 없으면 묻지 못하므로 false) */
function browserConfirm({ title, message }: ConfirmRequest): boolean {
  const ask = typeof window === "undefined" ? undefined : window.confirm;
  if (typeof ask !== "function") return false;
  return ask.call(window, title ? `${title}\n\n${message}` : message);
}

/** ConfirmHost 가 자신을 등록한다 — 돌려받은 함수로 해제 */
export function connectConfirmHost(listener: ConfirmListener): () => void {
  host = listener;
  return () => {
    if (host === listener) host = null;
  };
}
