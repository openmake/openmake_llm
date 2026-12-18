import { CSP_REPORT } from "@openmake/config";
import { wsBaseUrlFor, wsUrlSettings, type WsUrlSettings } from "./ws-url";

/**
 * 앱 화면 CSP — 2단계(보고 전용, `Content-Security-Policy-Report-Only`). proxy.ts 가 요청마다 새 nonce 로 이 정책을 만든다.
 *
 * 출발점이다: 보고(운영 로그)를 모아 3단계(강제 여부)에서 좁힌다. 지금 지나치게 좁히면 보고가 소음이 된다.
 * - script-src: nonce + 'strict-dynamic' — Next 가 요청 헤더의 nonce 를 자기 스크립트에 붙이고(Report-Only 헤더도 읽는다),
 *   그 스크립트가 만든 스크립트(next/script·청크)는 strict-dynamic 으로 허용된다. 'unsafe-inline' 은 넣지 않는다.
 *   'unsafe-eval' 은 dev 만(React 가 dev 에서 서버 오류 스택을 eval 로 복원한다 — Next CSP 가이드).
 * - 'report-sample' 은 넣지 않는다 — 위반 조각에 사용자 내용이 섞일 수 있다.
 * - 아티팩트는 셸 페이지(`/artifact-frame.html`, 자기 CSP)에서 그려져 이 정책을 받지 않는다(proxy matcher 에서 뺀다).
 */

/** CSP 지시어 이름. */
export const CSP_DIRECTIVE = {
  DEFAULT_SRC: "default-src",
  SCRIPT_SRC: "script-src",
  STYLE_SRC: "style-src",
  IMG_SRC: "img-src",
  FONT_SRC: "font-src",
  CONNECT_SRC: "connect-src",
  MEDIA_SRC: "media-src",
  FRAME_SRC: "frame-src",
  WORKER_SRC: "worker-src",
  MANIFEST_SRC: "manifest-src",
  OBJECT_SRC: "object-src",
  BASE_URI: "base-uri",
  FORM_ACTION: "form-action",
  FRAME_ANCESTORS: "frame-ancestors",
  SANDBOX: "sandbox",
  REPORT_URI: "report-uri",
  REPORT_TO: "report-to",
} as const;

/** CSP 출처 키워드·scheme. */
export const CSP_SOURCE = {
  SELF: "'self'",
  NONE: "'none'",
  STRICT_DYNAMIC: "'strict-dynamic'",
  UNSAFE_EVAL: "'unsafe-eval'",
  UNSAFE_INLINE: "'unsafe-inline'",
  DATA: "data:",
  BLOB: "blob:",
  HTTPS: "https:",
} as const;

/**
 * Google 애널리틱스(gtag.js — components/google-analytics.tsx) 수집 호스트.
 * Google 태그 CSP 안내(https://developers.google.com/tag-platform/security/guides/csp#google_analytics)의
 * 기본 GA 연결 출처에 운영에서 보고된 stats.g.doubleclick.net만 더한다(2026-12-11). 가이드의
 * *.g.doubleclick.net 중 관찰된 호스트다. GA 이미지 출처는 img-src의 `https:`가 덮고,
 * gtag.js는 nonce가 붙은 Next 스크립트에서 로드되어 strict-dynamic으로 허용된다.
 * www.google.co.kr 는 Google 신호의 국가 도메인 수집(`/ads/ga-audiences`)이다. 가이드는 `*.google.<TLD>` 를
 * 나라마다 적으라고 하나, 1주 보고(2026-12-11~18)의 98%인 이 호스트만 더한다(co.jp·co.za 는 각 1건이라 막아도 앱 동작과 무관).
 */
export const GA_CONNECT_SOURCES = [
  "https://www.googletagmanager.com",
  "https://*.google-analytics.com",
  "https://*.google.com",
  "https://stats.g.doubleclick.net",
  "https://www.google.co.kr",
] as const;

/** 위반 보고 — report-uri(모든 브라우저)와 Reporting API 그룹(report-to + Reporting-Endpoints, Chromium 계열). */
export const CSP_REPORTING = {
  GROUP: "csp-endpoint",
  ENDPOINT: CSP_REPORT.PATH,
} as const;

/** 헤더 이름. 강제 헤더(ENFORCE)는 이 단계에서 만들지 않는다 — proxy 가 요청에서 지우기만 한다. */
export const CSP_HEADER = {
  NONCE: "x-nonce",
  REPORT_ONLY: "Content-Security-Policy-Report-Only",
  ENFORCE: "Content-Security-Policy",
  REPORTING_ENDPOINTS: "Reporting-Endpoints",
} as const;

/** nonce 길이(바이트) — 128비트 암호학적 난수, base64 로 싣는다. */
export const CSP_NONCE_BYTES = 16;

/**
 * 요청 Host 형식 — 호스트 이름(또는 대괄호 IPv6)과 선택 포트만. 정책 문자열에 그대로 들어가므로 `;`·`,`·공백 같은
 * 구분 문자가 든 Host 는 쓰지 않는다(WS 출처를 싣지 않고 'self' 만 남는다).
 */
export const CSP_HOST_PATTERN = /^(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/** 페이지 scheme 후보 — 운영은 TLS 를 앞단(터널·프록시)이 끝내 서버가 페이지 scheme 을 확실히 알 수 없다. */
const PAGE_PROTOCOLS = ["https:", "http:"] as const;

/** 요청마다 새 nonce(base64). Next 의 nonce 형식(`[A-Za-z0-9+/_-]+={0,2}`)에 맞는다. */
export function createCspNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CSP_NONCE_BYTES));
  return btoa(String.fromCharCode(...bytes));
}

function wsOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    if ((parsed.protocol !== "ws:" && parsed.protocol !== "wss:") || !CSP_HOST_PATTERN.test(parsed.host)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * CSP connect-src 에 싣는 채팅 WS 출처 — 브라우저가 실제로 붙을 주소(lib/ws-url 의 같은 규칙)를 요청 Host 로 계산한다.
 * 페이지 scheme 을 모르므로 https·http 두 경우를 모두 계산하되, 같은 호스트의 `ws:`(http 페이지)는 'self' 가 덮어 뺀다
 * (CSP3 — 'self' 는 같은 호스트·포트의 ws·wss 도 허용). 같은 호스트 `wss:` 는 그 규칙을 모르는 옛 브라우저를 위해 싣는다.
 * dev(`NEXT_PUBLIC_WS_URL`)는 그 주소의 출처 하나. Host 가 형식에 맞지 않으면 싣지 않는다.
 */
export function cspWsSources(host: string | null, settings: WsUrlSettings = wsUrlSettings()): string[] {
  if (settings.envUrl) {
    const origin = wsOrigin(settings.envUrl);
    return origin ? [origin] : [];
  }
  if (!host || !CSP_HOST_PATTERN.test(host) || !URL.canParse(`http://${host}`)) return [];
  const sameHostWs = `ws://${host}`;
  const origins = PAGE_PROTOCOLS
    .map((protocol) => wsOrigin(wsBaseUrlFor(new URL(`${protocol}//${host}`), settings)))
    .filter((origin): origin is string => origin !== null && origin !== sameHostWs);
  return [...new Set(origins)];
}

export interface CspPolicyInput {
  /** 이 요청의 nonce(createCspNonce). */
  nonce: string;
  /** dev 면 script-src 에 'unsafe-eval'. */
  isDev: boolean;
  /** connect-src 에 더할 채팅 WS 출처(cspWsSources). */
  wsSources: readonly string[];
}

/** 지시어 → 출처 목록(순서 고정). */
export function buildCspDirectives({ nonce, isDev, wsSources }: CspPolicyInput): ReadonlyArray<readonly [string, readonly string[]]> {
  const d = CSP_DIRECTIVE;
  const s = CSP_SOURCE;
  return [
    [d.DEFAULT_SRC, [s.SELF]],
    [d.SCRIPT_SRC, [s.SELF, `'nonce-${nonce}'`, s.STRICT_DYNAMIC, ...(isDev ? [s.UNSAFE_EVAL] : [])]],
    [d.STYLE_SRC, [s.SELF, s.UNSAFE_INLINE]],
    [d.IMG_SRC, [s.SELF, s.DATA, s.BLOB, s.HTTPS]],
    [d.FONT_SRC, [s.SELF, s.DATA]],
    [d.CONNECT_SRC, [s.SELF, ...wsSources, ...GA_CONNECT_SOURCES]],
    [d.MEDIA_SRC, [s.SELF, s.BLOB, s.DATA]],
    [d.FRAME_SRC, [s.SELF]],
    [d.WORKER_SRC, [s.SELF, s.BLOB]],
    [d.MANIFEST_SRC, [s.SELF]],
    [d.OBJECT_SRC, [s.NONE]],
    [d.BASE_URI, [s.SELF]],
    [d.FORM_ACTION, [s.SELF]],
    [d.FRAME_ANCESTORS, [s.SELF]],
    [d.REPORT_URI, [CSP_REPORTING.ENDPOINT]],
    [d.REPORT_TO, [CSP_REPORTING.GROUP]],
  ];
}

/** 정책 헤더 값 — `지시어 출처…; 지시어 출처…`. */
export function buildCspPolicy(input: CspPolicyInput): string {
  return buildCspDirectives(input).map(([name, sources]) => [name, ...sources].join(" ")).join("; ");
}

/** `Reporting-Endpoints` 헤더 값 — report-to 그룹 이름 → 보고 경로(같은 출처 상대 경로). */
export function reportingEndpointsHeader(): string {
  return `${CSP_REPORTING.GROUP}="${CSP_REPORTING.ENDPOINT}"`;
}
