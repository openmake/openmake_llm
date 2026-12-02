"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";

export function ApprovalTarget({ target, listed }: { target: string | undefined; listed: boolean }) {
  const t = useTranslations("approvals");
  const focused = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!target || !listed || focused.current === target) return;
    const row = document.getElementById(approvalTargetAnchor(target));
    if (!row) return;
    row.scrollIntoView?.({ block: "nearest" });
    row.focus({ preventScroll: true });
    focused.current = target;
  }, [listed, target]);
  if (!target || listed) return null;
  return <p role="status" className="rounded-md border border-border px-3 py-2 text-sm text-muted">{t("itemUnavailable")}</p>;
}

export function approvalTargetAnchor(id: string): string {
  return `approval-item-${encodeURIComponent(id)}`;
}
