"use client";

/**
 * 대화 폴더 색(227) — 폴더 줄의 색 점과 폴더 만들기 · 고치기의 색 고르기.
 * 색은 서버가 주는 이름(@openmake/config CONVERSATION_FOLDER_COLORS)이고 실제 색은 디자인 토큰(lib/constants/folder-colors)이다.
 * 색만으로 뜻을 전하지 않는다 — 점은 폴더 이름 옆의 꾸밈(aria-hidden)이고, 고르기의 칸마다 색 이름(aria-label · title)과
 * 고른 칸의 ✓ 가 있다.
 */
import { useRef, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { Check, Folder, FolderOpen } from "lucide-react";
import type { ConversationFolderColor } from "@openmake/config";
import { FOLDER_COLOR_CHOICES, FOLDER_COLOR_CLASS, folderColorOf } from "@/lib/constants/folder-colors";
import { cn } from "@/lib/utils";

/** 시안 `.x-folder-c` — 8×8 · 모서리 3. 이름 옆 꾸밈이라 읽지 않는다 */
export function FolderColorDot({ color, className }: { color: ConversationFolderColor; className?: string }) {
  return (
    <span
      aria-hidden
      data-folder-color={color}
      className={cn("inline-block h-2 w-2 shrink-0 rounded-[3px]", FOLDER_COLOR_CLASS[color], className)}
    />
  );
}

/**
 * 폴더 줄 앞의 표시 — 색이 있으면 색 점(아이콘 자리 가운데), 없으면 종전 폴더 아이콘.
 * `iconClassName` 은 아이콘 크기 · 색(행마다 다르다), 점은 같은 자리를 차지하도록 그 크기의 칸 가운데에 둔다.
 */
export function FolderMark({
  folder,
  open = false,
  iconClassName,
}: {
  folder: { color?: string | null };
  open?: boolean;
  iconClassName: string;
}) {
  const color = folderColorOf(folder);
  if (!color) {
    const Icon = open ? FolderOpen : Folder;
    return <Icon className={iconClassName} aria-hidden />;
  }
  return (
    <span aria-hidden className={cn(iconClassName, "grid place-items-center")}>
      <FolderColorDot color={color} />
    </span>
  );
}

/**
 * 폴더 색 고르기 — 라디오 묶음(색 없음 + 정해진 색). 방향키로 옮기면 그 칸이 골라진다(라디오와 같은 규칙), Tab 은 묶음을 한 번에 지난다.
 * 칸은 24px(터치에서는 44px)이고 고른 칸에는 ✓ 를 그린다.
 */
export function FolderColorPicker({
  value,
  onChange,
  disabled = false,
  className,
}: {
  value: ConversationFolderColor | null;
  onChange: (color: ConversationFolderColor | null) => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations("folderColors");
  const options: (ConversationFolderColor | null)[] = [null, ...FOLDER_COLOR_CHOICES];
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = Math.max(0, options.indexOf(value));

  const move = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = options.length - 1;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown" ? (index === last ? 0 : index + 1)
      : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (index === 0 ? last : index - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? last
      : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(options[next]);
    refs.current[next]?.focus();
  };

  return (
    <div role="radiogroup" aria-label={t("label")} className={cn("flex flex-wrap items-center gap-1", className)}>
      {options.map((color, i) => {
        const checked = i === selected;
        const name = color ? t(color) : t("none");
        return (
          <button
            key={color ?? "none"}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={name}
            title={name}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            data-folder-color-option={color ?? "none"}
            onClick={() => onChange(color)}
            onKeyDown={(e) => move(e, i)}
            className={cn(
              "grid h-6 w-6 shrink-0 place-items-center rounded-md transition-colors pointer-coarse:h-11 pointer-coarse:w-11",
              "outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
              "hover:bg-[var(--color-overlay-hover,var(--surface-3))] disabled:opacity-50",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "grid h-4 w-4 place-items-center rounded-[5px]",
                color ? FOLDER_COLOR_CLASS[color] : "border border-dashed border-border-strong",
                checked && "ring-2 ring-fg ring-offset-1 ring-offset-surface",
              )}
            >
              {/* 색 칸의 ✓ 는 바탕색(라이트는 밝게 · 다크는 어둡게) — 토큰 색이 테마마다 밝기가 달라 흰색 하나로는 다크에서 흐리다 */}
              {checked && <Check className={cn("h-3 w-3", color ? "text-[color:var(--canvas,var(--bg))]" : "text-fg")} strokeWidth={3} />}
            </span>
          </button>
        );
      })}
    </div>
  );
}
