"use client";

/**
 * 본문 인용 [N] 칩 + 팝오버 (F19.4) — 제목·도메인·스니펫·원문 링크. 포커스를 옮기지 않는 경량 팝오버라
 * Escape·바깥 클릭으로 닫는다. 터치(pointer:coarse)도 탭으로 열고 닫는다.
 */
import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ExternalLink } from "lucide-react";
import type { SearchSourceRef } from "@openmake/shared-types";
import { sourceDomain } from "@/lib/citations";

export function CitationChip({ n, source }: { n: number; source?: SearchSourceRef }) {
  const t = useTranslations("chat.citation");
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  if (!source) return <span className="text-muted">[{n}]</span>;
  const domain = sourceDomain(source);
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
      <span ref={wrapRef} className="relative inline-block align-baseline">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={popoverId}
          aria-label={t("chipLabel", { n, title: source.title })}
          className="mx-0.5 inline-flex h-[1.35em] min-w-[1.35em] items-center justify-center rounded border border-border bg-surface-2 px-1 font-mono text-[0.72em] leading-none text-fg-2 hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {n}
        </button>
        {open && (
          <span
            id={popoverId}
            role="dialog"
            aria-label={t("popoverLabel", { n })}
            className="absolute left-0 top-full z-30 mt-1 block w-72 max-w-[80vw] rounded-lg border border-border bg-surface p-3 text-left text-sm shadow-lg"
          >
            <span className="block font-medium leading-snug text-fg">{source.title}</span>
            <span className="mt-0.5 block truncate font-mono text-xs text-muted">{domain}</span>
            {source.snippet && <span className="mt-2 block text-xs leading-relaxed text-fg-2">{source.snippet}</span>}
            <a
              href={source.url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex items-center gap-1 text-xs text-accent underline underline-offset-2 hover:text-accent-hover"
            >
              <ExternalLink className="h-3 w-3" aria-hidden /> {t("open")}
            </a>
          </span>
        )}
      </span>
    </>
  );
}
