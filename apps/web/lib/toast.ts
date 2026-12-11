/**
 * 토스트 알림 — 시안 v2 "window.alert → Toast(useToast)". 화면 어디서든 `notify()` 로 띄우고,
 * 워크스페이스에 하나 놓인 `ToastHost`(Astryx ToastViewport)가 받아 그린다.
 *
 * 훅이 아니라 함수인 이유: 알림을 내는 곳 중에는 이벤트 처리기 깊숙한 곳·컴포넌트 밖의 모듈이 있다.
 * 호스트가 없으면(워크스페이스 밖 화면·호스트를 그리지 않은 시험) 알림은 버려진다 — 확인창(confirm)은 바꾸지 않는다.
 */
import { BROWSER_NETWORK_FAILURE_MESSAGES } from "@/lib/constants/network-failure";

export interface ToastAction {
  /** 단추 글자(예: "되돌리기") */
  label: string;
  /** 누르면 실행하고 토스트를 닫는다 */
  onAction: () => void;
}

export interface ToastRequest {
  /** 첫 줄 — 무엇이 일어났는지 */
  message: string;
  /** 둘째 줄 — 실패 원인 등(선택) */
  detail?: string;
  /** success·info 는 잠시 뒤 사라지고, error 는 닫을 때까지 남는다(Astryx 기본) */
  tone?: "success" | "info" | "error";
  action?: ToastAction;
  /** 같은 id 의 토스트는 새로 쌓지 않고 바꿔 쓴다 */
  id?: string;
}

type ToastListener = (request: ToastRequest) => void;

let host: ToastListener | null = null;

/** 토스트를 띄운다 */
export function notify(request: ToastRequest): void {
  host?.(request);
}

/** ToastHost 가 자신을 등록한다 — 돌려받은 함수로 해제 */
export function connectToastHost(listener: ToastListener): () => void {
  host = listener;
  return () => {
    if (host === listener) host = null;
  };
}

/** 원문 바로 앞 글자가 낱말의 일부인지 — 원문이 서버 문장의 한 조각일 때는 바꾸지 않는다 */
const WORD_CHAR_AT_END = /[\p{L}\p{N}]$/u;

/**
 * 글 끝의 브라우저 네트워크 실패 원문(`BROWSER_NETWORK_FAILURE_MESSAGES`)을 `localized` 로 바꾼다.
 * 원문이 글 전체이거나(둘째 줄 `detail: e.message`) 구분 기호 뒤의 끝일 때만(`t("…", { error: e.message })` —
 * 5개 언어 문구가 모두 "…: {error}" 처럼 끝에 원인을 둔다) 바꾸고, 그 밖의 글은 그대로 둔다.
 */
function replaceBrowserNetworkFailure(text: string, localized: string): string {
  for (const raw of BROWSER_NETWORK_FAILURE_MESSAGES) {
    if (!text.endsWith(raw)) continue;
    const head = text.slice(0, text.length - raw.length);
    if (!WORD_CHAR_AT_END.test(head)) return head + localized;
  }
  return text;
}

/**
 * 서버에 닿지 못한 요청의 토스트 — 브라우저 원문("Failed to fetch"·"Load failed"…)은 사용자가 할 일을 알려 주지 않아
 * 화면 언어의 안내로 바꾼다. 알림을 내는 곳(Base·add-on)마다 고치지 않고 모든 토스트가 지나는 ToastHost 한 곳에서 부른다.
 * 서버가 준 오류 문구와 요청 중단(AbortError)의 원문은 목록에 없어 그대로다.
 */
export function localizeNetworkFailure(request: ToastRequest, localized: string): ToastRequest {
  const replace = (text: string) => replaceBrowserNetworkFailure(text, localized);
  return { ...request, message: replace(request.message), ...(request.detail === undefined ? {} : { detail: replace(request.detail) }) };
}
