import * as React from "react";
import { Badge as AstryxBadge } from "@astryxdesign/core/Badge";
import { cn } from "@/lib/utils";

/* ── Button ─────────────────────────────────────────────── */
type ButtonVariant = "default" | "outline" | "ghost" | "danger";
type ButtonSize = "sm" | "md" | "icon" | "icon-sm";

const BTN_VARIANT: Record<ButtonVariant, string> = {
  default:
    "bg-accent text-accent-fg shadow-2 hover:bg-accent-hover active:bg-accent-press",
  outline:
    "border border-border-strong bg-surface text-fg hover:bg-surface-2",
  ghost: "text-fg-2 hover:bg-surface-2 hover:text-fg",
  danger: "bg-danger text-danger-fg hover:opacity-90",
};
const BTN_SIZE: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-xs",
  md: "h-9 px-4 text-sm",
  icon: "h-9 w-9",
  "icon-sm": "h-8 w-8",
};

/**
 * 꺼진 단추 — 가리키면 못 누른다는 모양(cursor, globals.css)이 보여야 하므로 pointer-events 를 끄지 않는다. 그 대신 가리키거나 누를 때의
 * 색을 빼고, 브라우저가 막아 주지 않는 aria-disabled 는 누름을 무시한다(폼 제출 포함 — 키보드로 눌러도 같다).
 */
export const withoutPointerLook = (classes: string): string => classes.split(" ").filter((c) => !/^(?:hover|active):/.test(c)).join(" ");
const ignoreClick = (e: React.MouseEvent<HTMLButtonElement>): void => e.preventDefault();

export function Button({
  variant = "default",
  size = "md",
  className,
  onClick,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  const ariaOff = props["aria-disabled"] === true || props["aria-disabled"] === "true";
  const classes = cn(
    "inline-flex items-center justify-center gap-2 rounded-md font-medium transition disabled:opacity-40 aria-disabled:opacity-40",
    BTN_VARIANT[variant],
    BTN_SIZE[size],
    className,
  );
  return (
    <button
      {...props}
      className={props.disabled || ariaOff ? withoutPointerLook(classes) : classes}
      onClick={ariaOff ? ignoreClick : onClick}
    />
  );
}

/* ── Form controls (Input · Textarea · NativeSelect) ────── */
/** 폼 컨트롤 공통 크기 — md(h-9, text-sm)는 일반, sm(h-8, text-xs)은 표/툴바 등 조밀한 맥락. */
type ControlSize = "sm" | "md";
const CONTROL_SIZE: Record<ControlSize, string> = {
  md: "h-9 px-3 text-sm",
  sm: "h-8 px-2.5 text-xs",
};
const CONTROL_BASE =
  "w-full rounded-md border border-border-strong bg-surface text-fg outline-none transition placeholder:text-muted focus:border-accent disabled:opacity-50";

export function Input({
  inputSize = "md",
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { inputSize?: ControlSize }) {
  return (
    <input className={cn(CONTROL_BASE, CONTROL_SIZE[inputSize], className)} {...props} />
  );
}

export function Textarea({
  className,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(CONTROL_BASE, "resize-y px-3 py-2 text-sm", className)}
      {...props}
    />
  );
}

export function NativeSelect({
  selectSize = "md",
  className,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { selectSize?: ControlSize }) {
  return (
    <select className={cn(CONTROL_BASE, CONTROL_SIZE[selectSize], className)} {...props} />
  );
}

/* ── PageBody · PageHeader · PageFrame ─────────────────── */
// 쪽 화면 틀은 components/ui/page-frame.tsx("use client" — 서버 레이아웃도 PageFrame 을 쓴다). 기존 import 경로를 지키려고 여기서 다시 내보낸다.
export { PageBody, PageHeader, PageFrame, useInPageFrame, type PageFrameWidth } from "./page-frame";

/* ── Card ───────────────────────────────────────────────── */
export function Card({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "rounded-lg border border-border bg-surface shadow-1 overflow-hidden",
        className,
      )}
      {...props}
    />
  );
}
export function CardHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("border-b border-border px-5 py-4", className)} {...props} />;
}
export function CardTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn("text-sm font-semibold text-fg", className)} {...props} />;
}
export function CardContent({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("px-5 py-4", className)} {...props} />;
}

/* ── Badge ──────────────────────────────────────────────── */
type BadgeTone = "accent" | "success" | "warn" | "danger" | "neutral";
const BADGE_TONE: Record<BadgeTone, string> = {
  accent: "bg-accent-soft text-accent",
  success: "bg-success-soft text-success",
  warn: "bg-warn-soft text-warn",
  danger: "bg-danger-soft text-danger",
  neutral: "bg-surface-3 text-muted",
};
export function Badge({
  tone = "neutral",
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-pill px-2.5 py-0.5 text-xs font-medium",
        BADGE_TONE[tone],
        className,
      )}
      {...props}
    />
  );
}

/* ── StatusBadge (Astryx Badge · Instrument 색) ──────────── */
/**
 * 상태 배지 — 색은 강조 1(accent) + 상태 3(success·warning·danger) + 중립(neutral·outline)만 쓴다.
 * Astryx Badge 의 semantic 변형은 theme-neutral 에서 진한 단색이라, 그 변형이 읽는 CSS 변수를 이 요소에서만
 * Instrument 토큰(옅은 바탕 + 같은 계열 글자)으로 덮어쓴다(시안 `.x-badge`).
 */
export type StatusTone = "accent" | "success" | "warning" | "danger" | "neutral" | "outline";
type AstryxBadgeVariant = "info" | "success" | "warning" | "error" | "neutral";
const STATUS_TONE: Record<StatusTone, { variant: AstryxBadgeVariant; vars: Record<string, string> }> = {
  accent: { variant: "info", vars: { "--color-info": "var(--accent-soft)", "--color-on-info": "var(--accent)" } },
  success: { variant: "success", vars: { "--color-success": "var(--success-soft)", "--color-on-success": "var(--success)" } },
  warning: { variant: "warning", vars: { "--color-warning": "var(--warn-soft)", "--color-on-warning": "var(--warn)" } },
  danger: { variant: "error", vars: { "--color-error": "var(--danger-soft)", "--color-on-error": "var(--danger)" } },
  neutral: {
    variant: "neutral",
    vars: { "--color-neutral": "var(--surface-2)", "--color-background-gray": "var(--surface-2)", "--color-text-gray": "var(--fg-2)" },
  },
  outline: {
    variant: "neutral",
    vars: {
      "--color-neutral": "transparent",
      "--color-background-gray": "transparent",
      "--color-text-gray": "var(--muted)",
      boxShadow: "inset 0 0 0 1px var(--border-strong)",
    },
  },
};

export function StatusBadge({
  tone = "neutral",
  label,
  icon,
  className,
  style,
  ...rest
}: {
  tone?: StatusTone;
  label: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
} & { [key: `data-${string}`]: string | undefined } & Pick<React.AriaAttributes, "aria-label">) {
  const { variant, vars } = STATUS_TONE[tone];
  return (
    <AstryxBadge
      variant={variant}
      label={label}
      icon={icon}
      className={cn("shrink-0", className)}
      style={{ ...(vars as React.CSSProperties), ...style }}
      data-tone={tone}
      {...rest}
    />
  );
}

/** 상태 점 — 표의 상태 칸에서 배지 앞에 둔다(장식이라 읽지 않는다) */
const DOT_TONE: Record<Exclude<StatusTone, "outline">, string> = {
  accent: "bg-accent",
  success: "bg-success",
  warning: "bg-warn",
  danger: "bg-danger",
  neutral: "bg-muted",
};
export function StatusDot({ tone = "neutral", className }: { tone?: Exclude<StatusTone, "outline">; className?: string }) {
  return <span aria-hidden="true" className={cn("inline-block h-[7px] w-[7px] shrink-0 rounded-full", DOT_TONE[tone], className)} />;
}

/* ── StatCard ───────────────────────────────────────────── */
export function StatCard({
  label,
  value,
  delta,
  deltaTone = "success",
}: {
  label: string;
  value: string;
  delta?: string;
  deltaTone?: "success" | "danger";
}) {
  return (
    <Card className="p-5">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-2 text-3xl font-bold tracking-tight text-fg">{value}</p>
      {delta && (
        <p
          className={cn(
            "mt-1 text-xs font-medium",
            deltaTone === "success" ? "text-success" : "text-danger",
          )}
        >
          {delta}
        </p>
      )}
    </Card>
  );
}

/* ── Table ──────────────────────────────────────────────── */
export function Table({ children }: { children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">{children}</table>
    </div>
  );
}
export function Th({ className, ...props }: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      className={cn(
        "border-b border-border px-3 py-2.5 text-left text-xs font-medium text-muted",
        className,
      )}
      {...props}
    />
  );
}
export function Td({ className, ...props }: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td className={cn("border-b border-border px-3 py-2.5 text-fg-2", className)} {...props} />
  );
}

/* ── 대화상자 접근성 (F19.8) ─────────────────────────────── */
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** 모달(대화상자)이 떠 있는지 — 그 위에 또 열면 두 포커스 가둠이 다툰다 */
export function anotherModalOpen(): boolean {
  return !!document.querySelector('dialog[open], [aria-modal="true"]');
}

/** 대화상자 안의 팝업(메뉴·목록) — 포커스가 이 안에 있으면 Escape 는 팝업 몫이다 */
const NESTED_POPUP_SELECTOR = '[role="menu"], [role="listbox"]';
/** 펼친 팝업의 트리거 — 마우스로 열어 포커스가 트리거에 남은 경우. 펼침 단추(aria-haspopup 없음)는 해당하지 않는다 */
const EXPANDED_POPUP_TRIGGER_SELECTOR =
  '[aria-expanded="true"][aria-haspopup]:not([aria-haspopup="false"]), [role="combobox"][aria-expanded="true"]';

/** 이 Escape 를 대화상자 안의 팝업이 먼저 받아야 하는가 — 팝업(Astryx 메뉴 등)은 document 에서 키를 받으므로 막지 않고 넘긴다 */
function escapeBelongsToNestedPopup(node: HTMLElement, target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el || el === node || typeof el.closest !== "function") return false;
  const popup = el.closest(NESTED_POPUP_SELECTOR);
  if (popup && popup !== node && node.contains(popup)) return true;
  return el.matches(EXPANDED_POPUP_TRIGGER_SELECTOR);
}

/**
 * 모달 포커스 트랩 — 열리면 안으로 포커스를 옮기고(autoFocus 가 이미 안에 있으면 유지) Tab 순환을 가두며,
 * Escape 로 onClose, 닫히면 열기 전 포커스로 되돌린다. 반환 ref 를 모달 패널에 붙인다(패널엔 tabIndex={-1}).
 * 키 처리는 패널 노드에서 받는다 — 중첩 모달은 안쪽이 먼저 처리하고 전파를 멈춘다.
 * 안쪽 팝업(메뉴·목록)이 열려 있거나 안에서 이미 처리한(preventDefault) Escape 는 닫지 않고 흘려보낸다 — 다음 Escape 가 닫는다.
 */
export function useFocusTrap<T extends HTMLElement>(active: boolean, onClose?: () => void) {
  const ref = React.useRef<T>(null);
  const onCloseRef = React.useRef(onClose);
  React.useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  React.useEffect(() => {
    if (!active) return;
    const node = ref.current;
    if (!node) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusables = () =>
      Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.getClientRects().length > 0 || el === document.activeElement,
      );
    if (!node.contains(document.activeElement)) (focusables()[0] ?? node).focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && onCloseRef.current) {
        if (e.defaultPrevented || escapeBelongsToNestedPopup(node, e.target)) return;
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) {
        e.preventDefault();
        node.focus({ preventScroll: true });
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (e.shiftKey && (current === first || current === node)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && current === last) {
        e.preventDefault();
        first.focus();
      }
    };
    node.addEventListener("keydown", onKey);
    return () => {
      node.removeEventListener("keydown", onKey);
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    };
  }, [active]);

  return ref;
}

/**
 * 모달 대화상자 — 배경 클릭·Escape 닫기, focus trap, role=dialog·aria-modal. 새 모달은 이것을 쓴다.
 */
export function Dialog({
  open,
  onClose,
  title,
  describedBy,
  children,
  className,
}: {
  open: boolean;
  onClose: () => void;
  /** 스크린리더 이름(aria-label)과 머리글 */
  title: string;
  /** 열릴 때 이름 다음에 읽을 글의 id — 첫 초점이 그 글을 지나쳐 입력 칸으로 가는 창에 준다 */
  describedBy?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const panelRef = useFocusTrap<HTMLDivElement>(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose} role="presentation">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-describedby={describedBy}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={cn("w-full max-w-md rounded-xl border border-border bg-surface p-5 shadow-xl outline-none", className)}
      >
        <h2 className="mb-3 text-base font-semibold text-fg">{title}</h2>
        {children}
      </div>
    </div>
  );
}
