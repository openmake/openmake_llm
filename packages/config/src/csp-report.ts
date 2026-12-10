/**
 * CSP 위반 보고 수신 — 웹(apps/web `proxy.ts`)이 화면 응답의 `Content-Security-Policy-Report-Only` 에
 * `report-uri`·`Reporting-Endpoints` 로 이 경로를 싣고, API(apps/api `routes/csp-report.routes.ts`)가 같은 경로로 받는다.
 * `/api/` 아래라 운영에서 Caddy 가 같은 출처로 백엔드에 직결하고(dev 는 Next rewrites), 웹 proxy matcher 의 `api` 제외에도 든다.
 */
export const CSP_REPORT = {
  /** 위반 보고 수신 경로(POST, 인증 없음 · CSRF 면제 · 응답 204). */
  PATH: "/api/csp-report",
} as const;
