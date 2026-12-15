import { ARTIFACT_DESIGN_RUNTIME, parseArtifactTrustedCdns } from "@openmake/config";
import { CSP_DIRECTIVE, CSP_HOST_PATTERN, CSP_SOURCE } from "./csp-policy";

/**
 * 아티팩트 셸(`/artifact-frame.html`, lib/artifact-frame-shell.ts) 응답 CSP(강제) — proxy.ts 가 요청마다 만든다.
 *
 * 셸 안의 아티팩트 스크립트가 아무 곳에나 요청하지 못하게 한다(시안 AR11). 공개 뷰어(apps/api artifact-viewer-service
 * `cspContent`)와 같은 축이다:
 * - 기본 `default-src 'none'`. script·style·img·font 는 신뢰 CDN(@openmake/config ARTIFACT_TRUSTED_CDNS) + 인라인,
 *   script 는 'unsafe-eval'(react 아티팩트의 Babel). img·font·media 는 `data:`·`blob:`.
 * - connect-src 는 'none' 이 아니라 **신뢰 CDN 만** — 안내문이 지도에 실제 GeoJSON 을 쓰라고 해 CDN 의 데이터를 fetch 하는
 *   아티팩트가 있고, 그 호스트로는 script·img GET 이 어차피 나간다(공개 뷰어의 connect-src 'none' 은 그대로다).
 * - 'self' 는 넣지 않는다 — 셸이 앱 출처의 API·화면에 요청하지 못한다. 앱 출처는 앱이 아티팩트에 주는 정적 경로 두 곳만
 *   경로 단위로 연다: 디자인 시스템 런타임(script·style, lib/artifact-render 의 디자인 시스템 react 문서)과
 *   생성 미디어 `/generated/`(img·media, 채팅에서 만든 그림을 html 아티팩트가 루트 기준 주소로 쓴다). connect 는 열지 않는다.
 *   앱 출처는 정적 헤더(next.config)로는 알 수 없어(운영 도메인·localhost·Tailscale 호스트) 요청 Host 로 계산한다.
 * - sandbox(allow-same-origin 없음)·frame-ancestors 'self' 는 종전 그대로.
 *
 * CSP 로 막을 수 없는 것: 셸(아티팩트) 창이 스스로 다른 주소로 이동하는 것, allow-popups 로 연 새 창(그 창은 이 정책을 받지 않는다).
 */

/** sandbox 지시어 값 — allow-same-origin 은 **절대** 넣지 않는다(셸·아티팩트는 opaque origin). */
export const ARTIFACT_FRAME_SANDBOX = "allow-scripts allow-popups allow-modals";

/**
 * 셸 응답의 Permissions-Policy — 아티팩트는 마이크·카메라·위치를 쓰지 못한다. 앱 화면은 입력창 받아쓰기로 마이크를 쓰지만
 * (앱 문서에는 이 헤더가 없어 기본값 self) 셸은 그 권한을 물려받지 않게 명시한다. iframe 에도 allow 속성을 주지 않는다.
 * 값은 아티팩트 뷰어(infra/artifact-viewer/nginx.conf)와 같다.
 */
export const ARTIFACT_FRAME_PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=()";

/** 셸이 앱 출처에서 읽어도 되는 경로(끝 `/` — 그 아래 전부). 그 밖의 앱 경로(API·화면·다른 정적 파일)는 막는다. */
export const ARTIFACT_FRAME_APP_PATHS = {
  /** 디자인 시스템 런타임(JS·CSS) — script-src·style-src. */
  RUNTIME: `${ARTIFACT_DESIGN_RUNTIME.WEB_BASE_PATH}/`,
  /** 생성 미디어(next.config rewrites `/generated/*` → 백엔드) — img-src·media-src. */
  GENERATED: "/generated/",
} as const;

/** 페이지 scheme 후보 — 운영은 TLS 를 앞단(터널·프록시)이 끝내 서버가 셸 주소의 scheme 을 확실히 알 수 없다. */
const PAGE_PROTOCOLS = ["https:", "http:"] as const;

/**
 * 셸 주소의 출처 후보(요청 Host 로) — https·http 둘 다. Host 가 형식에 맞지 않으면 빈 목록(앱 경로를 열지 않는다 —
 * 디자인 시스템 react·생성 그림만 안 그려지고 나머지는 그대로다).
 */
export function artifactFrameAppOrigins(host: string | null): string[] {
  if (!host || !CSP_HOST_PATTERN.test(host) || !URL.canParse(`http://${host}`)) return [];
  return PAGE_PROTOCOLS.map((protocol) => `${protocol}//${host}`);
}

/**
 * 신뢰 CDN 목록 — `ARTIFACT_VIEWER_TRUSTED_CDNS`(공백 구분)이 있으면 그 값, 없으면 기본. next.config `env` 가 빌드 때
 * (셸 환경 > 루트 .env) 값을 넣는다 — Next 가 `process.env.이름` 을 글자 그대로 바꿔 넣으므로 이 접근은 글자로 둔다.
 */
export function artifactFrameTrustedCdns(): string[] {
  return parseArtifactTrustedCdns(process.env.ARTIFACT_VIEWER_TRUSTED_CDNS);
}

export interface ArtifactFrameCspInput {
  /** 신뢰 CDN 출처(artifactFrameTrustedCdns). */
  trustedCdns: readonly string[];
  /** 셸 주소의 출처 후보(artifactFrameAppOrigins) — 앱 경로 두 곳을 이 출처 아래로만 연다. */
  appOrigins: readonly string[];
}

/** 출처가 하나도 없으면 'none' — 빈 지시어 대신 뜻을 글자로 남긴다. */
function sourcesOrNone(sources: readonly string[]): readonly string[] {
  return sources.length ? sources : [CSP_SOURCE.NONE];
}

/** 지시어 → 출처 목록(순서 고정). */
export function buildArtifactFrameCspDirectives({ trustedCdns, appOrigins }: ArtifactFrameCspInput): ReadonlyArray<readonly [string, readonly string[]]> {
  const d = CSP_DIRECTIVE;
  const s = CSP_SOURCE;
  const runtime = appOrigins.map((origin) => `${origin}${ARTIFACT_FRAME_APP_PATHS.RUNTIME}`);
  const generated = appOrigins.map((origin) => `${origin}${ARTIFACT_FRAME_APP_PATHS.GENERATED}`);
  return [
    [d.SANDBOX, [ARTIFACT_FRAME_SANDBOX]],
    [d.DEFAULT_SRC, [s.NONE]],
    [d.SCRIPT_SRC, [s.UNSAFE_INLINE, s.UNSAFE_EVAL, ...trustedCdns, ...runtime]],
    [d.STYLE_SRC, [s.UNSAFE_INLINE, ...trustedCdns, ...runtime]],
    [d.IMG_SRC, [s.DATA, s.BLOB, ...trustedCdns, ...generated]],
    [d.FONT_SRC, [s.DATA, s.BLOB, ...trustedCdns]],
    [d.MEDIA_SRC, [s.DATA, s.BLOB, ...generated]],
    [d.CONNECT_SRC, sourcesOrNone(trustedCdns)],
    [d.OBJECT_SRC, [s.NONE]],
    [d.BASE_URI, [s.NONE]],
    [d.FORM_ACTION, [s.NONE]],
    [d.FRAME_ANCESTORS, [s.SELF]],
  ];
}

/** 셸 응답 `Content-Security-Policy` 값 — `지시어 출처…; 지시어 출처…`. */
export function buildArtifactFrameCsp(input: ArtifactFrameCspInput): string {
  return buildArtifactFrameCspDirectives(input).map(([name, sources]) => [name, ...sources].join(" ")).join("; ");
}
