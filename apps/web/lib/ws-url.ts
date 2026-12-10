import { PORTS } from "@openmake/config";

/**
 * 채팅 WS 기본 주소 결정 — 브라우저(lib/use-chat-socket `resolveWsUrl`)와 서버(proxy.ts 가 CSP connect-src 에 싣는 출처,
 * lib/csp-policy `cspWsSources`)가 같은 규칙을 쓴다. 한쪽만 바뀌면 화면은 붙는데 CSP 보고가 쌓이거나 그 반대가 된다.
 *
 * - `NEXT_PUBLIC_WS_URL` 이 있으면(dev) 그 주소 그대로.
 * - Next 직접 서빙(페이지 포트 = 웹 포트, Caddy/Nginx 미경유)이면 같은 호스트의 백엔드 WS 포트로 직접.
 *   (Next.js rewrites 는 WS 를 프록시하지 못하므로 프록시 계층이 필수.)
 * - 그 외(프록시 경유 — 운영)는 같은 출처 → 프록시가 WS upgrade 를 백엔드로 넘긴다.
 *
 * 포트는 빌드 시점에 주입된다(next.config env) — install.sh 가 포트 충돌로 3000/52416 을 옮겨도
 * (예: 웹 :13000) 직접 연결 판정과 백엔드 포트가 함께 따라온다.
 */
export interface WsUrlSettings {
  /** dev 가 직접 지정하는 WS 주소(`NEXT_PUBLIC_WS_URL`) — 있으면 그대로 쓴다. */
  envUrl?: string;
  /** Next 가 직접 서빙하는 웹 포트(`NEXT_PUBLIC_WEB_PORT`). */
  webPort: string;
  /** 백엔드 WS 포트(`NEXT_PUBLIC_WS_PORT`). */
  wsPort: string;
}

/** 웹 포트 기본값 — next.config 가 env 로 주입하지 못한 경우(시험 등). */
const DEFAULT_WEB_PORT = "3000";

/** 호출할 때마다 읽는다 — 시험이 env 를 바꿔 가며 부른다. NEXT_PUBLIC_* 는 번들에서 리터럴로 바뀐다. */
export function wsUrlSettings(): WsUrlSettings {
  return {
    envUrl: process.env.NEXT_PUBLIC_WS_URL || undefined,
    webPort: process.env.NEXT_PUBLIC_WEB_PORT || DEFAULT_WEB_PORT,
    wsPort: process.env.NEXT_PUBLIC_WS_PORT || String(PORTS.API),
  };
}

/** 페이지 주소(브라우저 `location` 또는 요청 Host 로 만든 URL)로 채팅 WS 기본 주소를 정한다. */
export function wsBaseUrlFor(
  page: Pick<URL, "protocol" | "hostname" | "host" | "port">,
  settings: WsUrlSettings = wsUrlSettings(),
): string {
  if (settings.envUrl) return settings.envUrl;
  const proto = page.protocol === "https:" ? "wss:" : "ws:";
  if (page.port === settings.webPort) return `${proto}//${page.hostname}:${settings.wsPort}`;
  return `${proto}//${page.host}`;
}
