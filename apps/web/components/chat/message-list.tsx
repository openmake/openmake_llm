"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { WEB_CHAT_MODES } from "@/addons/registry";
import { RetryButton } from "@/components/ui/retry-button";
import type { SearchSourceRef } from "@openmake/shared-types";
import { isolationLabel } from "@/lib/agent-task-isolation";
import { IsolationBadge } from "@/components/agent-tasks/isolation-badge";
import { VerificationBadge } from "@/components/agent-tasks/verification-badge";
import { cardVerificationStatus } from "@/lib/agent-task-verification";
import { useTranslations } from "next-intl";
import { FileCode2, LoaderCircle, Pause, CircleCheck, CircleX, Download, FileText, ShieldCheck, ThumbsUp, ThumbsDown, Wrench, Pencil, AlertTriangle, Copy, Check, RefreshCw, Workflow, Circle, GitBranch, ArrowDown, Hand, ChevronDown } from "lucide-react";
import { SteeringInput } from "@/components/chat/steering-input";
import { DiffView } from "@/components/chat/diff-view";
import { AutoDelegationNotice } from "@/components/chat/auto-delegation-notice";
import { useErrorText } from "@/lib/error-text";
import { loadSessionIntoStore } from "@/lib/session-loader";
import { appendAnonSessionId } from "@/lib/anon-session";
import { useAppStore, type PendingApproval, type AgentTaskState } from "@/lib/store";
import { ApiClient } from "@/lib/api-client";
import { notify } from "@/lib/toast";
import { failureLabelKey, failureNextKey } from "@/lib/agent-task-failure";
import { useTaskStepName } from "@/lib/task-step-name";
import { retryAtOf, useDeniedLabel, useRetryNow } from "@/lib/tool-denial-labels";
import { orchestratorFailureMessage, formatElapsed, hasRunningTask, showOrchestratorBanner } from "@/lib/orchestrator-task-display";
import { QUEUE_POSITION_POLL_MS, FAILURE_REASON_MAX_CHARS } from "@/lib/constants/ui-limits";
import { isQuestionApproval, elicitationHint, modelSwitchQuestion, structuredQuestions } from "@/lib/hitl-question";
import { LiveSubagentPanel } from "@/components/agent-tasks/subagent-panel";
import { Markdown } from "./markdown";
import { SourcesButton } from "./sources-panel";
import { StructuredAnswer } from "./structured-answer";
import { ServedModelBadge } from "./served-model-badge";
import { AnswerMark } from "./activity-line";
import { AnswerHead } from "./turn-summary";
import { metaSeconds } from "@/lib/turn-summary";
import { hidePendingTableTail } from "@/lib/streaming-table";
import { UserMessageImages, bubbleImages } from "./user-message-images";
import { inlineImages } from "@/lib/chat-history-wire";
import { splitRawArtifacts } from "@/lib/raw-artifacts";
import { ToolCallCards } from "./tool-call-cards";
import { EmptyHero } from "./empty-hero";
import { ChatApprovalCards } from "./chat-approval-card";
import { McpResourceCard, decodeMcpResources } from "@/components/chat/mcp-resource-card";
import { ArtifactChip } from "./artifact-chip";
import { RetryModelMenu } from "./retry-model-menu";
import { canSwitchModelFor } from "@/lib/constants/model-switch-errors";
import { cn } from "@/lib/utils";
import { ApprovalArgsFull, ApprovalPreview, ApprovalSiteUploads, ApprovalSiteWrites, summarizeApprovalArgs } from "@/components/approvals/approval-args";
import { QuestionChoices } from "@/components/approvals/question-choices";
import { ModelSwitchChoices } from "@/components/approvals/model-switch-choices";
import { findScroller, isNearBottom, scrollToBottomOf } from "@/lib/chat-scroll";
import { COPY_FEEDBACK_RESET_MS, REJECT_REASON_MAX_CHARS } from "@/lib/constants/ui-limits";
import { shouldSubmitOnEnter, keepStillPending } from "@/lib/approval-input";

const ARTIFACT_PLACEHOLDER = /\[\[artifact:([^\]]+)\]\]/g;
/** 채팅 인라인 승인의 인자 요약 길이 — 넘으면 전문 펼쳐 보기가 붙는다. */
const INLINE_ARGS_SUMMARY_MAX_CHARS = 90;

/** 에이전트 작업 승인 대기 — 채팅 인라인 승인/거절 버튼 (paused task). */
function InlineApprovals({ approvals }: { approvals: PendingApproval[] }) {
  const t = useTranslations("chat");
  const errorText = useErrorText();
  const tApprovals = useTranslations("approvals");
  const setChatHistory = useAppStore((s) => s.setChatHistory);
  const [busy, setBusy] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // 거절 사유(선택) — 적으면 에이전트에 그대로 전달된다. 승인함(/approvals)과 같은 방식.
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  if (approvals.length === 0) return null;

  // 낙관적 제거 — 해당 approval 을 메시지에서 뺀다(진행 시 agent_task_progress 가 곧 갱신).
  function removeApproval(a: PendingApproval) {
    setChatHistory((prev) =>
      prev.map((m) =>
        m.taskId === a.taskId
          ? { ...m, approvals: (m.approvals ?? []).filter((x) => x.approvalId !== a.approvalId) }
          : m,
      ),
    );
  }

  async function run(a: PendingApproval, fn: () => Promise<void>) {
    setBusy(a.approvalId);
    try {
      await fn();
      removeApproval(a);
    } catch (e) {
      notify({ tone: "error", message: t("approvals.processFailed", { error: errorText(e, t("approvals.errorFallback"))}) });
    } finally {
      setBusy(null);
    }
  }

  const decide = (a: PendingApproval, decision: "approve" | "reject") => {
    const reason = decision === "reject" && !isQuestionApproval(a.toolName) ? (rejectReasons[a.approvalId] ?? "").trim() : "";
    return run(a, () => ApiClient.post(`/api/agent-tasks/approvals/${a.approvalId}/${decision}`, reason ? { reason } : {}));
  };
  const answer = (a: PendingApproval) =>
    run(a, () => ApiClient.post(`/api/agent-tasks/approvals/${a.approvalId}/answer`, { text: answers[a.approvalId] ?? "" }));
  // task 자동승인(4-2) — 이후 이 작업의 도구 호출은 승인 없이 진행(ask_human 제외). 대기 중 승인도 즉시 해소.
  // 계속 물어야 하는 호출(외부 MCP·지시 파일·메모리 쓰기 등)은 자동 승인 뒤에도 대기로 남는다 — 누른 카드를 낙관적으로 지우지 않고
  // 서버에 남은 승인만 다시 그린다(지워 버리면 승인할 곳이 화면에서 사라져 작업이 멈춘 것처럼 보인다).
  const autoApprove = async (a: PendingApproval) => {
    setBusy(a.approvalId);
    try {
      await ApiClient.post(`/api/agent-tasks/${a.taskId}/approvals/auto-approve`, {});
      const res = await ApiClient.get<{ data: { pending: { approvalId: string }[] } }>("/api/agent-tasks/approvals/pending").catch(() => null);
      setChatHistory((prev) =>
        prev.map((m) => (m.taskId === a.taskId ? { ...m, approvals: keepStillPending(m.approvals ?? [], res?.data?.pending) } : m)),
      );
    } catch (e) {
      notify({ tone: "error", message: t("approvals.processFailed", { error: errorText(e, t("approvals.errorFallback"))}) });
    } finally {
      setBusy(null);
    }
  };
  const hasToolApproval = approvals.some((a) => !isQuestionApproval(a.toolName));

  return (
    <div className="mt-1 space-y-2 rounded-md border border-warning-soft bg-warning-soft/50 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-fg-2">
          <ShieldCheck className="h-3.5 w-3.5 text-warning" /> {t("approvals.title")}
        </p>
        {hasToolApproval && (
          <button
            disabled={busy !== null}
            onClick={() => autoApprove(approvals.find((a) => !isQuestionApproval(a.toolName))!)}
            className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted hover:bg-surface-2 disabled:opacity-50"
            title={t("approvals.autoApproveHint")}
          >{t("approvals.autoApprove")}</button>
        )}
      </div>
      {approvals.map((a) => {
        // 역할 모델 전환 질문 — 선택지 버튼이 곧 답(승인함·작업 상세와 같은 카드)
        const modelSwitch = modelSwitchQuestion(a.toolName, a.args);
        if (modelSwitch) {
          return (
            <div key={a.approvalId} className="rounded-md border border-border bg-surface-1 p-2">
              <ModelSwitchChoices q={modelSwitch} disabled={busy === a.approvalId} busy={busy === a.approvalId}
                onChooseAction={(choice) => void run(a, () => ApiClient.post(`/api/agent-tasks/approvals/${a.approvalId}/answer`, { text: choice }))} />
            </div>
          );
        }
        // ask_human·mcp_elicit 은 도구 승인이 아니라 사용자 질문 — 자유텍스트 답변 채널을 렌더.
        if (isQuestionApproval(a.toolName)) {
          const question = typeof a.args?.question === "string" ? a.args.question : "";
          const elicit = elicitationHint(a.toolName, a.args);
          const structured = structuredQuestions(a.toolName, a.args);
          const text = answers[a.approvalId] ?? "";
          return (
            <div key={a.approvalId} className="space-y-1.5 rounded-md border border-border bg-surface-1 p-2">
              <p className="text-xs font-semibold text-fg-2">{t("approvals.question")}</p>
              {structured ? (
                <QuestionChoices intro={structured.intro} questions={structured.questions} disabled={busy === a.approvalId} recommendedLabel={t("approvals.recommended")}
                  onAnswerAction={(picked) => setAnswers((prev) => ({ ...prev, [a.approvalId]: picked }))} />
              ) : (
                question && <p className="break-words text-xs text-fg-1">{question}</p>
              )}
              {elicit && (
                <p className="break-words text-[11px] text-muted">
                  {t("approvals.elicitHint", { server: elicit.server, fields: elicit.fields || "-" })}
                  {elicit.jsonExample && <> · {t("approvals.elicitJsonHint", { example: elicit.jsonExample })}</>}
                </p>
              )}
              <textarea
                value={text}
                onChange={(e) => setAnswers((prev) => ({ ...prev, [a.approvalId]: e.target.value }))}
                onKeyDown={(e) => {
                  if (!shouldSubmitOnEnter({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode }, { multiline: true })) return;
                  e.preventDefault();
                  if (busy !== a.approvalId && text.trim()) void answer(a);
                }}
                placeholder={t("approvals.answerPlaceholder")}
                rows={2}
                disabled={busy === a.approvalId}
                className="w-full resize-y rounded-md border border-border bg-surface-2 p-1.5 text-xs text-fg-1 disabled:opacity-50"
              />
              <div className="flex justify-end gap-1">
                <button
                  disabled={busy === a.approvalId}
                  onClick={() => decide(a, "reject")}
                  className="rounded-md border border-border px-2.5 py-1 text-xs text-muted hover:bg-surface-2 disabled:opacity-50"
                >{t("approvals.skip")}</button>
                <button
                  disabled={busy === a.approvalId || !text.trim()}
                  onClick={() => answer(a)}
                  className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-50"
                >{t("approvals.sendAnswer")}</button>
              </div>
            </div>
          );
        }
        const summary = summarizeApprovalArgs(a.args, INLINE_ARGS_SUMMARY_MAX_CHARS, a.toolName);
        return (
          <div key={a.approvalId} className="space-y-1.5 rounded-md border border-border bg-surface-1 p-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <ApprovalSiteUploads args={a.args} label={t("approvals.siteUploads")} />
                <ApprovalSiteWrites args={a.args} label={t("approvals.siteWrites")} />
                <span className="font-mono text-xs text-fg-2">{a.toolName}</span>
                <span className="ml-2 break-all text-xs text-muted">{summary.text}</span>
                <ApprovalArgsFull full={summary.full} label={t("approvals.fullArgs", { chars: summary.full?.length ?? 0 })} />
                <ApprovalPreview toolName={a.toolName} preview={a.preview} diffLabel={t("approvals.preview")} procedureLabel={t("approvals.procedurePreview")} compact />
              </div>
              <div className="flex shrink-0 gap-1">
                <button
                  disabled={busy === a.approvalId}
                  onClick={() => decide(a, "reject")}
                  className="rounded-md border border-border px-2.5 py-1 text-xs text-muted hover:bg-surface-2 disabled:opacity-50"
                >{t("approvals.reject")}</button>
                <button
                  disabled={busy === a.approvalId}
                  onClick={() => decide(a, "approve")}
                  className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-50"
                >{t("approvals.approve")}</button>
              </div>
            </div>
            <input
              value={rejectReasons[a.approvalId] ?? ""}
              onChange={(e) => setRejectReasons((prev) => ({ ...prev, [a.approvalId]: e.target.value }))}
              placeholder={tApprovals("tasks.rejectReasonPlaceholder")}
              aria-label={tApprovals("tasks.rejectReasonPlaceholder")}
              maxLength={REJECT_REASON_MAX_CHARS}
              disabled={busy === a.approvalId}
              className="w-full rounded-md border border-border bg-surface-2 px-1.5 py-1 text-xs text-fg-1 outline-none focus:border-accent disabled:opacity-50"
            />
          </div>
        );
      })}
    </div>
  );
}

// 영속화된 `[[artifact:id]]` placeholder 의 아티팩트 카드는 ./artifact-chip(아티팩트 패널 트랙).

/** 스트리밍 중 길어지는 미완성 코드 펜스 → "아티팩트 생성 중" 카드 (완료 시 아티팩트 카드/패널로 대체). */
function ArtifactBuilding() {
  const t = useTranslations("chat");
  return (
    <span className="my-2 flex w-full max-w-md items-center gap-3 rounded-xl border border-border bg-surface px-2.5 py-2 text-sm font-medium text-fg-2">
      <span aria-hidden className="grid h-10 w-12 shrink-0 place-items-center rounded-lg bg-surface-2 text-accent">
        <FileCode2 className="h-4 w-4 animate-pulse" />
      </span>
      {t("artifactBuilding")}
    </span>
  );
}

/**
 * user 메시지 — 붙인 이미지 썸네일(있으면) 아래에 본문 말풍선.
 * 이미지만 보낸 메시지는 빈 말풍선 없이 썸네일만 그린다. 다시 연 대화의 이미지는 서버가 돌려준 같은 출처 경로다(225 —
 * 로그인 사용자의 대화만 저장). 그릴 이미지도 없으면(익명 대화·저장 형식 밖) 종전처럼 본문 말풍선을 그린다.
 */
function UserMessage({ content, images }: { content: string; images?: string[] }) {
  const shown = bubbleImages(images);
  return (
    <div className="flex justify-end">
      {/* 말풍선 최대 폭 — 시안 .x-u .bub: min(78%, 560px), 모바일 틀(.x-app.m — 앱은 하단 탭이 나오는 lg 아래) 86% */}
      <div className="flex max-w-[min(78%,560px)] flex-col items-end gap-1.5 max-lg:max-w-[86%]">
        {shown.length > 0 && <UserMessageImages images={shown} />}
        {(content.trim().length > 0 || shown.length === 0) && (
          <div
            data-testid="user-bubble"
            // 시안 .x-u .bub — 답 본문과 같은 15.5px · 행간 1.65, 오른쪽 아래 꼬리 모서리(20 20 6 20)
            className="max-w-full whitespace-pre-wrap break-words rounded-[20px_20px_6px_20px] bg-surface-2 px-4 py-2.5 text-[length:var(--text-prose-size)] leading-[1.65] tracking-[-0.003em] text-fg [[data-theme=dark]_&]:bg-surface-3"
          >
            {content}
          </div>
        )}
      </div>
    </div>
  );
}

/** system 메시지 — MCP 도구 resource 카드(sentinel content) 이거나 일반 안내/오류 텍스트. */
function SystemMessage({ content }: { content: string }) {
  const mcp = decodeMcpResources(content);
  if (mcp) {
    return (
      <div className="flex justify-start">
        <div className="w-full max-w-2xl">
          <McpResourceCard payload={mcp} />
        </div>
      </div>
    );
  }
  return (
    <div className="flex justify-center">
      <div className="rounded-md bg-danger-soft px-3 py-1.5 text-xs text-danger">{content}</div>
    </div>
  );
}

/** 본문에 자리표시(`[[artifact:id]]`, 판 번호가 붙은 꼴 포함)가 없는 아티팩트 id */
function artifactIdsMissingFromContent(ids: readonly string[] | undefined, content: string): string[] {
  return (ids ?? []).filter((id) => !content.includes(`[[artifact:${id}]]`) && !content.includes(`[[artifact:${id}:`));
}

/**
 * done 없이 끝난 답(중지 · 오류)의 아티팩트 카드 — 끝까지 받은 답은 본문 자리표시가 카드가 되지만, 끊긴 답엔 자리표시가 없다.
 * 아직 store 에 있는 것만 그린다(다른 대화로 옮겨 비워졌으면 없다). 존재 여부만 구독해 본문 조각마다 다시 그리지 않는다.
 */
function LooseArtifactChips({ ids }: { ids: string[] }) {
  const present = useAppStore((s) => ids.filter((id) => s.artifacts.some((a) => a.id === id)).join("\n"));
  if (!present) return null;
  return <>{present.split("\n").map((id) => <ArtifactChip key={id} id={id} />)}</>;
}

/** assistant 본문 — `[[artifact:id]]` placeholder 를 칩으로, 나머지는 Markdown 으로. */
function AssistantContent({ content: received, streaming, sources }: { content: string; streaming?: boolean; sources?: SearchSourceRef[] }) {
  // 흐르는 동안 아직 표가 되지 않은 끝의 `|` 줄(머리만 온 표)은 원문으로 번쩍이지 않게 감춘다 — 끝나면(멈춤·오류 포함) 받은 글 그대로
  const content = streaming ? hidePendingTableTail(received) : received;
  // 스트리밍 중 닫히지 않은(길어지는) 코드 펜스는 fence-fallback 으로 아티팩트가 될 가능성이 높다.
  // 원시 코드를 71초간 흘리는 대신 "생성 중" 인디케이터로 즉시 피드백 (완료 시 칩/패널로 교체).
  // 명시적 <artifact> 태그 경로는 ws 가 이미 라이브 패널을 열므로 여기 대상 아님.
  if (streaming && !content.includes("[[artifact:")) {
    const fenceCount = (content.match(/```/g) || []).length;
    if (fenceCount % 2 === 1) {
      const lastOpen = content.lastIndexOf("```");
      const fenceOpen = content.slice(lastOpen, lastOpen + 24);
      // 렌더 가능한 lang(html/svg/mermaid/chart/react)은 즉시, 일반 코드는 길어질 때(≥12줄) 표시.
      const renderable = /```\s*(html|svg|mermaid|chart|jsx|tsx|react)/i.test(fenceOpen);
      const openLines = content.slice(lastOpen).split("\n").length;
      if (renderable || openLines >= 12) {
        const before = content.slice(0, lastOpen).trim();
        return (
          <>
            {before && <Markdown content={before} sources={sources} />}
            <ArtifactBuilding />
          </>
        );
      }
    }
  }
  // 저장된 본문에 남은 아티팩트 태그 원문(예전 오류 부분 응답 · 닫는 태그 없이 끝난 답) — 원문 대신 "저장 안 됨" 카드로.
  // 흐르는 본문엔 태그가 없다(서버 파서가 나눠 보낸다).
  const raw = streaming ? null : splitRawArtifacts(content);
  if (raw) {
    return (
      <>
        {raw.flatMap((seg, i): ReactNode[] =>
          "artifact" in seg
            ? [<ArtifactChip key={`r${i}`} id={seg.artifact.id} fallback={seg.artifact} />]
            : placeholderNodes(seg.text, sources, `r${i}`),
        )}
      </>
    );
  }
  if (!content.includes("[[artifact:")) return <Markdown content={content} sources={sources} />;
  return <>{placeholderNodes(content, sources, "")}</>;
}

/** 글 조각 — `[[artifact:id]]` 자리표시는 카드로, 나머지는 Markdown 으로(빈 조각은 그리지 않는다) */
function placeholderNodes(content: string, sources: SearchSourceRef[] | undefined, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  const re = new RegExp(ARTIFACT_PLACEHOLDER);
  let idx = 0;
  while ((m = re.exec(content)) !== null) {
    if (m.index > last) {
      const text = content.slice(last, m.index).trim();
      if (text) nodes.push(<Markdown key={`${keyPrefix}t${idx}`} content={text} sources={sources} />);
    }
    nodes.push(<ArtifactChip key={`${keyPrefix}a${idx}`} id={m[1]} />);
    last = m.index + m[0].length;
    idx += 1;
  }
  const tail = content.slice(last).trim();
  if (tail) nodes.push(<Markdown key={`${keyPrefix}tail`} content={tail} sources={sources} />);
  return nodes;
}

/**
 * 질문 전송 후 첫 토큰이 오기 전(답 메시지가 아직 없음)의 답 자리 — 활동 한 줄(지금 하는 일 + 경과 초).
 * 이 턴의 도구 호출은 활동 줄을 펼치면 보인다. 실제 응답 모델은 끝난 뒤 동작 줄 메타에 둔다(시안 v2 — 생성 중엔 메타가 없다).
 */
function PendingAnswer() {
  const turnToolCalls = useAppStore((s) => s.turnToolCalls);
  return (
    <div data-testid="answer-pending" className="min-w-0">
      <AnswerHead live calls={turnToolCalls} contentStarted={false} />
    </div>
  );
}

/**
 * 답 아래 메타 — 실제로 답한 모델 · 소요 시간(이번 브라우저에서 잰 시간, 기록에서 연 답은 서버 저장값 — 없으면 시간 없음). 동작 줄 오른쪽에 붙는다.
 * 모바일 틀(하단 탭이 나오는 lg 아래)에선 숨긴다 — 시안 v2 모바일 동작 줄은 단추만.
 */
function AnswerMeta({ model, elapsedMs }: { model?: string; elapsedMs?: number }) {
  const t = useTranslations("chat.activity");
  if (!model && elapsedMs === undefined) return null;
  return (
    <span data-testid="answer-meta" className="ml-auto flex min-w-0 items-center gap-1 pl-2 text-xs text-muted max-lg:hidden">
      {model && <ServedModelBadge model={model} appearance="plain" />}
      {model && elapsedMs !== undefined && <span aria-hidden>·</span>}
      {elapsedMs !== undefined && (
        <span data-testid="answer-elapsed" className="shrink-0 tabular-nums">
          {t("elapsed", { seconds: metaSeconds(elapsedMs) })}
        </span>
      )}
    </span>
  );
}

/**
 * 답이 끊긴 안내 — 오류(error) 또는 사용자가 멈춤(stopped). 가운데 빨간 알약 대신 답 자리에 둔다.
 * 다시 시도/다시 생성은 기존 재생성(requestResend)을 그대로 쓴다 — 마지막 턴이고 첨부가 없을 때만(onRetry).
 * "다른 모델로"(L14)는 같은 재생성 경로에 고른 모델을 이번 한 번만 실어 보낸다 — 모델을 바꾸면 나아질 오류에만(onRetryWithModel,
 * lib/constants/model-switch-errors). "이어서 쓰기" 는 서버 · 재전송 경로에 없어 두지 않는다.
 */
function InterruptedNote({
  kind,
  content,
  keptPartial,
  onRetry,
  onRetryWithModel,
}: {
  kind: "error" | "stopped";
  content: string;
  /** 받은 본문이 남아 있다 */
  keptPartial: boolean;
  onRetry?: () => void;
  onRetryWithModel?: (modelId: string) => void;
}) {
  const t = useTranslations("chat");
  const tStopped = useTranslations("chatSocket");
  const error = kind === "error";
  const Icon = error ? AlertTriangle : Hand;
  // 서버가 준 원인 문구는 접어 둔다 — 안내는 한 줄(시안 v2 오류 안내), 원인은 "자세히"로 펼쳐 본다(L13)
  const cause = error ? content.trim() : "";
  const [showCause, setShowCause] = useState(false);
  const causeId = useId();
  return (
    <div
      data-testid={error ? "answer-error" : "answer-stopped"}
      className={cn(
        "mt-3 flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-sm leading-relaxed",
        error ? "bg-danger-soft text-fg" : "bg-surface-2 text-fg-2",
      )}
    >
      <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", error ? "text-danger" : "text-muted")} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="break-words">
          {error ? (
            <>
              <b className="font-semibold">{t("activity.errorTitle")}</b>
              {keptPartial && <> {t("activity.keptPartial")}</>}
            </>
          ) : (
            // 다시 연 기록의 중단된 답은 문구 없이 온다 — 생성 중 멈췄을 때와 같은 문구를 넣는다
            content || tStopped("streamStopped")
          )}
        </p>
        {cause && showCause && (
          <p id={causeId} data-error-cause="" className="mt-1 break-words text-[13px] text-fg-2">
            {cause}
          </p>
        )}
        {(onRetry || onRetryWithModel || cause) && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {onRetry && (
              <RetryButton
                plain
                onClick={onRetry}
                // 시안 .x-btn.sm — 28px · 13px(터치는 44px)
                className="inline-flex min-h-7 items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-[13px] font-medium text-fg transition hover:bg-surface-2 pointer-coarse:min-h-11"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                {error ? t("activity.retry") : t("regenerate")}
              </RetryButton>
            )}
            {error && onRetryWithModel && <RetryModelMenu onChoose={onRetryWithModel} />}
            {cause && (
              <button
                type="button"
                onClick={() => setShowCause((v) => !v)}
                aria-expanded={showCause}
                aria-controls={showCause ? causeId : undefined}
                data-error-details=""
                // 시안 .x-btn.ghost.sm — 28px · 13px, 테두리 · 바탕 없음(터치 44px)
                className="inline-flex min-h-7 items-center gap-1 rounded-md px-2.5 text-[13px] font-medium text-fg-2 transition hover:bg-[var(--color-overlay-hover)] hover:text-fg pointer-coarse:min-h-11"
              >
                {t("activity.details")}
                <ChevronDown aria-hidden className={cn("h-3.5 w-3.5 transition-transform", showCause && "rotate-180")} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** 끊긴 안내(오류·멈춤) 메시지인가 — 답 자리에 그린다 */
function interruptedKind(m: { role: string; notice?: boolean; noticeKind?: "error" | "stopped" } | undefined) {
  return m?.role === "system" && m.notice && m.noticeKind ? m.noticeKind : null;
}

/** 에이전트 작업 인라인 카드 — 상태별 벡터 아이콘 + 진행바 + 결과/아티팩트/산출물 + 승인 (이모지 없음). */
type TaskTone = "run" | "pause" | "ok" | "fail";
const TASK_STATUS: Record<string, { Icon: typeof Pause; spin: boolean; tone: TaskTone; badgeKey: string }> = {
  pending: { Icon: LoaderCircle, spin: true, tone: "run", badgeKey: "status.pending" },
  running: { Icon: LoaderCircle, spin: true, tone: "run", badgeKey: "status.running" },
  paused: { Icon: Pause, spin: false, tone: "pause", badgeKey: "status.paused" },
  completed: { Icon: CircleCheck, spin: false, tone: "ok", badgeKey: "status.completed" },
  failed: { Icon: CircleX, spin: false, tone: "fail", badgeKey: "status.failed" },
  cancelled: { Icon: CircleX, spin: false, tone: "fail", badgeKey: "status.cancelled" },
};
const TONE_ICON: Record<TaskTone, string> = {
  run: "bg-accent-soft text-accent",
  pause: "bg-warning-soft text-warning",
  ok: "bg-success-soft text-success",
  fail: "bg-danger-soft text-danger",
};
const TONE_BADGE: Record<TaskTone, string> = {
  run: "bg-accent-soft text-accent",
  pause: "bg-warning-soft text-warning",
  ok: "bg-success-soft text-success",
  fail: "bg-danger-soft text-danger",
};

/** 서버 주차 사유 — 로컬 기기 연결 대기(config/agent-task-park-reasons 와 같은 값) */
const DEVICE_WAIT_REASON = "device_wait";
/** 사용자가 Companion 에서 브라우저를 넘겨받아 멈춘 작업 */
const BROWSER_TAKEOVER_REASON = "browser_takeover";
/** 멈춘 사유별 배지 문구(없으면 상태 기본 문구) */
/** 모델 서버가 응답하지 않아 멈춘 작업 — 모델이 돌아오면 서버가 이어서 실행한다 */
const MODEL_WAIT_REASON = "model_wait";
/** 승인·답이 정해진 시간 안에 없어 실행 자리를 내주고 멈춘 작업 — 승인하거나 답하면 서버가 멈춘 곳부터 이어서 실행한다 */
const HITL_PARKED_REASON = "hitl_parked";
const WAIT_REASON_BADGE: Readonly<Record<string, string>> = { [DEVICE_WAIT_REASON]: "status.waitingDevice", [BROWSER_TAKEOVER_REASON]: "status.waitingBrowserTakeover", [MODEL_WAIT_REASON]: "status.waitingModel" };

/** 대기 순번 — 줄을 선 동안만 작업 상세를 주기적으로 읽어 "몇 번째"인지 보인다. 순번이 없으면(곧 시작) 아무것도 그리지 않는다. */
function QueuePosition({ taskId }: { taskId: string }) {
  const t = useTranslations("chat");
  const [position, setPosition] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const read = () => ApiClient.get<{ data: { task: { queuePosition?: number } } }>(`/api/agent-tasks/${taskId}`)
      .then((r) => { if (alive) setPosition(r?.data?.task?.queuePosition ?? null); })
      .catch(() => { /* 조회 실패 — 다음 주기에 다시 */ });
    void read();
    const timer = setInterval(read, QUEUE_POSITION_POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [taskId]);
  return position === null ? null : <p className="text-xs text-muted">{t("agentTask.queuePosition", { position })}</p>;
}

function AgentTaskCard({ task, approvals, taskId }: { task: AgentTaskState; approvals?: PendingApproval[]; taskId?: string }) {
  const t = useTranslations("chat");
  const errorText = useErrorText();
  const ta = useTranslations("agentTasks");
  const deniedLabel = useDeniedLabel();
  const stepName = useTaskStepName();
  // 서킷 차단의 남은 시간 기준 — 서버가 그 진행 알림을 낸 시각(lastStep.at)
  const lastDenial = task.lastStep?.denial;
  const lastSince = task.lastStep?.at;
  const retryNow = useRetryNow([lastDenial ? retryAtOf(lastDenial, lastSince) : null]);
  const failureKey = task.error ? failureLabelKey(task.error, task.failureClass) : null;
  const cfg = TASK_STATUS[task.status] ?? TASK_STATUS.running;
  const pct = Math.max(0, Math.min(100, Math.round(task.progress || 0)));
  const Icon = cfg.Icon;
  const showProgress = task.status === "pending" || task.status === "running" || task.status === "paused";
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface-1">
      <div className="flex items-center gap-2.5 border-b border-border px-3.5 py-2.5">
        <span className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-md", TONE_ICON[cfg.tone])}>
          <Icon className={cn("h-3.5 w-3.5", cfg.spin && "animate-spin")} />
        </span>
        <span className="text-[13px] font-semibold tracking-tight text-fg">{t("agentTask.title")}</span>
        <span className={cn("ml-auto rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums", TONE_BADGE[cfg.tone])}>
          {t((task.status === "paused" && task.waitReason ? WAIT_REASON_BADGE[task.waitReason] : undefined) ?? cfg.badgeKey)}{cfg.tone !== "ok" && task.currentTurn > 0 ? ` · ${t("agentTask.turn", { turn: task.currentTurn })}` : ""}
        </span>
      </div>
      {/* 문구를 보고 자동 위임한 작업 — 까닭과 "채팅으로 다시 보내기"(토글로 시작한 작업엔 없다) */}
      {task.autoDelegated && <AutoDelegationNotice taskId={taskId} reason={task.autoDelegated} status={task.status} />}
      <div className="flex flex-col gap-2.5 px-3.5 py-3">
        {task.goal && (
          <p className="break-words text-xs text-muted"><span className="font-semibold text-fg-2">{t("agentTask.goal")}</span>&nbsp; {task.goal}</p>
        )}
        {/* 로컬 실행 worktree 격리 상태(200) — 서버 값만 그린다. */}
        <IsolationBadge label={isolationLabel(task.isolation)} className="mt-0 self-start" />
        {/* 검증 결과(하네스 V1) — 끝난 작업만, 종료 재조회가 실어 준 값 */}
        <VerificationBadge status={cardVerificationStatus(task)} className="self-start" />
        {showProgress && (
          <div className="flex items-center gap-2.5">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
              <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
            </div>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">{pct}% · {t("agentTask.turn", { turn: task.currentTurn ?? 0 })}</span>
          </div>
        )}
        {/* 현재 단계(4-5 실시간 스트림) — 실행 중일 때 방금 수행한 스텝을 라이브 표시. */}
        {showProgress && task.lastStep && (
          <p className="truncate font-mono text-[11px] text-muted">
            {task.lastStep.toolName
              ? <><Wrench className="mr-1 inline h-3 w-3 align-[-1px]" />{task.lastStep.toolName}</>
              : <><Pencil className="mr-1 inline h-3 w-3 align-[-1px]" />{stepName(task.lastStep.stepType)}</>}
            {/* 실행하지 않은 호출 — 서버가 실은 거절 표지만 본다(작업 화면 스텝 줄과 같은 문구). 없으면 종전 그대로 */}
            {task.lastStep.denial && <span className="text-warn" data-step-denied=""> · {deniedLabel(task.lastStep.denial, { since: lastSince, now: retryNow })}</span>}
            {task.lastStep.preview ? ` · ${task.lastStep.preview.slice(0, 80)}` : ""}
          </p>
        )}
        {task.status === "pending" && taskId && <QueuePosition taskId={taskId} />}
        {/* 실패 사유 — 무엇 때문에 끝났는지와 다음에 할 일(작업 목록 화면과 같은 문구). */}
        {task.status === "failed" && task.error && (
          <p className="break-words text-xs text-danger">
            <span className="font-semibold">{ta("errorReason.label")}</span>{" "}
            {failureKey ? ta(failureKey) : task.error.slice(0, FAILURE_REASON_MAX_CHARS)}
            <span className="text-muted"> — {ta(failureNextKey(task.error, task.failureClass))}</span>
          </p>
        )}
        {/* 병렬 에이전트(fan-out) — 작업 화면에 들어가지 않아도 갈래별 진행이 채팅에서 보인다. */}
        {taskId && <LiveSubagentPanel taskId={taskId} active={showProgress} />}
        {task.result && (task.status === "completed" || task.status === "failed") && (
          <div className="border-t border-border pt-2.5 text-[13px] leading-relaxed text-fg-2">
            {/* AssistantContent 가 [[artifact:id]] placeholder 를 클릭 칩으로 변환(일반 채팅과 동일). */}
            <AssistantContent content={task.result} />
          </div>
        )}
        {/* result placeholder 에 없는 잔여 아티팩트만 보강 칩으로(중복 방지). */}
        {task.artifactIds && task.artifactIds.filter((id) => !(task.result ?? "").includes(`[[artifact:${id}]]`)).length > 0 && (
          <div className="flex flex-wrap gap-2">
            {task.artifactIds.filter((id) => !(task.result ?? "").includes(`[[artifact:${id}]]`)).map((id) => <ArtifactChip key={id} id={id} />)}
          </div>
        )}
        {task.files && task.files.length > 0 && (
          <div>
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-muted">
              <Download className="h-3 w-3" /> {t("agentTask.outputs")}
            </div>
            <div className="flex flex-wrap gap-2">
              {task.files.map((f) => (
                <button
                  key={f}
                  type="button"
                  disabled={!taskId}
                  onClick={() => void ApiClient.download(
                    `/api/agent-tasks/${taskId ?? ""}/files/download?path=${encodeURIComponent(f)}`,
                    f.split("/").pop() || f,
                  ).catch((e) => notify({ tone: "error", message: t("agentTask.downloadFailed", { error: errorText(e, "error")}) }))}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2.5 py-1 text-xs font-medium text-fg-2 hover:bg-surface-3 disabled:opacity-50"
                >
                  <FileText className="h-3 w-3" /> {f}
                </button>
              ))}
            </div>
          </div>
        )}
        {/* 코드 작업(openmake_code) diff — 채팅에서 위임한 코드 변경을 인라인으로 검토·다운로드. */}
        {task.diff && <DiffView text={task.diff} />}
        {task.status === "paused" && task.waitReason === HITL_PARKED_REASON && (
          <p data-task-parked="" className="break-words text-xs text-fg-2">{t("agentTask.parkedHint")}</p>
        )}
        {approvals && approvals.length > 0 && <InlineApprovals approvals={approvals} />}
        {/* 실행 중/일시정지 시 방향 지시(steering) 입력 — 취소·재시작 없이 교정. */}
        {(task.status === "running" || task.status === "paused") && <SteeringInput taskId={taskId} />}
      </div>
    </div>
  );
}

/** 채팅 모드(add-on) 진행 배너 — 실행 중인 모드의 웹 add-on 이 제공한 배너를 그린다. */
function ModeProgressBanner() {
  const mp = useAppStore((s) => s.modeProgress);
  const mode = mp ? WEB_CHAT_MODES.find((m) => m.id === mp.modeId) : undefined;
  if (!mp || !mode) return null;
  const Banner = mode.ProgressBanner;
  return <Banner progress={mp.progress} />;
}

/**
 * 멀티모달 오케스트레이터 진행 배너 — discussion 배너와 대칭.
 * phase(작업 실행/답변 작성) + 계획된 작업별 capability 라벨·상태 아이콘 타임라인.
 * 계획이 나오기 전(planning)에는 그리지 않는다 — 답 자리의 활동 줄이 "생각하는 중"을 보인다(showOrchestratorBanner).
 */
function OrchestratorProgressBanner() {
  const t = useTranslations("chat");
  const tCap = useTranslations("capabilityModels");
  const op = useAppStore((s) => s.orchestratorProgress);
  // 실행 중 경과 시간 — 렌더 중 Date.now() 를 부르지 않고 1초 interval 이 갱신하는 now 로 계산. 실행 중 작업이 있을 때만 돈다
  const [now, setNow] = useState(() => Date.now());
  const running = hasRunningTask(op?.tasks ?? []);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  if (!op || !showOrchestratorBanner(op)) return null;
  const capLabel = (capability: string) =>
    tCap.has(`capabilities.${capability.replace(/\./g, '_')}`) ? tCap(`capabilities.${capability.replace(/\./g, '_')}`) : capability;
  const statusIcon = (status: string) => {
    switch (status) {
      case "running":
        return <LoaderCircle className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden />;
      case "ok":
        return <CircleCheck className="h-3.5 w-3.5 text-success" aria-hidden />;
      case "failed":
        return <CircleX className="h-3.5 w-3.5 text-danger" aria-hidden />;
      default:
        return <Circle className="h-3.5 w-3.5 text-faint" aria-hidden />;
    }
  };
  return (
    <div className="flex gap-3">
      <div className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md bg-accent-soft text-accent">
        <Workflow className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1 rounded-lg border border-border bg-surface-2/60 p-3">
        <div className="mb-1 flex flex-wrap items-center gap-2 text-xs font-medium text-fg-2">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin text-accent" />
          {t(`orchestrator.phase.${op.phase}`)}
          {op.tasks.length > 0 && (
            <span className="text-muted">· {t("orchestrator.tasksCount", { count: op.tasks.length })}</span>
          )}
        </div>
        {op.detail && <p className="mb-1.5 text-xs text-muted">{op.detail}</p>}
        {op.tasks.length > 0 && (
          <ul className="space-y-1">
            {op.tasks.map((task) => {
              // 서버가 분류한 실패 코드 중 문구가 있는 것만 현지화 문구로(title 은 문구 + 원문), 그 밖은 summary 원문
              const failure = task.status === "failed" ? orchestratorFailureMessage(task.reason, task.provider) : null;
              const failureText = failure ? t(`orchestrator.failure.${failure.key}`, failure.provider ? { provider: failure.provider } : undefined) : "";
              return (
              <li key={task.id} className="flex min-w-0 items-center gap-2 text-xs">
                {statusIcon(task.status)}
                <span className="shrink-0 font-medium text-fg-2">{capLabel(task.capability)}</span>
                <span className="sr-only">{t(`orchestrator.status.${task.status}`)}</span>
                {failure ? (
                  <span className="truncate text-muted" title={task.summary ? `${failureText}\n${task.summary}` : failureText}>
                    {failureText}
                  </span>
                ) : task.summary ? (
                  <span className="truncate text-muted">{task.summary}</span>
                ) : task.instruction ? (
                  <span className="truncate text-muted">{task.instruction}</span>
                ) : null}
                {task.model && <ServedModelBadge model={task.model} kind="task" />}
                {typeof task.ms === "number" && task.status !== "running" && task.status !== "pending" && (
                  <span className="ml-auto shrink-0 font-mono text-[11px] text-muted">{(task.ms / 1000).toFixed(1)}s</span>
                )}
                {task.status === "running" && typeof task.startedAt === "number" && (
                  <span className="ml-auto shrink-0 font-mono text-[11px] text-muted" aria-hidden>{formatElapsed(now - task.startedAt)}</span>
                )}
              </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * 스트림 상태 스크린리더 통지(F19.8) — 생성 시작·도구 실행·완료를 **이벤트 단위** 로만 알린다(토큰마다 갱신 금지).
 * 시각적으로 숨긴 role=status(aria-live polite) 한 곳.
 */
function StreamStatusAnnouncer() {
  const t = useTranslations("chat.a11y");
  const isGenerating = useAppStore((s) => s.isGenerating);
  const tool = useAppStore((s) => s.activeTool);
  const [text, setText] = useState("");
  const wasGenerating = useRef(false);

  useEffect(() => {
    if (isGenerating && !wasGenerating.current) setText(t("generating"));
    else if (!isGenerating && wasGenerating.current) setText(t("done"));
    wasGenerating.current = isGenerating;
  }, [isGenerating, t]);

  useEffect(() => {
    if (tool) setText(t("toolRunning", { tool }));
  }, [tool, t]);

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {text}
    </div>
  );
}

/** 메시지 액션 — 본문 복사(완료된 assistant 메시지 공통) · 재생성(마지막 assistant 메시지 한정) · 분기. 순서는 시안 v2 동작 줄(복사 · 다시 생성 · 분기 · 👍 · 👎) */
function MessageActions({
  content,
  canRegenerate,
  onRegenerate,
  onBranch,
}: {
  content: string;
  canRegenerate: boolean;
  onRegenerate: () => void;
  /** "여기서 분기"(F08 PR-6) — 히스토리에서 불러온 메시지(dbId)에서만 제공 */
  onBranch?: () => void;
}) {
  const t = useTranslations("chat");
  const [copied, setCopied] = useState(false);
  const copy = () => {
    // 비보안 컨텍스트(LAN http 직접 접속)에선 clipboard API 부재 — 동기 throw 방지 가드
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(content)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), COPY_FEEDBACK_RESET_MS);
      })
      .catch(() => {});
  };
  return (
    <>
      <button
        type="button"
        aria-label={t("copyMessage")}
        title={copied ? t("copiedMessage") : t("copyMessage")}
        onClick={copy}
        className="rounded-md p-1 text-muted transition hover:bg-surface-2 hover:text-fg"
      >
        {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
      {canRegenerate && (
        <button
          type="button"
          aria-label={t("regenerate")}
          title={t("regenerate")}
          onClick={onRegenerate}
          className="rounded-md p-1 text-muted transition hover:bg-surface-2 hover:text-fg"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      )}
      {/* 분기는 데스크톱에서 — 모바일 틀(lg 아래)에서는 숨겨 동작 줄을 한 줄로 지킨다(시안 v2 모바일 동작 줄, D16) */}
      {onBranch && (
        <button
          type="button"
          aria-label={t("branchHere")}
          title={t("branchHere")}
          onClick={onBranch}
          data-branch-here=""
          className="rounded-md p-1 text-muted transition hover:bg-surface-2 hover:text-fg max-lg:hidden"
        >
          <GitBranch className="h-3.5 w-3.5" />
        </button>
      )}
    </>
  );
}

type FeedbackSignal = "thumbs_up" | "thumbs_down";

/**
 * 메시지 피드백(👍/👎) — 백엔드 /api/chat/feedback (thumbs_up/thumbs_down) 전송.
 * 고른 쪽은 켜 둔다(aria-pressed · 강조색 · 채운 아이콘) — 다시 연 대화도 이력의 feedback 으로 같은 모양이다(D10).
 * 답 하나에 한 번만 보낸다(종전과 같다): 고른 뒤에는 두 단추 모두 누를 수 없고(aria-disabled — 포커스 · 읽기는 그대로),
 * "피드백 감사해요" 는 방금 누른 때만 단추 옆에 알린다.
 */
function FeedbackButtons({ messageId, initial }: { messageId: string; initial?: FeedbackSignal }) {
  const t = useTranslations("chat");
  const sessionId = useAppStore((s) => s.currentSessionId);
  const [sent, setSent] = useState<FeedbackSignal | null>(initial ?? null);
  const [justSent, setJustSent] = useState(false);
  const send = (signal: FeedbackSignal) => {
    // sessionId 가 없으면 백엔드 Zod min(1) 검증에 걸려 400 이므로 전송 자체를 스킵.
    if (sent || !sessionId) return;
    setSent(signal);
    setJustSent(true);
    void ApiClient.post("/api/chat/feedback", { messageId, sessionId, signal }).catch(() => {
      setSent(null); // 실패 시 재시도 허용
      setJustSent(false);
    });
  };
  // 세션이 없으면 피드백을 저장할 수 없다(백엔드가 sessionId 필수) — 버튼을 감춘다.
  if (!sessionId) return null;
  const button = (signal: FeedbackSignal, label: string, Icon: typeof ThumbsUp) => {
    const on = sent === signal;
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-pressed={on}
        aria-disabled={sent ? true : undefined}
        data-feedback={signal}
        onClick={() => send(signal)}
        className={cn(
          "rounded-md p-1 transition",
          on ? "text-accent" : "text-muted",
          !sent && "hover:bg-surface-2 hover:text-fg",
          // 보낸 쪽은 눌린 채로 또렷하게, 고르지 않은 쪽은 이제 누를 수 없다
          sent && (on ? "cursor-default" : "opacity-40"),
        )}
      >
        <Icon className="h-3.5 w-3.5" fill={on ? "currentColor" : "none"} />
      </button>
    );
  };
  return (
    <div className="flex items-center gap-1">
      {button("thumbs_up", t("feedbackUp"), ThumbsUp)}
      {button("thumbs_down", t("feedbackDown"), ThumbsDown)}
      {justSent && <span role="status" data-feedback-thanks="" className="text-xs text-muted">{t("feedbackThanks")}</span>}
    </div>
  );
}


/** 폴백 사유 코드 중 번역 문구가 있는 것만 표시한다 — 그 외는 생략(원문은 배지 title 에 남는다). */
const FALLBACK_REASON_KEYS = new Set([
  "QUOTA_EXCEEDED",
  "INSUFFICIENT_CREDIT",
  "SUBSCRIPTION_REQUIRED",
  "MODEL_ACCESS_RESTRICTED",
  "INVALID_API_KEY",
  "MISSING_API_KEY",
  "UPSTREAM_ERROR",
  "UPSTREAM_TIMEOUT",
  "EGRESS_INTERNAL_ONLY",
  "MODEL_UNHEALTHY",
]);
function fallbackReasonKey(code?: string): string | null {
  return code && FALLBACK_REASON_KEYS.has(code) ? code : null;
}

export function MessageList() {
  const t = useTranslations("chat");
  const errorText = useErrorText();
  const chatHistory = useAppStore((s) => s.chatHistory);
  const isGenerating = useAppStore((s) => s.isGenerating);
  const requestResend = useAppStore((s) => s.requestResend);
  const signedIn = useAppStore((s) => !!s.auth.currentUser);
  const activeAgent = useAppStore((s) => s.activeAgent);
  const activeSkills = useAppStore((s) => s.activeSkills);
  const modeProgress = useAppStore((s) => s.modeProgress);
  const orchestratorProgress = useAppStore((s) => s.orchestratorProgress);
  const activeTool = useAppStore((s) => s.activeTool);
  const turnToolCalls = useAppStore((s) => s.turnToolCalls);
  const hasChatApprovals = useAppStore((s) => s.pendingChatApprovals.length > 0);
  const bottomRef = useRef<HTMLDivElement>(null);
  // 따라가기 — 사용자가 맨 아래 근처에 있을 때만 새 내용을 따라간다. 위로 올려 과거 대화를 읽는 중이면
  // 답변이 흘러도 자리를 지키고 "최신으로" 버튼을 띄운다(lib/chat-scroll).
  const stickRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const scrollToBottom = useCallback(() => {
    scrollToBottomOf(findScroller(bottomRef.current));
  }, []);
  const followBottom = useCallback(() => {
    if (stickRef.current) scrollToBottom();
  }, [scrollToBottom]);
  const jumpToLatest = useCallback(() => {
    stickRef.current = true;
    setShowJump(false);
    scrollToBottom();
  }, [scrollToBottom]);

  // 스크롤 영역(이 목록을 감싼 overflow 컨테이너)의 위치를 따라가기 상태로 옮긴다.
  const isEmpty = chatHistory.length === 0;
  useEffect(() => {
    const scroller = findScroller(bottomRef.current);
    if (!scroller) return;
    const onScroll = () => {
      const near = isNearBottom(scroller);
      stickRef.current = near;
      setShowJump(!near);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
    // 빈 화면 ↔ 대화 화면 전환 때 bottomRef 가 새로 붙으므로 다시 건다
  }, [isEmpty]);

  // 내가 메시지를 보내면 다시 맨 아래로 — 위로 올려 둔 상태였어도 새 질문과 답변을 본다.
  const lastRole = chatHistory[chatHistory.length - 1]?.role;
  const historyLength = chatHistory.length;
  useEffect(() => {
    if (lastRole === "user") jumpToLatest();
  }, [historyLength, lastRole, jumpToLatest]);

  // 응답이 진행 중인데 아직 스트리밍 중인 assistant 메시지가 없으면(첫 토큰 전) 답 자리에 활동 한 줄(PendingAnswer)
  const last = chatHistory[chatHistory.length - 1];
  const showThinking =
    isGenerating && !(last?.role === "assistant" && last?.streaming);

  useEffect(() => {
    followBottom();
  }, [
    activeAgent,
    activeSkills,
    activeTool,
    turnToolCalls,
    hasChatApprovals,
    chatHistory,
    modeProgress,
    orchestratorProgress,
    followBottom,
    showThinking,
  ]);

  useEffect(() => {
    if (!isGenerating || !window.visualViewport) return;

    let frame = 0;
    const handleResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(followBottom);
    };

    window.visualViewport.addEventListener("resize", handleResize);
    return () => {
      window.visualViewport?.removeEventListener("resize", handleResize);
      cancelAnimationFrame(frame);
    };
  }, [isGenerating, followBottom]);

  // 마지막 assistant 메시지만 재생성 대상 — 중간 메시지 재생성은 이후 문맥을 무효화하므로 미허용.
  // 직전 user 메시지에 파일 첨부가 있었으면(hasAttachments) 제외 — 첨부 원본은 히스토리에
  // 보존되지 않아 파일명 텍스트만 재전송돼 엉뚱한 답이 나온다.
  let lastAssistantIndex = -1;
  let regenSourceIndex = -1;
  for (let i = chatHistory.length - 1; i >= 0; i--) {
    if (chatHistory[i].role === "assistant") {
      lastAssistantIndex = i;
      break;
    }
  }
  for (let j = lastAssistantIndex - 1; j >= 0; j--) {
    const um = chatHistory[j];
    if (um.role === "user") {
      if (!um.hasAttachments) regenSourceIndex = j;
      break;
    }
  }
  // 여기서 분기(F08 PR-6) — 이 메시지까지 복사한 새 세션을 만들고 그 세션으로 전환한다(원본은 그대로).
  const branchHere = async (dbId: string) => {
    const sid = useAppStore.getState().currentSessionId;
    if (!sid) return;
    try {
      const r = await ApiClient.post<{ data?: { session?: { id: string; title?: string | null } } }>(appendAnonSessionId(`/api/chat/sessions/${sid}/clone`), { uptoMessageId: Number(dbId) });
      const newId = r?.data?.session?.id;
      // 분기한 대화는 다음 답변이 끝날 때까지 "최근 대화" 목록에 없다 — 헤더 제목은 응답의 제목으로
      if (newId) await loadSessionIntoStore(newId, { title: r?.data?.session?.title ?? undefined });
    } catch (err) {
      notify({ tone: "error", message: t("branchFailed", { error: errorText(err, "")}) });
    }
  };
  // 직전 사용자 질문 지점부터 히스토리를 되감고 재전송 요청(처리는 Composer).
  const regenerate = () => {
    if (regenSourceIndex < 0 || useAppStore.getState().isGenerating) return;
    const um = chatHistory[regenSourceIndex];
    // 현재 턴은 이번 브라우저에서 붙인 data URL 만 — 다시 연 대화의 이미지(서버 경로)는 현재 턴으로 다시 읽지 않는다(이력으로만 싣는다)
    requestResend({ fromIndex: regenSourceIndex, content: um.content, images: inlineImages(um.images) });
  };
  // 끊긴 안내(오류·멈춤)의 다시 시도 — 대화의 마지막 안내일 때만, 그 앞 사용자 질문부터 재생성과 같은 경로로 다시 보낸다
  // (첨부가 있던 질문은 원본이 이력에 없어 제외 — 재생성과 같은 규칙). model 을 주면 이번 한 번만 그 모델로(L14).
  const resendFromNotice = (noticeIndex: number): ((model?: string) => void) | undefined => {
    if (noticeIndex !== chatHistory.length - 1 || isGenerating) return undefined;
    let u = -1;
    for (let j = noticeIndex - 1; j >= 0; j--) {
      if (chatHistory[j].role === "user") {
        u = j;
        break;
      }
    }
    if (u < 0 || chatHistory[u].hasAttachments) return undefined;
    return (model) => {
      if (useAppStore.getState().isGenerating) return;
      const um = chatHistory[u];
      requestResend({ fromIndex: u, content: um.content, images: inlineImages(um.images), ...(model ? { model } : {}) });
    };
  };
  const retryFromNotice = (noticeIndex: number): (() => void) | undefined => {
    const resend = resendFromNotice(noticeIndex);
    return resend && (() => resend());
  };
  // "다른 모델로"(L14) — 모델을 바꾸면 나아질 수 있는 오류(제공자 · 키 · 접근 · 모델 상태)에만, 로그인 사용자만(손님은 입력창 모델 칩도 잠금)
  const otherModelFromNotice = (noticeIndex: number): ((model: string) => void) | undefined => {
    if (!signedIn || !canSwitchModelFor(chatHistory[noticeIndex]?.errorType)) return undefined;
    const resend = resendFromNotice(noticeIndex);
    return resend && ((model: string) => resend(model));
  };

  // 빈 화면(인사·빠른 시작)은 EmptyHero — 입력창과 함께 채팅 무대(ChatStage)가 배치한다
  if (chatHistory.length === 0) return <EmptyHero />;

  return (
    // 읽기 폭 — 시안 본문 680(스레드 760 − 좌우 40) + 좌우 16. 입력창(760)이 본문보다 양쪽 40 씩 넓다(시안과 같은 비례)
    <div className="mx-auto w-full max-w-[44.5rem] space-y-6 px-4 py-6" aria-busy={isGenerating}>
      <StreamStatusAnnouncer />
      {chatHistory.map((m, i) => {
        if (m.role === "user") return <UserMessage key={i} content={m.content} images={m.images} />;
        if (m.role === "system") {
          const kind = interruptedKind(m);
          if (!kind) return <SystemMessage key={i} content={m.content} />;
          // 답 뒤에 붙은 끊김 안내는 그 답 블록 안에서 그린다(아래 assistant 분기)
          if (chatHistory[i - 1]?.role === "assistant") return null;
          // 답이 시작되기 전에 끊겼다 — 답 자리에 로고와 안내만
          return (
            <div key={i} className="min-w-0">
              <div className="mb-2 flex min-h-7 items-center">
                <AnswerMark state="idle" />
              </div>
              <InterruptedNote
                kind={kind}
                content={m.content}
                keptPartial={false}
                onRetry={retryFromNotice(i)}
                onRetryWithModel={otherModelFromNotice(i)}
              />
            </div>
          );
        }
        const next = chatHistory[i + 1];
        const interrupted = interruptedKind(next);
        const live = !!m.streaming && !m.agentTask;
        const hasContent = m.content.trim().length > 0;
        // 끝난 답 가운데 본문에 자리표시가 없는 아티팩트(끊긴 답) — 본문 아래 카드로 둔다. 흐르는 중엔 패널이 보여 준다.
        const looseArtifactIds = !m.streaming && !m.agentTask && !m.structured ? artifactIdsMissingFromContent(m.artifactIds, m.content) : [];
        // 멈추거나 오류로 끊긴 답엔 동작 줄(출처 · 복사 · 피드백) · 메타가 없다 — 안내 상자가 대신한다(시안 v2)
        const rowVisible = !interrupted;
        const showActions = !m.streaming && !m.agentTask && !m.structured && hasContent;
        const elapsedMs = !m.streaming && !m.agentTask ? m.elapsedMs : undefined;
        // 동작 줄 메타의 시간은 끝까지 받은 답에만(끊긴 답은 안내가 대신한다)
        const metaElapsed = interrupted ? undefined : elapsedMs;
        // 메타는 흐르는 중엔 없다(시안 v2 — 끝난 뒤에만)
        const showMeta = !m.streaming && !m.agentTask && (!!m.servedModel || metaElapsed !== undefined);
        return (
          <div key={i} data-testid="assistant-message" className="min-w-0">
            <AnswerHead
              live={live}
              calls={live ? turnToolCalls : m.toolCalls}
              reasoning={m.reasoning}
              reasoningSummary={m.reasoningSummary}
              sources={m.sources?.length}
              sourceList={m.sources}
              searchCount={m.searchCount}
              elapsedMs={elapsedMs}
              contentStarted={hasContent}
              interrupted={!!interrupted}
            />
            <div className="min-w-0">
              {m.modelFallback && (
                /* 폴백 고지 — 어느 모델이 실제로 답했는지 알리는 유일한 표시라 본문과 같은 대비로 둔다
                   (text-muted 로는 흘려보게 된다). 사유는 코드→번역 매핑, 원문은 title 로 유지. */
                <div
                  className="mb-2 flex items-start gap-1.5 rounded-md border border-warn/50 bg-warn/10 px-2.5 py-1.5 text-xs text-fg-2"
                  title={m.modelFallback.reason}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden />
                  <span>
                    {t(m.modelFallback.toolRouteReason ? "toolFallbackNotice" : "modelFallbackNotice", {
                      from: m.modelFallback.from,
                      to: m.modelFallback.to,
                    })}
                    {fallbackReasonKey(m.modelFallback.code) && (
                      <span className="text-muted">
                        {" "}({t(`modelFallbackReasons.${fallbackReasonKey(m.modelFallback.code)}`)})
                      </span>
                    )}
                  </span>
                </div>
              )}
              {(hasContent || m.agentTask || m.structured || m.streaming || looseArtifactIds.length > 0) && (
                <div className="text-sm leading-relaxed text-fg">
                  {m.agentTask ? (
                    <AgentTaskCard task={m.agentTask} approvals={m.approvals} taskId={m.taskId} />
                  ) : m.structured ? (
                    <StructuredAnswer data={m.structured} />
                  ) : (
                    <AssistantContent content={m.content} streaming={m.streaming} sources={m.sources} />
                  )}
                  {looseArtifactIds.length > 0 && <LooseArtifactChips ids={looseArtifactIds} />}
                  {/* 흐르는 중 표시 — 시안 .x-tail: 8px 점, 로고 파랑 → 초록, 1.2초 숨 쉬기(작아지며 옅어짐) */}
                  {m.streaming && !m.agentTask && (
                    <span
                      aria-hidden
                      data-stream-tail
                      className="ml-1 inline-block h-2 w-2 rounded-full bg-[linear-gradient(135deg,var(--mk-blue-a),var(--mk-green-a))] align-[1px] animate-[stream-tail-breathe_1.2s_ease-in-out_infinite]"
                    />
                  )}
                </div>
              )}
              {interrupted && next && (
                <InterruptedNote
                  kind={interrupted}
                  content={next.content}
                  keptPartial={hasContent}
                  onRetry={retryFromNotice(i + 1)}
                  onRetryWithModel={otherModelFromNotice(i + 1)}
                />
              )}
              {/* 동작(왼쪽) · 실제로 답한 모델과 시간(오른쪽) — 모델은 끝난 뒤에 보인다(흐르는 중 폴백은 위 폴백 고지가 알린다).
                  끊긴 답은 동작 줄 · 메타 없이 안내 상자만 둔다(다시 시도는 안내 안 — 시안 v2), 시간은 끝까지 받은 답에만 둔다.
                  동작 없이 메타만 있는 줄(구조화 답 · 글 없이 끝난 답)은 모바일 틀에서 줄째 숨긴다 — 메타가 숨어 빈 줄만 남지 않게. */}
              {rowVisible && (showActions || showMeta) && (
                <div className={cn("mt-1.5 flex min-h-7 min-w-0 items-center gap-1", !showActions && "max-lg:hidden")}>
                  {showActions && (
                    <>
                      {m.sources && m.sources.length > 0 && <SourcesButton sources={m.sources} />}
                      <MessageActions
                        content={m.content.replace(new RegExp(ARTIFACT_PLACEHOLDER), "").trim()}
                        canRegenerate={!interrupted && i === lastAssistantIndex && regenSourceIndex >= 0 && !isGenerating}
                        onRegenerate={regenerate}
                        onBranch={m.dbId && !isGenerating ? () => void branchHere(m.dbId!) : undefined}
                      />
                      {/* key — 같은 자리에 다른 대화의 답이 오면 고른 상태를 새로 읽는다 */}
                      {m.id && <FeedbackButtons key={m.id} messageId={m.id} initial={m.feedback} />}
                    </>
                  )}
                  {showMeta && <AnswerMeta model={m.servedModel} elapsedMs={metaElapsed} />}
                </div>
              )}
            </div>
          </div>
        );
      })}
      {modeProgress && <ModeProgressBanner />}
      {orchestratorProgress && <OrchestratorProgressBanner />}
      {showThinking && <PendingAnswer />}
      {/* 생성이 끊긴 사이(이어받기 대기) 아직 답에 옮기지 못한 이번 턴의 도구 호출 — 사라지지 않게 그대로 보인다 */}
      {!isGenerating && turnToolCalls.length > 0 && (
        <div className="ml-3 border-l border-border pl-4">
          <ToolCallCards calls={turnToolCalls} />
        </div>
      )}
      {/* 채팅 도구 승인(W3 S3) — 지금 답변이 기다리는 승인. 답 머리의 활동 줄이 "승인을 기다리는 중" 을 보인다. */}
      {hasChatApprovals && <ChatApprovalCards />}
      {showJump && (
        <div className="pointer-events-none sticky bottom-3 flex justify-center">
          <button
            type="button"
            onClick={jumpToLatest}
            className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-border bg-surface-2 px-3 py-1.5 text-xs font-medium text-fg shadow-md transition hover:bg-surface-3"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden />
            {t("jumpToLatest")}
          </button>
        </div>
      )}
      <div ref={bottomRef} className={cn("h-px")} />
    </div>
  );
}
