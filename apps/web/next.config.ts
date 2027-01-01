import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

/**
 * 포트 단일 출처 — 루트 scripts/resolve-ports.cjs (우선순위: 셸 환경 > 루트 .env > 기본값).
 * NEXT_PUBLIC_* 는 빌드 시점에 번들로 인라인되고 런타임 .env 로는 보정할 수 없다. 예전에는
 * 빌드 명령에 `NEXT_PUBLIC_WEB_PORT=… NEXT_PUBLIC_WS_PORT=…` 를 직접 붙여야만 했고, 한 번만
 * 빠뜨려도 기본 포트가 굳어 채팅 WS 가 엉뚱한 포트로 붙었다("서버와 연결이 끊겼습니다").
 * 아래 env 로 주입해 맨 `npm run build` 로도 항상 옳은 값이 들어가게 한다.
 */
const { apiPort, webPort } = createRequire(import.meta.url)(
  "../../scripts/resolve-ports.cjs",
) as { apiPort: string; webPort: string };

/**
 * 자매 서비스 링크 주소(lib/external-links.ts) — 포트와 같은 규칙(셸 환경 > 루트 .env > 빈 값)으로 읽어
 * 번들에 인라인한다. 비어 있으면 화면이 링크를 숨긴다. .env 전체를 빌드 환경에 넣지 않고 이 키만 읽는다.
 */
const rootEnv: Record<string, string> = (() => {
  let dotenv: { parse(src: Buffer): Record<string, string> };
  try {
    dotenv = createRequire(import.meta.url)("dotenv") as typeof dotenv;
  } catch {
    console.warn("[next.config] dotenv 를 불러오지 못해 루트 .env 의 외부 링크 설정을 읽지 않습니다 (셸 환경값만 사용)");
    return {};
  }
  try {
    return dotenv.parse(readFileSync(new URL("../../.env", import.meta.url)));
  } catch {
    return {}; // 루트 .env 없음 — 셸 환경값만 쓴다
  }
})();
const publicSetting = (key: string): string => process.env[key] || rootEnv[key] || "";

/**
 * 백엔드(Express + WS, 기본 :52416)와의 연동.
 *
 * - REST(`/api/*`): dev 에서 Next.js rewrites 로 same-origin 프록시 → 브라우저는 localhost:3000 으로 호출,
 *   쿠키(SameSite=Lax)·CSRF 가 그대로 동작한다. 운영은 Caddy 가 `/api` 를 Express 로 프록시.
 * - WS(`/ws` 또는 채팅 소켓): rewrites 는 WebSocket 을 프록시하지 못하므로 dev 는 클라이언트가
 *   `NEXT_PUBLIC_WS_URL`(예: ws://localhost:52416)로 직접 연결한다. localhost 는 포트가 달라도
 *   same-site 라 SameSite=Lax 쿠키가 전송되고, origin(localhost:3000)은 백엔드 CORS_ORIGINS 에 등록돼 있다.
 *   운영은 same-origin(location.host)로 연결 → Caddy 가 업그레이드 프록시.
 */
// 기본값도 포트 단일 출처(resolve-ports: 셸 > 루트 .env > 52416)를 따른다 — rewrites 는 빌드 때 굳으므로, 예전처럼
// @openmake/config 의 PORTS.API(고정 52416)를 쓰면 맨 `npm run build` 가 .env 의 PORT(예: 52417)를 무시하고 /api 가 500 이 됐다.
const API_PROXY_TARGET = process.env.API_PROXY_TARGET || `http://localhost:${apiPort}`;

/**
 * 위 rewrites 프록시의 응답 대기 상한(ms). Next 기본값 30초로는 긴 동기 요청(파일 업로드 뒤 색인, 비스트림 생성 등)이
 * dev 에서만 끊겼다(#1655). 셸 환경 > 루트 .env 의 `API_PROXY_TIMEOUT_MS`, 양의 정수가 아니면 기본 120000.
 * 운영은 Caddy 가 `/api/*` 를 백엔드로 직결하므로(scripts/caddy/Caddyfile) API 요청은 영향이 없다. `/generated/*` 는 운영(next start)
 * 에서도 이 rewrites 를 타므로 생성 이미지 응답 대기 상한도 함께 늘어난다.
 */
const API_PROXY_TIMEOUT_MS = (() => {
  const n = Number(process.env.API_PROXY_TIMEOUT_MS || rootEnv.API_PROXY_TIMEOUT_MS);
  return Number.isInteger(n) && n > 0 ? n : 120_000;
})();

/**
 * 예약 리포트 게시물(`/generated/reports/*`, LLM 생성 HTML) CSP — apps/api `REPORTS_CSP` 와 같은 값을 유지한다
 * (web 은 apps/api 를 import 할 수 없다). sandbox(allow-same-origin 없음)로 앱 origin 과 격리한다.
 * 아래 전역 `frame-ancestors 'self'` 가 rewrite 응답의 백엔드 CSP 를 덮으므로 이 경로엔 합친 값을 준다.
 */
const REPORTS_CSP =
  "sandbox allow-scripts allow-popups; default-src 'self' data: https:; style-src 'self' 'unsafe-inline' https:; font-src 'self' data: https:; img-src 'self' data: https:; script-src 'unsafe-inline' https:";

/**
 * 아티팩트 셸(`ARTIFACT_FRAME_SHELL.PATH`, public/artifact-frame.html) — 채팅·작업 화면의 아티팩트 미리보기가 이 페이지를
 * iframe 으로 띄워 문서를 넘긴다(lib/artifact-frame-shell.ts). 종전 srcdoc 은 앱 페이지 CSP 를 물려받아, 앱에 엄격한
 * script-src 를 걸면 아티팩트 스크립트가 막혔다 — 셸은 응답 헤더로 자기 CSP 를 갖는다.
 * 셸 CSP(sandbox + 외부 요청 제한 — 신뢰 CDN·인라인·eval 만, 앱 출처는 런타임·생성 미디어 경로만)는 앱 출처를 요청 Host 로
 * 계산해야 해서 여기(정적 헤더)가 아니라 proxy.ts 가 요청마다 붙인다(lib/artifact-frame-csp.ts). 여기서는 Referrer-Policy 만 준다.
 */
const ARTIFACT_FRAME_SHELL = createRequire(import.meta.url)("./lib/artifact-frame-shell.json") as typeof import("./lib/artifact-frame-shell.json");

const nextConfig: NextConfig = {
  // 클라이언트 번들로 인라인될 공개 설정 — 위 주석 참고. 셸에서 직접 지정한 값이 있으면
  // resolve-ports 가 그쪽을 우선하므로 install.sh 의 기존 주입도 그대로 유효하다.
  env: {
    NEXT_PUBLIC_WEB_PORT: webPort,
    NEXT_PUBLIC_WS_PORT: apiPort,
    NEXT_PUBLIC_HOMEPAGE_URL: publicSetting("NEXT_PUBLIC_HOMEPAGE_URL"),
    NEXT_PUBLIC_TERMS_URL: publicSetting("NEXT_PUBLIC_TERMS_URL"),
    NEXT_PUBLIC_PRIVACY_URL: publicSetting("NEXT_PUBLIC_PRIVACY_URL"),
    NEXT_PUBLIC_BENCH_URL: publicSetting("NEXT_PUBLIC_BENCH_URL"),
    // 아티팩트 셸 CSP 의 신뢰 CDN 덮어쓰기(공백 구분, 비면 기본 목록) — API 공개 뷰어와 같은 env(@openmake/config
    // ARTIFACT_TRUSTED_CDNS.ENV). proxy.ts 가 읽는다. 위 값들처럼 빌드(dev 는 기동) 때 굳으므로 바꾸면 웹을 다시 빌드한다.
    ARTIFACT_VIEWER_TRUSTED_CDNS: publicSetting("ARTIFACT_VIEWER_TRUSTED_CDNS"),
  },
  // 워크스페이스 공통 패키지(.ts 소스)를 Next 가 트랜스파일하도록 지정.
  transpilePackages: [
    "@openmake/shared-types",
    "@openmake/api-client",
    "@openmake/config",
  ],
  // 기술 스택 식별 헤더(X-Powered-By: Next.js) 제거 — 백엔드 helmet 은 이미 숨기지만
  // Next 가 서빙하는 HTML 응답엔 기본 노출된다(정보 노출, CWE-200).
  poweredByHeader: false,
  experimental: {
    proxyTimeout: API_PROXY_TIMEOUT_MS, // rewrites 프록시 응답 대기 상한 — 위 주석 참고(/api 는 dev 만, /generated 는 운영도)
  },
  // Next 16 dev: 외부 origin 에서 /_next/* (HMR 등) 접근을 기본 차단 → HMR WS 실패로
  // 클라이언트 hydration 이 죽어 게스트로 표시됨. 외부 공개 dev 접속을 허용한다.
  // (운영은 next build + next start 권장 — production 은 HMR 자체가 없어 이 문제 무관.)
  // 다른 기기(Tailscale·LAN)에서 dev 를 볼 때는 그 호스트를 OMK_DEV_HOSTS(CSV)로 준다 —
  // `scripts/env/omk.sh dev up --tailscale` 이 채운다. 여기에 호스트를 더 하드코딩하지 말 것.
  allowedDevOrigins: [
    "localhost", "127.0.0.1",
    ...(process.env.OMK_DEV_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
  ],
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${API_PROXY_TARGET}/api/:path*` },
      // 생성 이미지(generate_image 도구 출력) — 백엔드가 /generated/* 로 서빙한다.
      // 채팅 마크다운이 root-relative `/generated/...` 를 참조하므로, Next origin 에서
      // 백엔드로 프록시해 외부 프록시(Caddy) 라우팅에 의존하지 않고 이미지가 도달하게 한다.
      { source: "/generated/:path*", destination: `${API_PROXY_TARGET}/generated/:path*` },
    ];
  },
  // 보안 헤더 (전역). 아티팩트 라이브 렌더는 sandbox iframe(null-origin)이 1차 경계이고,
  // 여기 헤더는 앱 자체 보호(클릭재킹·MIME 스니핑·레퍼러). 전체 script-src CSP 는 Next 의 인라인 hydration 때문에
  // 요청마다 nonce 가 필요해 proxy.ts 가 붙인다 — 지금은 보고 전용(Content-Security-Policy-Report-Only, lib/csp-policy)이고
  // 아래 강제 CSP 는 frame-ancestors 하나뿐이다(아티팩트는 셸 페이지가 자기 CSP 로 그려 앱 CSP 의 영향을 받지 않는다 —
  // 셸 CSP 는 proxy.ts 가 요청마다 붙인다. 같은 키는 proxy 쪽이 이 전역 값을 덮는다).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
          // HSTS — Next 가 서빙하는 HTML 경로엔 백엔드 helmet 의 HSTS 가 닿지 않아 누락됐다.
          // 백엔드 HSTS_POLICY(2년·includeSubDomains, preload 미포함=롤백 여지)와 값을 맞춘다.
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
        ],
      },
      // 예약 리포트 게시물 — 같은 키는 뒤 항목이 앞 항목을 덮으므로 전역 항목 뒤에 둔다.
      // 나머지 공통 보안 헤더(X-Frame-Options·nosniff·Referrer-Policy·HSTS)는 위 전역 항목이 그대로 붙인다.
      {
        source: "/generated/reports/:path*",
        headers: [
          { key: "Content-Security-Policy", value: `${REPORTS_CSP}; frame-ancestors 'self'` },
        ],
      },
      // 아티팩트 셸 — 위 ARTIFACT_FRAME_SHELL 주석 참고. 전역 항목 뒤에 둬 Referrer-Policy 를 덮는다.
      // CSP 는 proxy.ts 가 셸 자기 정책(강제)으로 붙인다 — 앱 CSP(nonce)를 받으면 아티팩트가 다시 막히므로 proxy 는 이 경로에
      // 앱 정책을 주지 않는다(tests/web/csp-proxy 가 맞춰 본다).
      {
        source: ARTIFACT_FRAME_SHELL.PATH,
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      // 공유된 대화(198) — 본문이 담긴 HTML 이라 캐시·레퍼러 전송·색인을 막는다(전역 Referrer-Policy 를 덮는다).
      {
        source: "/shared/conversation/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // 폰 화면 — 주소의 # 뒤에 짝짓기 값이 온다. 레퍼러는 # 뒤를 싣지 않지만 아예 보내지 않는다. CSP 는 proxy.ts 가 붙인다.
      {
        source: "/remote/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
      // manifest 는 항상 재검증시킨다(기본 max-age=14400 이면 아이콘 목록 교체가 4시간 늦게 반영).
      // ⚠️ favicon.ico·icon.svg·apple-icon.png 에는 이 헤더가 먹지 않는다 — metadata **이미지**
      // 라우트는 Next 가 응답에 Cache-Control 을 직접 실어 config 헤더가 덮어쓰지 못한다(실측).
      // 다만 HTML 의 <link> 에는 파일 해시 쿼리가 붙으므로, 페이지를 새로 받으면 새 URL 로
      // 즉시 갱신된다. 4시간이 걸리는 건 규약 경로(/favicon.ico)로 직접 받는 경우뿐이다.
      {
        source: "/manifest.webmanifest",
        headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
      },
    ];
  },
};

// i18n — 요청 설정은 i18n/request.ts (플러그인 기본 경로), locale SoT 는 NEXT_LOCALE 쿠키.
const withNextIntl = createNextIntlPlugin();
export default withNextIntl(nextConfig);
