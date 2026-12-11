"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { WEB_CHAT_MODES } from "@/addons/registry";
import type { SearchSourceRef } from "@openmake/shared-types";
import { isolationLabel } from "@/lib/agent-task-isolation";
import { IsolationBadge } from "@/components/agent-tasks/isolation-badge";
import Image from "next/image";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Bot, MessagesSquare, Telescope, Brain, Sparkles, FileCode2, LoaderCircle, Pause, CircleCheck, CircleX, Download, FileText, ShieldCheck, ThumbsUp, ThumbsDown, Wrench, Pencil, AlertTriangle, Languages, Copy, Check, RefreshCw, Columns2, Workflow, Circle, GitBranch, ArrowDown } from "lucide-react";
import { ThinkingTimeline } from "@/components/chat/thinking-timeline";
import { SteeringInput } from "@/components/chat/steering-input";
import { DiffView } from "@/components/chat/diff-view";
import { AutoDelegationNotice } from "@/components/chat/auto-delegation-notice";
import { loadSessionIntoStore } from "@/lib/session-loader";
import { appendAnonSessionId } from "@/lib/anon-session";
import { useAppStore, type PendingApproval, type AgentTaskState } from "@/lib/store";
import { ApiClient } from "@/lib/api-client";
import { failureLabelKey, failureNextKey } from "@/lib/agent-task-failure";
import { orchestratorFailureMessage, formatElapsed, hasRunningTask } from "@/lib/orchestrator-task-display";
import { QUEUE_POSITION_POLL_MS, FAILURE_REASON_MAX_CHARS } from "@/lib/constants/ui-limits";
import { isQuestionApproval, elicitationHint, structuredQuestions } from "@/lib/hitl-question";
import { LiveSubagentPanel } from "@/components/agent-tasks/subagent-panel";
import { Markdown } from "./markdown";
import { SourcesButton } from "./sources-panel";
import { StructuredAnswer } from "./structured-answer";
import { ServedModelBadge } from "./served-model-badge";
import { UserMessageImages, bubbleImages } from "./user-message-images";
import { inlineImages } from "@/lib/chat-history-wire";
import { ToolCallCards } from "./tool-call-cards";
import { ChatApprovalCards } from "./chat-approval-card";
import { McpResourceCard, decodeMcpResources } from "@/components/chat/mcp-resource-card";
import { cn } from "@/lib/utils";
import { ApprovalArgsFull, ApprovalPreview, ApprovalSiteUploads, ApprovalSiteWrites, summarizeApprovalArgs } from "@/components/approvals/approval-args";
import { QuestionChoices } from "@/components/approvals/question-choices";
import { findScroller, isNearBottom, scrollToBottomOf } from "@/lib/chat-scroll";
import { COPY_FEEDBACK_RESET_MS, REJECT_REASON_MAX_CHARS } from "@/lib/constants/ui-limits";
import { shouldSubmitOnEnter, keepStillPending } from "@/lib/approval-input";

const ARTIFACT_PLACEHOLDER = /\[\[artifact:([^\]]+)\]\]/g;
/** 채팅 인라인 승인의 인자 요약 길이 — 넘으면 전문 펼쳐 보기가 붙는다. */
const INLINE_ARGS_SUMMARY_MAX_CHARS = 90;

/** 에이전트 작업 승인 대기 — 채팅 인라인 승인/거절 버튼 (paused task). */
function InlineApprovals({ approvals }: { approvals: PendingApproval[] }) {
  const t = useTranslations("chat");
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
      alert(t("approvals.processFailed", { error: e instanceof Error ? e.message : t("approvals.errorFallback") }));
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
      alert(t("approvals.processFailed", { error: e instanceof Error ? e.message : t("approvals.errorFallback") }));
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

/** 영속화된 `[[artifact:id]]` placeholder 를 클릭 가능한 아티팩트 칩으로 렌더. */
function ArtifactChip({ id }: { id: string }) {
  const t = useTranslations("chat");
  const artifacts = useAppStore((s) => s.artifacts);
  const setActiveArtifact = useAppStore((s) => s.setActiveArtifact);
  const setArtifactPanelOpen = useAppStore((s) => s.setArtifactPanelOpen);
  const title = artifacts.find((a) => a.id === id)?.title ?? t("artifactFallback");
  return (
    <button
      type="button"
      onClick={() => {
        setActiveArtifact(id);
        setArtifactPanelOpen(true);
      }}
      className="my-1 inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2.5 py-1.5 text-sm font-medium text-fg-2 transition hover:bg-surface-3 hover:text-fg"
    >
      <FileCode2 className="h-4 w-4 text-accent" />
      {title}
    </button>
  );
}

/** 스트리밍 중 길어지는 미완성 코드 펜스 → "아티팩트 생성 중" 표시 (완료 시 칩/패널로 대체). */
function ArtifactBuilding() {
  const t = useTranslations("chat");
  return (
    <span className="my-1 inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2.5 py-1.5 text-sm font-medium text-fg-2">
      <FileCode2 className="h-4 w-4 animate-pulse text-accent" />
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
      <div className="flex max-w-[80%] flex-col items-end gap-1.5">
        {shown.length > 0 && <UserMessageImages images={shown} />}
        {(content.trim().length > 0 || shown.length === 0) && (
          <div className="max-w-full whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-accent-soft px-4 py-2.5 text-sm text-fg">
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

/** assistant 본문 — `[[artifact:id]]` placeholder 를 칩으로, 나머지는 Markdown 으로. */
function AssistantContent({ content, streaming, sources }: { content: string; streaming?: boolean; sources?: SearchSourceRef[] }) {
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
  if (!content.includes("[[artifact:")) return <Markdown content={content} sources={sources} />;
  const nodes: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  const re = new RegExp(ARTIFACT_PLACEHOLDER);
  let idx = 0;
  while ((m = re.exec(content)) !== null) {
    if (m.index > last) {
      const text = content.slice(last, m.index).trim();
      if (text) nodes.push(<Markdown key={`t${idx}`} content={text} sources={sources} />);
    }
    nodes.push(<ArtifactChip key={`a${idx}`} id={m[1]} />);
    last = m.index + m[0].length;
    idx += 1;
  }
  const tail = content.slice(last).trim();
  if (tail) nodes.push(<Markdown key="tail" content={tail} sources={sources} />);
  return <>{nodes}</>;
}

/**
 * 질문 전송 후 첫 토큰이 오기 전까지(LLM 분석/생각 중) 표시하는 진행 인디케이터.
 * 선택된 에이전트·활성 스킬이 있으면 함께 노출해 어떤 상태인지 인지시킨다.
 */
function ThinkingIndicator({
  agent,
  skills,
}: {
  agent: { name: string; emoji?: string } | null;
  skills: string[];
}) {
  const t = useTranslations("chat");
  // 첫 토큰 전에 확정된 실제 응답 모델(served_model) — 답변이 시작되기 전부터 보인다
  const servedModel = useAppStore((s) => s.pendingServedModel);
  // 에이전트 라벨은 이모지 대신 lucide Bot 아이콘으로 표기 (active-context 바와 일관, 2026-07-04).
  const label = agent
    ? t("thinking.agentAnalyzing", { agent: agent.name })
    : skills.length > 0
      ? t("thinking.skillsApplying", { skills: skills.join(", ") })
      : t("thinking.analyzing");
  return (
    <div className="flex gap-3">
      <Image src="/logo.svg" alt="OpenMake" width={28} height={28} className="mt-0.5 h-7 w-7 shrink-0 rounded-md object-contain" />
      <div className="min-w-0 flex-1">
        <p className="mb-1 flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted">
          OpenMake
          {servedModel && <ServedModelBadge model={servedModel} />}
        </p>
        <div className="flex items-center gap-2 text-sm text-muted">
          <span className="flex gap-1" aria-hidden>
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted [animation-delay:0ms]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted [animation-delay:150ms]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted [animation-delay:300ms]" />
          </span>
          {agent && <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden />}
          <span>{label}…</span>
        </div>
      </div>
    </div>
  );
}

const QUICK_STARTS = [
  { icon: MessagesSquare, id: "summarize" },
  { icon: Telescope, id: "research" },
  { icon: Brain, id: "analyze" },
  { icon: Sparkles, id: "brainstorm" },
] as const;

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
  const ta = useTranslations("agentTasks");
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
        {showProgress && (
          <div className="flex items-center gap-2.5">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
              <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
            </div>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-faint">{pct}% · {t("agentTask.turn", { turn: task.currentTurn ?? 0 })}</span>
          </div>
        )}
        {/* 현재 단계(4-5 실시간 스트림) — 실행 중일 때 방금 수행한 스텝을 라이브 표시. */}
        {showProgress && task.lastStep && (
          <p className="truncate font-mono text-[11px] text-faint">
            {task.lastStep.toolName
              ? <><Wrench className="mr-1 inline h-3 w-3 align-[-1px]" />{task.lastStep.toolName}</>
              : <><Pencil className="mr-1 inline h-3 w-3 align-[-1px]" />{task.lastStep.stepType}</>}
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
                  ).catch((e) => alert(t("agentTask.downloadFailed", { error: e instanceof Error ? e.message : "error" })))}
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
 * phase(질문 분석/작업 실행/답변 작성) + 계획된 작업별 capability 라벨·상태 아이콘 타임라인.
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
  if (!op) return null;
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
            <span className="text-faint">· {t("orchestrator.tasksCount", { count: op.tasks.length })}</span>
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
                  <span className="truncate text-faint">{task.instruction}</span>
                ) : null}
                {task.model && <ServedModelBadge model={task.model} kind="task" />}
                {typeof task.ms === "number" && task.status !== "running" && task.status !== "pending" && (
                  <span className="ml-auto shrink-0 font-mono text-[11px] text-faint">{(task.ms / 1000).toFixed(1)}s</span>
                )}
                {task.status === "running" && typeof task.startedAt === "number" && (
                  <span className="ml-auto shrink-0 font-mono text-[11px] text-faint" aria-hidden>{formatElapsed(now - task.startedAt)}</span>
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

/** 도구 실행 인디케이터 — always-on tool loop 중 "실행 중" 표시(스트리밍 멈춘 듯한 혼선 해소). */
function ToolIndicator() {
  const t = useTranslations("chat");
  const tool = useAppStore((s) => s.activeTool);
  if (!tool) return null;
  return (
    <div className="flex items-center gap-2 text-xs text-muted">
      <Wrench className="h-3.5 w-3.5 animate-pulse text-accent" />
      {t("tool.running", { tool })}
    </div>
  );
}

/** 메시지 액션 — 본문 복사(완료된 assistant 메시지 공통) + 재생성(마지막 assistant 메시지 한정). */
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
      {onBranch && (
        <button
          type="button"
          aria-label={t("branchHere")}
          title={t("branchHere")}
          onClick={onBranch}
          className="rounded-md p-1 text-muted transition hover:bg-surface-2 hover:text-fg"
        >
          <GitBranch className="h-3.5 w-3.5" />
        </button>
      )}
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
    </>
  );
}

/** 메시지 피드백(👍/👎) — 백엔드 /api/chat/feedback (thumbs_up/thumbs_down) 전송. */
function FeedbackButtons({ messageId }: { messageId: string }) {
  const t = useTranslations("chat");
  const sessionId = useAppStore((s) => s.currentSessionId);
  const [sent, setSent] = useState<"thumbs_up" | "thumbs_down" | null>(null);
  const send = (signal: "thumbs_up" | "thumbs_down") => {
    // sessionId 가 없으면 백엔드 Zod min(1) 검증에 걸려 400 이므로 전송 자체를 스킵.
    if (sent || !sessionId) return;
    setSent(signal);
    void ApiClient.post("/api/chat/feedback", { messageId, sessionId, signal }).catch(() => {
      setSent(null); // 실패 시 재시도 허용
    });
  };
  // 세션이 없으면 피드백을 저장할 수 없다(백엔드가 sessionId 필수) — 버튼을 감춘다.
  if (!sessionId) return null;
  if (sent) {
    return <div className="text-xs text-muted">{t("feedbackThanks")}</div>;
  }
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        aria-label={t("feedbackUp")}
        title={t("feedbackUp")}
        onClick={() => send("thumbs_up")}
        className="rounded-md p-1 text-muted transition hover:bg-surface-2 hover:text-fg"
      >
        <ThumbsUp className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={t("feedbackDown")}
        title={t("feedbackDown")}
        onClick={() => send("thumbs_down")}
        className="rounded-md p-1 text-muted transition hover:bg-surface-2 hover:text-fg"
      >
        <ThumbsDown className="h-3.5 w-3.5" />
      </button>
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
  const chatHistory = useAppStore((s) => s.chatHistory);
  const setInputDraft = useAppStore((s) => s.setInputDraft);
  const isGenerating = useAppStore((s) => s.isGenerating);
  const requestResend = useAppStore((s) => s.requestResend);
  const isGuest = useAppStore((s) => !s.auth.currentUser);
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

  // 응답이 진행 중인데 아직 스트리밍 중인 assistant 메시지가 없으면(첫 토큰 전) "분석 중" 표시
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
      alert(t("branchFailed", { error: err instanceof Error ? err.message : "" }));
    }
  };
  // 직전 사용자 질문 지점부터 히스토리를 되감고 재전송 요청(처리는 Composer).
  const regenerate = () => {
    if (regenSourceIndex < 0 || useAppStore.getState().isGenerating) return;
    const um = chatHistory[regenSourceIndex];
    // 현재 턴은 이번 브라우저에서 붙인 data URL 만 — 다시 연 대화의 이미지(서버 경로)는 현재 턴으로 다시 읽지 않는다(이력으로만 싣는다)
    requestResend({ fromIndex: regenSourceIndex, content: um.content, images: inlineImages(um.images) });
  };

  if (chatHistory.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <Image
          src="/logo.svg"
          alt="OpenMake"
          width={56}
          height={56}
          className="h-14 w-14 rounded-2xl object-contain"
        />
        <h2 className="mt-5 text-2xl font-bold text-fg">{t("emptyState.title")}</h2>
        <p className="mt-2 max-w-md text-sm text-muted">
          {t.rich("emptyState.description", {
            slash: (chunks) => <span className="font-mono text-accent">{chunks}</span>,
          })}
        </p>
        {/* 게스트 다국어 안내 — UI 언어가 Accept-Language 자동 감지라 방문자 언어로 렌더되어
            "이 언어로 물으면 이 언어로 답한다"를 그 자체로 보여준다(백엔드 language-policy 실동작). */}
        {isGuest && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-faint">
            <Languages className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {t("emptyState.languageHint")}
          </p>
        )}

        <div data-testid="quick-starts" className="mt-7 grid w-full max-w-md grid-cols-2 gap-2.5">
          {QUICK_STARTS.map((q) => (
            <button
              key={q.id}
              onClick={() => setInputDraft(t(`quickStarts.${q.id}.prompt`))}
              className="flex items-start gap-2.5 rounded-xl border border-border bg-surface px-3.5 py-3 text-left text-sm font-medium text-fg transition hover:border-border-strong hover:bg-surface-2"
            >
              <q.icon className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden />
              <span className="min-w-0 break-words">
                <span className="block">{t(`quickStarts.${q.id}.label`)}</span>
                <span className="mt-1 block text-xs font-normal leading-relaxed text-muted">{t(`quickStarts.${q.id}.description`)}</span>
              </span>
            </button>
          ))}
        </div>

        {/* 비교 모드 진입 — "처음 시작할 때" 고르는 선택지라 빈 화면에만 둔다(대화 중엔 안 보임). */}
        <div className="mt-5 flex flex-col items-center gap-1">
          <Link
            href="/compare"
            className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-muted transition hover:bg-surface-2 hover:text-fg"
          >
            <Columns2 className="h-4 w-4 shrink-0 text-accent" aria-hidden />
            {t("emptyState.compareCta")}
          </Link>
          <p className="max-w-xs text-xs text-faint">{t("emptyState.compareHint")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6" aria-busy={isGenerating}>
      <StreamStatusAnnouncer />
      {chatHistory.map((m, i) =>
        m.role === "user" ? (
          <UserMessage key={i} content={m.content} images={m.images} />
        ) : m.role === "system" ? (
          <SystemMessage key={i} content={m.content} />
        ) : (
          <div key={i} className="flex gap-3">
            <Image src="/logo.svg" alt="OpenMake" width={28} height={28} className="mt-0.5 h-7 w-7 shrink-0 rounded-md object-contain" />
            <div className="min-w-0 flex-1">
              {/* 실제로 답한 모델 — 스트리밍 중 즉시 보이고 폴백이면 바뀐다(아래 폴백 고지는 "왜" 를 설명) */}
              <p className="mb-1 flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted">
                OpenMake
                {m.servedModel && <ServedModelBadge model={m.servedModel} />}
              </p>
              {m.modelFallback && (
                /* 폴백 고지 — 어느 모델이 실제로 답했는지 알리는 유일한 표시라 본문과 같은 대비로 둔다
                   (text-muted 로는 흘려보게 된다). 사유는 코드→번역 매핑, 원문은 title 로 유지. */
                <div
                  className="mb-2 flex items-start gap-1.5 rounded-md border border-warn/50 bg-warn/10 px-2.5 py-1.5 text-xs text-fg-2"
                  title={m.modelFallback.reason}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden />
                  <span>
                    {t("modelFallbackNotice", {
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
              {m.toolCalls && m.toolCalls.length > 0 && <ToolCallCards calls={m.toolCalls} />}
              {m.reasoning && (
                <ThinkingTimeline
                  reasoning={m.reasoning}
                  summary={m.reasoningSummary}
                  thinkingActive={!!m.streaming && m.content.trim().length === 0}
                  done={!m.streaming || m.content.trim().length > 0}
                />
              )}
              <div className="text-sm leading-relaxed text-fg">
                {m.agentTask ? (
                  <AgentTaskCard task={m.agentTask} approvals={m.approvals} taskId={m.taskId} />
                ) : m.structured ? (
                  <StructuredAnswer data={m.structured} />
                ) : (
                  <AssistantContent content={m.content} streaming={m.streaming} sources={m.sources} />
                )}
                {m.streaming && !m.agentTask && (
                  <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-accent align-text-bottom" />
                )}
              </div>
              {!m.streaming && !m.agentTask && !m.structured && m.content.trim().length > 0 && (
                <div className="mt-1.5 flex items-center gap-1">
                  {m.sources && m.sources.length > 0 && <SourcesButton sources={m.sources} />}
                  <MessageActions
                    content={m.content.replace(new RegExp(ARTIFACT_PLACEHOLDER), "").trim()}
                    canRegenerate={i === lastAssistantIndex && regenSourceIndex >= 0 && !isGenerating}
                    onRegenerate={regenerate}
                    onBranch={m.dbId && !isGenerating ? () => void branchHere(m.dbId!) : undefined}
                  />
                  {m.id && <FeedbackButtons messageId={m.id} />}
                </div>
              )}
            </div>
          </div>
        ),
      )}
      {modeProgress && <ModeProgressBanner />}
      {orchestratorProgress && <OrchestratorProgressBanner />}
      {turnToolCalls.length > 0 ? (
        <div className="pl-10"><ToolCallCards calls={turnToolCalls} /></div>
      ) : (
        activeTool && <ToolIndicator />
      )}
      {/* 채팅 도구 승인(W3 S3) — 지금 답변이 기다리는 승인. 에이전트 작업 인라인 승인과 같은 모양. */}
      {hasChatApprovals && <div className="pl-10"><ChatApprovalCards /></div>}
      {showThinking && <ThinkingIndicator agent={activeAgent} skills={activeSkills} />}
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
