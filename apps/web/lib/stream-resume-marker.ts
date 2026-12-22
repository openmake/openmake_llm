/**
 * 새로고침 뒤 답변 이어받기 표식(하네스 P2-S).
 *
 * 생성 중 상태(`isGenerating`)는 메모리에만 있어, 답변 도중 새로고침하면 새 대화가 열리고 서버가 유예(5분) 동안 이어 가던
 * 답변은 최근 대화에서 직접 골라야 보였다. 페이지를 떠날 때(pagehide) 생성 중이면 탭 단위 저장소(sessionStorage)에
 * 대화 id·스트림 id 를 적고, 다시 열리면 한 번만 꺼내(읽으면 지운다) 그 대화를 열고 `resume` 을 보낸다.
 * 저장소를 쓸 수 없으면(사파리 사생활 보호 등) 아무것도 하지 않는다 — 종전 동작.
 */

export interface StreamResumeMarker {
  lane?: string;
  sessionId: string;
  /** 마지막으로 받은 스트림 id — 첫 이벤트 전이면 null(서버가 종전 규칙으로 고른다) */
  streamId: string | null;
  /** 적은 시각(ms) */
  at: number;
}

const KEY = "omk.streamResume.v1";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** 탭 저장소 — 없거나 접근이 막혔으면 null */
export function tabStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function saveStreamResumeMarker(storage: StorageLike | null, marker: StreamResumeMarker): void {
  try {
    storage?.setItem(KEY, JSON.stringify(marker));
  } catch {
    /* 저장소가 가득 찼거나 막혔다 — 이어받기만 포기한다 */
  }
}

/** 표식을 꺼낸다(한 번만 — 읽으면 지운다). 형식이 틀렸거나 유효 시간이 지났으면 null */
export function takeStreamResumeMarker(storage: StorageLike | null, now: number, maxAgeMs: number): StreamResumeMarker | null {
  let raw: string | null = null;
  try {
    raw = storage?.getItem(KEY) ?? null;
    if (raw !== null) storage?.removeItem(KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<StreamResumeMarker>;
    if (typeof v.sessionId !== "string" || !v.sessionId || typeof v.at !== "number") return null;
    const age = now - v.at;
    if (age < 0 || age > maxAgeMs) return null;
    return { ...(typeof v.lane === "string" && /^[a-z0-9_-]{1,16}$/.test(v.lane) ? { lane: v.lane } : {}), sessionId: v.sessionId, streamId: typeof v.streamId === "string" && v.streamId ? v.streamId : null, at: v.at };
  } catch {
    return null;
  }
}

/**
 * 연 대화가 이어받을 자리인가 — 마지막이 사용자 메시지일 때만(서버는 사용자 메시지를 생성 전에 저장한다).
 * 마지막이 assistant 면 그 사이 답변이 끝나 저장됐거나 이 질문이 저장되지 않은 대화다 — 이어받으면 지난 답을 덮어쓸 수 있어 하지 않는다.
 */
export function canResumeInto(history: ReadonlyArray<{ role: string }>): boolean {
  return history.length > 0 && history[history.length - 1].role === "user";
}

/**
 * 새로고침 뒤 보던 대화 다시 열기 표식 — 생성 중이 아닐 때 페이지를 떠나면 적는다. 생성 중 표식과 칸을 나눠,
 * 이쪽은 대화만 다시 열고 `resume` 은 보내지 않는다. 읽으면 지우므로 한 번만 쓰인다.
 */
const OPEN_CHAT_KEY = "omk.openChat.v1";

export function saveOpenChatMarker(storage: StorageLike | null, sessionId: string, at: number): void {
  try {
    storage?.setItem(OPEN_CHAT_KEY, JSON.stringify({ sessionId, at }));
  } catch {
    /* 저장소가 가득 찼거나 막혔다 — 다시 열기만 포기한다 */
  }
}

/** 표식의 대화 id(한 번만 — 읽으면 지운다). 형식이 틀렸거나 유효 시간이 지났으면 null */
export function takeOpenChatMarker(storage: StorageLike | null, now: number, maxAgeMs: number): string | null {
  try {
    const raw = storage?.getItem(OPEN_CHAT_KEY) ?? null;
    if (raw === null) return null;
    storage?.removeItem(OPEN_CHAT_KEY);
    const v = JSON.parse(raw) as { sessionId?: unknown; at?: unknown } | null;
    if (typeof v?.sessionId !== "string" || !v.sessionId || typeof v.at !== "number") return null;
    const age = now - v.at;
    return age < 0 || age > maxAgeMs ? null : v.sessionId;
  } catch {
    return null;
  }
}

/** 이 문서가 새로고침으로 열렸는가 — 주소를 새로 열거나 탭을 복제한 것은 아니다(그때는 새 대화로 시작한다) */
export function isReloadedPage(): boolean {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return nav?.type === "reload";
  } catch {
    return false;
  }
}
