"use client";

import { useState } from "react";
import { ChevronRight, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button, Input } from "@/components/ui/primitives";
import type { InstallChoice, InstallChoices, InstallFailure } from "@/lib/install-plan";
import { FailureBox } from "./install-messages";

/** 이보다 많으면 찾기 칸을 보인다 */
const SEARCH_FROM = 8;

const choiceKey = (c: InstallChoice) => c.path ?? c.name;

/** 원본 하나에 설치할 것이 여럿 — 하나를 고른다 */
export function ChoiceStep({
  choices,
  busy,
  failure,
  backLabel,
  onPick,
  onBack,
}: {
  choices: InstallChoices;
  busy: boolean;
  failure: InstallFailure | null;
  backLabel: string;
  onPick: (choice: InstallChoice) => void;
  onBack: () => void;
}) {
  const t = useTranslations("install.choices");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? choices.choices.filter((c) => [c.name, c.description].some((v) => v?.toLowerCase().includes(needle)))
    : choices.choices;

  return (
    <div className="space-y-3">
      <p className="break-words text-sm text-fg-2">{t("title", { name: choices.name })}</p>
      {choices.choices.length > SEARCH_FROM && (
        <Input
          inputSize="sm"
          value={query}
          aria-label={t("search")}
          placeholder={t("search")}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {failure && <FailureBox failure={failure} />}
      {shown.length === 0 ? (
        <p className="text-xs text-muted">{t("none")}</p>
      ) : (
        <ul className="max-h-[50dvh] divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {shown.map((c) => (
            <li key={choiceKey(c)}>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setPicked(choiceKey(c));
                  onPick(c);
                }}
                className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition hover:bg-surface-2 disabled:opacity-60"
              >
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-sm font-medium text-fg">{c.name}</span>
                  {c.description && <span className="mt-0.5 line-clamp-2 text-xs text-muted">{c.description}</span>}
                </span>
                {busy && picked === choiceKey(c) ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onBack}>
        {backLabel}
      </Button>
    </div>
  );
}
