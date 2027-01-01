import { NextResponse, type NextRequest } from "next/server";
import { buildCspPolicy, createCspNonce, cspWsSources, CSP_HEADER, reportingEndpointsHeader } from "@/lib/csp-policy";
import { ARTIFACT_FRAME_SHELL } from "@/lib/artifact-frame-shell";
import { buildRemoteCsp, isRemotePath, REMOTE_ROUTE } from "@/lib/remote-route";
import {
  ARTIFACT_FRAME_PERMISSIONS_POLICY,
  artifactFrameAppOrigins,
  artifactFrameTrustedCdns,
  buildArtifactFrameCsp,
} from "@/lib/artifact-frame-csp";

/**
 * 앱 화면 CSP — 2단계(보고 전용). 요청마다 새 nonce 로 정책(lib/csp-policy)을 만들어
 * ① 요청 헤더 `Content-Security-Policy-Report-Only` — Next 가 여기서 nonce 를 읽어 자기 스크립트에 붙인다
 *    (`get-script-nonce-from-header`: 요청의 CSP → 없으면 Report-Only 순).
 *    `x-nonce` 는 루트 레이아웃이 앱 스크립트의 nonce 를 읽는 데 쓴다.
 * ② 응답 헤더 `Content-Security-Policy-Report-Only` + `Reporting-Endpoints` — 브라우저는 막지 않고 위반을 보고만 한다
 *    (수신: API `POST /api/csp-report`).
 * 앱 화면에는 강제 헤더(`Content-Security-Policy`)를 만들지 않는다. next.config 전역 `frame-ancestors 'self'`(강제)와
 * 예약 리포트 경로의 자기 CSP 는 그대로다. nonce 는 페이지가 동적 렌더링일 때만 붙는다 — 루트 레이아웃이 locale 을
 * cookies·headers 로 정해 모든 페이지가 동적이다.
 *
 * 아티팩트 셸(`ARTIFACT_FRAME_SHELL.PATH`)은 다른 갈래다 — 앱 정책이 아니라 셸 자기 정책(lib/artifact-frame-csp, 강제)을
 * 붙인다. 셸 정책은 앱 출처를 요청 Host 로 계산해야 해서(정적 next.config 헤더로는 알 수 없다) 여기서 만든다.
 *
 * 폰 화면(`REMOTE_ROUTE.PATH`)도 다른 갈래다 — 자기 정책(lib/remote-route, 강제)과, 루트 레이아웃이 앱의 틀을 빼게 하는 표를 붙인다.
 */
export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === ARTIFACT_FRAME_SHELL.PATH) return artifactShellResponse(request);
  if (isRemotePath(request.nextUrl.pathname)) return remoteResponse(request);
  if (!isAppRequest(request)) return unmarkedResponse(request);

  const nonce = createCspNonce();
  const policy = buildCspPolicy({
    nonce,
    isDev: process.env.NODE_ENV === "development",
    wsSources: cspWsSources(request.headers.get("host")),
  });

  const requestHeaders = new Headers(request.headers);
  // Next 는 요청의 Content-Security-Policy 를 Report-Only 보다 먼저 읽는다 — 클라이언트가 보낸 값이 이 nonce 를 가리지 못하게 지운다
  requestHeaders.delete(CSP_HEADER.ENFORCE);
  requestHeaders.delete(REMOTE_ROUTE.HEADER);
  requestHeaders.set(CSP_HEADER.NONCE, nonce);
  requestHeaders.set(CSP_HEADER.REPORT_ONLY, policy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(CSP_HEADER.REPORT_ONLY, policy);
  response.headers.set(CSP_HEADER.REPORTING_ENDPOINTS, reportingEndpointsHeader());
  return response;
}

/**
 * 아티팩트 셸 — 셸 자기 CSP(강제)만 붙인다. 앱 nonce·보고 전용 정책은 주지 않는다(받으면 아티팩트 스크립트가 막힌다).
 * 마이크·카메라·위치도 막는다(Permissions-Policy) — 앱 화면의 받아쓰기 마이크가 셸로 열리지 않게.
 */
function artifactShellResponse(request: NextRequest) {
  const response = NextResponse.next();
  response.headers.set("Permissions-Policy", ARTIFACT_FRAME_PERMISSIONS_POLICY);
  response.headers.set(
    CSP_HEADER.ENFORCE,
    buildArtifactFrameCsp({
      trustedCdns: artifactFrameTrustedCdns(),
      appOrigins: artifactFrameAppOrigins(request.headers.get("host")),
    }),
  );
  return response;
}

/** 앱 정책을 받는 요청인가 — 아래 matcher 의 첫 항목 그대로 */
function isAppRequest({ nextUrl, headers }: NextRequest): boolean {
  const [{ source, missing }] = config.matcher;
  const isThere = ({ key, value }: { key: string; value?: string }) => (value ? headers.get(key) === value : Boolean(headers.get(key)));
  return new RegExp(`^${source}$`).test(nextUrl.pathname) && !missing?.some(isThere);
}

/** 표를 실어 와서 여기 온 것뿐인 요청 — 표만 지우고 응답에는 아무것도 더하지 않는다 */
function unmarkedResponse(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.delete(REMOTE_ROUTE.HEADER);
  return NextResponse.next({ request: { headers } });
}

/** 폰 화면 — 강제 CSP. Next 가 요청의 이 정책에서 nonce 를 읽어 자기 스크립트에 붙인다. 위반 보고는 보내지 않는다 */
function remoteResponse(request: NextRequest) {
  const nonce = createCspNonce();
  const policy = buildRemoteCsp({
    nonce,
    isDev: process.env.NODE_ENV === "development",
    host: request.headers.get("host"),
  });
  const headers = new Headers(request.headers);
  headers.delete(CSP_HEADER.REPORT_ONLY);
  headers.set(CSP_HEADER.NONCE, nonce);
  headers.set(CSP_HEADER.ENFORCE, policy);
  headers.set(REMOTE_ROUTE.HEADER, REMOTE_ROUTE.MARK);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(CSP_HEADER.ENFORCE, policy);
  return response;
}

export const config = {
  matcher: [
    {
      // ⚠️ 문자열 리터럴이어야 한다 — Next 가 빌드 때 정적으로 읽어서 상수를 import 해 조립하면 무시된다(tests/web/csp-proxy 가 맞춰 본다).
      // 빼는 경로:
      // - api/ : 백엔드(운영 Caddy 직결, dev rewrites). `/api-keys`·`/api-access` 화면은 잡아야 해서 `api(/|$)` 로 자른다
      // - _next/ : 정적 청크·이미지 최적화·HMR
      // - generated/ : 생성 미디어·예약 리포트 — 자기 CSP(next.config `/generated/reports`)
      // - artifact-runtime/ : 아티팩트 디자인 시스템 런타임(정적)
      // - artifact-frame.html : 아티팩트 셸 — 앱 정책 대신 아래 둘째 항목이 셸 자기 정책을 준다(lib/artifact-frame-shell.json PATH)
      // - sw.js : 서비스 워커 — 응답 CSP 가 워커 자신에 걸린다
      // - manifest.webmanifest 와 이미지 파일(메타데이터 아이콘 favicon.ico·icon.svg·apple-icon.png, public 의 아이콘·로고·공급자 이미지)
      source:
        "/((?!(?:api|_next|generated|artifact-runtime)(?:/|$)|artifact-frame\\.html$|sw\\.js$|manifest\\.webmanifest$|.*\\.(?:png|jpe?g|gif|webp|svg|ico)$).*)",
      // next/link prefetch 는 HTML 이 아니라 nonce 가 필요 없다(Next CSP 가이드)
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
    // 아티팩트 셸 — 셸 자기 CSP(강제, lib/artifact-frame-csp)를 요청 때 붙인다. 위와 같은 이유로 문자열 리터럴(JSON PATH 와 같은 값).
    { source: "/artifact-frame.html" },
    // 폰 화면 — 미리 받기(prefetch)로 온 것도 잡는다. 첫째 항목은 그것을 빼서, 그대로 두면 앱의 틀이 실린 채 나간다.
    { source: "/remote/:path*" },
    // 폰 화면의 표(lib/remote-route HEADER)를 실어 온 요청은 어느 경로든 잡는다. 표는 여기서만 적으므로 온 것은 지운다.
    { source: "/:path*", has: [{ type: "header", key: "x-omk-remote" }] },
  ],
};
