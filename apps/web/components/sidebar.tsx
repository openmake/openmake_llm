"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { Search, SquarePen } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ApiSuccess, ConversationFolder } from "@openmake/shared-types";
import { useAppStore } from "@/lib/store";
import { openChatSession } from "@/lib/open-chat-session";
import { visibleNavItems } from "@/lib/nav";
import { ApiClient, ApiError } from "@/lib/api-client";
import { describeRequestFailure, requestFailureText, type RequestFailure } from "@/lib/request-failure";
import { appendAnonSessionId } from "@/lib/anon-session";
import { syncAuthFromServer, clearHadSession } from "@/lib/auth-sync";
import { clearDefaultModelOnLogout } from "@/lib/default-model-sync";
import { onAgentTaskChange } from "@/lib/agent-task-change";
import { SIDEBAR_APPROVALS_POLL_MS, SIDEBAR_RECENT_LIMIT } from "@/lib/constants/sidebar";
import { cn } from "@/lib/utils";
import { useEnabledWebAddons } from "@/addons/registry";
import { conversationsQueryKey } from "@/lib/conversations-query";
import { ThemeToggle } from "./theme-toggle";
import { ActivityStatus } from "./activity-status";
import { AccountMenu } from "./sidebar/account-menu";
import { ConversationRow, conversationId, type SidebarConversation } from "./sidebar/conversation-row";
import { FolderSection, foldersQueryKey } from "./sidebar/folder-section";
import { UsageSummary } from "./sidebar/usage-summary";
import { FOCUS_RING, groupHeaderClass, rowClass, rowIconClass, type SidebarSize } from "./sidebar/styles";

/** OpenWork형 날짜 그룹 — 최근 대화를 시간대별로 묶어 밀도 있게 표시. */
type SessionGroupKey = "today" | "yesterday" | "previous7Days" | "older";
const SESSION_GROUP_ORDER: SessionGroupKey[] = ["today", "yesterday", "previous7Days", "older"];

function sessionGroupKey(updatedAt?: string): SessionGroupKey {
  if (!updatedAt) return "older";
  const ts = new Date(updatedAt).getTime();
  if (!Number.isFinite(ts)) return "older";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayMs = 86_400_000;
  if (ts >= startOfToday) return "today";
  if (ts >= startOfToday - dayMs) return "yesterday";
  if (ts >= startOfToday - 7 * dayMs) return "previous7Days";
  return "older";
}

/**
 * 워크스페이스 사이드바 — 시안 v2 04 "사이드바 · 기록"의 세 층.
 *  ① 행으로 된 "새 대화"·"검색"(맨 위에 고정)
 *  ② 메뉴(에이전트 작업·커스텀 에이전트·확장·승인 대기·아티팩트·관리자) + "지금 하는 일"
 *  ③ 폴더 · add-on 구역(`sidebarSections`) · 날짜별 최근 대화(행마다 ⋯ 메뉴)
 * 아래에는 사용량 요약 · 계정 메뉴 · 테마 전환.
 * `size="drawer"` 는 모바일 드로어 — 행을 44px 로 키운다.
 */
export function Sidebar({ size = "desktop" }: { size?: SidebarSize }) {
  const t = useTranslations("sidebar");
  const tNav = useTranslations("nav");
  const tChat = useTranslations("chat");
  const tFailure = useTranslations("requestFailure");
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { clearChat, auth, setAuth } = useAppStore();
  const user = auth.currentUser;
  const currentSessionId = useAppStore((s) => s.currentSessionId);
  const [query, setQuery] = useState("");
  /** 화면 읽기 프로그램에 알릴 마지막 동작 결과(폴더로 옮김 등) */
  const [announcement, setAnnouncement] = useState("");
  // 승인 대기 배지 — 승인이 필요한 것을 **합산**해 `/approvals` 에 표시한다.
  // ① 에이전트 작업 HITL: 위임된 작업이 승인에서 멈춘 것을 어느 화면/재접속 후에도 발견할 수
  //    있게 (WS 인라인 프롬프트는 연결 끊김·세션 이동 시 유실 — 2026-08-08 대형 PDF "인식 못함"
  //    오인 사례) ② Custom Agent draft ③ 켜진 add-on 의 승인 섹션(확장 설치분 스킬·MCP draft — `approvalSections`).
  // ③ 은 승인 화면이 서브탭에 숨어 있어 사용자가 찾지 못했다 — 배지가 진입점이 된다(2026-08-25).
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const enabledAddons = useEnabledWebAddons();
  const addonPendingCounters = useMemo(
    () => enabledAddons.flatMap((a) => a.approvalSections ?? []).map((sec) => sec.countPending),
    [enabledAddons],
  );
  useEffect(() => {
    if (!user) { setPendingApprovals(0); return; }
    let alive = true;
    const opts = { redirectOnUnauthorized: false } as const;
    // 한 축이 실패해도 나머지 합계는 보이도록 개별 fallback 을 둔다.
    // 401 은 삼키지 않는다 — 세션이 죽은 신호라 서버 판정으로 store 를 갱신해(게스트면 user=null)
    // 이 effect 자체가 정리되게 한다. 삼키면 만료 탭이 30초마다 4요청을 영원히 보낸다.
    let unauthorized = false;
    const count = async (fn: () => Promise<number>) => {
      try { return await fn(); } catch (e) {
        if (e instanceof ApiError && e.status === 401) unauthorized = true;
        return 0;
      }
    };
    const poll = async () => {
      const counts = await Promise.all([
        count(async () => {
          const r = await ApiClient.get<{ data: { pending: unknown[] } }>(
            "/api/agent-tasks/approvals/pending", opts);
          return r.data?.pending?.length ?? 0;
        }),
        // 확인 없이 들어온 Custom Agent(조직 배포 등)의 승인 대기 (206)
        count(async () => {
          const r = await ApiClient.get<{ data: { total?: number } }>("/api/users/me/agents/pending", opts);
          return r.data?.total ?? 0;
        }),
        ...addonPendingCounters.map((fn) => count(fn)),
      ]);
      if (!alive) return;
      if (unauthorized) { unauthorized = false; void syncAuthFromServer(); return; }
      setPendingApprovals(counts.reduce((sum, n) => sum + n, 0));
    };
    void poll();
    const timer = setInterval(poll, SIDEBAR_APPROVALS_POLL_MS);
    // 승인이 이관·에스컬레이션·철회되면 폴링 주기를 기다리지 않고 합계를 다시 센다.
    const off = onAgentTaskChange((c) => { if (c.reason !== "plan_edited") void poll(); });
    return () => { alive = false; clearInterval(timer); off(); };
  }, [user, addonPendingCounters]);

  // 지난 대화 클릭 → 해당 세션 메시지 로드 + 채팅 화면으로 전환. title 은 그 항목의 제목(채팅 헤더용).
  const openSession = async (sid?: string, title?: string) => {
    if (!sid) return;
    const result = await openChatSession(sid, { title });
    if (result === "failed") window.alert(tChat("openSessionFailed"));
    else if (result === "opened" && pathname !== "/") router.push("/");
  };

  /** 대화 실패를 알림·콘솔에 남긴다 — 원인(상태·코드 또는 연결 끊김)을 함께(2026-12-05) */
  const reportFailure = (what: string, sid: string, message: string, failure: RequestFailure) => {
    console.error(`[sidebar] ${what}`, { sessionId: sid, ...failure });
    window.alert(`${message}\n${requestFailureText(failure, tFailure)}`);
  };

  // 최근 대화 삭제 — 백엔드 DELETE /api/chat/sessions/:sid (소유자/익명 소유 검증).
  const deleteSession = async (sid: string, title: string) => {
    if (!window.confirm(t("deleteConfirm", { title }))) return;
    let failure: RequestFailure | null = null;
    try {
      await ApiClient.del(appendAnonSessionId(`/api/chat/sessions/${sid}`));
    } catch (err) {
      failure = describeRequestFailure(err);
    }
    if (!failure && sid === currentSessionId) clearChat();
    // 실패해도 목록은 다시 받는다 — 응답 전에 끊긴 요청은 서버에서 이미 지워졌을 수 있고, 그때 목록에 남아 있으면 '안 지워졌다'로 읽힌다.
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    if (failure) reportFailure("대화 삭제 실패", sid, t("deleteFailed"), failure);
    // 폴더의 대화 수가 줄었을 수 있다
    else void queryClient.invalidateQueries({ queryKey: ["chat-folders"] });
  };

  // 이름 바꾸기 — PATCH /api/chat/sessions/:sid {title} (익명 세션도 자기 것이면 허용). 목록·채팅 헤더에 바로 보이게 먼저 바꿔 둔다.
  const renameSession = async (sid: string, title: string) => {
    queryClient.setQueryData<SidebarConversation[]>(conversationsQueryKey(user?.id), (rows) =>
      rows?.map((r) => (conversationId(r) === sid ? { ...r, title } : r)),
    );
    let failure: RequestFailure | null = null;
    try {
      await ApiClient.patch(appendAnonSessionId(`/api/chat/sessions/${sid}`), { title });
    } catch (err) {
      failure = describeRequestFailure(err);
    }
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    if (failure) reportFailure("대화 이름 바꾸기 실패", sid, t("rowMenu.renameFailed"), failure);
  };

  // 폴더로 옮기기·폴더에서 빼기 — 대화 기록 화면과 같은 PATCH {folderId} (로그인한 본인 대화만)
  const moveSession = async (sid: string, folderId: string | null, folderName?: string) => {
    let failure: RequestFailure | null = null;
    try {
      await ApiClient.patch(appendAnonSessionId(`/api/chat/sessions/${sid}`), { folderId });
    } catch (err) {
      failure = describeRequestFailure(err);
    }
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    void queryClient.invalidateQueries({ queryKey: ["chat-folders"] });
    if (failure) reportFailure("대화 폴더 옮기기 실패", sid, t("rowMenu.moveFailed"), failure);
    else setAnnouncement(folderId ? t("rowMenu.moved", { folder: folderName ?? "" }) : t("rowMenu.unfiled"));
  };

  const createFolder = async (name: string) => {
    await ApiClient.post("/api/chat/folders", { name });
    await queryClient.invalidateQueries({ queryKey: ["chat-folders"] });
  };

  const logout = async () => {
    try {
      await ApiClient.post("/api/auth/logout");
    } catch {
      /* 실패해도 진행 */
    }
    clearHadSession(); // 로그인 흔적 제거 — 다음 마운트의 refresh 선시도 방지
    clearDefaultModelOnLogout(); // 다음에 로그인하는 계정에 이 선택이 넘어가지 않게
    setAuth({ currentUser: null, isGuestMode: true });
    router.push("/login");
  };

  // 최근 대화 — /api/chat/conversations ({data:{sessions:[]}}). 실패/빈이면 목록 숨김.
  const { data: sessions = [] } = useQuery<SidebarConversation[]>({
    queryKey: conversationsQueryKey(user?.id),
    queryFn: async () => {
      // excludeHidden=true — 프로젝트(Knowledge)에 연결된 대화는 최근 대화 목록에서 빼고 프로젝트 섹션에만 둔다.
      // 서버 측 필터라 페이지가 짧아지지 않는다. /history 는 이 플래그 없이 호출해 전부 보여준다.
      const res = await ApiClient.get<ApiSuccess<{ sessions?: SidebarConversation[] }>>(
        appendAnonSessionId("/api/chat/conversations?excludeHidden=true"),
      );
      return res?.data?.sessions ?? [];
    },
    retry: false,
  });

  // 폴더 — 로그인 사용자만(서버가 게스트 폴더를 받지 않는다). 대화 기록 화면과 같은 API.
  const { data: folders = null } = useQuery<ConversationFolder[] | null>({
    queryKey: foldersQueryKey(user?.id),
    queryFn: async () => {
      const res = await ApiClient.get<ApiSuccess<{ folders?: ConversationFolder[] }>>("/api/chat/folders", {
        redirectOnUnauthorized: false,
      });
      return res?.data?.folders ?? [];
    },
    enabled: !!user,
    retry: false,
  });
  const userFolders = user ? folders : null;

  // add-on 사이드바 섹션 — 주요 메뉴와 최근 대화 사이 (Base 는 어떤 add-on 인지 모른다)
  const sidebarSections = enabledAddons
    .flatMap((a) => a.sidebarSections ?? [])
    .slice()
    .sort((a, b) => a.order - b.order);

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  // 사이드바 검색 — 최근 대화 제목 필터 (전체 검색은 히스토리 페이지)
  const normalizedQuery = query.trim().toLowerCase();
  const filteredSessions = normalizedQuery
    ? sessions.filter((s) =>
        (s.title ?? s.name ?? t("untitledChat")).toLowerCase().includes(normalizedQuery),
      )
    : sessions;

  // OpenWork형 시간대 그룹핑 — 최신순 20개를 today/yesterday/previous7Days/older 로 묶는다.
  const groupedSessions = SESSION_GROUP_ORDER.map((key) => ({
    key,
    rows: filteredSessions
      .slice(0, SIDEBAR_RECENT_LIMIT)
      .filter((s) => sessionGroupKey(s.updatedAt ?? s.createdAt) === key),
  })).filter((g) => g.rows.length > 0);

  const renderRow = (s: SidebarConversation, index = 0) => {
    const sid = conversationId(s);
    const title = s.title ?? s.name ?? t("untitledChat");
    if (!sid) {
      return (
        <li key={index}>
          <button type="button" className={rowClass(size, { kind: "chat" })} disabled>
            <span className="min-w-0 truncate">{title}</span>
          </button>
        </li>
      );
    }
    return (
      <ConversationRow
        key={sid}
        row={s}
        title={title}
        active={sid === currentSessionId}
        size={size}
        folders={userFolders}
        onOpen={() => void openSession(sid, s.title ?? s.name)}
        onRename={(next) => renameSession(sid, next)}
        onMove={(folderId) => moveSession(sid, folderId, userFolders?.find((f) => f.id === folderId)?.name)}
        onDelete={() => void deleteSession(sid, title)}
      />
    );
  };

  const navItems = visibleNavItems(user?.role ?? "guest");

  return (
    <aside
      className={cn(
        // relative — 안의 sr-only 알림(absolute)이 사이드바를 기준으로 놓이게
        "relative flex h-full flex-col border-r border-border bg-app",
        size === "drawer" ? "w-full" : "w-[264px]",
      )}
    >
      <div className="flex h-[52px] shrink-0 items-center pl-3.5 pr-2.5">
        <Link href="/" className={cn("flex items-center gap-2 rounded-md transition hover:opacity-80", FOCUS_RING)}>
          <Image
            src="/logo.svg"
            alt="OpenMake"
            width={24}
            height={24}
            className="h-6 w-6 rounded-md object-contain"
          />
          <span className="font-display text-[15px] font-semibold tracking-tight text-fg">OpenMake</span>
        </Link>
      </div>

      {/* ① 새 대화 · 검색 — 늘 보이는 두 행 */}
      <div className="flex shrink-0 flex-col gap-0.5 px-2.5 pb-1.5 pt-1">
        <Link href="/" onClick={() => clearChat()} className={rowClass(size, { strong: true })}>
          <SquarePen className={cn(rowIconClass(size), "text-fg")} aria-hidden />
          {t("newChat")}
        </Link>
        <label
          className={cn(
            rowClass(size),
            "cursor-text focus-within:bg-surface focus-within:text-fg focus-within:outline focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-accent",
          )}
        >
          <Search className={rowIconClass(size)} aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("searchPlaceholder")}
            aria-label={t("searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-fg-2"
          />
        </label>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
        {/* ② 메뉴 */}
        {user && <ActivityStatus size={size} />}
        {navItems.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {navItems.map((item) => {
              const active = isActive(item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={rowClass(size, { active })}
                  >
                    <item.icon className={cn(rowIconClass(size), active && "text-fg")} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{tNav(item.labelKey)}</span>
                    {item.href === "/approvals" && pendingApprovals > 0 && (
                      <span
                        className="ml-auto inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-pill bg-accent px-1.5 text-[11px] font-semibold tabular-nums text-accent-fg"
                        title={tNav("pendingApprovals", { count: pendingApprovals })}
                      >
                        {pendingApprovals}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}

        {/* ③ 폴더 */}
        {user && userFolders && (
          <FolderSection
            folders={userFolders}
            size={size}
            userId={user.id}
            query={query}
            renderRow={(row) => renderRow(row)}
            onCreate={createFolder}
          />
        )}

        {sidebarSections.map((section) => (
          <section.Component
            key={section.id}
            query={query}
            currentSessionId={currentSessionId}
            openSession={(sid, title) => void openSession(sid, title)}
          />
        ))}

        {/* ④ 날짜별 최근 대화 */}
        {sessions.length > 0 && (
          <div className="mt-3.5">
            {filteredSessions.length === 0 && (
              <p className="px-2.5 py-1.5 text-sm text-muted">{t("noResults")}</p>
            )}
            {groupedSessions.map((group, gi) => (
              <section key={group.key} className={cn(gi > 0 && "mt-3.5")}>
                <h2 className={groupHeaderClass(size)}>{t(`groups.${group.key}`)}</h2>
                <ul className="space-y-px">{group.rows.map((s, i) => renderRow(s, i))}</ul>
              </section>
            ))}
          </div>
        )}
        {/* 히스토리 진입점 — 최근 대화 유무와 무관하게 상시 노출 (없으면 이 링크가 /history 유일 경로) */}
        <Link href="/history" className={cn(rowClass(size, { kind: "chat" }), "mt-1 text-muted")}>
          {t("viewAll")} →
        </Link>
      </nav>

      <div className="shrink-0 border-t border-border p-2.5">
        {user && <UsageSummary userId={user.id} />}
        <div className="flex items-center gap-1.5">
          <AccountMenu user={user} size={size} onLogout={() => void logout()} />
          <ThemeToggle />
        </div>
      </div>

      <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
    </aside>
  );
}
