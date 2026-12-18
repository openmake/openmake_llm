/**
 * 실시간 작업 화면(작업 상세 오른쪽 패널) 폴링 판단 — 순수 함수.
 * 조회는 components/agent-tasks/live-view 가 한다. 백엔드: routes/agent-task-live.routes.ts
 * 상수는 상대 경로로 가져온다 — api Jest 가 이 파일을 직접 require 하는데 거기서 `@/` 는 api src 를 가리킨다.
 */
import { LIVE_VIEW_FOLLOW_TAIL_PX, LIVE_VIEW_POLL_MS, LIVE_VIEW_RECHECK_MS, LIVE_VIEW_STREAM_ALIVE_MS } from "./constants/ui-limits";

/** 화면을 계속 다시 읽는 작업 상태. */
export const LIVE_RUNNING_STATUSES: readonly string[] = ["running", "paused"];

/** 화면이 이보다 덜 지났으면 "지금"으로 본다(초). */
const FRESH_FRAME_SECONDS = 3;

/** 다음 폴링까지 ms, 멈추면 null. 실행 중이 아니면 null(끝난 작업은 컴포넌트가 처음 한 번만 읽는다). */
export function nextLivePollDelay(s: { status: string | undefined; visible: boolean; eligible: boolean | null }): number | null {
  if (s.eligible === false || !s.visible) return null;
  if (!s.status || !LIVE_RUNNING_STATUSES.includes(s.status)) return null;
  return LIVE_VIEW_POLL_MS;
}

/**
 * 브라우저 화면을 실시간 흐름(SSE)으로 받을까 — 조회가 도는 동안(실행 중·탭 보임·대상) 에이전트가 브라우저를 쥐고 있을 때만.
 * 흐름이 열려 있는 동안 조회는 화면을 빼고(browser=0) 터미널·제어권만 읽는다.
 */
export function shouldStreamLiveBrowser(s: { status: string | undefined; visible: boolean; eligible: boolean | null; browserControl: unknown }): boolean {
  return s.eligible === true && s.browserControl === "agent" && nextLivePollDelay(s) !== null;
}

/** 시간이 지나면 풀릴 수 있는 "대상 아님" 이유 — 작업 폴더 경로가 아직 없음·폴더 없음(시작 직후·재개 직후). */
export const LIVE_RECHECK_REASONS: readonly string[] = ["not_sandbox", "workspace_gone"];

/** "대상 아님"을 다시 물어볼 진행 중 작업 상태. */
export const LIVE_RECHECK_STATUSES: readonly string[] = ["running", "paused", "pending", "queued"];

/** "대상 아님" 응답 뒤 다시 물을 때까지 ms, 다시 묻지 않으면 null. 소유자 아님·꺼짐·끝난 작업·탭 숨김은 null. */
export function ineligibleRecheckDelay(s: { reason: string | undefined; status: string | undefined; visible: boolean }): number | null {
  if (!s.visible || !s.reason || !s.status) return null;
  if (!LIVE_RECHECK_REASONS.includes(s.reason) || !LIVE_RECHECK_STATUSES.includes(s.status)) return null;
  return LIVE_VIEW_RECHECK_MS;
}

/**
 * 사용자가 공유 브라우저를 넘겨받는 중·조작 중인지(live 응답 browserControl) — 그동안 서버는 브라우저 화면을 주지 않는다.
 * 필드가 없거나(이전 서버) 모르는 값이면 false — 예전 동작 그대로.
 */
export function isLiveBrowserHandedOver(browserControl: unknown): boolean {
  return browserControl === "handing_over" || browserControl === "user";
}

/** 끝난 작업 상태 — 공유 브라우저는 작업이 끝나면 정리된다. */
export const LIVE_ENDED_STATUSES: readonly string[] = ["completed", "failed", "cancelled"];

/**
 * 브라우저 화면이 없을 때의 안내 문구 키(agentTasks.live.*).
 * 공유 브라우저를 한 번이라도 연 작업은 세션이 남아 browserControl 이 none 이 아니다 — 그 작업이 끝났으면 정리로 닫힌 것(browserClosed),
 * 열지 않고 끝났으면 browserUnused. 진행 중이거나 필드가 없으면(이전 서버) 예전 그대로 noFrame.
 */
export function liveNoFrameKey(s: { status: string | undefined; browserControl: unknown }): "noFrame" | "browserClosed" | "browserUnused" {
  if (!s.status || !LIVE_ENDED_STATUSES.includes(s.status) || typeof s.browserControl !== "string") return "noFrame";
  return s.browserControl === "none" ? "browserUnused" : "browserClosed";
}

/** 프레임이 몇 초 전 것인지 — 3초 미만이면 null("지금"으로 본다). */
export function frameAgeSeconds(at: number, now: number): number | null {
  const seconds = Math.floor((now - at) / 1000);
  return seconds < FRESH_FRAME_SECONDS ? null : seconds;
}

/**
 * 화면에 띄울 낡음(초) — 실시간 흐름이 살아 있으면(마지막 신호가 LIVE_VIEW_STREAM_ALIVE_MS 안) null.
 * 흐름은 화면이 바뀔 때만 프레임을 보내므로 화면이 그대로면 프레임 시각은 낡아도 화면은 최신이다. 살아 있음의 근거는 흐름에서
 * 마지막으로 받은 화면·제어 상태의 시각이다(서버가 데몬의 주기 신호마다 제어 상태를 다시 보낸다).
 * streamAliveAt 이 null(흐름이 열려 있지 않음 — 조회만 쓰거나 끊김·옛 데몬)이거나 신호가 끊겼으면 종전처럼 프레임 시각으로 센다.
 * now 와 streamAliveAt 은 이 화면의 시계, at 은 서버 시계다.
 */
export function liveFrameAgeSeconds(s: { at: number; now: number; streamAliveAt: number | null }): number | null {
  if (s.streamAliveAt !== null && s.now - s.streamAliveAt < LIVE_VIEW_STREAM_ALIVE_MS) return null;
  return frameAgeSeconds(s.at, s.now);
}

/** 조회 오류 중 패널을 숨길 것 — 403(소유자·관리자 아님)·404(작업 없음). 그 밖(5xx·네트워크·재기동)은 일시 오류로 보고 다음 폴링에서 다시 읽는다. */
const HIDDEN_ERROR_STATUSES: ReadonlySet<number> = new Set([403, 404]);

export function isLiveViewHiddenError(status: number | undefined): boolean {
  return status !== undefined && HIDDEN_ERROR_STATUSES.has(status);
}

/** 터미널 상자가 맨 아래 근처인지 — 그럴 때만 새 출력을 따라간다(위로 올려 읽는 중이면 끌어내리지 않는다). */
export function shouldFollowTail(scrollTop: number, clientHeight: number, scrollHeight: number): boolean {
  return scrollHeight - clientHeight - scrollTop <= LIVE_VIEW_FOLLOW_TAIL_PX;
}
