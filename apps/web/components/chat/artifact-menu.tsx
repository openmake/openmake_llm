"use client";

/**
 * 아티팩트 패널의 메뉴 단추(버전 · 내보내기) — APG menu button 패턴.
 *
 * - 단추: Enter·Space·↓ 로 열고 첫 항목(선택된 항목이 있으면 그것)에, ↑ 로 열면 마지막 항목에 초점.
 * - 메뉴: ↑↓·Home·End 이동, Enter·Space 실행(항목이 button 이라 기본 동작), Esc 닫고 단추로 복귀, Tab 은 닫기만.
 * - 바깥 pointerdown 으로 닫는다(투명 막을 깔지 않는다 — lib/outside-pointer 와 같은 판단).
 *
 * 좁은 화면의 패널은 useFocusTrap 이 aside 에 native keydown 을 걸어 Esc 로 패널을 닫는다. React 의 onKeyDown 은 root 에서
 * 돌기 때문에 그보다 늦다 — 메뉴의 Esc 는 메뉴 요소의 native 리스너에서 처리하고 전파를 멈춰 패널이 함께 닫히지 않게 한다.
 * 닫힌 메뉴도 DOM 에 남겨 hidden 으로 숨긴다(aria-controls 대상 유지).
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { isOutside } from "@/lib/outside-pointer";
import { cn } from "@/lib/utils";

export type ArtifactMenuEntry =
  | {
      type: "item";
      key: string;
      label: ReactNode;
      icon?: ReactNode;
      hint?: ReactNode;
      /** 있으면 menuitemradio — 값이 선택 상태 */
      checked?: boolean;
      disabled?: boolean;
      /** 시험·자동화용 표식(예: 버전 번호) */
      value?: string;
      onSelect: () => void;
    }
  | { type: "separator"; key: string }
  | { type: "heading"; key: string; label: ReactNode };

const ITEM_SELECTOR = '[role="menuitem"]:not([disabled]),[role="menuitemradio"]:not([disabled])';

export function ArtifactMenu({
  trigger,
  triggerClassName,
  triggerLabel,
  menuLabel,
  entries,
  align = "end",
  testId,
  value,
  disabled,
}: {
  /** 단추 안 내용(아이콘·글자) */
  trigger: ReactNode;
  triggerClassName?: string;
  /** 단추에 보이는 글자가 없을 때만 — 보이는 글자가 있으면 그것이 이름이다 */
  triggerLabel?: string;
  /** 메뉴 목록의 이름 */
  menuLabel: string;
  entries: ArtifactMenuEntry[];
  align?: "start" | "end";
  testId?: string;
  /** 단추에 붙이는 현재 값 표식(data-value) */
  value?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  /** 다음에 열릴 때 초점을 줄 곳 — first(선택 항목 우선) · last */
  const focusTarget = useRef<"first" | "last">("first");

  const items = useCallback(
    () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? []),
    [],
  );

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  // 열린 직후 초점 — 선택된 항목(radio)이 있으면 그것, 없으면 첫/마지막 항목.
  useEffect(() => {
    if (!open) return;
    const list = items();
    if (list.length === 0) {
      menuRef.current?.focus({ preventScroll: true });
      return;
    }
    const checked = list.find((el) => el.getAttribute("aria-checked") === "true");
    const target = focusTarget.current === "last" ? list[list.length - 1] : (checked ?? list[0]);
    target.focus({ preventScroll: true });
  }, [open, items]);

  // 바깥을 누르면 닫는다(초점은 누른 곳으로 간다).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (isOutside(e.target as Node | null, [menuRef.current, triggerRef.current])) close(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, close]);

  // Esc — 패널의 focus trap(native, aside)보다 먼저 받아 메뉴만 닫는다.
  useEffect(() => {
    const node = menuRef.current;
    if (!node) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      close(true);
    };
    node.addEventListener("keydown", onKey);
    return () => node.removeEventListener("keydown", onKey);
  }, [close]);

  const openWith = (target: "first" | "last") => {
    focusTarget.current = target;
    setOpen(true);
  };

  const onTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openWith("first");
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      openWith("last");
    }
  };

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const list = items();
    if (list.length === 0) return;
    const index = list.indexOf(document.activeElement as HTMLElement);
    const move = (next: number) => {
      e.preventDefault();
      list[(next + list.length) % list.length].focus({ preventScroll: true });
    };
    if (e.key === "ArrowDown") move(index + 1);
    else if (e.key === "ArrowUp") move(index < 0 ? list.length - 1 : index - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(list.length - 1);
    else if (e.key === "Tab") close(false);
  };

  return (
    <div className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={triggerLabel}
        data-testid={testId}
        data-value={value}
        disabled={disabled}
        onClick={() => (open ? close(false) : openWith("first"))}
        onKeyDown={onTriggerKeyDown}
        className={cn(triggerClassName, "disabled:opacity-50")}
      >
        {trigger}
      </button>
      <div
        ref={menuRef}
        id={menuId}
        role="menu"
        aria-label={menuLabel}
        tabIndex={-1}
        hidden={!open}
        onKeyDown={onMenuKeyDown}
        className={cn(
          "absolute top-full z-50 mt-1.5 min-w-56 max-w-[min(20rem,calc(100vw-1.5rem))] rounded-lg border border-border bg-surface p-1.5 text-sm text-fg shadow-[var(--sh-pop,var(--sh-3))] outline-none",
          align === "end" ? "right-0" : "left-0",
        )}
      >
        {entries.map((entry) => {
          if (entry.type === "separator") return <div key={entry.key} role="separator" className="mx-1 my-1.5 h-px bg-border" />;
          if (entry.type === "heading") {
            return (
              <div key={entry.key} role="presentation" className="px-2.5 pb-1 pt-1.5 text-xs font-semibold text-muted">
                {entry.label}
              </div>
            );
          }
          const radio = entry.checked !== undefined;
          return (
            <button
              key={entry.key}
              type="button"
              role={radio ? "menuitemradio" : "menuitem"}
              aria-checked={radio ? entry.checked : undefined}
              tabIndex={-1}
              disabled={entry.disabled}
              data-value={entry.value}
              onClick={() => {
                close(true);
                entry.onSelect();
              }}
              className={cn(
                "flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm text-fg outline-none transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 disabled:opacity-50 pointer-coarse:min-h-11",
                entry.checked && "bg-surface-2",
              )}
            >
              {entry.icon && <span className="grid h-4 w-4 shrink-0 place-items-center text-muted">{entry.icon}</span>}
              <span className="min-w-0 flex-1 truncate">{entry.label}</span>
              {entry.hint && <span className="shrink-0 text-xs text-muted">{entry.hint}</span>}
              {radio && entry.checked && <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
