/**
 * 로그인한 뒤 돌아갈 화면 — 이 사이트의 정해진 화면만. 그 밖의 값은 무시한다.
 */
const RETURN_PATHS: readonly RegExp[] = [
  // 공유 대화 — 쿼리(토큰)는 싣지 않는다
  /^\/shared\/conversation\/[A-Za-z0-9-]{1,64}$/,
  // API 키 — 소셜 로그인 계정이 다시 로그인한 뒤 "키 보기" 로 돌아온다
  /^\/api-access$/,
  // 설정 → 보안 — 소셜 로그인으로 본인을 확인한 뒤 새 비밀번호를 정하러 돌아온다
  /^\/settings\?tab=security$/,
  // 설치 — 만들어 둔 계획이거나, 칸에 채워 두는 주소(열기만 해서는 아무것도 하지 않는다)
  /^\/install(?:\/[0-9A-Fa-f-]{36}|\?address=[^\s&#]{1,2048})?$/,
];

export function safeReturnPath(raw: string | null | undefined): string | null {
  return typeof raw === "string" && RETURN_PATHS.some((re) => re.test(raw)) ? raw : null;
}

/** 로그인 화면으로 — 돌아올 수 있는 화면이면 함께 적는다 */
export function loginHref(from: string): string {
  const next = safeReturnPath(from);
  return next ? `/login?next=${encodeURIComponent(next)}` : "/login";
}

/** OAuth 로그인은 전체 페이지 이동이라 next 를 잃는다 — 클릭 때 보관하고 복귀 첫 화면에서 한 번 꺼낸다. */
const RETURN_KEY = "omk:login-return-path";

export function rememberReturnPath(raw: string | null | undefined): void {
  const path = safeReturnPath(raw);
  if (!path) return;
  try {
    window.sessionStorage.setItem(RETURN_KEY, path);
  } catch {
    /* storage 불가 — 복귀만 포기 */
  }
}

/** 소셜 첫 가입 확인 화면 — 로그인하는 중간에 거치는 화면이라, 돌아갈 경로를 여기서 꺼내 버리지 않는다 */
const SOCIAL_SIGNUP_PATH = "/register/social";

/** 꺼내면 지운다. 저장값은 변조될 수 있어 같은 규칙으로 다시 검증한다. */
export function takeReturnPath(): string | null {
  if (window.location.pathname === SOCIAL_SIGNUP_PATH) return null;
  try {
    const raw = window.sessionStorage.getItem(RETURN_KEY);
    window.sessionStorage.removeItem(RETURN_KEY);
    return safeReturnPath(raw);
  } catch {
    return null;
  }
}
