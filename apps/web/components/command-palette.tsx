"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { skipToken, useQuery } from "@tanstack/react-query";
import { Folder, MessageSquare, Moon, Search, SquarePen, Sun } from "lucide-react";
import type { ConversationFolder } from "@openmake/shared-types";
import { useAppStore } from "@/lib/store";
import { visibleNavItems } from "@/lib/nav";
import { openChatSession } from "@/lib/open-chat-session";
import { chatSessionHref } from "@/lib/chat-session-link";
import { notify } from "@/lib/toast";
import {
  conversationDateGroup,
  conversationSearchQueryKey,
  conversationsQueryKey,
  fetchRecentConversations,
  searchConversations,
  type ConversationListRow,
} from "@/lib/conversations-query";
import {
  PALETTE_CONVERSATION_LIMIT,
  PALETTE_FOLDER_LIMIT,
  PALETTE_RECENT_LIMIT,
  PALETTE_SEARCH_DEBOUNCE_MS,
  PALETTE_SEARCH_LIMIT,
  PALETTE_SEARCH_MIN_CHARS,
} from "@/lib/constants/workspace-shell";
import { isComposingKey, isMacPlatform, matchShortcut, modKeyLabel, shortcutLabel, useIsMac } from "@/lib/keyboard-shortcuts";
import { cn } from "@/lib/utils";
import { useEnabledWebAddons } from "@/addons/registry";
import { useFocusTrap } from "@/components/ui/primitives";
import { foldersQueryKey } from "@/components/sidebar/folder-section";

type PaletteGroup = "conversations" | "commands" | "navigate";
const GROUP_ORDER: PaletteGroup[] = ["conversations", "commands", "navigate"];

interface PaletteItem {
  key: string;
  group: PaletteGroup;
  /** 거르기·읽기용 글자 */
  label: string;
  /** 검색어를 굵게 한 글자(없으면 label) */
  content?: ReactNode;
  Icon: ComponentType<{ className?: string }>;
  /** 오른쪽 — 날짜·폴더·단축키 */
  trailing?: ReactNode;
  /** 있으면 ⌘↵ 로 새 창에서 연다 */
  href?: string;
  run: () => void;
}

/** 다른 모달(대화상자)이 떠 있는지 — 그 위에 팔레트를 열면 두 포커스 가둠이 다툰다 */
function anotherModalOpen(): boolean {
  return !!document.querySelector('dialog[open], [aria-modal="true"]');
}

/** 검색어를 굵게 — 시안 `.x-cmdk mark`(바탕 없이 진한 글자) */
function emphasize(text: string, query: string): ReactNode {
  const needle = query.trim().toLowerCase();
  const lower = text.toLowerCase();
  if (!needle || lower.length !== text.length) return text;
  const out: ReactNode[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, from)) {
    if (at > from) out.push(text.slice(from, at));
    out.push(
      <mark key={at} className="bg-transparent font-semibold text-fg">
        {text.slice(at, at + needle.length)}
      </mark>,
    );
    from = at + needle.length;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

const rowTime = (r: ConversationListRow) => new Date(r.updatedAt ?? r.createdAt ?? 0).getTime() || 0;
const rowId = (r: ConversationListRow) => r.id ?? r.sessionId;

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-xs border border-border bg-surface-2 px-1 font-sans text-[11px] font-medium text-muted">
      {children}
    </kbd>
  );
}

/** 열린 팔레트 — 닫히면 통째로 내려간다(다시 열면 빈 검색어부터) */
function PaletteDialog({ onClose, startNewChat }: { onClose: () => void; startNewChat: () => void }) {
  const t = useTranslations("commandPalette");
  const tNav = useTranslations("nav");
  const tSidebar = useTranslations("sidebar");
  const tComposer = useTranslations("composer");
  const tChat = useTranslations("chat");
  const router = useRouter();
  const pathname = usePathname();
  const mac = useIsMac();
  const user = useAppStore((s) => s.auth.currentUser);
  const enabledAddons = useEnabledWebAddons();
  const { theme, setTheme } = useTheme();
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  // Esc 는 아래 onKeyDown 이 한글 조합을 확인한 뒤 닫는다 — 가둠에는 Tab 순환·포커스 되돌리기만 맡긴다
  const dialogRef = useFocusTrap<HTMLDivElement>(true);
  const inputRef = useRef<HTMLInputElement>(null);
  // 가둠은 보이는 첫 칸에 포커스를 두지만, 열자마자 칠 수 있게 검색칸을 직접 잡는다(가둠이 열기 전 포커스를 먼저 기억한다)
  useEffect(() => inputRef.current?.focus({ preventScroll: true }), []);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), PALETTE_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // 사이드바와 같은 "최근 대화" 캐시 — 사이드바가 이미 받아 둔 것을 쓰고, 열 때마다 다시 묻지 않는다
  const { data: recent = [] } = useQuery<ConversationListRow[]>({
    queryKey: conversationsQueryKey(user?.id),
    queryFn: fetchRecentConversations,
    retry: false,
    staleTime: Infinity,
  });
  // 본문 검색 — 대화 기록 화면과 같은 서버 검색(?q=), 두 글자부터
  const q = query.trim();
  const searchable = debounced.length >= PALETTE_SEARCH_MIN_CHARS;
  const { data: found, isFetching: searching } = useQuery<ConversationListRow[]>({
    queryKey: conversationSearchQueryKey(user?.id, debounced),
    queryFn: () => searchConversations(debounced, PALETTE_SEARCH_LIMIT),
    enabled: searchable,
    retry: false,
  });
  // 폴더 이름 — 사이드바가 받아 둔 것만 읽는다(여기서 따로 묻지 않는다)
  const { data: folders } = useQuery<ConversationFolder[] | null>({ queryKey: foldersQueryKey(user?.id), queryFn: skipToken });

  const openConversation = useCallback(
    async (sessionId: string, title?: string) => {
      const result = await openChatSession(sessionId, { title });
      if (result === "opened" && pathname !== "/") router.push("/");
      else if (result === "failed") notify({ tone: "error", message: tChat("openSessionFailed") });
    },
    [pathname, router, tChat],
  );

  const items = useMemo<PaletteItem[]>(() => {
    const needle = q.toLowerCase();
    const matches = (text: string) => !needle || text.toLowerCase().includes(needle);
    const titleOf = (r: ConversationListRow) => r.title?.trim() || r.name?.trim() || tSidebar("untitledChat");

    // ── 대화 — 검색어가 없으면 최근 대화, 있으면 최근 대화 제목 + 서버 본문 검색(그 검색어의 결과일 때만)
    let rows: ConversationListRow[];
    if (!needle) {
      rows = recent.slice(0, PALETTE_RECENT_LIMIT);
    } else {
      const byId = new Map<string, ConversationListRow>();
      if (searchable && debounced === q) for (const r of found ?? []) { const id = rowId(r); if (id) byId.set(id, r); }
      for (const r of recent) { const id = rowId(r); if (id && !byId.has(id) && matches(titleOf(r))) byId.set(id, r); }
      rows = [...byId.values()].sort((a, b) => rowTime(b) - rowTime(a)).slice(0, PALETTE_CONVERSATION_LIMIT);
    }
    const conversations: PaletteItem[] = rows.flatMap((r) => {
      const id = rowId(r);
      if (!id) return [];
      const title = titleOf(r);
      const snippet = needle ? r.snippet?.replace(/\s+/g, " ").trim() : undefined;
      const folder = r.folderId ? folders?.find((f) => f.id === r.folderId) : undefined;
      return [{
        key: `c:${id}`,
        group: "conversations" as const,
        label: snippet ? `${title} · “${snippet}”` : title,
        content: (
          <>
            {emphasize(title, q)}
            {snippet && <span className="text-fg-2"> · “{emphasize(snippet, q)}”</span>}
          </>
        ),
        Icon: folder ? Folder : MessageSquare,
        trailing: folder ? folder.name : tSidebar(`groups.${conversationDateGroup(r.updatedAt ?? r.createdAt)}`),
        // ⌘↵ — 대화 링크로 새 창에서 연다(K2)
        href: chatSessionHref(id),
        run: () => void openConversation(id, r.title ?? r.name),
      }];
    });
    // 폴더 — 이름이 검색어와 맞으면(시안 ⌘K 폴더 결과, K1). 고르면 대화 기록을 그 폴더로 걸러 연다. 폴더는 사이드바가 받아 둔 것
    const folderItems: PaletteItem[] = needle
      ? (folders ?? [])
          .filter((f) => matches(f.name))
          .slice(0, PALETTE_FOLDER_LIMIT)
          .map((f) => ({
            key: `f:${f.id}`,
            group: "conversations" as const,
            label: f.name,
            Icon: Folder,
            trailing: t("folder"),
            run: () => {
              useAppStore.getState().requestHistoryFolder(f.id);
              router.push("/history");
            },
          }))
      : [];

    // ── 명령 — 새 대화 · 모드로 새 대화(켜진 add-on 의 채팅 모드) · 테마
    const commandItems: PaletteItem[] = [
      {
        key: "cmd:new-chat",
        group: "commands",
        label: tSidebar("newChat"),
        Icon: SquarePen,
        trailing: <Kbd>{shortcutLabel("newChat", mac)}</Kbd>,
        run: startNewChat,
      },
      // 입력창 모드 메뉴와 같은 순서(toggleOrder)
      ...enabledAddons
        .flatMap((addon) => (addon.chatMode ? [{ id: addon.id, mode: addon.chatMode }] : []))
        .sort((a, b) => a.mode.toggleOrder - b.mode.toggleOrder)
        .map(({ id, mode }) => ({
          key: `cmd:mode:${id}`,
          group: "commands" as const,
          label: t("newChatWithMode", { mode: tComposer(mode.labelKey) }),
          Icon: mode.Icon,
          run: () => {
            startNewChat();
            const s = useAppStore.getState();
            if (s.activeChatMode !== id) s.toggleChatMode(id);
          },
        })),
      {
        key: "cmd:theme",
        group: "commands",
        label: t("toggleTheme"),
        Icon: theme === "dark" ? Sun : Moon,
        trailing: t("themeHint"),
        run: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
    ];
    const commands = commandItems.filter((item) => matches(item.label));

    // ── 이동 — 사이드바 메뉴와 같은 목록(lib/nav)
    const navigate: PaletteItem[] = visibleNavItems(user?.role ?? "guest")
      .map((item) => ({
        key: `nav:${item.href}`,
        group: "navigate" as const,
        label: tNav(item.labelKey),
        Icon: item.icon,
        href: item.href,
        run: () => router.push(item.href),
      }))
      .filter((item) => matches(item.label));

    return [...conversations, ...folderItems, ...commands, ...navigate].map((item) => (item.content ? item : { ...item, content: emphasize(item.label, q) }));
  }, [q, debounced, searchable, found, recent, folders, enabledAddons, user?.role, mac, theme, setTheme, router, startNewChat, openConversation, t, tNav, tSidebar, tComposer]);

  const count = items.length;
  const activeIndex = count === 0 ? -1 : Math.min(active, count - 1);
  const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;
  const optionId = (index: number) => `${listId}-option-${index}`;

  // 키보드로 고른 줄이 목록 밖이면 보이게 굴린다
  useEffect(() => {
    if (activeIndex < 0) return;
    document.getElementById(`${listId}-option-${activeIndex}`)?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, listId]);

  const choose = (index: number, newWindow: boolean) => {
    const item = items[index];
    if (!item) return;
    onClose();
    if (newWindow && item.href) window.open(item.href, "_blank", "noopener,noreferrer");
    else item.run();
  };

  const onInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    // 한글 조합 중의 Enter·화살표는 입력기의 것 — 고르지 않는다
    if (isComposingKey(e.nativeEvent)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (count === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((activeIndex + step + count) % count);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (activeIndex >= 0) choose(activeIndex, mac ? e.metaKey : e.ctrlKey);
    }
  };

  const onDialogKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || isComposingKey(e.nativeEvent)) return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };

  const groupTitles: Record<PaletteGroup, string> = {
    conversations: t("groups.conversations"),
    commands: t("groups.commands"),
    navigate: t("groups.navigate"),
  };
  // 묶음별로 나누되 번호(활성 줄·옵션 id)는 목록 전체에서 센다 — items 는 이미 묶음 순서다
  const indexed = items.map((item, i) => ({ item, i }));
  const sections = GROUP_ORDER.map((group) => ({ group, rows: indexed.filter(({ item }) => item.group === group) })).filter(
    (section) => section.rows.length > 0,
  );

  return (
    <div className="fixed inset-0 z-50" role="presentation">
      <div className="absolute inset-0 bg-black/40" aria-hidden onMouseDown={onClose} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("title")}
        tabIndex={-1}
        onKeyDown={onDialogKeyDown}
        className="absolute left-1/2 top-[min(96px,12vh)] flex max-h-[calc(100dvh-24px)] w-[min(640px,calc(100vw-24px))] -translate-x-1/2 flex-col overflow-hidden rounded-xl bg-surface shadow-pop outline-none in-data-[theme=dark]:bg-surface-2"
      >
        <div className="flex h-[54px] shrink-0 items-center gap-2.5 border-b border-border px-4">
          <Search className="h-[18px] w-[18px] shrink-0 text-muted" aria-hidden />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={count > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeItem ? optionId(activeIndex) : undefined}
            aria-label={t("inputLabel")}
            placeholder={t("placeholder")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onInputKeyDown}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-muted sm:text-[15.5px]"
          />
          <Kbd>esc</Kbd>
        </div>

        <div id={listId} role="listbox" aria-label={t("results")} className="min-h-0 overflow-y-auto p-1.5 sm:max-h-[356px]">
          {sections.map(({ group, rows }) => (
            <div key={group} role="group" aria-label={groupTitles[group]}>
              <div aria-hidden className="px-2.5 pb-1 pt-2.5 text-xs font-medium text-muted">
                {groupTitles[group]}
              </div>
              {rows.map(({ item, i }) => {
                const selected = i === activeIndex;
                return (
                  <div
                    key={item.key}
                    id={optionId(i)}
                    role="option"
                    aria-selected={selected}
                    onMouseMove={() => {
                      if (!selected) setActive(i);
                    }}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => choose(i, mac ? e.metaKey : e.ctrlKey)}
                    className={cn(
                      "flex h-10 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm text-fg pointer-coarse:h-11",
                      selected && "bg-[var(--color-overlay-hover,var(--surface-3))] in-data-[theme=dark]:bg-surface-3",
                    )}
                  >
                    <item.Icon className="h-4 w-4 shrink-0 text-muted" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{item.content}</span>
                    {item.trailing && (
                      <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted">{item.trailing}</span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {count === 0 && <p className="px-4 py-6 text-center text-sm text-muted">{searching ? t("searching") : t("empty")}</p>}

        <div className="flex shrink-0 flex-wrap items-center gap-3.5 border-t border-border px-4 py-2 text-xs text-muted pointer-coarse:hidden">
          <span className="inline-flex items-center gap-1.5"><Kbd>↑↓</Kbd>{t("footer.move")}</span>
          <span className="inline-flex items-center gap-1.5"><Kbd>↵</Kbd>{t("footer.open")}</span>
          {activeItem?.href && (
            <span className="inline-flex items-center gap-1.5"><Kbd>{`${modKeyLabel(mac)}↵`}</Kbd>{t("footer.newWindow")}</span>
          )}
        </div>

        <p role="status" aria-live="polite" className="sr-only">
          {q ? t("resultCount", { count }) : ""}
        </p>
      </div>
    </div>
  );
}

/**
 * 명령 팔레트 — 시안 v2 "⌘K · 대화 본문 · 폴더 · 명령 · 이동을 한 곳에서".
 * 워크스페이스에 하나 놓이고, 단축키(⌘K/Ctrl+K 팔레트 · ⌘⇧O 새 대화 · ⌘\ 사이드바 접기)도 여기서 받는다.
 * 대화 검색은 새 API 없이 사이드바의 최근 대화 캐시와 대화 기록 화면의 본문 검색(`?q=`)을 그대로 쓴다.
 */
export function CommandPalette() {
  const open = useAppStore((s) => s.commandPaletteOpen);
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const router = useRouter();
  const pathname = usePathname();

  const startNewChat = useCallback(() => {
    useAppStore.getState().clearChat();
    if (pathname !== "/") router.push("/");
  }, [pathname, router]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 원격 브라우저 화면처럼 키를 먼저 가져간 곳, 한글 조합 중인 입력은 건드리지 않는다
      if (e.defaultPrevented || isComposingKey(e)) return;
      const id = matchShortcut(e, isMacPlatform());
      if (!id) return;
      const s = useAppStore.getState();
      if (id === "commandPalette") {
        if (!s.commandPaletteOpen && anotherModalOpen()) return;
        e.preventDefault();
        s.setCommandPaletteOpen(!s.commandPaletteOpen);
      } else if (id === "newChat") {
        if (anotherModalOpen()) return;
        e.preventDefault();
        startNewChat();
      } else {
        e.preventDefault();
        s.toggleSidebarCollapsed();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [startNewChat]);

  const close = useCallback(() => setOpen(false), [setOpen]);
  return open ? <PaletteDialog onClose={close} startNewChat={startNewChat} /> : null;
}
