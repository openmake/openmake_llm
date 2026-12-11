"use client";

/**
 * 답변 속 `[[artifact:id]]` → 아티팩트 카드(시안 v2 "아티팩트 칩 → 미리보기 카드"). 누르면 패널에서 연다.
 * 메타는 지금 아는 것만 — 종류 · 만드는 중 · 줄 수. 판 번호는 패널이 따로 읽으므로 카드에는 적지 않는다.
 * 제목은 `data-chip-title` 에 둔다(메타와 나눠 읽는 시험이 있다).
 */
import { ChevronRight, FileCode2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { countLines } from "./artifact-body";

export function ArtifactChip({ id }: { id: string }) {
  const t = useTranslations("chat");
  const ta = useTranslations("artifacts");
  const artifact = useAppStore((s) => s.artifacts.find((a) => a.id === id));
  // 패널이 지금 보여 주는 아티팩트 — 패널의 활성 판정(activeArtifactId, 없으면 마지막)과 같다.
  const shownInPanel = useAppStore(
    (s) => s.artifactPanelOpen && (s.artifacts.find((a) => a.id === s.activeArtifactId) ?? s.artifacts[s.artifacts.length - 1])?.id === id,
  );
  const setActiveArtifact = useAppStore((s) => s.setActiveArtifact);
  const setArtifactPanelOpen = useAppStore((s) => s.setArtifactPanelOpen);
  const title = artifact?.title ?? t("artifactFallback");
  const kindLabel = artifact ? (artifact.kind === "code" && artifact.lang ? artifact.lang : artifact.kind).toUpperCase() : null;
  const meta = artifact
    ? [kindLabel, artifact.streaming ? ta("generating") : null, ta("panel.lines", { count: countLines(artifact.content) })].filter(Boolean).join(" · ")
    : null;
  return (
    <button
      type="button"
      onClick={() => {
        setActiveArtifact(id);
        setArtifactPanelOpen(true);
      }}
      className={cn(
        "my-2 flex w-full max-w-md items-center gap-3 rounded-xl border bg-surface px-2.5 py-2 text-left transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        shownInPanel ? "border-accent" : "border-border",
      )}
    >
      <span aria-hidden className="grid h-10 w-12 shrink-0 place-items-center rounded-lg bg-surface-2 text-accent">
        <FileCode2 className={cn("h-4 w-4", artifact?.streaming && "animate-pulse")} />
      </span>
      <span className="min-w-0 flex-1">
        <span data-chip-title className="block truncate text-sm font-medium text-fg">{title}</span>
        {meta && <span className="block truncate text-xs text-muted">{meta}</span>}
      </span>
      <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-muted" />
    </button>
  );
}
