"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Clock, Search, MessageSquare, Trash2, Bot, Users, Ellipsis, FolderPlus, Folder, Hash, X } from "lucide-react";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import type { ConversationFolderColor } from "@openmake/config";
import type { ApiSuccess, ConversationFolder } from "@openmake/shared-types";
import { Button, PageFrame, PageHeader, StatusBadge, StatusDot, type StatusTone } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { formatDayOrTime, formatFull, isoOf } from "@/lib/date-format";
import { HistoryTabs } from "@/components/hub-tabs";
import { ApiClient } from "@/lib/api-client";
import { describeRequestFailure, requestFailureText, type RequestFailure } from "@/lib/request-failure";
import { toBcp47 } from "@/i18n/config";
import { appendAnonSessionId } from "@/lib/anon-session";
import { useAppStore } from "@/lib/store";
import { openChatSession } from "@/lib/open-chat-session";
import { parseHistoryTotals, type HistoryTotals } from "@/lib/history-totals";
import { notify } from "@/lib/toast";
import { FolderRail, type FolderPatch, type HistoryFilter } from "@/components/history/folder-rail";
import { SessionOrganizeDialog } from "@/components/history/session-organize-dialog";
import { conversationMenuItems, useConversationActions } from "@/components/sidebar/conversation-actions";
import { FolderColorDot } from "@/components/folder-color";
import { folderColorOf } from "@/lib/constants/folder-colors";
import { ConversationShareModal } from "@/components/chat/conversation-share-modal";
import { confirmDialog } from "@/lib/confirm-dialog";

/* ── 타입 ────────────────────────────────────────────────── */
type DateGroup = "today" | "yesterday" | "week" | "older";

interface Session {
  id: string;
  /** 'chat' = 대화 세션, 'task' = 에이전트 작업(읽기 전용 항목 — 클릭 시 작업 상세로 이동) */
  kind: "chat" | "task";
  title: string;
  preview: string;
  time: string;
  /** 그룹 내 최신순 정렬용 epoch ms */
  ts: number;
  model: string;
  group: DateGroup;
  /** kind='task' 전용 — chat.status.* 라벨 키 */
  status?: string;
  /** 소유자 id — admin 전체 보기(viewAll)에서 타 사용자 항목 구분용 */
  ownerId?: string;
  /** 폴더·태그(157) — chat 전용 */
  folderId?: string | null;
  tags?: string[];
  /** 고정 시각(227) — chat 전용, 있으면 "고정됨" 묶음 */
  pinnedAt?: string | null;
}

/* ── 백엔드 응답 타입 (GET /api/chat/conversations → res.data.sessions, camelCase) ──
 * 이 엔드포인트는 camelCase(updatedAt/createdAt) 로 응답하므로 shared-types
 * ConversationSession(snake_case) 과 형태가 달라 로컬 계약을 유지한다. envelope 만 shared 로. */
interface ApiConversation {
  id: string;
  title: string | null;
  userId?: string | number | null;
  updatedAt?: string;
  createdAt?: string;
  model?: string;
  messageCount?: number;
  /** ?q= 본문 검색 시 매칭 메시지 발췌 (비검색 응답엔 없음) */
  snippet?: string;
  folderId?: string | null;
  tags?: string[];
  pinnedAt?: string | null;
}

type ConversationsResponse = ApiSuccess<{ sessions: ApiConversation[] }>;

/* ── 에이전트 작업 목록 (GET /api/agent-tasks → res.data.tasks, snake_case — toPublicTask 메타만) ── */
interface ApiAgentTask {
  id: string;
  goal: string;
  status: string;
  model?: string | null;
  created_at?: string;
  updated_at?: string;
  user_id?: string | number;
}

type AgentTasksResponse = ApiSuccess<{ tasks: ApiAgentTask[] }>;

type TFn = ReturnType<typeof useTranslations>;

const DAY_MS = 24 * 60 * 60 * 1000;

function bucketByDate(iso?: string): DateGroup {
  if (!iso) return "older";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "older";
  const now = Date.now();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  if (t >= todayMs) return "today";
  if (t >= todayMs - DAY_MS) return "yesterday";
  if (t >= now - 7 * DAY_MS) return "week";
  return "older";
}

/**
 * 본문 검색 발췌에서 검색어를 <mark> 로 — React 요소로만 만든다(원시 HTML 없음).
 * 대소문자를 접으면 길이가 바뀌는 글자(예: İ)가 있으면 위치가 어긋나므로 강조하지 않는다.
 */
function highlight(text: string, query: string): ReactNode {
  const needle = query.trim().toLowerCase();
  const lower = text.toLowerCase();
  if (needle.length < 2 || lower.length !== text.length) return text;
  const out: ReactNode[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, from)) {
    if (at > from) out.push(text.slice(from, at));
    out.push(
      <mark key={at} className="rounded-[3px] bg-[color-mix(in_srgb,var(--warn)_25%,transparent)] px-px text-inherit">
        {text.slice(at, at + needle.length)}
      </mark>,
    );
    from = at + needle.length;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

type KindFilter = "all" | "chat" | "task";
const KIND_FILTERS: KindFilter[] = ["all", "chat", "task"];

/** 작업 상태 → 점 색(강조 1 + 상태 3) */
const TASK_TONE: Record<string, Exclude<StatusTone, "outline">> = {
  running: "accent",
  completed: "success",
  paused: "warning",
  failed: "danger",
};

/** 거르개 칩(시안 .x-chip) — 28px 높이, 누르는 자리는 위아래로 넓혀 44px */
const chipCls = (on: boolean) =>
  cn(
    "relative inline-flex h-7 items-center gap-1.5 rounded-pill px-3 text-[13px] font-medium transition",
    "before:absolute before:inset-x-0 before:-inset-y-2 before:content-['']",
    on
      ? "bg-fg text-[color:var(--canvas,var(--bg))]"
      : "text-fg-2 shadow-[inset_0_0_0_1px_var(--border)] hover:bg-surface-2 hover:text-fg",
  );

function toEpoch(iso?: string): number {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? 0 : t;
}

function mapConversation(c: ApiConversation, t: TFn, locale: string): Session {
  const ts = c.updatedAt || c.createdAt;
  return {
    id: c.id,
    kind: "chat",
    title: c.title?.trim() || t("untitledConversation"),
    preview: t("messageCount", { count: c.messageCount ?? 0 }),
    // 시안 "오늘 14:14" · "12월 2일"(다른 해는 연도까지) — 형식은 lib/date-format 한 곳
    time: formatDayOrTime(ts, new Date(), locale),
    ts: toEpoch(ts),
    model: c.model || "Auto",
    group: bucketByDate(ts),
    ownerId: c.userId != null ? String(c.userId) : undefined,
    folderId: c.folderId ?? null,
    tags: c.tags ?? [],
    pinnedAt: c.pinnedAt ?? null,
  };
}

/** PURE: 현재 목록의 태그를 많이 쓰인 순으로 */
function collectTags(items: Session[]): string[] {
  const counts = new Map<string, number>();
  for (const s of items) for (const tag of s.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
}

function filterQuery(f: HistoryFilter): string {
  return `${f.folderId ? `&folderId=${encodeURIComponent(f.folderId)}` : ""}${f.tag ? `&tag=${encodeURIComponent(f.tag)}` : ""}`;
}

/** chat.status.* 에 라벨이 있는 상태만 t() — 그 외(queued 등)는 원문 표시(누락 키 경고 방지) */
const LABELED_TASK_STATUS = new Set(["pending", "running", "paused", "completed", "failed", "cancelled"]);

function mapAgentTask(a: ApiAgentTask, tChat: TFn, locale: string): Session {
  const ts = a.updated_at || a.created_at;
  return {
    id: a.id,
    kind: "task",
    title: a.goal.trim(),
    preview: LABELED_TASK_STATUS.has(a.status) ? tChat(`status.${a.status}`) : a.status,
    // 시안 "오늘 14:14" · "12월 2일"(다른 해는 연도까지) — 형식은 lib/date-format 한 곳
    time: formatDayOrTime(ts, new Date(), locale),
    ts: toEpoch(ts),
    model: a.model || "Auto",
    group: bucketByDate(ts),
    status: a.status,
    ownerId: a.user_id != null ? String(a.user_id) : undefined,
  };
}

const GROUP_ORDER: DateGroup[] = ["today", "yesterday", "week", "older"];

export default function HistoryPage() {
  const t = useTranslations("history");
  const tChat = useTranslations("chat"); // 작업 상태·"에이전트 작업" 라벨 재사용 (nav 라벨 재사용 관행)
  // 행 ⋯ 메뉴 — 사이드바 행 메뉴와 같은 이름(메뉴 이름 · 삭제) · 공유 단추 이름 · 폴더 정리 창 이름
  const tSidebar = useTranslations("sidebar");
  const tShare = useTranslations("conversationShare");
  const tFolders = useTranslations("history.folders");
  const tFailure = useTranslations("requestFailure");
  // 고정(227)은 사이드바 · 머리줄과 같은 동작을 쓴다 — 실패 안내(상한 등) · 사이드바 목록 캐시까지 같게
  const { pinSession } = useConversationActions();
  const locale = toBcp47(useLocale());
  const router = useRouter();
  const queryClient = useQueryClient();
  const { clearChat, auth } = useAppStore();
  const currentSessionId = useAppStore((s) => s.currentSessionId);
  // 실데이터만 — 그전엔 폐기된 brand profile(Pro/Think/Vision) 이름을 단 목업 6건이 401 시 실렌더됐다
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  /** 대화·에이전트 작업 종류 거르개 — 받은 목록 안에서만 거른다(서버 조회 없음) */
  const [kind, setKind] = useState<KindFilter>("all");
  // admin 전체 보기 — 대화·작업 목록 모두 ?viewAll=true 로 조회(비관리자는 서버가 무시).
  // 시스템 관리자 모니터링 용도 (agent-tasks 페이지 토글과 동일 관용구).
  const isAdmin = auth.currentUser?.role === "admin";
  const myUserId = auth.currentUser?.id;
  const [viewAll, setViewAll] = useState(false);
  // 폴더·태그(157) — 로그인 사용자 본인 목록에서만(전체 보기·게스트 제외)
  const canOrganize = !!auth.currentUser && !viewAll;
  const [folderCreating, setFolderCreating] = useState(false);
  const [folders, setFolders] = useState<ConversationFolder[]>([]);
  const [filter, setFilter] = useState<HistoryFilter>({});
  const [allTags, setAllTags] = useState<string[]>([]);
  const [organizing, setOrganizing] = useState<Session | null>(null);
  /** 행 메뉴 "공유"로 연 대화 */
  const [sharingId, setSharingId] = useState<string | null>(null);
  /** 관리자 전체 보기에서 다른 사용자의 대화 */
  const isOthers = (s: Session) => viewAll && !!s.ownerId && s.ownerId !== String(myUserId ?? "");
  /** 목록을 서버에서 다시 받게 하는 신호 — 삭제가 응답 없이 끝났을 때(서버에선 이미 지워졌을 수 있다) */
  const [reloadTick, setReloadTick] = useState(0);
  const filterActive = !!(filter.folderId || filter.tag);
  /** 머리 총계(H3) — 서버 집계(목록은 상한이 있어 길이가 총계가 아니다). 본인 목록에서만, 못 받으면 설명 문장 */
  const [summary, setSummary] = useState<HistoryTotals | null>(null);
  // 목록을 서버에서 다시 받을 때(reloadTick) 다시 센다 — 지운 대화는 삭제 쪽에서 바로 뺀다(목록이 올 때마다 다시 부르지 않게)
  useEffect(() => {
    if (!canOrganize) {
      setSummary(null);
      return;
    }
    let alive = true;
    ApiClient.get<ApiSuccess<unknown>>("/api/chat/sessions/summary")
      .then((r) => { if (alive) setSummary(parseHistoryTotals(r?.data)); })
      .catch(() => { if (alive) setSummary(null); });
    return () => {
      alive = false;
    };
  }, [canOrganize, myUserId, reloadTick]);

  const loadFolders = async () => {
    try {
      const r = await ApiClient.get<ApiSuccess<{ folders: ConversationFolder[] }>>("/api/chat/folders");
      setFolders(r?.data?.folders ?? []);
    } catch {
      setFolders([]);
    }
  };
  useEffect(() => {
    if (canOrganize) void loadFolders();
    else { setFolders([]); setFilter({}); }
  }, [canOrganize]);
  // 명령 팔레트에서 고른 폴더(K1) — 본인 목록에서 그 폴더로 거른다(관리자 전체 보기면 본인 목록으로 돌아온다)
  const folderRequest = useAppStore((s) => s.historyFolderRequest);
  useEffect(() => {
    if (!folderRequest || !auth.currentUser) return;
    if (viewAll) {
      setViewAll(false);
      return;
    }
    setFilter({ folderId: folderRequest });
    useAppStore.getState().requestHistoryFolder(null);
  }, [folderRequest, auth.currentUser, viewAll]);

  // 폴더를 만들거나 고치면 사이드바 폴더 묶음(같은 폴더 캐시)도 다시 받는다 — 색 점이 두 곳에서 같게
  const createFolder = async (name: string, color: ConversationFolderColor | null) => {
    await ApiClient.post("/api/chat/folders", { name, ...(color ? { color } : {}) });
    await loadFolders();
    void queryClient.invalidateQueries({ queryKey: ["chat-folders"] });
  };
  const renameFolder = async (id: string, patch: FolderPatch) => {
    await ApiClient.patch(`/api/chat/folders/${encodeURIComponent(id)}`, patch);
    await loadFolders();
    void queryClient.invalidateQueries({ queryKey: ["chat-folders"] });
  };
  // 고정 · 풀기(227) — 사이드바 · 머리줄과 같은 동작(같은 PATCH · 같은 안내). 이 화면 목록은 먼저 바꾸고 실패하면 되돌린다
  const togglePin = async (s: Session) => {
    const before = s.pinnedAt ?? null;
    const next = before ? null : new Date().toISOString();
    const apply = (pinnedAt: string | null) =>
      setSessions((prev) => prev.map((x) => (x.kind === "chat" && x.id === s.id ? { ...x, pinnedAt } : x)));
    apply(next);
    if (!(await pinSession(s.id, !before))) apply(before);
  };
  const removeFolder = async (f: ConversationFolder) => {
    if (!(await confirmDialog({ message: t("folders.deleteConfirm", { name: f.name }), confirmLabel: t("folders.deleteAria", { name: f.name }), tone: "danger" }))) return;
    await ApiClient.del(`/api/chat/folders/${encodeURIComponent(f.id)}`);
    if (filter.folderId === f.id) setFilter({ ...filter, folderId: undefined });
    setSessions((prev) => prev.map((s) => (s.folderId === f.id ? { ...s, folderId: null } : s)));
    await loadFolders();
  };
  const saveOrganization = async (s: Session, patch: { folderId: string | null; tags: string[] }) => {
    const r = await ApiClient.patch<ApiSuccess<{ folderId: string | null; tags: string[] }>>(appendAnonSessionId(`/api/chat/sessions/${s.id}`), patch);
    const next = { folderId: r?.data?.folderId ?? patch.folderId, tags: r?.data?.tags ?? patch.tags };
    // 필터에서 벗어나면 목록에서 뺀다(서버 필터와 같은 규칙)
    setSessions((prev) => prev
      .map((x) => (x.kind === "chat" && x.id === s.id ? { ...x, ...next } : x))
      .filter((x) => x.kind !== "chat" || x.id !== s.id
        || ((filter.folderId === undefined || (filter.folderId === "none" ? !next.folderId : next.folderId === filter.folderId))
          && (!filter.tag || next.tags.includes(filter.tag)))));
    setAllTags((prev) => [...new Set([...next.tags, ...prev])]);
    await loadFolders();
  };

  // 세션 단건 삭제 — 백엔드 DELETE /api/chat/sessions/:sid (소유자/익명 소유 검증).
  const deleteSession = async (s: Session) => {
    if (!(await confirmDialog({ message: t("deleteConfirm", { title: s.title }), confirmLabel: t("deleteAria"), tone: "danger" }))) return;
    let failure: RequestFailure | null = null;
    try {
      await ApiClient.del(appendAnonSessionId(`/api/chat/sessions/${s.id}`));
    } catch (err) {
      failure = describeRequestFailure(err);
    }
    if (!failure) {
      setSessions((prev) => prev.filter((x) => x.id !== s.id));
      setSummary((v) => v && { ...v, conversations: Math.max(0, v.conversations - 1) });
      if (s.id === currentSessionId) clearChat();
    } else {
      // 실패해도 목록은 서버 기준으로 다시 받는다 — 응답 전에 끊긴 요청은 이미 지워졌을 수 있다(사이드바와 같은 규칙)
      setReloadTick((n) => n + 1);
    }
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    if (failure) {
      console.error("[history] 대화 삭제 실패", { sessionId: s.id, ...failure });
      notify({ tone: "error", message: t("deleteError"), detail: requestFailureText(failure, tFailure) });
    }
  };

  // 전체 삭제 — 백엔드 DELETE /api/chat/sessions (requireAuth, 로그인 사용자 전용).
  // 대화만 삭제한다 — 작업 항목은 read-only 표시이므로 유지(삭제는 작업 페이지에서).
  const chatCount = sessions.filter((s) => s.kind === "chat").length;
  const deleteAll = async () => {
    if (!(await confirmDialog({ message: t("deleteAllConfirm", { count: chatCount }), confirmLabel: t("deleteAllButton"), tone: "danger" }))) return;
    try {
      await ApiClient.del("/api/chat/sessions");
      setSessions((prev) => prev.filter((s) => s.kind === "task"));
      setSummary((v) => v && { ...v, conversations: 0 });
      clearChat();
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    } catch {
      notify({ tone: "error", message: t("deleteAllError") });
    }
  };

  // 대화 클릭 → 해당 세션 메시지 로드 + 채팅 화면으로 전환. title 은 목록의 제목(채팅 헤더용 — 최근 대화 밖이어도 보이게).
  const openSession = async (sid: string, title: string) => {
    const result = await openChatSession(sid, { title });
    if (result === "failed") notify({ tone: "error", message: tChat("openSessionFailed") });
    else if (result === "opened") router.push("/");
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // 대화·에이전트 작업을 병렬 조회해 한 목록으로 합친다(B 방식 — 데이터 이동 없는 read-only 조합).
      // 각각 개별 실패 허용: 작업 API 는 익명 401 이 정상이므로 빈 배열 폴백.
      const [convRes, taskRes] = await Promise.allSettled([
        ApiClient.get<ConversationsResponse>(
          appendAnonSessionId(`/api/chat/conversations?limit=100${viewAll ? "&viewAll=true" : filterQuery(filter)}`),
        ),
        // 폴더·태그 필터 중엔 작업 항목을 섞지 않는다(작업에는 폴더·태그가 없다)
        filterActive ? Promise.resolve({ data: { tasks: [] } } as unknown as AgentTasksResponse) : ApiClient.get<AgentTasksResponse>(viewAll ? "/api/agent-tasks?viewAll=true" : "/api/agent-tasks"),
      ]);
      if (cancelled) return;
      const convs = convRes.status === "fulfilled" ? (convRes.value?.data?.sessions ?? []) : null;
      const taskItems = taskRes.status === "fulfilled" ? (taskRes.value?.data?.tasks ?? []) : [];
      if (convs !== null || taskItems.length > 0) {
        // 실제 데이터가 오면 우선 표시 (빈 배열도 실제 상태로 존중)
        const mapped = [
          ...(convs ?? []).map((c) => mapConversation(c, t, locale)),
          ...taskItems.map((a) => mapAgentTask(a, tChat, locale)),
        ];
        setSessions(mapped);
        // 태그 칩은 필터 없는 전체 목록 기준으로 모은다(필터 중엔 이전 목록 유지)
        if (!filterActive) setAllTags(collectTags(mapped));
      }
      // 둘 다 실패(401·네트워크): 빈 상태 유지
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
    // locale/t 변경 시 라벨 재매핑 위해 재조회, viewAll 토글·폴더/태그 필터 변경 시 범위 재조회,
    // 사용자 전환(토큰 복구 전 게스트 → 로그인) 시 게스트 빈 목록이 굳지 않게 재조회, 결과를 모르는 삭제 뒤 재조회(reloadTick)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, tChat, locale, viewAll, filter.folderId, filter.tag, myUserId, reloadTick]);

  // 본문 검색 — 서버 ?q= (제목+메시지 ILIKE). 제목 클라 필터에 매칭 세션 id 를 합류시키고,
  // 메인 목록(limit=100) 밖의 매칭 세션은 별도(searchExtras)로 목록에 병합한다.
  // 2자 미만은 클라 제목 필터만(왕복 절약), 실패 시에도 제목 필터는 유지되므로 fail-open.
  const [bodyHits, setBodyHits] = useState<Record<string, string | null>>({});
  const [searchExtras, setSearchExtras] = useState<Session[]>([]);
  useEffect(() => {
    // 검색어가 바뀌면 이전 검색 결과를 즉시 무효화 — stale 매칭이 debounce 동안 잔존 방지
    setBodyHits({});
    setSearchExtras([]);
    const q = query.trim();
    if (q.length < 2) return;
    // 전체 보기(admin viewAll)에선 서버 본문 검색이 user/anon 스코프 전용이라 미지원 —
    // 클라 제목 필터만 동작한다.
    if (viewAll) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await ApiClient.get<ConversationsResponse>(
          appendAnonSessionId(`/api/chat/conversations?limit=100&q=${encodeURIComponent(q)}${filterQuery(filter)}`),
        );
        if (cancelled) return;
        const list = res?.data?.sessions ?? [];
        const hits: Record<string, string | null> = {};
        for (const s of list) hits[s.id] = s.snippet ?? null;
        setBodyHits(hits);
        setSearchExtras(list.map((c) => mapConversation(c, t, locale)));
      } catch {
        /* 검색 실패 — 제목 필터만 동작 */
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, t, locale, viewAll, filter.folderId, filter.tag]);

  const { grouped, kindCounts } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = q
      ? [
          ...sessions.filter(
            (s) => s.title.toLowerCase().includes(q) || (s.kind === "chat" && s.id in bodyHits),
          ),
          // 메인 목록(상위 100) 밖에서 본문 매칭된 오래된 세션 병합 (중복 제외)
          ...searchExtras.filter(
            (s) => !sessions.some((x) => x.kind === "chat" && x.id === s.id),
          ),
        ]
      : sessions;
    const counts: Record<KindFilter, number> = {
      all: matched.length,
      chat: matched.filter((s) => s.kind === "chat").length,
      task: matched.filter((s) => s.kind === "task").length,
    };
    const filtered = kind === "all" ? matched : matched.filter((s) => s.kind === kind);
    // 고정한 대화(227)는 맨 위 "고정됨" 묶음에만(고정 시각이 늦은 것부터) — 본인 목록에서만(관리자 전체 보기는 날짜 묶음 그대로)
    const isPinned = (s: Session) => canOrganize && s.kind === "chat" && !!s.pinnedAt;
    const pinned = filtered.filter(isPinned).sort((a, b) => (b.pinnedAt ?? "").localeCompare(a.pinnedAt ?? ""));
    const rest = filtered.filter((s) => !isPinned(s));
    const groups: { group: DateGroup | "pinned"; items: Session[] }[] = [
      { group: "pinned", items: pinned },
      ...GROUP_ORDER.map((g) => ({
        group: g,
        // 대화·작업이 각각 API 순서로 합쳐지므로 그룹 안에서 최신순 재정렬
        items: rest.filter((s) => s.group === g).sort((a, b) => b.ts - a.ts),
      })),
    ];
    return { kindCounts: counts, grouped: groups.filter((g) => g.items.length > 0) };
  }, [sessions, query, bodyHits, searchExtras, kind, canOrganize]);
  const folderName = (id: string) => folders.find((f) => f.id === id)?.name ?? t("folders.folderBadge");
  /** 기록 행 폴더 배지 앞 — 색이 있으면 색 점(시안 v2 기록 행), 없으면 폴더 아이콘 */
  const folderBadgeIcon = (id: string) => {
    const color = folderColorOf(folders.find((f) => f.id === id));
    return color ? <FolderColorDot color={color} /> : <Folder className="h-3 w-3" />;
  };

  const isEmpty = grouped.length === 0;

  return (
    <>
      {/* 쪽 틀(시안 v2 .x-page — 대화 기록은 안쪽 최대 960). 머리 · 탭 · 검색 · 거르개는 두 열 위에 걸친다(시안 X.history) */}
      <PageFrame>
        <PageHeader
          title={t("title")}
          description={summary ? t("summary", { ...summary, folders: folders.length }) : t("description")}
          actions={canOrganize && (
            // 시안 v2 기록 .x-ph1 .r "새 폴더"(secondary) — 레일이 옆 열인 md 이상. 좁은 폭은 레일 머리의 + 단추만(시안 모바일과 같다)
            <Button
              variant="outline"
              size="sm"
              onClick={() => setFolderCreating(true)}
              className="hidden gap-1.5 text-sm md:inline-flex pointer-coarse:h-11"
            >
              <FolderPlus className="h-4 w-4" aria-hidden="true" />
              {t("folders.create")}
            </Button>
          )}
        />
        <HistoryTabs />

        {/* 검색 + 전체 보기·전체 삭제 */}
        <div className="flex items-center gap-2">
          <div className="flex h-10 flex-1 items-center gap-2 rounded-lg bg-surface px-3 shadow-[inset_0_0_0_1px_var(--border-strong)] focus-within:shadow-[inset_0_0_0_1px_var(--accent)]">
            <Search className="h-4 w-4 flex-shrink-0 text-muted" aria-hidden="true" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("searchPlaceholder")}
              aria-label={t("searchPlaceholder")}
              className="h-full w-full bg-transparent text-sm text-fg outline-none placeholder:text-muted"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={t("clearSearch")}
                className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-fg"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setViewAll((v) => !v)}
              aria-pressed={viewAll}
              className={`flex h-10 flex-shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm transition ${
                viewAll
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-border-strong bg-surface text-fg-2 hover:text-fg"
              }`}
            >
              <Users className="h-4 w-4" />
              {t("viewAllToggle")}
            </button>
          )}
          {auth.currentUser && !loading && chatCount > 0 && (
            <button
              type="button"
              onClick={() => void deleteAll()}
              className="flex h-10 flex-shrink-0 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 text-sm text-fg-2 transition hover:border-danger/40 hover:text-danger"
            >
              <Trash2 className="h-4 w-4" />
              {t("deleteAllButton")}
            </button>
          )}
        </div>

        {/* 거르개 칩 — 종류(받은 목록 안에서) · 태그(서버 ?tag=) */}
        {!loading && (
          <div className="mb-4 mt-3.5 flex flex-wrap items-center gap-2">
            <div role="group" aria-label={t("kind.label")} className="flex flex-wrap items-center gap-2">
              {KIND_FILTERS.map((k) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={chipCls(kind === k)}>
                  {t(`kind.${k}`)}
                  <span className={cn("font-mono text-xs tabular-nums", kind === k ? "opacity-70" : "text-muted")}>{kindCounts[k]}</span>
                </button>
              ))}
            </div>
            {canOrganize && allTags.length > 0 && (
              <>
                <span aria-hidden="true" className="mx-1 h-[18px] w-px bg-border" />
                <div role="group" aria-label={t("folders.tags")} className="flex flex-wrap items-center gap-2">
                  {allTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={filter.tag === tag}
                      onClick={() => setFilter({ ...filter, tag: filter.tag === tag ? undefined : tag })}
                      className={chipCls(filter.tag === tag)}
                    >
                      <Hash className="h-3.5 w-3.5" aria-hidden="true" />
                      {tag}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* 두 열 — 폴더 레일 200 + 결과, 사이 28(시안 .x-hist). 좁은 폭(md 미만)은 레일을 위에 낮게(제 스크롤) 쌓는다 */}
        <div className={cn(canOrganize && "md:grid md:grid-cols-[200px_minmax(0,1fr)] md:gap-7")}>
        {canOrganize && (
          <aside className="mb-4 max-h-48 overflow-y-auto border-b border-border pb-4 md:mb-0 md:max-h-none md:overflow-visible md:border-b-0 md:pb-0">
            <FolderRail
              folders={folders}
              filter={filter}
              onFilter={setFilter}
              onCreate={createFolder}
              onRename={renameFolder}
              onDelete={removeFolder}
              creating={folderCreating}
              onCreatingChange={setFolderCreating}
            />
          </aside>
        )}
        <div className="min-w-0">
        {loading ? (
          <div className="grid place-items-center py-24 text-center">
            <Clock className="mb-3 h-8 w-8 animate-pulse text-muted" />
            <p className="text-sm text-muted">{t("loading")}</p>
          </div>
        ) : isEmpty ? (
          <div className="grid place-items-center py-24 text-center">
            <Clock className="mb-3 h-8 w-8 text-muted" />
            <p className="text-sm font-medium text-fg-2">{t("emptyState.title")}</p>
            <p className="mt-1 text-sm text-muted">
              {query || kind !== "all" ? t("emptyState.noResults") : t("emptyState.hint")}
            </p>
          </div>
        ) : (
          <div>
            {grouped.map((g) => (
              <section key={g.group} aria-labelledby={`history-group-${g.group}`}>
                <h2 id={`history-group-${g.group}`} className="px-3 pb-1.5 pt-3.5 text-xs font-medium text-muted">
                  {t(`group.${g.group}`)}
                </h2>
                <ul>
                  {g.items.map((s) => {
                    const hit = s.kind === "chat" ? bodyHits[s.id] : null;
                    return (
                      <li
                        key={`${s.kind}-${s.id}`}
                        className={cn(
                          "group relative flex items-center gap-3 rounded-lg px-3 py-3 transition hover:bg-surface-2",
                          // 줄 사이 경계선은 아이콘 칸 다음(52px)부터 — 시안 .x-hr
                          "[&+&]:before:absolute [&+&]:before:left-[52px] [&+&]:before:right-3 [&+&]:before:top-0 [&+&]:before:h-px [&+&]:before:bg-border [&+&]:before:content-['']",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            s.kind === "task"
                              ? router.push(`/agent-tasks?task=${s.id}`)
                              : void openSession(s.id, s.title)
                          }
                          // 줄 전체를 누르는 자리로(stretched) — 오른쪽 동작 버튼은 그 위에 놓인다
                          className="flex min-w-0 flex-1 items-center gap-3 text-left after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent"
                        >
                          <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-lg bg-surface-2 text-fg-2">
                            {s.kind === "task" ? <Bot className="h-[15px] w-[15px]" /> : <MessageSquare className="h-[15px] w-[15px]" />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-fg">{s.title}</span>
                            <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[13px] text-muted">
                              {hit ? (
                                <span data-testid="history-snippet" className="truncate">{highlight(hit, query)}</span>
                              ) : s.kind === "task" ? (
                                <>
                                  <StatusDot tone={TASK_TONE[s.status ?? ""] ?? "neutral"} />
                                  <span className="truncate">{tChat("agentTask.title")} · {s.preview}</span>
                                </>
                              ) : (
                                <span className="truncate">
                                  {s.preview} · <span className="font-mono text-xs">{s.model}</span>
                                </span>
                              )}
                            </span>
                          </span>
                        </button>
                        <div className="relative flex flex-shrink-0 items-center gap-2 text-xs text-muted">
                          {s.kind === "chat" && s.folderId && (
                            <StatusBadge tone="outline" className="hidden sm:inline-flex" icon={folderBadgeIcon(s.folderId)} label={folderName(s.folderId)} />
                          )}
                          {s.kind === "chat" && (s.tags ?? []).map((tag) => (
                            <StatusBadge key={tag} tone="outline" className="hidden lg:inline-flex" label={`#${tag}`} />
                          ))}
                          {/* 전체 보기에서 타 사용자 항목 구분 */}
                          {viewAll && s.ownerId && s.ownerId !== String(myUserId ?? "") && (
                            <StatusBadge tone="accent" label={t("ownerBadge", { id: s.ownerId })} />
                          )}
                          {/* 정확한 시각은 title · dateTime 으로 남긴다 */}
                          <time
                            dateTime={s.ts > 0 ? isoOf(s.ts) : undefined}
                            title={s.ts > 0 ? formatFull(s.ts, locale) : undefined}
                            className="hidden min-w-[72px] text-right tabular-nums sm:inline"
                          >
                            {s.time}
                          </time>
                          {/* 행 ⋯ 메뉴(시안 v2 기록 행 · H8) — 사이드바 행 메뉴와 같은 항목 틀(conversation-actions).
                              폴더 · 태그 정리 창(앱 기능)과 삭제는 종전 그대로 메뉴 안에서, 공유는 머리줄 "공유"와 같은 창.
                              다른 사용자의 대화(관리자 전체 보기)는 정리 · 공유가 없다(서버가 소유자만 받는다) */}
                          {s.kind === "chat" && (
                            <DropdownMenu
                              items={conversationMenuItems(
                                { t: tSidebar, tShare, tOrganize: tFolders },
                                {
                                  onOrganize: canOrganize ? () => setOrganizing(s) : undefined,
                                  pinned: !!s.pinnedAt,
                                  onTogglePin: canOrganize ? () => void togglePin(s) : undefined,
                                  onShare: isOthers(s) ? undefined : () => setSharingId(s.id),
                                  onDelete: () => void deleteSession(s),
                                },
                              )}
                              menuWidth={208}
                              alignment="end"
                              renderTrigger={(props) => (
                                <button
                                  type="button"
                                  {...props}
                                  data-history-row-menu=""
                                  aria-label={tSidebar("rowMenu.label", { title: s.title })}
                                  // 시안 .x-btn.ghost.icon.sm — 28 · 모서리 element(터치 44). 지나갈 때 · 포커스 · 메뉴가 열렸을 때 · 터치에서 보인다
                                  className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-[var(--radius-element)] text-muted opacity-0 transition hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 aria-expanded:opacity-100 group-hover:opacity-100 pointer-coarse:h-11 pointer-coarse:w-11 [@media(pointer:coarse)]:opacity-100"
                                >
                                  <Ellipsis className="h-[15px] w-[15px]" aria-hidden />
                                </button>
                              )}
                            />
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
        </div>
        </div>
      </PageFrame>
      <SessionOrganizeDialog
        open={!!organizing}
        title={organizing?.title ?? ""}
        folders={folders}
        initialFolderId={organizing?.folderId ?? null}
        initialTags={organizing?.tags ?? EMPTY_TAGS}
        onClose={() => setOrganizing(null)}
        onSave={(patch) => (organizing ? saveOrganization(organizing, patch) : Promise.resolve())}
      />
      {sharingId && <ConversationShareModal key={sharingId} sessionId={sharingId} onCloseAction={() => setSharingId(null)} />}
    </>
  );
}

const EMPTY_TAGS: string[] = [];
