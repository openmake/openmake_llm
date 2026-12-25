/**
 * @openmake/api-client — shared-types 계약을 사용하는 타입 안전 fetch 래퍼 (브라우저).
 *
 * apps/web 의 lib/api-client.ts 를 이 패키지로 대체해, 응답 타입을 @openmake/shared-types 로
 * 강제한다. credentials: 'include' + CSRF 자동(@openmake/config 의 CSRF 계약).
 *
 * 외부 LLM/DB 는 백엔드(apps/api)가 통제하므로, 이 클라이언트는 항상 /api 만 호출한다.
 */
import { CSRF, MUTATING_METHODS } from "@openmake/config";
import type {
  ApiResponse,
  ApiSuccess,
  ConversationSharePreviewRequest,
  ConversationSharePreviewResponse,
  ConversationSharePublishResponse,
  ConversationShareRevokeResponse,
  ConversationShareStatusResponse,
  SharedConversationView,
} from "@openmake/shared-types";

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const escaped = name.replace(/([.$?*|{}()[\]\\/+^])/g, "\\$1");
  const m = document.cookie.match(new RegExp("(?:^|; )" + escaped + "=([^;]*)"));
  return m ? decodeURIComponent(m[1]) : null;
}

async function ensureCsrf(): Promise<string | null> {
  let t = readCookie(CSRF.COOKIE_NAME);
  if (t) return t;
  try {
    await fetch(CSRF.TOKEN_ENDPOINT, { method: "GET", credentials: "include" });
    t = readCookie(CSRF.COOKIE_NAME);
  } catch {
    /* 토큰 없이 진행 */
  }
  return t;
}

/**
 * mutating 직접 fetch(예: SSE 스트림 — ApiClient 로는 못 다룸)에서 CSRF 헤더를 붙일 때 사용.
 * ApiClient 를 우회하는 fetch 도 CSRF_PROTECTION=enforce 에서 403 되지 않도록 하는 공용 헬퍼.
 */
export async function csrfHeaders(): Promise<Record<string, string>> {
  const token = await ensureCsrf();
  return token ? { [CSRF.HEADER_NAME]: token } : {};
}

export class ApiError extends Error {
  /**
   * code — 응답에 글이 없어 여기서 지은 것이면 `REQUEST_FAILED`. 서버가 준 코드는 `body` 에 있다.
   * retryAfterMs — `Retry-After` 머리말이 알려 준 기다릴 시간. 본문에 적힌 것은 `body` 에 있다.
   */
  constructor(public status: number, message: string, public body?: unknown, public code?: string, public retryAfterMs?: number) {
    super(message);
    this.name = "ApiError";
  }
}

/** `Retry-After` — 초이거나 날짜다. 없거나 읽을 수 없거나 이미 지난 때면 undefined */
function retryAfterMs(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return ms > 0 ? ms : undefined;
}

/** 응답이 실패다 — 앞단 프록시의 오류 화면처럼 글이 없는 응답도 있다. 그때도 기다릴 시간은 머리말(`headers`)에 있을 수 있다 */
export function responseError(status: number, body: unknown, headers?: Headers): ApiError {
  const { error, message } = (body ?? {}) as { error?: { message?: string }; message?: string };
  const text = error?.message || message;
  return new ApiError(status, text || `요청 실패 (${status})`, body, text ? undefined : "REQUEST_FAILED", retryAfterMs(headers?.get("Retry-After")));
}

export type ApiRequestOptions = RequestInit & {
  redirectOnUnauthorized?: boolean;
};

const MUTATING = new Set<string>(MUTATING_METHODS);

/** 401 자동 refresh 를 건너뛸 endpoint 목록 (무한루프 방지).
 *  주의: /api/auth/me 는 목록에 넣지 않는다 — 앱 마운트 인증 동기화가 액세스 토큰
 *  만료(15분) 시 refresh 없이 곧장 /login 리다이렉트돼 "자동 로그아웃"으로 체감되던
 *  결함 (2026-07-04). 순수 게스트는 /me 가 200(user 없음)이라 refresh 스팸 없음. */
const SKIP_REFRESH_ENDPOINTS = ["/api/auth/refresh", "/api/auth/login"];

/**
 * 네트워크 계층 실패(fetch 가 TypeError 로 거절 — 응답 자체가 없음) 뒤 멱등 GET 을 한 번 다시 보내기 전 대기.
 * 2026-10-13 운영(chat.example.com, Cloudflare HTTP/3): 브라우저↔edge 세션이 닫히는 순간 30초 폴링 5건이
 * 함께 `ERR_CONNECTION_CLOSED` 로 실패했고 같은 순간 새 세션에 실린 요청은 성공했다 — 서버 홉은 모두
 * 유휴 125초 뒤에도 재사용이 됐다. 죽은 세션을 브라우저가 버릴 틈만 주고 다시 보낸다.
 */
const NETWORK_RETRY_DELAY_MS = 250;

/**
 * Single-flight refresh: 동시에 401 이 난 여러 요청이 각자 /api/auth/refresh 를 호출하면
 * 서버 토큰 로테이션이 경합(첫 호출이 회전·기존 토큰 블랙리스트 → 나머지는 블랙리스트된
 * 토큰으로 401 → clearTokenCookie 로 세션 쿠키 wipe)해 세션이 죽는다.
 * 진행 중인 refresh 가 있으면 그 Promise 를 공유해 /refresh 가 단 1회만 나가도록 한다.
 *
 * 탭마다 모듈이 따로라 위 공유는 한 탭 안에서만 통한다. 탭 사이는 Web Locks 로 직렬화한다 —
 * 두 탭의 요청이 5ms 간격으로 나가면 늦은 쪽이 401 을 받고 로그아웃됐다(2026-10-03 재현).
 * 잠금을 기다린 탭은 앞 탭이 받은 새 쿠키로 요청하므로 성공한다. Web Locks 는 보안 컨텍스트
 * (https·localhost)에서만 있다 — http 로 접속한 화면(사내망·tailscale)에서는 localStorage 임대 잠금으로 대신한다.
 */
const REFRESH_LOCK_NAME = "omk-auth-refresh";

/**
 * localStorage 임대 잠금 — Web Locks 가 없는 화면용. "쓰고 → 잠깐 기다린 뒤 → 내 것이 남아 있는지 확인".
 * 두 탭이 동시에 쓰면 나중에 쓴 쪽만 남으므로 한 탭만 통과한다. 탭이 죽어도 임대 만료로 풀린다.
 * storage 를 못 쓰거나(사생활 보호 모드) 대기 상한을 넘기면 잠금 없이 진행한다 — 갱신을 막지는 않는다.
 */
const STORAGE_LOCK_KEY = "omk_auth_refresh_lock";
const STORAGE_LOCK_LEASE_MS = 10_000;
const STORAGE_LOCK_SETTLE_MS = 40;
const STORAGE_LOCK_POLL_MS = 50;
const STORAGE_LOCK_WAIT_MAX_MS = 15_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function readStorageLock(): { id: string; exp: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_LOCK_KEY) ?? "null") as { id?: unknown; exp?: unknown } | null;
    return v && typeof v.id === "string" && typeof v.exp === "number" ? { id: v.id, exp: v.exp } : null;
  } catch {
    return null;
  }
}

async function withStorageLock<T>(fn: () => Promise<T>): Promise<T> {
  const me = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const deadline = Date.now() + STORAGE_LOCK_WAIT_MAX_MS;
  try {
    while (Date.now() < deadline) {
      const cur = readStorageLock();
      if (cur && cur.exp > Date.now()) {
        await sleep(STORAGE_LOCK_POLL_MS);
        continue;
      }
      localStorage.setItem(STORAGE_LOCK_KEY, JSON.stringify({ id: me, exp: Date.now() + STORAGE_LOCK_LEASE_MS }));
      await sleep(STORAGE_LOCK_SETTLE_MS + Math.random() * STORAGE_LOCK_SETTLE_MS);
      if (readStorageLock()?.id === me) break;
    }
  } catch {
    /* storage 불가 — 잠금 없이 진행 */
  }
  try {
    return await fn();
  } finally {
    try {
      if (readStorageLock()?.id === me) localStorage.removeItem(STORAGE_LOCK_KEY);
    } catch {
      /* noop */
    }
  }
}

let refreshInFlight: Promise<boolean> | null = null;

async function sendRefresh(): Promise<boolean> {
  // CSRF_PROTECTION=enforce 에서 헤더 없는 refresh 는 403 — 만료 후 첫 401 인터셉트가
  // 항상 실패해 /login 으로 원복되던 결함 (2026-08-15). 헤더를 붙여 호출한다.
  const headers = await csrfHeaders();
  const res = await fetch("/api/auth/refresh", { method: "POST", credentials: "include", headers });
  if (res.status === 429 || res.status >= 500) {
    throw responseError(res.status, await res.json().catch(() => null), res.headers);
  }
  return res.ok;
}

/**
 * 401 인터셉트 밖에서 refresh 가 필요한 호출처(마운트 시 세션 복원 등)도 이 single-flight 를 쓴다.
 * @returns 갱신했으면 true, 서버가 세션이 끝났다고 했으면 false
 * @throws 지금 갱신하지 못했으면(429·5xx·네트워크) 그 오류 — 세션은 살아 있을 수 있으니 로그아웃으로 다루지 않는다
 */
export function refreshOnce(): Promise<boolean> {
  if (!refreshInFlight) {
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    refreshInFlight = (locks ? locks.request(REFRESH_LOCK_NAME, sendRefresh) : withStorageLock(sendRefresh))
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

/**
 * 로그인 없이 보라고 만든 경로 — 여기서는 401 이 나도 로그인 화면으로 보내지 않는다.
 * (공유된 작업 뷰어 등. 튕겨보내면 링크를 받은 사람이 내용을 볼 수 없다.)
 */
const PUBLIC_PATH_PREFIXES = ["/shared/"];

/** 다운로드 트리거 후 Blob object URL 해제까지 대기(ms). */
const OBJECT_URL_REVOKE_DELAY_MS = 10_000;

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATH_PREFIXES.some((p) => pathname.startsWith(p));
}

/** 로그인 화면으로 — 지금 화면을 알려 둔다(돌아갈 수 있는 화면인지는 로그인 화면이 판정한다). */
function goToLogin(): void {
  if (window.location.pathname === "/login") return;
  window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
}

async function request<T>(endpoint: string, options: ApiRequestOptions = {}, _isRetry = false, _networkRetried = false): Promise<T> {
  const { redirectOnUnauthorized = true, ...fetchOptions } = options;
  const method = (fetchOptions.method || "GET").toUpperCase();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((fetchOptions.headers as Record<string, string>) || {}),
  };
  if (fetchOptions.body instanceof FormData) delete headers["Content-Type"];
  if (MUTATING.has(method) && !headers[CSRF.HEADER_NAME]) {
    const token = await ensureCsrf();
    if (token) headers[CSRF.HEADER_NAME] = token;
  }
  let res: Response;
  try {
    res = await fetch(endpoint, { ...fetchOptions, credentials: "include", headers });
  } catch (err) {
    // 응답 없이 끊긴 멱등 GET 만 한 번 더 — 호출자 취소(AbortError)·mutating 요청은 그대로 올린다
    if (method === "GET" && !_networkRetried && err instanceof TypeError) {
      await new Promise((r) => setTimeout(r, NETWORK_RETRY_DELAY_MS));
      return request<T>(endpoint, options, _isRetry, true);
    }
    throw err;
  }
  const text = await res.text();
  // 비-JSON 본문(예: 프록시/서버 기본 "Internal Server Error" 평문)에도 깨지지 않도록 방어.
  // 파싱 실패 시 json=null 로 두고, 아래 에러 분기에서 status 기반 메시지로 폴백한다.
  let json: ApiResponse<T> | T | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as ApiResponse<T> | T;
    } catch {
      json = null;
    }
  }
  if (!res.ok) {
    // 401 자동 refresh: 재시도 아니고, 건너뛸 endpoint 가 아닌 경우에만 1회 시도.
    if (
      res.status === 401 &&
      !_isRetry &&
      !SKIP_REFRESH_ENDPOINTS.some((ep) => endpoint === ep || endpoint.startsWith(ep + "?"))
    ) {
      const refreshed = await refreshOnce();
      if (refreshed) {
        return request<T>(endpoint, options, true, _networkRetried);
      }
      if (redirectOnUnauthorized && typeof window !== "undefined" && !isPublicPath(window.location.pathname)) goToLogin();
    }
    throw responseError(res.status, json, res.headers);
  }
  return json as T;
}

/**
 * 인증(401 자동 refresh) 포함 바이너리 fetch — 파일 다운로드용. plain <a href> 다운로드는
 * ApiClient 를 안 거쳐 15분 만료 시 refresh 없이 401 로 실패한다(사용자 "다운로드 안 됨" 결함).
 */
async function requestBlob(endpoint: string, _isRetry = false): Promise<Blob> {
  const res = await fetch(endpoint, { credentials: "include" });
  if (!res.ok) {
    if (
      res.status === 401 &&
      !_isRetry &&
      !SKIP_REFRESH_ENDPOINTS.some((ep) => endpoint === ep || endpoint.startsWith(ep + "?"))
    ) {
      const refreshed = await refreshOnce();
      if (refreshed) return requestBlob(endpoint, true);
      if (typeof window !== "undefined") goToLogin();
    }
    throw responseError(res.status, null, res.headers);
  }
  return res.blob();
}


/** 본문 직렬화 — FormData(멀티파트 업로드)는 그대로 보내고(경계 헤더는 브라우저가 붙인다) 나머지는 JSON */
function serializeBody(body: unknown): BodyInit | undefined {
  if (body === undefined) return undefined;
  return body instanceof FormData ? body : JSON.stringify(body);
}

export const ApiClient = {
  get: <T>(endpoint: string, options: ApiRequestOptions = {}) =>
    request<T>(endpoint, { ...options, method: "GET" }),
  /** 인증 포함 파일 다운로드 — 만료 시 자동 refresh 후 blob 저장(plain <a> 대비 15분 만료 무관). */
  download: async (endpoint: string, filename: string): Promise<void> => {
    const blob = await requestBlob(endpoint);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_REVOKE_DELAY_MS);
  },
  post: <T>(endpoint: string, body?: unknown, options: ApiRequestOptions = {}) =>
    request<T>(endpoint, {
      ...options,
      method: "POST",
      body: serializeBody(body),
    }),
  put: <T>(endpoint: string, body?: unknown, options: ApiRequestOptions = {}) =>
    request<T>(endpoint, {
      ...options,
      method: "PUT",
      body: serializeBody(body),
    }),
  patch: <T>(endpoint: string, body?: unknown, options: ApiRequestOptions = {}) =>
    request<T>(endpoint, {
      ...options,
      method: "PATCH",
      body: serializeBody(body),
    }),
  del: <T>(endpoint: string, options: ApiRequestOptions = {}) =>
    request<T>(endpoint, { ...options, method: "DELETE" }),
};

const enc = encodeURIComponent;

/**
 * 대화 읽기 전용 공유(198). 접근 판정은 서버가 한다 — 이 클라이언트는 응답을 그대로 돌려줄 뿐이다.
 * 게시는 서버 보관 미리보기 ID 와 명시 확인만 보낸다(본문을 보내지 않는다).
 */
export const ConversationShareApi = {
  status: (sessionId: string) =>
    ApiClient.get<ApiSuccess<ConversationShareStatusResponse>>(`/api/sessions/${enc(sessionId)}/share`),
  preview: (sessionId: string, body: ConversationSharePreviewRequest) =>
    ApiClient.post<ApiSuccess<ConversationSharePreviewResponse>>(`/api/sessions/${enc(sessionId)}/share/preview`, body),
  publish: (sessionId: string, previewId: string) =>
    ApiClient.post<ApiSuccess<ConversationSharePublishResponse>>(`/api/sessions/${enc(sessionId)}/share`, { previewId, confirmed: true }),
  revoke: (sessionId: string) =>
    ApiClient.del<ApiSuccess<ConversationShareRevokeResponse>>(`/api/sessions/${enc(sessionId)}/share`),
  /** 공개 조회 — 비로그인 방문자도 쓰므로 401 리다이렉트를 끈다(서버는 거절을 모두 404 로 응답). */
  read: (shareId: string, token: string | null) =>
    ApiClient.get<ApiSuccess<SharedConversationView>>(
      `/api/shared-conversations/${enc(shareId)}${token ? `?token=${enc(token)}` : ""}`,
      { redirectOnUnauthorized: false },
    ),
};
