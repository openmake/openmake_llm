"use client";

import { useEffect, useId, type ComponentType, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";

/** 모드 메뉴의 한 줄 — Base 토글(생각·에이전트)과 켜진 add-on 의 채팅 모드(chatMode 확장점)를 같은 모양으로 그린다. */
export interface ModeToggle {
  key: string;
  on: boolean;
  icon: ComponentType<{ className?: string }>;
  label: string;
  /** 스위치 아래 한 줄 설명 — 없으면 라벨만 */
  description?: string;
  order: number;
  /** 가로채기 모드 — 백엔드가 전용 파이프라인을 타며 일반 도구·아티팩트를 무시한다(앰버 신호) */
  intercept: boolean;
  flip: () => void;
}

interface ModeMenuProps {
  id: string;
  /** 메뉴 제목(모드) — 패널의 접근 이름이기도 하다 */
  heading: string;
  /** 가로채기 모드 묶음의 제목 */
  interceptHeading: string;
  toggles: readonly ModeToggle[];
  /** 켜진 토글 아래에 붙는 조절 행(추론 강도·승인 방식·로컬 실행 등) — 토글 key 로 찾는다 */
  subRows?: Readonly<Record<string, ReactNode>>;
  /** 토글 뒤에 붙는 영역(응답 스타일·컨텍스트 선택 등) */
  footer?: ReactNode;
  /** 빈 화면에서 입력창이 가운데 떠 있으면 넓은 화면에서는 아래로 연다(위에는 인사·제목이 있다) */
  openBelow?: boolean;
  panelRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}

const FOCUSABLE = 'button:not([disabled]), a[href], select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * 입력창의 모드 메뉴 — 스위치와 설명이 있는 줄, 켠 모드의 조절 행, 응답 스타일.
 * 열리면 첫 항목으로 포커스를 옮기고 ↑↓·Home·End 로 항목을 옮겨 다니며, Esc 는 닫고 트리거로 돌아간다.
 * 포커스가 메뉴 밖(트리거 제외)으로 나가도 닫는다. 바깥 pointerdown 닫기는 부르는 쪽이 맡는다(투명 막 금지 — outside-pointer).
 */
export function ModeMenu({ id, heading, interceptHeading, toggles, subRows, footer, openBelow, panelRef, triggerRef, onClose }: ModeMenuProps) {
  const focusables = () => Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);

  useEffect(() => {
    focusables()[0]?.focus({ preventScroll: true });
    // 열릴 때 한 번만 — 다시 그릴 때마다 포커스를 뺏지 않는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      triggerRef.current?.focus();
      return;
    }
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(e.key)) return;
    // 목록 상자(select) 안의 화살표는 그 상자가 쓴다
    if ((e.target as HTMLElement).tagName === "SELECT" && (e.key === "ArrowDown" || e.key === "ArrowUp")) return;
    const items = focusables();
    if (items.length === 0) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home" ? 0
        : e.key === "End" ? items.length - 1
          : e.key === "ArrowDown" ? (at + 1) % items.length
            : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (!next || panelRef.current?.contains(next) || triggerRef.current?.contains(next)) return;
    onClose();
  };

  const regular = toggles.filter((m) => !m.intercept);
  const intercepting = toggles.filter((m) => m.intercept);

  return (
    <div
      ref={panelRef}
      id={id}
      role="dialog"
      aria-label={heading}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      // 폭 · 자리 — 시안 .x-pop(모드 메뉴) 300, 왼쪽은 입력창에서 44(모드 단추 바로 아래 · 위로 줄을 맞춘다). 좁은 폭은 입력창 폭 그대로
      className={cn(
        "absolute bottom-full left-0 right-0 z-40 mb-2 max-h-[min(70vh,34rem)] overflow-y-auto rounded-xl border border-border bg-surface p-1.5 text-left [box-shadow:var(--sh-pop,var(--sh-3))] sm:left-11 sm:right-auto sm:w-75",
        openBelow && "md:bottom-auto md:top-full md:mb-0 md:mt-2",
      )}
    >
      <p className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-muted">{heading}</p>
      {regular.map((m) => (
        <ModeRow key={m.key} toggle={m} subRow={m.on ? subRows?.[m.key] : undefined} />
      ))}
      {intercepting.length > 0 && (
        <>
          <div className="mx-2 my-1 border-t border-border" aria-hidden />
          <p className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-muted">{interceptHeading}</p>
          {intercepting.map((m) => (
            <ModeRow key={m.key} toggle={m} subRow={m.on ? subRows?.[m.key] : undefined} />
          ))}
        </>
      )}
      {footer}
    </div>
  );
}

function ModeRow({ toggle: m, subRow }: { toggle: ModeToggle; subRow?: ReactNode }) {
  const descId = useId();
  const onTrack = m.intercept ? "bg-warn" : "bg-accent";
  return (
    <div>
      <div className="relative flex min-h-11 items-start gap-3 rounded-lg px-2.5 py-2 transition-colors hover:bg-surface-2">
        <m.icon className={cn("mt-0.5 h-[18px] w-[18px] shrink-0", m.on ? (m.intercept ? "text-warn" : "text-accent") : "text-muted")} />
        <div className="min-w-0 flex-1">
          {/* 줄 전체를 누를 수 있게 버튼의 ::after 를 줄 크기로 편다 — 접근 이름은 라벨, 설명은 aria-describedby */}
          <button
            type="button"
            role="switch"
            aria-checked={m.on}
            aria-describedby={m.description ? descId : undefined}
            data-mode-item={m.key}
            onClick={m.flip}
            className="block text-left text-sm font-medium text-fg outline-none after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-accent"
          >
            {m.label}
          </button>
          {m.description && (
            <p id={descId} className="mt-0.5 text-xs leading-snug text-muted">
              {m.description}
            </p>
          )}
        </div>
        <span
          aria-hidden
          className={cn("relative mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full transition-colors", m.on ? onTrack : "bg-border-strong")}
        >
          <span
            className={cn(
              "absolute top-0.5 h-4 w-4 rounded-full bg-surface shadow-1 transition-transform",
              m.on ? "translate-x-[1.125rem]" : "translate-x-0.5",
            )}
          />
        </span>
      </div>
      {subRow && <div className="space-y-2 pb-2 pl-[2.625rem] pr-2.5">{subRow}</div>}
    </div>
  );
}

/** 메뉴 안의 한 칸짜리 선택(응답 스타일·추론 강도·승인 방식) — 고른 칸은 aria-pressed */
export function ModeSegmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { v: T; label: string; hint?: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted">{label}</p>
      <div role="group" aria-label={label} className="flex rounded-lg bg-surface-2 p-0.5">
        {options.map((o) => (
          <button
            key={o.v}
            type="button"
            aria-pressed={value === o.v}
            title={o.hint}
            onClick={() => onChange(o.v)}
            className={cn(
              "min-h-8 flex-1 rounded-md px-2 text-xs font-medium transition pointer-coarse:min-h-11",
              value === o.v ? "bg-surface text-fg shadow-1" : "text-muted hover:text-fg",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
