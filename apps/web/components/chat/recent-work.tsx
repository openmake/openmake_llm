"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, MessageSquare } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useAppStore } from "@/lib/store";
import { conversationsQueryKey, type ConversationRow } from "@/lib/conversations-query";
import { openChatSession } from "@/lib/open-chat-session";
import { notify } from "@/lib/toast";

/** 빈 화면에 보이는 최근 대화 수 */
export const RECENT_WORK_LIMIT = 3;

const timeOf = (row: ConversationRow): number => {
  const ms = Date.parse(row.updatedAt ?? row.createdAt ?? "");
  return Number.isNaN(ms) ? 0 : ms;
};

/** 최근에 바뀐 대화부터 limit 개 — id 가 없는 줄은 열 수 없어 뺀다. */
export function recentConversations(rows: readonly ConversationRow[] | undefined, limit = RECENT_WORK_LIMIT): ConversationRow[] {
  return (rows ?? [])
    .filter((r) => r.id ?? r.sessionId)
    .map((row, index) => ({ row, index }))
    .sort((a, b) => timeOf(b.row) - timeOf(a.row) || a.index - b.index)
    .slice(0, limit)
    .map(({ row }) => row);
}

/**
 * 빈 화면의 "이어서 하기" — 최근 대화 카드(제목·시간만). 서버가 주지 않는 값(출처 수·답 개수 등)은 그리지 않는다.
 * 목록은 사이드바가 받아 둔 "최근 대화" 캐시에서 읽기만 한다(ChatHeaderTitle 과 같은 방식) — 이 카드 때문에 목록을 부르지 않는다.
 * 대화가 없으면 영역 전체를 숨긴다. 모바일에서는 숨긴다(입력창과 빠른 시작만 남긴다).
 */
export function RecentWork() {
  const t = useTranslations("chat");
  const tSidebar = useTranslations("sidebar");
  const format = useFormatter();
  const client = useQueryClient();
  const userId = useAppStore((s) => s.auth.currentUser?.id);
  const queryKey = conversationsQueryKey(userId);
  const queryHash = hashKey(queryKey);
  const subscribe = useCallback(
    (onChange: () => void) =>
      client.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === queryHash) onChange();
      }),
    [client, queryHash],
  );
  const readRows = () => client.getQueryData<ConversationRow[]>(queryKey);
  const rows = useSyncExternalStore(subscribe, readRows, readRows);
  // 상대 시간의 기준 시각 — 브라우저에서 마운트한 뒤에 정한다(서버 HTML 과 어긋나지 않게)
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);

  const recent = recentConversations(rows);
  if (recent.length === 0) return null;

  const open = async (sessionId: string, title?: string) => {
    const result = await openChatSession(sessionId, { title });
    if (result === "failed") notify({ tone: "error", message: t("openSessionFailed") });
  };

  return (
    <section data-testid="recent-work" className="mx-auto hidden w-full max-w-[49.5rem] shrink-0 px-4 pb-8 pt-8 md:order-2 md:block">
      <div className="mb-2.5 flex items-center justify-between px-0.5">
        <h3 className="text-sm font-medium text-fg-2">{t("emptyState.recent.heading")}</h3>
        <Link
          href="/history"
          className="inline-flex min-h-8 items-center gap-0.5 rounded-md px-2 text-sm text-muted transition hover:bg-surface-2 hover:text-fg"
        >
          {t("emptyState.recent.viewAll")}
          <ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </Link>
      </div>
      <ul className="grid grid-cols-3 gap-2.5">
        {recent.map((row) => {
          const sessionId = (row.id ?? row.sessionId)!;
          const title = row.title?.trim() || row.name?.trim() || undefined;
          const at = timeOf(row);
          return (
            <li key={sessionId} className="min-w-0">
              <button
                type="button"
                onClick={() => void open(sessionId, title)}
                className="grid w-full gap-2 rounded-xl border border-border bg-surface px-3.5 py-3 text-left transition hover:border-border-strong hover:shadow-2"
              >
                <span className="flex items-center gap-1.5 text-xs text-muted">
                  <MessageSquare className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  {now !== null && at > 0
                    ? t("emptyState.recent.meta", { time: format.relativeTime(at, now) })
                    : t("emptyState.recent.kind")}
                </span>
                <span className="truncate text-sm font-medium text-fg">{title ?? tSidebar("untitledChat")}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
