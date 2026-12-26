/**
 * 외부 링크 — 자매 서비스(사이드바 계정 메뉴·로그인 화면)와 약관·개인정보 처리방침(가입 화면).
 *
 * bench 는 웹 SSO 클라이언트(백엔드 `SSO_CLIENTS.bench`)라 로그인 사용자는 직접 이동 대신
 * `/api/auth/sso/authorize?client=bench` 로 보내 로그인된 상태로 도착하게 한다.
 * 비로그인(로그인 화면)에서는 bench 주소로 직접 링크한다.
 */
// 주소는 설치마다 다르다 — 빌드 시 NEXT_PUBLIC_* 로 받고, 비어 있으면 화면이 링크를 숨긴다.
export const EXTERNAL_LINKS = {
  homepage: process.env.NEXT_PUBLIC_HOMEPAGE_URL ?? "",
  bench: process.env.NEXT_PUBLIC_BENCH_URL ?? "",
  /** 가입 화면의 동의 문구에서 여는 문서 — policyUrl 로 화면 언어를 넣어 쓴다 */
  terms: process.env.NEXT_PUBLIC_TERMS_URL ?? "",
  privacy: process.env.NEXT_PUBLIC_PRIVACY_URL ?? "",
  /** 로그인 사용자용 — 서버 화이트리스트에 등록된 bench redirect URI 로 exchange code 와 함께 이동 */
  benchSso: "/api/auth/sso/authorize?client=bench",
} as const;

/** 약관·처리방침 주소의 {locale} 을 화면 언어로 바꾼다. 웹 주소(http·https)가 아니면 링크로 쓰지 않는다. */
export function policyUrl(template: string, locale: string): string | null {
  const url = template.trim().replaceAll("{locale}", locale);
  return /^https?:\/\//i.test(url) && URL.canParse(url) ? url : null;
}

/**
 * 미리 불러오면 안 되는 주소인가 — `/api/` 는 Next 화면이 아니고, GET 한 번이 곧 일이다.
 * benchSso 를 Next Link 가 미리 불러오면 메뉴를 열 때마다 일회성 교환 코드가 발급되고, 자매 서비스로의 리디렉트가
 * 웹 CSP connect-src 위반으로 보고됐다(2026-12-11~18 운영 보고 41건).
 */
export function isNoPrefetchHref(href: unknown): boolean {
  return typeof href === "string" && href.startsWith("/api/");
}
