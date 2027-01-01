import { CSP_DIRECTIVE, CSP_SOURCE } from "./csp-policy";

/**
 * 폰 화면(`/remote`)의 틀 — 이 경로에는 분석, 로그인 확인, 제3자 스크립트를 싣지 않고 강제 CSP 를 준다.
 * proxy.ts 가 경로를 보고 정책과 표(`HEADER`)를 붙이고, 루트 레이아웃이 그 표를 읽어 앱의 틀을 뺀다.
 * 레퍼러·캐시·색인·프레임 헤더도 proxy.ts 가 붙인다 — next.config.ts 의 headers 는 대소문자를 가리지 않아 `/Remote` 같은 다른 주소에도 붙는다.
 */
export const REMOTE_ROUTE = {
  PATH: "/remote",
  /** proxy 가 붙이는 요청 헤더. 값은 `remoteMark()` */
  HEADER: "x-omk-remote",
  /** 주소에서 떼어 낸 QR 의 글을 화면이 집어 갈 때까지 두는 `window` 의 칸 */
  TAKEN: "__omkRemoteQr",
} as const;

/** `<head>` 에서 도는 것 — QR 의 글(`#` 뒤)을 메모리로 옮기고 주소와 방문 기록에서 지운다 */
export const TAKE_QR = `(()=>{const h=location.hash;if(!h)return;`
  + `history.replaceState(null,"",location.pathname+location.search);window.${REMOTE_ROUTE.TAKEN}=h.slice(1)})()`;

/** `TAKE_QR` 의 해시. 글을 바꾸면 함께 바꾼다(tests/web/csp-proxy 가 맞춰 본다) */
const TAKE_QR_HASH = "'sha256-TtpK/KBvNqknx0bsZfkYnYrOongQBQh779fczI95s4Y='";

/**
 * 폰 화면의 `<head>` 에 통째로 넣는 글. React 는 이것을 스타일보다 앞에 적는다 — 자식으로 두면 스타일 뒤로 가서, 브라우저가 그것을 받을 때까지 돌지 않는다.
 * nonce 대신 해시로 허락한다: 그래야 글이 늘 같아서, React 가 `<head>` 를 다시 쓰며 스타일을 지우는 일이 없다.
 */
export const REMOTE_HEAD = `<script>${TAKE_QR}</script>`;

/** 이 화면 하나뿐이다. 아래 경로에는 화면이 없어 다른 없는 주소와 같이 다룬다 */
export const isRemotePath = (pathname: string): boolean => pathname === REMOTE_ROUTE.PATH;

/** 이 화면의 응답에 CSP 와 함께 붙이는 것. 주소의 # 뒤에 짝짓기 값이 온다 — 레퍼러는 # 뒤를 싣지 않지만 아예 보내지 않는다 */
export const REMOTE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Frame-Options": "DENY",
} as const;

const MARK = Symbol.for("openmake.remote-mark");
const shared = globalThis as { [MARK]?: string };

/**
 * 표의 값 — 서버가 뜬 뒤 처음 쓸 때 정하는 무작위 글. 밖에서 온 머리말은 이것과 맞을 수 없다.
 * proxy 와 레이아웃은 다른 묶음이지만 같은 프로세스에서 돌아서 `globalThis` 를 함께 본다.
 */
export const remoteMark = (): string => (shared[MARK] ??= crypto.randomUUID());

/** 레이아웃이 앱의 틀을 뺄 요청인가. proxy 를 거치지 않은 요청은 온 머리말을 그대로 싣고 오므로 값까지 본다 */
export const isRemoteRequest = (headers: Pick<Headers, "get">): boolean => headers.get(REMOTE_ROUTE.HEADER) === remoteMark();

const HOST = /^[a-z0-9.-]+(:\d+)?$/i;

/**
 * 이 서버의 것만 쓴다. 이어지는 곳도 이 서버의 소켓과 청크뿐이다.
 * 소켓의 출처를 따로 적는 까닭: 옛 Safari 는 `'self'` 에 `wss:` 를 넣지 않는다.
 */
export function buildRemoteCsp({ nonce, isDev, host }: { nonce: string; isDev: boolean; host: string | null }): string {
  const sockets = host && HOST.test(host) ? [`wss://${host}`, ...(/^localhost(:|$)/i.test(host) ? [`ws://${host}`] : [])] : [];
  const all: Record<string, readonly string[]> = {
    [CSP_DIRECTIVE.DEFAULT_SRC]: [CSP_SOURCE.NONE],
    [CSP_DIRECTIVE.SCRIPT_SRC]: [`'nonce-${nonce}'`, TAKE_QR_HASH, CSP_SOURCE.STRICT_DYNAMIC, ...(isDev ? [CSP_SOURCE.UNSAFE_EVAL] : [])],
    // 개발 서버는 스타일을 <style> 로 넣는다
    [CSP_DIRECTIVE.STYLE_SRC]: [CSP_SOURCE.SELF, ...(isDev ? [CSP_SOURCE.UNSAFE_INLINE] : [])],
    [CSP_DIRECTIVE.IMG_SRC]: [CSP_SOURCE.SELF],
    [CSP_DIRECTIVE.FONT_SRC]: [CSP_SOURCE.SELF],
    [CSP_DIRECTIVE.MANIFEST_SRC]: [CSP_SOURCE.SELF],
    [CSP_DIRECTIVE.CONNECT_SRC]: [CSP_SOURCE.SELF, ...sockets],
    [CSP_DIRECTIVE.BASE_URI]: [CSP_SOURCE.NONE],
    [CSP_DIRECTIVE.FORM_ACTION]: [CSP_SOURCE.NONE],
    [CSP_DIRECTIVE.FRAME_ANCESTORS]: [CSP_SOURCE.NONE],
  };
  return Object.entries(all).map(([name, sources]) => `${name} ${sources.join(" ")}`).join("; ");
}
