"use client";

import { PanelRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";

/** 아티팩트가 있으면 머리에 남는 패널 토글 — 눌림 상태가 패널 열림이다(시안의 머리 패널 단추). */
export function ArtifactToggle() {
  const t = useTranslations("artifacts");
  const count = useAppStore((s) => s.artifacts.length);
  const open = useAppStore((s) => s.artifactPanelOpen);
  const setOpen = useAppStore((s) => s.setArtifactPanelOpen);

  if (count === 0) return null;
  return (
    <button
      type="button"
      onClick={() => setOpen(!open)}
      aria-pressed={open}
      className={cn(
        // 머리줄 공유 단추와 같은 시안 ghost sm(28 · 13px · 모서리 8, 터치 44) — 눌림(패널 열림)은 강조 바탕
        "inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-element)] px-2.5 text-[13px] font-medium transition-colors pointer-coarse:min-h-11",
        open ? "bg-accent-soft text-accent ring-1 ring-inset ring-accent" : "text-fg-2 hover:bg-[var(--color-overlay-hover)] hover:text-fg",
      )}
    >
      <PanelRight aria-hidden className="h-[15px] w-[15px]" />
      {t("artifactCount", { count })}
    </button>
  );
}
