"use client";

/**
 * 역할 모델 전환 질문 카드 — 배정한 외부 역할 모델을 못 쓰게 됐을 때 로컬로 바꿀지 묻는다(백엔드 `services/agent-task/model-switch.ts`).
 *
 * 승인함(`task-approvals.tsx`)·채팅 인라인(`chat/message-list.tsx`)·작업 상세(`agent-tasks/step-approvals.tsx`)가 함께 쓴다.
 * 역할·지금 모델·사유·바꿀 모델을 보이고 선택지 버튼을 누르면 그 id 를 답변으로 바로 보낸다 — 자유 답 입력란·전송·거절 버튼은
 * 호출부가 숨긴다('작업 중단' 이 거절을 대신한다).
 */
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { modelSwitchReasonKey, type ModelSwitchChoice, type ModelSwitchQuestion } from "@/lib/hitl-question";

export function ModelSwitchChoices({ q, disabled, busy, onChooseAction }: {
  q: ModelSwitchQuestion;
  disabled?: boolean;
  /** 보내는 중 — 버튼에 진행 표시 */
  busy?: boolean;
  onChooseAction: (choice: ModelSwitchChoice) => void;
}) {
  const t = useTranslations("modelSwitch");
  const roleKey = q.role === "agent" || q.role === "spawn" ? q.role : null;
  const reasonKey = modelSwitchReasonKey(q.reason);
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-fg">{t("title")}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted">{t("role")}</dt>
        <dd className="text-fg">{roleKey ? t(`roles.${roleKey}`) : q.role}</dd>
        <dt className="text-muted">{t("current")}</dt>
        <dd className="break-all font-mono text-fg">{q.fromModel}</dd>
        <dt className="text-muted">{t("reason")}</dt>
        <dd className="text-fg">{reasonKey === "other" ? t("reasons.other", { code: q.reason }) : t(`reasons.${reasonKey}`)}</dd>
        <dt className="text-muted">{t("target")}</dt>
        <dd className="break-all font-mono text-fg">{q.toModel}</dd>
      </dl>
      <div className="flex flex-wrap gap-1.5 pt-1">
        {q.choices.map((c) => (
          <button
            key={c}
            type="button"
            disabled={disabled}
            onClick={() => onChooseAction(c)}
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs disabled:opacity-50 ${c === "abort" ? "border-border bg-surface text-muted hover:bg-surface-2" : "border-border bg-surface text-fg hover:bg-surface-2"}`}
          >
            {busy && <Loader2 className="h-3 w-3 animate-spin" />}
            {t(`choices.${c}`)}
          </button>
        ))}
      </div>
    </div>
  );
}
