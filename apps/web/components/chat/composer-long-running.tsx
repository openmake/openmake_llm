"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import type { LongRunningDefaults } from "@/lib/agent-task-long-running";
import { cn } from "@/lib/utils";

const HOUR_MS = 3_600_000;

/**
 * 에이전트 작업 메뉴의 "장시간 실행" 켜기/끄기 — 켜면 다음 작업을 longRunning: {}(서버 기본 예산)으로 만든다.
 * 예산 입력칸은 없다. 켰을 때만 한 줄 안내(쓸 수 있는 최대 토큰·시간·구간 — 서버가 준 값)를 보여 준다.
 * 이웃한 로컬 실행 단추와 같은 꼴(aria-pressed 단추 + 위 이름표)이다. 단추 글자는 "꺼짐/켜짐" 뿐이라
 * 접근성 이름은 이름표와 함께 읽히게 한다(aria-labelledby = 이름표 + 단추 자신 → "장시간 실행: 켜짐").
 */
export function LongRunningToggle({ defaults, on, onChange }: {
  defaults: LongRunningDefaults;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  const t = useTranslations("composer.longRunning");
  const labelId = useId();
  const buttonId = useId();
  const hintId = useId();
  const { maxTotalTokens, maxSegments, maxDurationMs } = defaults;
  return (
    <div role="group" aria-labelledby={labelId} className="space-y-1">
      <p id={labelId} className="text-xs text-muted">{t("label")}</p>
      <button
        id={buttonId}
        type="button"
        aria-pressed={on}
        aria-labelledby={`${labelId} ${buttonId}`}
        aria-describedby={on ? hintId : undefined}
        onClick={() => onChange(!on)}
        className={cn(
          "min-h-8 max-w-full truncate rounded-md border px-2 text-xs pointer-coarse:min-h-11",
          on ? "border-accent! bg-accent-soft text-accent" : "border-border bg-surface-2 text-fg-2",
        )}
      >
        {on ? t("on") : t("off")}
      </button>
      {on && (
        <p id={hintId} className="text-xs leading-relaxed text-muted">
          {t("hint", { tokens: maxTotalTokens, segments: maxSegments, hours: Math.round((maxDurationMs / HOUR_MS) * 10) / 10 })}
        </p>
      )}
    </div>
  );
}
