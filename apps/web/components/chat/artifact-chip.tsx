"use client";

/**
 * 답변 속 `[[artifact:id]]` → 아티팩트 카드(시안 v2 "아티팩트 칩 → 미리보기 카드"). 누르면 패널에서 연다.
 * 메타는 지금 아는 것만 — 종류 · 만드는 중(또는 끊겨 저장 안 됨) · 줄 수. 판 번호는 패널이 따로 읽으므로 카드에는 적지 않는다.
 * 제목은 `data-chip-title` 에 둔다(메타와 나눠 읽는 시험이 있다).
 * 모양은 시안 .x-artcard — 420 · 높이 62(위아래 10 · 썸네일 56×42 모서리 8) · 모서리 12 · 테두리는 크기를 바꾸지 않는 안쪽 선(ring).
 * 패널에 열린 카드는 옅은 강조 바탕 + 강조색 55% 선(.x-artcard.on), 다크 바탕은 surface-2(시안 다크 규칙이 열린 카드에도 이긴다).
 * `fallback` — 저장된 본문에 남은 태그 원문에서 꺼낸 아티팩트(lib/raw-artifacts, 서버에 없음). store 에 같은 id 가 없을 때
 * 그것으로 그리고, 누르면 store 에 올려 패널에서 받은 본문을 연다(패널은 "저장 안 됨" 으로 서버 동작을 감춘다).
 */
import { AppWindow, Atom, ChartColumn, ChevronRight, FileCode2, FileText, Image as ImageIcon, Table2, Workflow, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { isArtifactInterrupted, useAppStore, type Artifact } from "@/lib/store";
import { cn } from "@/lib/utils";
import { countLines } from "./artifact-body";

/**
 * 카드 썸네일 아이콘 — 종류로 고른다(시안 v2 .x-artcard .th, AR4). 모르는 종류 · 코드는 코드 파일 아이콘.
 * 이름(data-kind-icon)은 시험이 읽는다.
 */
export const ARTIFACT_KIND_ICONS: Readonly<Record<string, { icon: LucideIcon; name: string }>> = {
  html: { icon: AppWindow, name: "html" },
  react: { icon: Atom, name: "react" },
  chart: { icon: ChartColumn, name: "chart" },
  csv: { icon: Table2, name: "table" },
  markdown: { icon: FileText, name: "document" },
  svg: { icon: ImageIcon, name: "image" },
  mermaid: { icon: Workflow, name: "diagram" },
};
const CODE_ICON = { icon: FileCode2, name: "code" } as const;

export function artifactKindIcon(kind: string | undefined): { icon: LucideIcon; name: string } {
  return (kind && ARTIFACT_KIND_ICONS[kind]) || CODE_ICON;
}

export function ArtifactChip({ id, fallback }: { id: string; fallback?: Artifact }) {
  const t = useTranslations("chat");
  const ta = useTranslations("artifacts");
  const stored = useAppStore((s) => s.artifacts.find((a) => a.id === id));
  const artifact = stored ?? fallback;
  // 받다가 답이 끊겨 저장되지 않은 것 — 메타에 작게 알린다(패널은 서버가 필요한 동작을 감추고 한 줄 안내를 둔다)
  const interrupted = useAppStore((s) => isArtifactInterrupted(s, s.artifacts.find((a) => a.id === id) ?? fallback));
  // 패널이 지금 보여 주는 아티팩트 — 패널의 활성 판정(activeArtifactId, 없으면 마지막)과 같다.
  const shownInPanel = useAppStore(
    (s) => s.artifactPanelOpen && (s.artifacts.find((a) => a.id === s.activeArtifactId) ?? s.artifacts[s.artifacts.length - 1])?.id === id,
  );
  const setActiveArtifact = useAppStore((s) => s.setActiveArtifact);
  const setArtifactPanelOpen = useAppStore((s) => s.setArtifactPanelOpen);
  const registerArtifacts = useAppStore((s) => s.registerArtifacts);
  const title = artifact?.title || t("artifactFallback");
  const kindIcon = artifactKindIcon(artifact?.kind);
  const KindIcon = kindIcon.icon;
  const kindLabel = artifact ? (artifact.kind === "code" && artifact.lang ? artifact.lang : artifact.kind).toUpperCase() : null;
  const meta = artifact
    ? [kindLabel, artifact.streaming ? ta("generating") : interrupted ? ta("panel.unsaved") : null, ta("panel.lines", { count: countLines(artifact.content) })].filter(Boolean).join(" · ")
    : null;
  return (
    <button
      type="button"
      onClick={() => {
        if (!stored && fallback) registerArtifacts([fallback]);
        setActiveArtifact(id);
        setArtifactPanelOpen(true);
      }}
      data-shown={shownInPanel || undefined}
      className={cn(
        "my-2 flex w-full max-w-[420px] items-center gap-3 rounded-[var(--radius-container)] bg-surface py-2.5 pl-2.5 pr-3 text-left ring-1 ring-inset transition-shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [[data-theme=dark]_&]:bg-surface-2",
        shownInPanel
          ? "bg-[color-mix(in_srgb,var(--accent-soft)_60%,var(--surface))] shadow-1 ring-accent/55"
          : "ring-border hover:shadow-2 hover:ring-border-strong",
      )}
    >
      <span aria-hidden data-kind-icon={kindIcon.name} className="grid h-[42px] w-14 shrink-0 place-items-center rounded-[var(--radius-element)] bg-surface-2 text-muted">
        <KindIcon className={cn("h-5 w-5", artifact?.streaming && "animate-pulse")} />
      </span>
      <span className="min-w-0 flex-1">
        <span data-chip-title className="block truncate text-sm font-medium text-fg">{title}</span>
        {meta && <span className="block truncate text-xs text-muted">{meta}</span>}
      </span>
      <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-muted" />
    </button>
  );
}
