import { cn } from "@/lib/utils";

export interface QuotaWindow {
  used: number;
  limit: number;
  /** 한도가 없으면 null */
  remaining: number | null;
}
export function QuotaBar({
  label,
  win,
  locale,
  resetLabel,
}: {
  label: string;
  win: QuotaWindow;
  locale: string;
  resetLabel: string;
}) {
  const pct = win.limit > 0 ? Math.min(100, Math.round((win.used / win.limit) * 100)) : 0;
  const tone = pct >= 90 ? "bg-danger" : pct >= 70 ? "bg-warn" : "bg-accent";
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-fg-2">{label}</span>
        <span className="font-mono text-xs text-muted">
          {win.used.toLocaleString(locale)} / {win.limit.toLocaleString(locale)} ({pct}%)
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-pill bg-surface-2">
        <div className={cn("h-full rounded-pill transition-[width]", tone)} style={{ width: `${Math.max(1, pct)}%` }} />
      </div>
      <p className="mt-1 text-[11px] text-muted">{resetLabel}</p>
    </div>
  );
}

/** 한도가 없는 창 — 막대 없이 "제한 없음". 쓴 양을 주면 함께 보인다 */
export function UnlimitedQuotaLine({ label, used, locale, unlimitedLabel, resetLabel }: {
  label: string;
  used?: number;
  locale: string;
  unlimitedLabel: string;
  resetLabel?: string;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-fg-2">{label}</span>
        <span className="font-mono text-xs text-muted">{used === undefined ? "" : `${used.toLocaleString(locale)} · `}{unlimitedLabel}</span>
      </div>
      {resetLabel && <p className="mt-1 text-[11px] text-muted">{resetLabel}</p>}
    </div>
  );
}
