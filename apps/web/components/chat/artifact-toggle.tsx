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
        "flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-11",
        open
          ? "border-transparent bg-accent-soft text-accent"
          : "border-border bg-surface-2 text-fg-2 hover:bg-surface-3 hover:text-fg",
      )}
    >
      <PanelRight aria-hidden className="h-3.5 w-3.5" />
      {t("artifactCount", { count })}
    </button>
  );
}
