"use client";

import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { codeValues, codedText, failureText, groupNotices, type CodedMessage, type InstallFailure, type InstallNotice } from "@/lib/install-plan";

/** 코드가 붙은 서버 문구 → 화면 문구 */
export function useCodedText(): (item: CodedMessage) => string {
  const t = useTranslations("install.codes");
  const locale = useLocale();
  return (item) => codedText(t, locale, item);
}

/** 요청 실패 → 화면 문구 한 줄 */
export function useFailureText(): (failure: InstallFailure) => string {
  const t = useTranslations("install");
  const codes = useTranslations("install.codes");
  const locale = useLocale();
  return (failure) => failureText(codes, locale, failure) || t("requestFailed");
}

/** 같은 안내 여럿 — 한 줄로 보이고, 저마다 다른 내용이 있으면 펼쳐 본다 */
function NoticeGroupText({ title, lines, count }: { title: string; lines: readonly string[]; count: number }) {
  const summary = `${title} (${count})`;
  if (lines.length === 1) return <span className="min-w-0 break-words">{summary}</span>;
  return (
    <details className="min-w-0 flex-1">
      <summary className="cursor-pointer break-words">{summary}</summary>
      <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto text-muted">
        {lines.map((line) => (
          <li key={line} className="break-words">
            {line}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** 설치 내용에 대한 안내 */
export function NoticeList({ notices }: { notices: readonly InstallNotice[] }) {
  const t = useTranslations("install.codes");
  const text = useCodedText();
  if (notices.length === 0) return null;
  return (
    <ul className="space-y-1.5 rounded-lg border border-border bg-surface-2 px-3 py-2.5 text-xs text-fg-2">
      {groupNotices(notices, (code) => t.has(code)).map((g, i) => (
        <li key={i} className="flex gap-2">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
          {g.items.length === 1 ? (
            <span className="min-w-0 break-words">{text(g.items[0])}</span>
          ) : (
            <NoticeGroupText title={t(g.code, codeValues())} lines={[...new Set(g.items.map(text))]} count={g.items.length} />
          )}
        </li>
      ))}
    </ul>
  );
}

/** 요청 실패 — 사유와 다음에 할 일(children) */
export function FailureBox({ failure, children }: { failure: InstallFailure; children?: ReactNode }) {
  const text = useFailureText();
  return (
    <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2.5 text-sm text-danger">
      <p className="break-words">{text(failure)}</p>
      {children && <div className="mt-2 flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}
