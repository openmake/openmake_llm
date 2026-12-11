"use client";

import Link from "next/link";
import type { ComponentType, ReactNode } from "react";
import { useTooltip } from "@astryxdesign/core/Tooltip";
import { cn } from "@/lib/utils";
import { FOCUS_RING, ROW_ACTIVE, ROW_HOVER } from "./styles";

/**
 * 아이콘만 있는 사이드바 단추 — 접힌 레일(시안 v2 `.x-side.rail .x-row` 40×40)과 사이드바 접기 단추.
 * 이름은 aria-label 이고, 툴팁(Astryx, 반전 바탕 — 시안 `.x-rail-tip`)은 같은 이름을 보여 줄 뿐이라
 * 설명(aria-describedby)으로 잇지 않는다(같은 말을 두 번 읽지 않게). 단축키는 aria-keyshortcuts 로 알린다.
 */
export function RailItem({
  label,
  Icon,
  href,
  onClick,
  active = false,
  badge,
  shortcut,
  ariaKeyshortcuts,
  ariaExpanded,
  hasPopup,
  small = false,
  placement = "end",
}: {
  /** 단추 이름이자 툴팁 글자 */
  label: string;
  Icon: ComponentType<{ className?: string }>;
  /** 있으면 링크 */
  href?: string;
  onClick?: () => void;
  active?: boolean;
  /** 아이콘 모서리의 작은 표시(승인 대기 수 등) — 이름에 이미 담긴 내용이라 읽지 않는다 */
  badge?: ReactNode;
  /** 툴팁에 함께 보이는 단축키 표기(⌘K 등) */
  shortcut?: string;
  ariaKeyshortcuts?: string;
  ariaExpanded?: boolean;
  hasPopup?: "dialog";
  /** 펼친 사이드바 윗줄의 작은 단추(28px) — 기본은 레일 칸(40px) */
  small?: boolean;
  placement?: "end" | "below";
}) {
  // 이름이 곧 툴팁 글자라 describedBy 는 쓰지 않는다(위 설명)
  const { ref: tipRef, renderTooltip } = useTooltip({ placement });
  const className = cn(
    "relative grid shrink-0 place-items-center rounded-md transition-colors",
    FOCUS_RING,
    small ? "h-7 w-7 pointer-coarse:h-11 pointer-coarse:w-11" : "h-10 w-10 pointer-coarse:h-11 pointer-coarse:w-11",
    active ? ROW_ACTIVE : cn("text-fg-2", ROW_HOVER),
  );
  const inner = (
    <>
      <Icon className={cn("h-[18px] w-[18px]", active ? "text-fg" : "text-muted")} aria-hidden />
      {badge}
    </>
  );
  return (
    <>
      {href ? (
        <Link
          ref={tipRef}
          href={href}
          onClick={onClick}
          aria-label={label}
          aria-current={active ? "page" : undefined}
          aria-keyshortcuts={ariaKeyshortcuts}
          className={className}
        >
          {inner}
        </Link>
      ) : (
        <button
          ref={tipRef}
          type="button"
          onClick={onClick}
          aria-label={label}
          aria-expanded={ariaExpanded}
          aria-haspopup={hasPopup}
          aria-keyshortcuts={ariaKeyshortcuts}
          className={className}
        >
          {inner}
        </button>
      )}
      {renderTooltip(
        <span className="whitespace-nowrap text-xs">
          {label}
          {shortcut && <span className="ml-1.5 opacity-75">{shortcut}</span>}
        </span>,
      )}
    </>
  );
}

/** 아이콘 모서리의 수 — 시안 레일의 "승인 대기 · 2" 배지 */
export function RailCount({ count }: { count: number }) {
  return (
    <span
      aria-hidden
      className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-pill bg-accent px-1 text-[10px] font-semibold tabular-nums text-accent-fg"
    >
      {count}
    </span>
  );
}
