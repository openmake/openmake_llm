"use client";

/**
 * 단계 안 승인 — 이 작업의 승인 대기(HITL)를 계획의 지금 단계 안에서 바로 처리한다.
 *
 * API 는 승인함(`/approvals`, components/approvals/task-approvals.tsx)과 같다:
 *   승인/거절 POST /api/agent-tasks/approvals/:id/{approve|reject} · 질문 답 POST …/:id/answer ·
 *   이 작업 자동 승인 POST /api/agent-tasks/:taskId/approvals/auto-approve.
 * 거절 사유·이관·에스컬레이션·최근 결정 철회처럼 자주 쓰지 않는 처리는 승인함에서 한다 — 각 카드가 그 항목으로 가는 링크를 단다.
 * 처리 뒤에는(성공·만료 404 모두) 부모가 서버 상태로 다시 읽는다.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { Check, ExternalLink, Loader2, MessageCircleQuestion, ShieldCheck, X } from "lucide-react";
import { ApprovalPreview, isMemorySaveApproval, summarizeApprovalArgs } from "@/components/approvals/approval-args";
import { QuestionChoices } from "@/components/approvals/question-choices";
import { Badge, Button } from "@/components/ui/primitives";
import { ApiClient } from "@/lib/api-client";
import { useErrorText } from "@/lib/error-text";
import { notify } from "@/lib/toast";
import { shouldSubmitOnEnter } from "@/lib/approval-input";
import { elicitationHint, isApprovalQuestion, isBrowserHandoffQuestion, isQuestionApproval, modelSwitchQuestion, structuredQuestions } from "@/lib/hitl-question";
import { ModelSwitchChoices } from "@/components/approvals/model-switch-choices";
import { approvalTargetPath } from "@/lib/workspace-targets";
import { BrowserHandoffButton } from "./browser-handoff-button";

export interface PendingTaskApproval {
  approvalId: string;
  taskId: string;
  toolName: string;
  args?: Record<string, unknown>;
  /** 위험 등급(백엔드 config/tool-policy) — 구 서버는 미전송 */
  riskClass?: string;
  sensitive?: boolean;
  /** 실행 전 미리보기(unified diff, 138) — 파일 쓰기 도구만 */
  preview?: string;
  /** 대상 서버 이름(259) — 있으면 도구 이름 옆에 보인다 */
  serverName?: string;
}

/** 카드의 인자 요약 상한(자) — 전문은 승인함에서 */
const ARGS_SUMMARY_MAX_CHARS = 160;

export function StepApprovals({ items, onDone }: { items: PendingTaskApproval[]; onDone: () => void }) {
  const t = useTranslations("agentTasks");
  const errorText = useErrorText();
  const tApprovals = useTranslations("approvals");
  const [busy, setBusy] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  if (items.length === 0) return null;

  async function run(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    try {
      await fn();
    } catch (err) {
      notify({ tone: "error", message: tApprovals("tasks.actionFailed", { error: errorText(err, "")}) });
    } finally {
      setBusy(null);
      onDone();
    }
  }
  const sendAnswer = (id: string) => void run(id, () => ApiClient.post(`/api/agent-tasks/approvals/${id}/answer`, { text: answers[id] ?? "" }));

  return (
    <div className="mt-3 space-y-2" data-testid="step-approvals">
      {items.map((a) => {
        const isQuestion = isQuestionApproval(a.toolName);
        // 승인·거절로 답하는 질문 — 입력란 없이 승인 버튼(자동 승인은 여전히 없다)
        const confirm = isApprovalQuestion(a.toolName, a.args);
        const structured = structuredQuestions(a.toolName, a.args);
        const elicit = elicitationHint(a.toolName, a.args);
        const summary = summarizeApprovalArgs(a.args, ARGS_SUMMARY_MAX_CHARS, a.toolName);
        const acting = busy === a.approvalId;
        const answer = answers[a.approvalId] ?? "";
        // 역할 모델 전환 질문 — 선택지 버튼이 곧 답(승인함·채팅과 같은 카드, 입력란·승인·거절 없음)
        const modelSwitch = modelSwitchQuestion(a.toolName, a.args);
        if (modelSwitch) {
          return (
            <section key={a.approvalId} aria-label={t("question")} className="overflow-hidden rounded-lg border border-border-strong bg-surface px-3.5 py-3">
              <ModelSwitchChoices q={modelSwitch} disabled={acting} busy={acting}
                onChooseAction={(choice) => void run(a.approvalId, () => ApiClient.post(`/api/agent-tasks/approvals/${a.approvalId}/answer`, { text: choice }))} />
            </section>
          );
        }
        return (
          <section
            key={a.approvalId}
            aria-label={isQuestion ? t("question") : t("page.approvalTitle")}
            className="overflow-hidden rounded-lg border border-border-strong bg-surface"
          >
            <div className="flex items-start gap-2.5 px-3.5 pb-2.5 pt-3">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-warn-soft text-warn" aria-hidden>
                {isQuestion ? <MessageCircleQuestion className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-fg">
                  {isQuestion ? t("question") : t("page.approvalTitle")}
                  {!isQuestion && a.riskClass && (
                    <Badge tone={a.riskClass === "exec" || a.riskClass === "destructive" || a.sensitive ? "warn" : "neutral"}>
                      {isMemorySaveApproval(a.toolName) ? tApprovals("tasks.risk.memory") : tApprovals(`tasks.risk.${a.riskClass}`)}
                      {a.sensitive ? ` · ${tApprovals("tasks.risk.sensitive")}` : ""}
                    </Badge>
                  )}
                </p>
                <p className="break-words text-xs text-muted">
                  <span className="font-mono">{a.toolName}</span>
                  {a.serverName ? <span> · {a.serverName}</span> : null}
                  {!isQuestion && summary.text ? ` · ${summary.text}` : ""}
                </p>
              </div>
            </div>
            {isQuestion && (
              <div className="space-y-2 px-3.5">
                {structured ? (
                  <QuestionChoices intro={structured.intro} questions={structured.questions} disabled={acting} recommendedLabel={tApprovals("tasks.recommended")}
                    onAnswerAction={(text) => setAnswers((p) => ({ ...p, [a.approvalId]: text }))} />
                ) : (
                  summary.text && <p className="whitespace-pre-wrap break-words text-sm text-fg-2">{summary.text}</p>
                )}
                {elicit && (
                  <p className="text-xs text-muted">
                    {tApprovals("tasks.elicitHint", { server: elicit.server, fields: elicit.fields || "-" })}
                    {elicit.jsonExample && <> · {tApprovals("tasks.elicitJsonHint", { example: elicit.jsonExample })}</>}
                  </p>
                )}
                {!confirm && <input
                  value={answer}
                  onChange={(e) => setAnswers((p) => ({ ...p, [a.approvalId]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (!shouldSubmitOnEnter({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return;
                    e.preventDefault();
                    if (!acting && answer.trim()) sendAnswer(a.approvalId);
                  }}
                  placeholder={t("answerPlaceholder")}
                  aria-label={t("answerPlaceholder")}
                  className="h-9 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-fg outline-none focus:border-accent"
                />}
              </div>
            )}
            {!isQuestion && a.preview && (
              <div className="px-3.5">
                <ApprovalPreview toolName={a.toolName} preview={a.preview} diffLabel={tApprovals("tasks.preview")} procedureLabel={tApprovals("tasks.procedurePreview")} compact />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5 px-3.5 py-3">
              {isQuestion && !confirm ? (
                <>
                  <Button size="sm" disabled={acting || !answer.trim()} onClick={() => sendAnswer(a.approvalId)}>
                    {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                    {t("sendAnswer")}
                  </Button>
                  {/* 브라우저에서 직접 해 달라는 질문 — 넘겨받아 마친 뒤 "완료하고 돌려주기"로 답한다 */}
                  {isBrowserHandoffQuestion(a.toolName, a.args) && (
                    <BrowserHandoffButton taskId={a.taskId} approvalId={a.approvalId} question={summary.text} disabled={acting} onDone={onDone} />
                  )}
                </>
              ) : (
                <Button size="sm" disabled={acting} onClick={() => void run(a.approvalId, () => ApiClient.post(`/api/agent-tasks/approvals/${a.approvalId}/approve`, {}))}>
                  {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  {t("approve")}
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={acting} onClick={() => void run(a.approvalId, () => ApiClient.post(`/api/agent-tasks/approvals/${a.approvalId}/reject`, {}))}>
                <X className="h-3.5 w-3.5" />
                {t("reject")}
              </Button>
              {/* 이 작업 자동 승인 — 이후 도구 호출은 승인 없이 진행(질문형 승인 제외) */}
              {!isQuestion && (
                <Button size="sm" variant="ghost" disabled={acting} title={t("autoApproveHint")}
                  onClick={() => void run(a.approvalId, () => ApiClient.post(`/api/agent-tasks/${a.taskId}/approvals/auto-approve`, {}))}>
                  {t("autoApprove")}
                </Button>
              )}
              <Link href={approvalTargetPath("tasks", a.approvalId)} className="ml-auto inline-flex min-h-8 items-center gap-1 text-xs text-accent hover:underline">
                {t("page.approvalMore")}
                <ExternalLink className="h-3 w-3" aria-hidden />
              </Link>
            </div>
          </section>
        );
      })}
    </div>
  );
}
