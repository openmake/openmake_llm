"use client";

/**
 * 본문 인용 알약 + 미리보기 (F19.4 → 시안 v2) — 글자 원 + 도메인 알약. 붙어 있는 인용(`[출처 1, 2]`·`[1][2]`)은
 * `rehypeGroupCitations` 가 링크 하나로 묶어 "도메인 +1" 알약 하나로 그린다(미리보기는 묶인 출처 목록).
 *
 * 미리보기는 지금처럼 누르면(터치·키보드) 열고 닫으며, 마우스는 올리기만 해도 연다(벗어나면 닫힌다 — 누른 뒤에는 남는다).
 * 포커스를 옮기지 않는 경량 팝오버라 Escape·바깥 누르기로 닫는다.
 *
 * 복사: 알약 안의 DOM 글자는 번호뿐이다(글자 크기 0). 글자 원·도메인·"+N" 은 data 속성을 CSS `content: attr()` 로 그려
 * DOM 글자가 아니므로, 답을 골라 복사하면 도메인이 본문에 섞이지 않고 `… 19 20.` 처럼 번호만 남는다.
 */
import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslations } from "next-intl";
import { ExternalLink } from "lucide-react";
import type { SearchSourceRef } from "@openmake/shared-types";
import {
  CITATION_HOVER_CLOSE_MS,
  CITATION_HOVER_OPEN_MS,
  sourceDomain,
  sourceInitial,
  sourceMarkTone,
} from "@/lib/citations";
import { cn } from "@/lib/utils";

/** 출처 글자 원 — 원격 파비콘 대신 도메인 첫 글자. 글자는 CSS 로 그려 복사·텍스트 추출에 섞이지 않는다(장식, 스크린 리더에 숨김). */
export function SourceMark({ domain, className }: { domain: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-initial={sourceInitial(domain)}
      className={cn(
        "inline-grid shrink-0 place-items-center rounded-full font-bold leading-none text-surface before:content-[attr(data-initial)]",
        sourceMarkTone(domain),
        className,
      )}
    />
  );
}

/**
 * 미리보기 한 항목 — 도메인 줄(글자 원·도메인·묶음이면 번호) → 제목 → 발췌 → 원문 열기(새 탭).
 * 시안 .x-hc — 줄 사이 6, 도메인 12px secondary, 제목 14/600 · 1.45, 발췌 13 · 1.55 fg-2,
 * "원문 열기"는 ghost sm 단추(26 · 13/500, 왼쪽 −8 로 글자 줄을 맞춤). 터치는 단추 높이 44.
 */
function SourcePreview({ n, source, showNumber }: { n: number; source: SearchSourceRef; showNumber: boolean }) {
  const t = useTranslations("chat.citation");
  const domain = sourceDomain(source);
  return (
    <span data-cite-n={n} className="grid gap-1.5 [&+&]:mt-3 [&+&]:border-t [&+&]:border-border [&+&]:pt-3">
      <span className="flex items-center gap-1.5 text-xs text-muted">
        <SourceMark domain={domain} className="size-4 before:text-[length:9px]" />
        <span data-cite-domain="" className="min-w-0 truncate">{domain}</span>
        {showNumber && <span className="ml-auto shrink-0 font-mono text-[11px]">{n}</span>}
      </span>
      <span data-cite-title="" className="block text-[14px] font-semibold leading-[1.45] text-fg">{source.title}</span>
      {source.snippet && <span data-cite-snippet="" className="line-clamp-3 text-[13px] leading-[1.55] text-fg-2">{source.snippet}</span>}
      <span className="block">
        <a
          data-cite-open=""
          href={source.url || undefined}
          target="_blank"
          rel="noopener noreferrer"
          className="-ml-2 inline-flex h-[26px] items-center gap-1.5 rounded-[var(--radius-element)] px-2.5 text-[13px] font-medium text-fg-2 transition-colors hover:bg-[var(--color-overlay-hover)] hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-11"
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden /> {t("open")}
        </a>
      </span>
    </span>
  );
}

type OpenedBy = "hover" | "click";

export function CitationChip({ nums, sources }: { nums: number[]; sources: SearchSourceRef[] }) {
  const t = useTranslations("chat.citation");
  const [open, setOpen] = useState<OpenedBy | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverId = useId();

  const clearHoverTimer = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };
  useEffect(() => clearHoverTimer, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  // 마우스만 — 터치는 pointerenter 뒤 click 이 오므로 누르기 경로 하나로 연다
  const onPointerEnter = (e: ReactPointerEvent) => {
    if (e.pointerType !== "mouse") return;
    clearHoverTimer();
    hoverTimer.current = setTimeout(() => setOpen((v) => v ?? "hover"), CITATION_HOVER_OPEN_MS);
  };
  const onPointerLeave = (e: ReactPointerEvent) => {
    if (e.pointerType !== "mouse") return;
    clearHoverTimer();
    hoverTimer.current = setTimeout(() => setOpen((v) => (v === "hover" ? null : v)), CITATION_HOVER_CLOSE_MS);
  };
  // 올려서 열린 미리보기를 누르면 고정, 고정된 것을 누르면 닫는다
  const onClick = () => {
    clearHoverTimer();
    setOpen((v) => (v === "click" ? null : "click"));
  };

  const entries = nums.flatMap((n) => (sources[n - 1] ? [{ n, source: sources[n - 1] }] : []));
  if (entries.length === 0) return <span className="text-muted">{nums.map((n) => `[${n}]`).join("")}</span>;

  const [first, ...rest] = entries;
  const numbers = entries.map((e) => e.n);
  const grouped = rest.length > 0;
  const domain = sourceDomain(first.source);
  const label = grouped
    ? t("groupLabel", { nums: numbers.join(", "), title: first.source.title, more: rest.length })
    : t("chipLabel", { n: first.n, title: first.source.title });

  return (
    <>
      {/*
        칩 앞 구분 공백 — 복사·텍스트 추출에서 칩 번호가 앞 글자·앞 칩과 붙지 않게 한다(`[19][20]` → `1920` 이던 것).
        글자 크기 0 의 보통 공백이라 화면 폭이 0 이고, 앞에 공백이 이미 있으면 CSS 공백 접기로 사라지며(`했다 [19].`
        → `했다 19.`) 줄 첫머리 공백은 줄에서 지워진다. 칩 뒤가 아니라 앞에 두는 것은 `[19].` 가 `19 .` 이 되지
        않게 하려는 것이다. 문단과 같은 인라인 문맥에 있어야 앞 공백과 접히므로 칩 상자(inline-block) 밖에 둔다.
        `sr-only`(absolute)는 쓰지 않는다 — Chromium 에서 복사 결과는 그대로 `1920` 이고 innerText 는 줄바꿈이 되며,
        기준(positioned) 조상이 없는 자리에서는 문서 높이를 늘린다(CLAUDE.md "셸·채팅 스크롤 영역은 relative 필수").
        스크린 리더에는 숨긴다 — 칩 버튼 이름(aria-label)은 그대로.
      */}
      <span aria-hidden="true" className="text-[0px] leading-none">{" "}</span>
      <span
        ref={wrapRef}
        className="relative inline-block align-baseline"
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        <button
          type="button"
          onClick={onClick}
          aria-expanded={open !== null}
          aria-controls={popoverId}
          aria-label={label}
          // 시안 .x-cite — 22px · 12px/500 · 여백 0 8 0 4 · 글자 원 15px(간격 5) · 2px 올림. 단락 · 목록 · 표 어디서나 같은 크기다.
          className={cn(
            "mx-0.5 inline-flex h-[22px] max-w-[16em] items-center rounded-full bg-surface-2 pl-1 pr-2 align-[2px] text-[12px] font-medium leading-none text-fg-2 transition-colors hover:bg-accent-soft hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent",
            open && "bg-accent-soft text-accent ring-1 ring-inset ring-accent",
          )}
        >
          <SourceMark domain={domain} className="mr-[5px] size-[15px] before:text-[length:0.68em]" />
          <span aria-hidden="true" data-domain={domain} className="min-w-0 truncate after:content-[attr(data-domain)]" />
          {grouped && (
            <span
              aria-hidden="true"
              data-more={t("more", { count: rest.length })}
              className="ml-[0.3em] shrink-0 after:content-[attr(data-more)]"
            />
          )}
          {/* 복사·텍스트 추출용 번호(화면 폭 0) — 묶음은 `19 20` */}
          <span className="text-[0px] leading-none">{numbers.join(" ")}</span>
        </button>
        {open && (
          <span
            id={popoverId}
            role="dialog"
            aria-label={grouped ? t("groupPopoverLabel", { nums: numbers.join(", ") }) : t("popoverLabel", { n: first.n })}
            className="absolute left-0 top-full z-30 block pt-1.5 text-left"
          >
            {/* pt 는 알약과 미리보기 사이 다리 — 마우스가 건너가는 동안 벗어남으로 보지 않게 미리보기 상자 밖 여백을 이 요소에 둔다 */}
            {/*
              시안 .x-hc — 320 · 여백 14 · 모서리 container(12) · 팝오버 바탕(다크 surface-2) · --sh-pop(바깥 1px 선 포함이라 border 없음).
              글자 굵기는 400 으로 되돌린다 — 답 본문(다크 300) 안에 놓여 굵기를 물려받지 않게.
            */}
            <span
              data-cite-card=""
              className="block max-h-[min(24rem,60vh)] w-80 max-w-[80vw] overflow-y-auto rounded-[var(--radius-container)] bg-[var(--color-background-popover)] p-3.5 text-[13px] font-normal shadow-[var(--sh-pop,var(--sh-3))] [[data-theme=dark]_&]:bg-surface-2"
            >
              {entries.map(({ n, source }) => (
                <SourcePreview key={n} n={n} source={source} showNumber={grouped} />
              ))}
            </span>
          </span>
        )}
      </span>
    </>
  );
}
