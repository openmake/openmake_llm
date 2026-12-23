"use client";

/**
 * 출처 패널 — 답 아래 "출처 N" 단추가 여는 오른쪽 칸. 그 답의 출처(`sources`)를 제목·도메인·발췌로 보이고, 누르면 원문이 새 탭에서
 * 열린다(rel="noopener noreferrer"). 원격 파비콘은 받지 않는다 — 도메인 첫 글자 원(SourceMark).
 *
 * 오른쪽 칸은 아티팩트 패널과 함께 쓴다 — 둘 중 나중에 연 것만 열린다(규칙은 store `sourcesPanel` 한 곳).
 * 넓은 화면(lg)은 채팅 옆 칸(아티팩트 패널과 같은 경계), 좁은 화면은 오른쪽 드로어(포커스 가둠·Escape·바깥 누르기로 닫기).
 */
import { useId, useSyncExternalStore, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { X } from "lucide-react";
import type { SearchSourceRef } from "@openmake/shared-types";
import { useAppStore, selectOpenSources } from "@/lib/store";
import { sourceDomain } from "@/lib/citations";
import { useFocusTrap } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { SourceMark } from "./citation-chip";

export const SOURCES_PANEL_ID = "chat-sources-panel";
/** 옆 칸으로 놓는 폭 — 아티팩트 패널(lg:relative)과 같은 경계 */
const SIDE_PANEL_QUERY = "(min-width: 1024px)";
/** "출처 N" 단추에 겹쳐 보이는 글자 원 수 */
const SOURCES_BUTTON_MARKS = 3;

function subscribeSidePanel(onChange: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  const mq = window.matchMedia(SIDE_PANEL_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
const sidePanelSnapshot = () => typeof window.matchMedia !== "function" || window.matchMedia(SIDE_PANEL_QUERY).matches;

/** 답 아래 "출처 N" — 겹친 글자 원 + 개수. 그 답의 출처 패널을 열고 닫는다 */
export function SourcesButton({ sources }: { sources: SearchSourceRef[] }) {
  const t = useTranslations("chat.citation.panel");
  const expanded = useAppStore((s) => s.sourcesPanel?.sources === sources);
  const openSourcesPanel = useAppStore((s) => s.openSourcesPanel);
  const closeSourcesPanel = useAppStore((s) => s.closeSourcesPanel);
  const domains = [...new Set(sources.map(sourceDomain))].slice(0, SOURCES_BUTTON_MARKS);
  return (
    <button
      type="button"
      data-testid="sources-button"
      aria-expanded={expanded}
      aria-controls={expanded ? SOURCES_PANEL_ID : undefined}
      onClick={() => (expanded ? closeSourcesPanel() : openSourcesPanel(sources))}
      className={cn(
        "mr-1 inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full pl-1.5 pr-2.5 text-[13px] font-medium text-fg-2 ring-1 ring-inset ring-border transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11",
        expanded && "bg-accent-soft text-accent ring-accent",
      )}
    >
      <span className="flex" aria-hidden="true">
        {domains.map((d, i) => (
          <SourceMark
            key={d}
            domain={d}
            className={cn("size-[18px] ring-2 ring-[color:var(--canvas,var(--bg))] before:text-[length:10px]", i > 0 && "-ml-1.5")}
          />
        ))}
      </span>
      {t("button", { count: sources.length })}
    </button>
  );
}

/** 출처 카드 — 카드 전체가 원문 링크(새 탭) */
function SourceCard({ source }: { source: SearchSourceRef }) {
  const domain = sourceDomain(source);
  return (
    <a
      href={source.url || undefined}
      target="_blank"
      rel="noopener noreferrer"
      data-source-n={source.n}
      // 시안 .x-src — 모서리 12 · 여백 12/14, 다크 바탕 surface-2
      className="block rounded-[var(--radius-container)] bg-surface px-3.5 py-3 text-[13px] ring-1 ring-inset ring-border transition hover:ring-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent [[data-theme=dark]_&]:bg-surface-2"
    >
      <span className="flex items-center gap-1.5 text-xs text-muted">
        <SourceMark domain={domain} className="size-4 before:text-[length:9px]" />
        <span className="min-w-0 truncate">{domain}</span>
        <span className="ml-auto shrink-0 font-mono text-[11px]">{source.n}</span>
      </span>
      <span className="mt-1 block font-medium leading-snug text-fg">{source.title}</span>
      {source.snippet && <span className="mt-1 line-clamp-4 leading-relaxed text-muted">{source.snippet}</span>}
    </a>
  );
}

export function SourcesPanel() {
  const t = useTranslations("chat.citation.panel");
  const sources = useAppStore(selectOpenSources);
  const close = useAppStore((s) => s.closeSourcesPanel);
  const isSide = useSyncExternalStore(subscribeSidePanel, sidePanelSnapshot, () => true);
  const titleId = useId();
  const open = sources !== null;
  // 좁은 화면 드로어만 모달 — 옆 칸일 때는 채팅과 함께 쓰므로 포커스를 가두지 않는다
  const panelRef = useFocusTrap<HTMLElement>(open && !isSide, close);

  if (!sources) return null;
  const onKeyDown = (e: KeyboardEvent) => {
    // 드로어의 Escape 는 useFocusTrap 이 받는다
    if (isSide && e.key === "Escape") close();
  };

  return (
    <>
      {!isSide && <div className="fixed inset-0 z-40 bg-black/40" onClick={close} aria-hidden="true" />}
      <aside
        ref={panelRef}
        id={SOURCES_PANEL_ID}
        tabIndex={-1}
        role={isSide ? "complementary" : "dialog"}
        aria-modal={isSide ? undefined : true}
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
        className="fixed inset-y-0 right-0 z-50 flex w-[min(100%,22rem)] flex-col border-l border-border bg-app shadow-3 outline-none lg:relative lg:inset-auto lg:z-auto lg:w-[340px] lg:shrink-0 lg:shadow-none"
      >
        <div className="flex h-[52px] shrink-0 items-center gap-2 pl-[18px] pr-2.5">
          <h2 id={titleId} className="text-sm font-semibold text-fg">
            {t("title", { count: sources.length })}
          </h2>
          <button
            type="button"
            onClick={close}
            aria-label={t("close")}
            className="ml-auto grid h-8 w-8 place-items-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg pointer-coarse:size-11"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="relative min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
          <ol className="space-y-2" data-testid="sources-panel-list">
            {sources.map((s) => (
              <li key={s.n}>
                <SourceCard source={s} />
              </li>
            ))}
          </ol>
          <p className="px-2 pt-2.5 text-xs text-muted">{t("note")}</p>
        </div>
      </aside>
    </>
  );
}
