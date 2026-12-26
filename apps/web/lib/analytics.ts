/**
 * GA4 방문자 분석 계측 헬퍼 — 이벤트명·파라미터 스키마와 켜고 끄기를 이 모듈에 집약한다.
 *
 * 켜도 되는지는 화면 언어를 아는 components/analytics-consent 가 decideAnalytics 로 정한다. 켜기 전의 이벤트는 쌓아 두지 않고 버린다 —
 * 나중에 허용해도 허용하기 전의 일을 보내지 않는다.
 *
 * gtag 로더(components/google-analytics.tsx)가 아직 실행되기 전이어도 유실되지 않도록
 * 로더의 stub 과 동일한 방식(window.dataLayer 에 arguments push)으로 전송한다 —
 * gtag.js 는 큐에 쌓인 Arguments 객체를 로드 후 순서대로 처리한다.
 *
 * ⚠️ user_id·파라미터에 PII(이메일·이름) 금지 — users.id 는 시퀀스 숫자 문자열이라 안전.
 */

import { useSyncExternalStore } from "react";
import {
  ANALYTICS_CONSENT_KEY, analyticsState, gaCookieDeletions, mustAskForAnalytics, type AnalyticsChoice, type AnalyticsState,
} from "@/lib/analytics-consent";

declare global {
  interface Window {
    dataLayer: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

export const GA_MEASUREMENT_IDS = (process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ?? "")
  .split(",")
  .map((id) => id.trim())
  .filter(Boolean);

let state: AnalyticsState = { running: false, asking: false };
/** 저장소가 막힌 브라우저에서도 이 화면이 살아 있는 동안은 고른 대로 한다 */
let choice: AnalyticsChoice | null = null;
let mustAsk = false;
let visitor: { userId: string | null; userType: string } | null = null;
const listeners = new Set<() => void>();

function readChoice(): AnalyticsChoice | null {
  try {
    const stored = window.localStorage.getItem(ANALYTICS_CONSENT_KEY);
    return stored === "granted" || stored === "denied" ? stored : null;
  } catch {
    return null;
  }
}

function start(): void {
  if (!window.gtag) {
    // 로더(gtag.js)가 실행되기 전에 부르는 이벤트도 'js'→'config' 뒤에 줄서서 유실되지 않는다
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () {
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer.push(arguments);
    };
    window.gtag("js", new Date());
    // 사용 통계만 낸다 — 광고에 쓰이는 Google 신호와 개인 맞춤 광고는 끈다
    const config = { send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false };
    for (const id of GA_MEASUREMENT_IDS) window.gtag("config", id, config);
  }
  if (visitor) sendVisitor(visitor);
}

/** 지금의 선택과 지역대로 켜거나 끈다 */
function apply(): void {
  if (GA_MEASUREMENT_IDS.length === 0) return;
  const next = analyticsState(choice, mustAsk);
  // gtag.js 가 스스로 보내는 것(스크롤·이탈 등)까지 멈추는 Google 의 끄기 값
  for (const id of GA_MEASUREMENT_IDS) (window as unknown as Record<string, unknown>)[`ga-disable-${id}`] = !next.running;
  if (next.running && !state.running) start();
  // 묻기 전에 심었던 쿠키와 다른 탭이 다시 심은 쿠키도 남기지 않는다
  if (!next.running) {
    for (const cookie of gaCookieDeletions(document.cookie, window.location.hostname)) document.cookie = cookie;
    forgetOAuthLoginPending();
  }
  if (next.running === state.running && next.asking === state.asking) return;
  state = next;
  for (const listener of listeners) listener();
}

/** 이 화면 언어와 브라우저에서 통계를 켜도 되는지 정한다 — 앱이 열릴 때와 화면 언어가 바뀔 때 부른다 */
export function decideAnalytics(locale: string): void {
  choice ??= readChoice();
  mustAsk = mustAskForAnalytics(locale, Intl.DateTimeFormat().resolvedOptions().timeZone);
  apply();
}

/** 방문자가 골랐다 — 새로고침 없이 바로 따른다 */
export function chooseAnalytics(next: AnalyticsChoice): void {
  choice = next;
  try {
    window.localStorage.setItem(ANALYTICS_CONSENT_KEY, next);
  } catch {
    /* 저장소가 막혔다 — 이 화면이 살아 있는 동안만 기억한다 */
  }
  apply();
}

/** 다른 탭에서 고른 것을 이 탭도 따른다. 돌려주는 함수를 부르면 그만둔다 */
export function followOtherTabs(): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== ANALYTICS_CONSENT_KEY && e.key !== null) return;
    choice = readChoice();
    apply();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

const OFF: AnalyticsState = { running: false, asking: false };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const useAnalyticsState = (): AnalyticsState => useSyncExternalStore(subscribe, () => state, () => OFF);

export const GA_EVENTS = {
  /** 로그인 성공 — method: password | google | github | kakao | guest */
  login: "login",
  /** 회원가입 성공 — method: password | google | github | kakao */
  signUp: "sign_up",
  /** 채팅 메시지 전송(핵심 인게이지먼트) — chat_mode, model_id, web_search, with_attachment */
  chatMessageSent: "chat_message_sent",
  /** 에이전트 작업 생성 — executor: local | sandbox */
  agentTaskCreated: "agent_task_created",
} as const;

type GaEventName = (typeof GA_EVENTS)[keyof typeof GA_EVENTS];
type GaParams = Record<string, string | number | boolean | undefined>;

/** OAuth 는 전체 페이지 리디렉트라 복귀 후에야 성공을 알 수 있다 — 클릭 시점의 method 를 보관. */
const OAUTH_LOGIN_PENDING_KEY = "ga:oauth-login-method";

function callGtag(...args: unknown[]): void {
  if (typeof window === "undefined" || !state.running || !window.gtag) return;
  window.gtag(...args);
}

export function gaEvent(name: GaEventName, params?: GaParams): void {
  callGtag("event", name, params ?? {});
}

/**
 * 방문자 식별 — 이후 전송되는 모든 이벤트(구성된 측정 ID 전체)에 적용된다.
 * userId=null 이면 비로그인(익명/게스트) 방문자.
 */
export function gaSetVisitor(userId: string | null, userType: "admin" | "user" | "guest"): void {
  visitor = { userId, userType };
  if (state.running) sendVisitor(visitor);
}

function sendVisitor({ userId, userType }: { userId: string | null; userType: string }): void {
  window.gtag?.("set", { user_id: userId });
  window.gtag?.("set", "user_properties", { user_type: userType });
}

/** 통계를 끄면 적어 둔 로그인도 잊는다 — 나중에 다시 켰을 때 지난 로그인이 가지 않게 */
function forgetOAuthLoginPending(): void {
  try {
    window.sessionStorage.removeItem(OAUTH_LOGIN_PENDING_KEY);
  } catch {
    /* 막힌 저장소에는 적은 것도 없다 */
  }
}

/** OAuth 로그인 버튼 클릭 시 호출 — 리디렉트 복귀 후 flush 에서 login 이벤트로 전송된다. */
export function markOAuthLoginPending(method: "google" | "github" | "kakao"): void {
  if (!state.running) return;
  try {
    window.sessionStorage.setItem(OAUTH_LOGIN_PENDING_KEY, method);
  } catch {
    /* storage 불가(시크릿 등) — 계측만 유실 */
  }
}

/** 인증 동기화 성공 시 호출 — 보관된 OAuth method 가 있으면 login 이벤트로 1회 전송. */
export function flushOAuthLoginPending(): void {
  try {
    const method = window.sessionStorage.getItem(OAUTH_LOGIN_PENDING_KEY);
    if (!method) return;
    window.sessionStorage.removeItem(OAUTH_LOGIN_PENDING_KEY);
    gaEvent(GA_EVENTS.login, { method });
  } catch {
    /* storage 불가 — 무시 */
  }
}
