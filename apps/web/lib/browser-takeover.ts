/**
 * 브라우저 넘겨받기(Take control) 보조 — 스크린샷 위의 클릭·키 입력을 세션 명령으로 바꾸고(백엔드 browserSessionInputSchema 와 짝),
 * 공유 샌드박스 브라우저 1단계 계약(@openmake/shared-types browser-session)의 제어 상태·돌려주기 결과를 화면이 할 일로 바꾼다.
 * 순수 함수(+ 같은 탭 안의 작은 기억·알림) — 전송은 components/agent-tasks/browser-takeover* 가 한다.
 */
import type { BrowserControl, BrowserReleaseResult } from "@openmake/shared-types";

/** 세션 API 기준 경로 — `/api/agent-tasks/:taskId/browser-session`. */
export function browserSessionPath(taskId: string): string {
  return `/api/agent-tasks/${encodeURIComponent(taskId)}/browser-session`;
}

const KNOWN_CONTROLS: ReadonlySet<string> = new Set<BrowserControl>(["none", "agent", "handing_over", "user"]);

/**
 * 응답의 제어 상태. 화면은 `active` 가 아니라 이것으로 분기한다 — 202(handing_over) 뒤의 `active:false` 는 끝난 것이 아니다.
 * 모르는 값·필드 없음은 세션 없음(none)으로 읽는다.
 */
export function sessionControl(data: { control?: unknown } | null | undefined): BrowserControl {
  const value = data?.control;
  return typeof value === "string" && KNOWN_CONTROLS.has(value) ? (value as BrowserControl) : "none";
}

/** 넘겨받기 창을 열어 둘 제어 상태인가 — 인계 대기 중이거나 사용자가 조작 중. */
export function isTakeoverOpenControl(control: BrowserControl): control is "handing_over" | "user" {
  return control === "handing_over" || control === "user";
}

/** 돌려주기 뒤 화면에 남길 안내 — 문구 키와 같다(agentTasks.takeover.*). */
export type ReleaseNotice = "released" | "cancelled" | "answered" | "alreadyAnswered" | "expired" | "notAnswered" | "ended";

export type ReleaseOutcome = { kind: "closed"; notice: ReleaseNotice } | { kind: "answerFailed" };

const ANSWER_NOTICE: Readonly<Record<"answered" | "already_answered" | "expired", ReleaseNotice>> = {
  answered: "answered",
  already_answered: "alreadyAnswered",
  expired: "expired",
};

/**
 * 돌려주기(`POST …/release`) 응답 → 화면이 할 일.
 * - `answer:'failed'` 만 창에 남는다 — 반환은 끝났고 답 저장만 실패했으니 "반환 완료, 답변 미완료"와 다시 보내기를 보인다.
 * - 이미 답한 질문·만료된 질문은 서로 다른 안내로 닫는다.
 * - 답을 실어 보냈는데 `none` 이 오면(인계 대기 중이었다 — 서버는 이때 답하지 않는다) 답하지 못했다고 알린다.
 * - `cancelling` 은 인계 대기 중 취소로 보낸 요청이다(서버는 `released:true, answer:'none'`).
 */
export function releaseOutcome(result: BrowserReleaseResult, ctx: { cancelling: boolean; answering: boolean }): ReleaseOutcome {
  if (result.answer === "failed") return { kind: "answerFailed" };
  if (result.answer !== "none") return { kind: "closed", notice: ANSWER_NOTICE[result.answer] };
  if (ctx.answering) return { kind: "closed", notice: "notAnswered" };
  if (!result.released) return { kind: "closed", notice: "ended" };
  return { kind: "closed", notice: ctx.cancelling ? "cancelled" : "released" };
}

/** "완료하고 돌려주기"의 답 — 글 칸은 선택이라 비우면 로케일 기본 문장을 보낸다. */
export function handoffAnswerText(input: string, fallback: string): string {
  return input.trim() || fallback;
}

/**
 * 질문 카드에서 연 넘겨받기 — 같은 탭에서 창을 숨겼다가 작업 상세의 "넘겨받은 브라우저 열기"로 다시 열어도
 * "완료하고 돌려주기"가 남도록 그 질문을 세대와 함께 기억한다. 세대가 다르면(다시 넘겨받았다) 쓰지 않는다.
 * 답은 화면이 연 그 질문에만 보낸다(설계 D4).
 */
export interface HandoffOrigin { approvalId: string; epoch: number; question?: string }
const handoffOrigins = new Map<string, HandoffOrigin>();

export function rememberHandoffOrigin(taskId: string, origin: HandoffOrigin): void {
  handoffOrigins.set(taskId, origin);
}

export function handoffOriginFor(taskId: string, epoch: number): HandoffOrigin | undefined {
  const origin = handoffOrigins.get(taskId);
  return origin && origin.epoch === epoch ? origin : undefined;
}

export function forgetHandoffOrigin(taskId: string): void {
  handoffOrigins.delete(taskId);
}

/** 넘겨받기 상태가 바뀌었음을 같은 탭의 다른 진입점(작업 상세 옆 카드·질문 카드)에 알린다 — 받은 쪽은 서버에 다시 묻는다. */
export const BROWSER_SESSION_CHANGED_EVENT = "omk:browser-session-changed";

export function announceBrowserSessionChange(taskId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<string>(BROWSER_SESSION_CHANGED_EVENT, { detail: taskId }));
}

/** 구독 — 반환값으로 해제(useEffect cleanup 에 그대로 돌려준다) */
export function onBrowserSessionChange(handler: (taskId: string) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (e: Event) => handler((e as CustomEvent<string>).detail);
  window.addEventListener(BROWSER_SESSION_CHANGED_EVENT, listener);
  return () => window.removeEventListener(BROWSER_SESSION_CHANGED_EVENT, listener);
}

export type TakeoverKeyInput = { op: "type"; text: string } | { op: "key"; key: string };

/** 세션 입력 명령 — 백엔드 browserSessionInputSchema 와 짝(보낼 때 세대 epoch 를 더한다). */
export type TakeoverSessionInput =
  | { op: "click"; x: number; y: number }
  | { op: "type"; text: string }
  | { op: "key"; key: string }
  | { op: "scroll"; dy: number }
  | { op: "goto"; url: string }
  | { op: "back" };

/**
 * 입력 줄에서 기다리는 입력과 새 입력을 하나로 합친다 — 이어 친 글자, 이어 굴린 스크롤.
 * 한 번에 보내는 상한(글자 수·스크롤 px)을 넘으면 합치지 않는다(null). 그 밖의 명령은 순서 그대로 따로 보낸다.
 */
export function mergeTakeoverInputs(
  last: TakeoverSessionInput,
  next: TakeoverSessionInput,
  limits: { typeMaxChars: number; scrollMaxPx: number },
): TakeoverSessionInput | null {
  if (last.op === "type" && next.op === "type") {
    const text = last.text + next.text;
    return text.length <= limits.typeMaxChars ? { op: "type", text } : null;
  }
  if (last.op === "scroll" && next.op === "scroll") {
    const dy = last.dy + next.dy;
    return Math.abs(dy) <= limits.scrollMaxPx ? { op: "scroll", dy } : null;
  }
  return null;
}

/** 그대로 전달하는 특수 키(Playwright 키 이름과 같다). */
const SPECIAL_KEYS: ReadonlySet<string> = new Set([
  "Enter", "Backspace", "Tab", "Escape", "Delete",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown",
]);

/** 줄여서 보여 준 스크린샷 위의 클릭 위치 → 원래 화면(스크린샷 원본 크기) 좌표. 화면이 아직 없으면 null. */
export function toViewportPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  natural: { width: number; height: number },
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0 || natural.width <= 0 || natural.height <= 0) return null;
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, Math.round(v)));
  return {
    x: clamp(((clientX - rect.left) / rect.width) * natural.width, natural.width),
    y: clamp(((clientY - rect.top) / rect.height) * natural.height, natural.height),
  };
}

/**
 * 키 입력 → 세션 명령. 보내지 않을 것은 null — 한글 등 조합 중인 입력(조합이 끝난 글은 텍스트 입력란으로 보낸다),
 * 수식 키 단독, 목록에 없는 키.
 */
export function keyToInput(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean }): TakeoverKeyInput | null {
  if (e.isComposing || e.key === "Process") return null;
  if (SPECIAL_KEYS.has(e.key)) return { op: "key", key: e.key };
  if (e.key.length !== 1) return null;
  if (e.ctrlKey || e.metaKey) {
    // 세션은 리눅스 브라우저다 — Cmd 도 Control 로 보낸다. 조합은 영숫자만.
    return /^[A-Za-z0-9]$/.test(e.key) ? { op: "key", key: `Control+${e.key.toLowerCase()}` } : null;
  }
  return { op: "type", text: e.key };
}

export type TakeoverInputErrorKind = "blocked" | "unresolved" | "timeout" | "unknown";

/**
 * 조작 실패 사유(Playwright 오류 원문) → 화면에 보여 줄 실패 종류. 대소문자 무관, 부분 일치. 앞에 있는 종류가 먼저 맞는다.
 * blocked — egress 프록시가 연결을 거절했다(허용 목록 밖 도메인).
 */
export function classifyInputError(raw: string): TakeoverInputErrorKind {
  const INPUT_ERROR_PATTERNS: ReadonlyArray<readonly [Exclude<TakeoverInputErrorKind, "unknown">, readonly string[]]> = [
    ["blocked", ["ERR_TUNNEL_CONNECTION_FAILED", "ERR_PROXY_CONNECTION_FAILED"]],
    ["unresolved", ["ERR_NAME_NOT_RESOLVED"]],
    ["timeout", ["Timeout", "ERR_TIMED_OUT", "ERR_CONNECTION_TIMED_OUT"]],
  ];
  const text = raw.toLowerCase();
  for (const [kind, patterns] of INPUT_ERROR_PATTERNS) {
    if (patterns.some((p) => text.includes(p.toLowerCase()))) return kind;
  }
  return "unknown";
}
