"use client";

/**
 * 작업 검증 결과 뱃지(하네스 V1) — 검증 통과 / 검증 없음 / 판정 불가 / 검증 실패. 작업 목록·상세·채팅 작업 카드가 같이 쓴다.
 * 값 → 문구 대응은 lib/agent-task-verification 이 하고, 여기서는 그리기만 한다. 값이 없으면 아무것도 그리지 않는다.
 */
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { verificationLabel, type VerificationTone } from "@/lib/agent-task-verification";

const TONE: Record<VerificationTone, string> = {
  success: "border-success bg-success-soft text-success",
  neutral: "border-border bg-surface-2 text-muted",
  warn: "border-warn bg-warn-soft text-warn",
  danger: "border-danger bg-danger-soft text-danger",
};

export function VerificationBadge({ status, className }: { status: string | null | undefined; className?: string }) {
  const t = useTranslations("agentTasks.verification");
  const label = verificationLabel(status);
  if (!label) return null;
  return (
    <span
      className={cn("inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10px] font-medium", TONE[label.tone], className)}
      title={t(`${label.key}Hint`)}
      data-verification={status ?? undefined}
    >
      {t(label.key)}
    </span>
  );
}
