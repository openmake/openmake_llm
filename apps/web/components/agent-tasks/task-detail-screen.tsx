"use client";

/**
 * 에이전트 작업 상세 쪽 `/agent-tasks/<id>` — 시안 07.
 *
 * 머리(이동 경로 · 제목 · 상태 한 줄 · 동작) → 진행 한 줄(진행률 · 턴 · 경과) → 두 칸:
 *   왼쪽  결과(끝난 작업) · 계획 스테퍼(단계 안 승인) · 실시간 작업 화면 · 병렬 에이전트
 *   오른쪽 목표 · 산출물 · 작업 방향 지시 · 브라우저 넘겨받기 · 체크포인트 분기 · 공유
 * 좁은 화면은 한 칸으로 쌓는다.
 *
 * 보존한 동작: 진행 중 작업 주기 재조회, 계획 편집(PUT /:taskId/plan + plan_version 낙관적 잠금 — 편집 중엔 재조회하지 않는다),
 * WS agent_task_progress 변경 알림(lib/agent-task-change) 반영, 체크포인트 분기(fork → resume → 새 작업 쪽으로 이동).
 * 서버가 주지 않는 값(단계별 소요 시간 · 일시 정지)은 그리지 않는다.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ChevronRight, Clock, Download, Eye, FileCode, FileImage, FileText, GitBranch, LoaderCircle, Pencil, RefreshCw, RotateCcw, Sparkles, Table, Trash2, X, type LucideIcon } from "lucide-react";
import type { ApiSuccess } from "@openmake/shared-types";
import { BrowserTakeover } from "@/components/agent-tasks/browser-takeover";
import { IsolationBadge } from "@/components/agent-tasks/isolation-badge";
import { VerificationBadge } from "@/components/agent-tasks/verification-badge";
import { LiveView } from "@/components/agent-tasks/live-view";
import { PlanEditor } from "@/components/agent-tasks/plan-editor";
import { SharePanel } from "@/components/agent-tasks/share-panel";
import { SubagentPanel, type SubagentTraceView } from "@/components/agent-tasks/subagent-panel";
import { SteeringInput } from "@/components/chat/steering-input";
import { Button, PageFrame, PageHeader } from "@/components/ui/primitives";
import { onAgentTaskChange } from "@/lib/agent-task-change";
import { failureNextKey } from "@/lib/agent-task-failure";
import { isolationLabel } from "@/lib/agent-task-isolation";
import { ApiClient } from "@/lib/api-client";
import { notify } from "@/lib/toast";
import { taskStatusLabelKey } from "@/lib/approval-input";
import { AGENT_TASK_DETAIL_POLL_MS, AGENT_TASK_REFRESH_DELAY_MS } from "@/lib/constants/ui-limits";
import { cn } from "@/lib/utils";
import { StepApprovals, type PendingTaskApproval } from "./step-approvals";
import { GoalBlock, PreviewDialog, ResultBlock } from "./task-outputs";
import { TaskStepper } from "./task-stepper";
import {
  ACTIVE_STATUSES,
  BRAND_GRADIENT,
  CANCELLABLE_STATUSES,
  RESUMABLE_ERROR_CODES,
  agentTaskPath,
  cacheHitPercent,
  elapsedSeconds,
  errorReasonLabel,
  formatSeconds,
  formatStartedAt,
  isTerminal,
  outputFileParts,
  progressPercent,
  taskTitle,
  type AgentTaskDetailResponse,
  type OutputFileKind,
  type ApiAgentTask,
  type ApiTaskStatus,
  type ApiTaskStep,
  type TaskFilesResponse,
} from "./task-model";
import { confirmDialog } from "@/lib/confirm-dialog";

type SubagentsResponse = ApiSuccess<{ traces: SubagentTraceView[] }>;
type PendingApprovalsResponse = ApiSuccess<{ pending: PendingTaskApproval[] }>;
type CheckpointsResponse = ApiSuccess<{ checkpoints: Array<{ turn: number; messages: number }> }>;

/** 경과 시간 표시를 다시 그리는 간격 */
const ELAPSED_TICK_MS = 1000;
/** 확인 대화상자에 싣는 목표 앞부분 길이(자) */
const CONFIRM_GOAL_CHARS = 40;
/** 승인 정책 원값 — 표시 문구는 agentTasks.triggers.policies.* */
const APPROVAL_POLICIES: ReadonlySet<string> = new Set(["all", "high-risk", "none"]);
/** 상태 한 줄 배지 색 */
type Tone = "accent" | "success" | "warn" | "danger" | "neutral";
const STATUS_TONE: Record<ApiTaskStatus, Tone> = {
  running: "accent",
  paused: "accent",
  queued: "neutral",
  pending: "neutral",
  completed: "success",
  failed: "danger",
  cancelled: "warn",
};
const TONE_PILL: Record<Tone, string> = {
  accent: "bg-accent-soft text-accent",
  success: "bg-success-soft text-success",
  warn: "bg-warn-soft text-warn",
  danger: "bg-danger-soft text-danger",
  neutral: "bg-surface-2 text-fg-2",
};

/** 오른쪽 칸 카드 */
/** 산출물 행 아이콘 — 시안 .x-perm(fileText · table 15px secondary) */
const OUTPUT_FILE_ICON: Record<OutputFileKind, LucideIcon> = { table: Table, code: FileCode, image: FileImage, text: FileText };

function SideCard({ title, children, className }: { title?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-xl border border-border bg-surface p-4 shadow-1", className)}>
      {title && <h2 className="mb-2.5 text-sm font-semibold text-fg">{title}</h2>}
      {children}
    </section>
  );
}

export function AgentTaskDetailScreen({ taskId }: { taskId: string }) {
  const t = useTranslations("agentTasks");
  const router = useRouter();
  const [detail, setDetail] = useState<{ task: ApiAgentTask; steps: ApiTaskStep[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [files, setFiles] = useState<string[]>([]);
  const [subagents, setSubagents] = useState<SubagentTraceView[]>([]);
  const [approvals, setApprovals] = useState<PendingTaskApproval[]>([]);
  // 계획 편집 저장·승인 처리·동작 뒤 즉시 재조회 — 폴링 주기를 기다리지 않는다.
  const [reloadTick, setReloadTick] = useState(0);
  const reload = useCallback(() => setReloadTick((n) => n + 1), []);
  const [editingPlan, setEditingPlan] = useState(false);
  const [acting, setActing] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  // 진행 중(또는 대기 중)이면 주기적으로 다시 읽는다. 승인 대기(paused)면 이 작업의 승인 대기도 함께 읽는다.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const res = await ApiClient.get<AgentTaskDetailResponse>(`/api/agent-tasks/${encodeURIComponent(taskId)}`);
        if (cancelled) return;
        setDetail(res?.data ?? null);
        const st = res?.data?.task?.status;
        // 서브에이전트 활동(109) — 위임/fan-out 이 있던 작업만 값이 있다. 실패는 빈 목록.
        try {
          const sa = await ApiClient.get<SubagentsResponse>(`/api/agent-tasks/${encodeURIComponent(taskId)}/subagents`);
          if (!cancelled) setSubagents(sa?.data?.traces ?? []);
        } catch { /* ignore */ }
        // 승인 대기 — 서버는 승인을 기다리는 작업을 paused 로 둔다(승인함과 같은 목록에서 이 작업 것만).
        if (st === "paused") {
          try {
            const ap = await ApiClient.get<PendingApprovalsResponse>("/api/agent-tasks/approvals/pending");
            if (!cancelled) setApprovals((ap?.data?.pending ?? []).filter((p) => p.taskId === taskId));
          } catch { /* 승인 목록 실패 — 승인함 링크로 처리할 수 있다 */ }
        } else if (!cancelled) {
          setApprovals([]);
        }
        // 완료 task 의 산출물 파일 목록(보존된 workspace).
        if (st === "completed") {
          try {
            const f = await ApiClient.get<TaskFilesResponse>(`/api/agent-tasks/${encodeURIComponent(taskId)}/files`);
            if (!cancelled) setFiles(f?.data?.files ?? []);
          } catch { /* ignore */ }
        }
        if (!cancelled && st && ACTIVE_STATUSES.has(st)) timer = setTimeout(load, AGENT_TASK_DETAIL_POLL_MS);
      } catch {
        // detail 유지
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [taskId, reloadTick]);

  // 다른 창·기기의 계획 편집·승인 변경 → 재조회. 편집 중엔 건너뛴다 — 재조회가 planVersion 을 올려
  // 이 편집기의 낙관적 잠금(expectedVersion)을 무력화하면 남의 편집을 조용히 덮어쓴다.
  useEffect(() => onAgentTaskChange((c) => { if ((c.taskId === taskId || c.reason === "resync") && !editingPlan) reload(); }), [taskId, editingPlan, reload]);

  const status = detail?.task.status;
  const active = !!status && ACTIVE_STATUSES.has(status);

  // 경과 시간 — 진행 중이면 매초 다시 그린다(끝난 작업은 완료 시각까지로 고정)
  const [nowMs, setNowMs] = useState(0);
  useEffect(() => {
    if (!active) return;
    const tick = () => setNowMs(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, ELAPSED_TICK_MS);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [active]);

  // 체크포인트 분기(141) — 실행 중이 아닐 때 이력을 불러와 턴을 고른다. fork → resume → 새 작업 쪽으로 이동.
  const [checkpoints, setCheckpoints] = useState<Array<{ turn: number; messages: number }>>([]);
  const [forkTurn, setForkTurn] = useState("");
  const [forking, setForking] = useState(false);
  const forkable = !!status && status !== "running" && status !== "queued" && status !== "pending";
  useEffect(() => {
    if (!forkable) return;
    let cancelled = false;
    ApiClient.get<CheckpointsResponse>(`/api/agent-tasks/${encodeURIComponent(taskId)}/checkpoints`)
      .then((r) => { if (!cancelled) setCheckpoints(r?.data?.checkpoints ?? []); })
      .catch(() => { if (!cancelled) setCheckpoints([]); });
    return () => { cancelled = true; };
  }, [taskId, forkable, status]);

  async function forkFromCheckpoint() {
    if (!forkTurn) return;
    setForking(true);
    try {
      const r = await ApiClient.post<ApiSuccess<{ taskId: string }>>(`/api/agent-tasks/${encodeURIComponent(taskId)}/fork`, { fromTurn: Number(forkTurn) });
      const newId = r?.data?.taskId;
      if (!newId) throw new Error("fork");
      await ApiClient.post(`/api/agent-tasks/${encodeURIComponent(newId)}/resume`, {});
      router.push(agentTaskPath(newId));
    } catch (e) {
      notify({ tone: "error", message: t("fork.failed", { error: e instanceof Error ? e.message : "" }) });
    } finally { setForking(false); }
  }

  /** 동작 공통 — 실패는 알리고, 끝나면 서버 상태로 다시 읽는다. optimistic 이면 바로 대기 상태로 보인다(이중 실행 방지). */
  async function runAction(fn: () => Promise<unknown>, failKey: string, optimistic?: boolean) {
    setActing(true);
    try {
      await fn();
      if (optimistic) {
        // execute·resume 은 detached 라 직후 GET 은 아직 failed — pending 으로 바꿔 버튼을 감추고 잠시 뒤 동기화한다.
        setDetail((d) => (d ? { ...d, task: { ...d.task, status: "pending", error: undefined } } : d));
        setTimeout(reload, AGENT_TASK_REFRESH_DELAY_MS);
      } else {
        reload();
      }
    } catch (err) {
      notify({ tone: "error", message: t(failKey, { message: err instanceof Error ? err.message : t("error") }) });
    } finally {
      setActing(false);
    }
  }

  if (loading && !detail) {
    return (
      <PageFrame width="wide">
        <div className="flex items-center justify-center gap-2 py-24 text-sm text-muted">
          <LoaderCircle className="h-4 w-4 animate-spin" />
          {t("loading")}
        </div>
      </PageFrame>
    );
  }
  if (!detail) {
    return (
      <PageFrame width="wide">
        <div className="grid place-items-center gap-3 py-24 text-center">
          <p className="text-sm text-danger" role="alert">{t("detailLoadError")}</p>
          <Link href="/agent-tasks" className="inline-flex min-h-9 items-center text-sm text-accent hover:underline">{t("page.backToList")}</Link>
        </div>
      </PageFrame>
    );
  }

  const task = detail.task;
  const terminal = isTerminal(task.status);
  const pct = progressPercent(task);
  const title = taskTitle(task.goal);
  const statusKey = taskStatusLabelKey(task.status);
  const statusLabel = statusKey ? t(statusKey) : task.status;
  const handedOff = task.status === "completed" && task.completion_path === "continued";
  const deviceWait = task.status === "paused" && task.waitReason === "device_wait";
  const tone: Tone = handedOff ? "accent" : deviceWait ? "warn" : STATUS_TONE[task.status] ?? "neutral";
  const pillLabel = handedOff ? t("chainContinuedTag") : deviceWait ? t("status.waitingDevice") : statusLabel;
  const thinking = task.thinking_level === "low" || task.thinking_level === "medium" || task.thinking_level === "high" ? task.thinking_level : null;
  // 실제 적용 정책(AG3) — 정책을 지정하지 않고 시작한 작업도 실행기 기본값이 보이게. 이전 서버면 저장값만
  const policy = task.effective_approval_policy ?? task.approval_policy;
  // "다시 시도"는 이 화면에 보인 정책을 명시해 보낸다 — 빼면 서버가 저장값 대신 설치본 기본값·조직 하한으로 다시 돌려
  // 화면의 정책과 실제가 어긋난다(저장값은 그대로 남아 계속 옛 정책이 보인다). 서버는 조직 하한과 더 엄격한 쪽을 쓴다.
  const retryBody = policy && APPROVAL_POLICIES.has(policy) ? { approvalPolicy: policy } : {};
  const meta = [
    task.executor === "local" ? `${t("localBadge")}${task.folder_rel ? ` · ${task.folder_rel}` : ""}` : t("page.executorSandbox"),
    policy && APPROVAL_POLICIES.has(policy) ? t(`triggers.policies.${policy}`) : null,
    thinking ? t("thinkingBadge", { level: t(`thinkingLevel.${thinking}`) }) : null,
    task.model || null,
  ].filter((x): x is string => !!x);
  const completedAt = task.completed_at ? new Date(task.completed_at).getTime() : NaN;
  const elapsed = terminal ? elapsedSeconds(task.created_at, completedAt) : nowMs > 0 ? elapsedSeconds(task.created_at, nowMs) : null;
  const plan = task.plan ?? [];
  const planEditable = task.status !== "completed";
  const planDone = plan.filter((s) => s.status === "completed").length;
  const approvalCards = approvals.length > 0 ? <StepApprovals items={approvals} onDone={reload} /> : null;
  const chain = task.chain;
  const goalShort = task.goal.slice(0, CONFIRM_GOAL_CHARS);
  const enc = encodeURIComponent(taskId);

  return (
    // 쪽 틀(시안 v2 .x-page — 에이전트 작업은 안쪽 최대 1120)
    <PageFrame width="wide">
      {/* 머리 — 이동 경로 · 제목 · 상태 한 줄 · 동작.
          경로 링크는 누르는 높이 32 를 지키고, 글자 줄(20)이 틀의 위 여백 끝에 오도록 위로 6 당긴다 — 시안 .x-crumb(아래 10) */}
      <nav aria-label={t("page.breadcrumb")} className="-mt-1.5 mb-1 flex min-w-0 items-center gap-1.5 text-sm text-muted">
        <Link href="/agent-tasks" className="inline-flex min-h-8 shrink-0 items-center gap-1.5 hover:text-fg">
          <Sparkles className="h-3.5 w-3.5" aria-hidden />
          {t("page.title")}
        </Link>
        <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span aria-current="page" className="truncate font-medium text-fg">{title}</span>
      </nav>
      <PageHeader
        title={title}
        // 좁은 폭에서 동작이 많아(실패 · 취소 — 미리보기 · 재개 · 다시 시도 · 삭제) 다음 줄로 내려가면 왼쪽부터 놓는다(오른쪽에 붙어 왼쪽이 비던 것)
        actionsClassName="max-sm:ml-0"
        description={
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <span className={cn("inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium", TONE_PILL[tone])} data-testid="task-status-pill">
              {task.status === "running" ? <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden /> : <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />}
              {t("page.statusTurn", { status: pillLabel, turn: task.current_turn ?? 0 })}
            </span>
            {terminal && <VerificationBadge status={task.verification_status} />}
            <span className="min-w-0 break-words">{meta.join(" · ")}</span>
            <IsolationBadge label={isolationLabel(task.isolation)} className="mt-0" />
          </div>
        }
        actions={<>
          {terminal && (
            <Button size="sm" variant="outline" onClick={() => setPreviewOpen(true)} title={t("previewTitle")}>
              <Eye className="h-3.5 w-3.5" aria-hidden />
              <span className="hidden sm:inline">{t("previewTitle")}</span>
              <span className="sr-only sm:hidden">{t("previewTitle")}</span>
            </Button>
          )}
          {task.status === "failed" && task.resumable && (
            <Button size="sm" variant="outline" disabled={acting} onClick={() => void runAction(() => ApiClient.post(`/api/agent-tasks/${enc}/resume`, {}), "resumeFailed", true)}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden />
              {t("resumeTitle")}
            </Button>
          )}
          {(task.status === "failed" || task.status === "cancelled") && (
            <Button size="sm" variant="outline" disabled={acting}
              onClick={() => void (async () => { if (await confirmDialog({ message: t("retryConfirm", { goal: goalShort }), confirmLabel: t("retryTitle") })) void runAction(() => ApiClient.post(`/api/agent-tasks/${enc}/execute`, retryBody), "retryFailed", true); })()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              {t("retryTitle")}
            </Button>
          )}
          {CANCELLABLE_STATUSES.has(task.status) && (
            <Button size="sm" variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" disabled={acting}
              onClick={() => void (async () => { if (await confirmDialog({ message: t("cancelConfirm", { goal: goalShort }), tone: "danger" })) void runAction(() => ApiClient.post(`/api/agent-tasks/${enc}/cancel`, {}), "cancelFailed"); })()}>
              <X className="h-3.5 w-3.5" aria-hidden />
              {t("cancelTitle")}
            </Button>
          )}
          <Button size="icon-sm" variant="ghost" disabled={acting} title={t("deleteTitle")} aria-label={t("deleteTitle")}
            onClick={() => {
              void (async () => {
                if (!(await confirmDialog({ message: t("deleteConfirm", { goal: goalShort }), confirmLabel: t("deleteTitle"), tone: "danger" }))) return;
                setActing(true);
                try {
                  await ApiClient.del(`/api/agent-tasks/${enc}`);
                  router.push("/agent-tasks");
                } catch (err) {
                  notify({ tone: "error", message: t("deleteFailed", { message: err instanceof Error ? err.message : t("error") }) });
                } finally { setActing(false); }
              })();
            }}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </>}
      />

      {/* 진행 한 줄 — 진행률 · 턴 · 경과. 막대는 실행 중일 때만 은은하게 움직인다. */}
      <section aria-label={t("progressLabel")} className="mb-5 rounded-xl border border-border bg-surface px-4 py-3.5 shadow-1 sm:px-[18px]">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span className="font-medium text-fg">{t("progressLabel")}</span>
          <span className="flex flex-wrap items-center gap-x-2 font-mono text-xs text-muted">
            <span className="text-fg-2">{pct}%</span>
            <span aria-hidden>·</span>
            <span>{t("turnShort", { current: task.current_turn ?? 0, max: task.max_turns ?? 0 })}</span>
            <span aria-hidden>·</span>
            <span className="inline-flex items-center gap-1" title={t("elapsedLabel")}>
              <Clock className="h-3 w-3" aria-hidden />
              <span className="sr-only">{t("elapsedLabel")} </span>
              {formatSeconds(t, elapsed)}
            </span>
          </span>
        </div>
        <div role="progressbar" aria-label={t("progressLabel")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-1.5 overflow-hidden rounded-pill bg-surface-3">
          <div className={cn("h-full rounded-pill transition-[width] duration-500", task.status === "running" && "animate-pulse")} style={{ width: `${pct}%`, backgroundImage: BRAND_GRADIENT }} />
        </div>
        {/* 대기 안내(Companion P1) · 실패 사유 · 장기 실행 체인 — 서버가 준 것만 */}
        {task.status === "queued" && typeof task.queuePosition === "number" && (
          <p className="mt-2.5 text-xs text-muted">{t("queuePosition", { position: task.queuePosition })}</p>
        )}
        {deviceWait && <p className="mt-2.5 text-xs text-muted">{t("waitingDevice")}</p>}
        {task.status === "paused" && task.waitReason === "browser_takeover" && <p className="mt-2.5 text-xs text-muted">{t("waitingBrowserTakeover")}</p>}
        {task.status === "paused" && task.waitReason === "model_wait" && <p className="mt-2.5 text-xs text-muted">{t("waitingModel")}</p>}
        {task.status === "failed" && task.error && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted">{t("errorReason.label")}</span>
            <span className="inline-flex items-center rounded-md border border-danger/40 bg-danger-soft px-2 py-0.5 font-medium text-danger" title={task.error}>
              {errorReasonLabel(t, task.error, task.failure_class)}
            </span>
            {RESUMABLE_ERROR_CODES.has(task.error) && task.resumable && <span className="text-muted">{t("errorReason.resumableHint")}</span>}
            {/* 다음 행동 — 분류마다 한 문장(사용자 취소는 분류가 없어 생략) */}
            {task.error !== "aborted" && <span className="basis-full text-muted">{t(failureNextKey(task.error, task.failure_class))}</span>}
          </div>
        )}
        {chain && (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <span>{t("chainSegment", { index: chain.segmentIndex + 1, count: chain.segmentCount })}</span>
            <span>{t("chainBudget", {
              usedMinutes: Math.round(chain.budget.usedMs / 60000),
              usedTokens: chain.budget.usedTokens,
              segments: chain.budget.segments,
              maxSegments: chain.budget.maxSegments,
            })}</span>
            {chain.activeSegmentId && chain.activeSegmentId !== task.id && (
              <Link className="font-mono text-accent underline" href={agentTaskPath(chain.activeSegmentId)}>{chain.activeSegmentId}</Link>
            )}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-5">
          {/* 끝난 작업의 결말 — 계획보다 위에 둔다 */}
          <ResultBlock task={task} steps={detail.steps} />

          {/* 계획 — 계획이 곧 진행 표시. 승인 카드는 지금 단계 안에. */}
          <section aria-labelledby="task-plan-title" className="overflow-hidden rounded-xl border border-border bg-surface shadow-1">
            <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-3.5 sm:px-[18px]">
              <h2 id="task-plan-title" className="flex items-baseline gap-2 text-sm font-semibold text-fg">
                {plan.length > 0 ? t("page.planTitle") : t("page.logTitle")}
                <span className="text-[13px] font-normal text-muted">
                  {plan.length > 0 ? t("page.planCount", { completed: planDone, total: plan.length }) : t("page.stepCount", { count: detail.steps.length })}
                </span>
              </h2>
              {planEditable && !editingPlan && (
                <Button size="sm" variant="ghost" onClick={() => setEditingPlan(true)}>
                  <Pencil className="h-3.5 w-3.5" aria-hidden />
                  {t("planEdit.open")}
                </Button>
              )}
            </div>
            {editingPlan ? (
              <div className="space-y-3 px-4 pb-4 pt-2 sm:px-[18px]">
                {approvalCards}
                <PlanEditor taskId={taskId} plan={plan} planVersion={task.plan_version ?? 1} running={task.status === "running"}
                  onSaved={() => { setEditingPlan(false); reload(); }} onCancel={() => setEditingPlan(false)} />
              </div>
            ) : (
              <div className="pb-2">
                <TaskStepper plan={plan} steps={detail.steps} status={task.status} approvals={approvalCards} />
              </div>
            )}
          </section>

          {/* 실시간 작업 화면 — 샌드박스 작업의 화면·터미널. 대상이 아니면 스스로 숨는다. */}
          <LiveView taskId={taskId} status={task.status} />

          {/* 병렬 에이전트(109 + 수명 마킹) — fan-out 갈래별 진행 상태. */}
          <SubagentPanel traces={subagents} />
        </div>

        <aside className="min-w-0 space-y-4">
          <SideCard title={t("goalLabel")}>
            <div className="grid">
              <GoalBlock goal={task.goal} />
            </div>
          </SideCard>

          {/* 산출물 — 보존된 작업 폴더의 파일(완료 작업) */}
          {files.length > 0 && (
            <SideCard title={t("page.outputsCount", { count: files.length })}>
              {/*
                시안 .x-perm — 행 여백 10/12 · 모서리 element · surface-2 · 14px, 종류 아이콘 15 + 파일 이름(본문 글꼴) + 오른쪽 옅은 12px.
                오른쪽 자리에는 폴더 경로를 둔다(전체 경로가 화면에 남는다. 시안의 "작성 중"·"12행" 같은 메타는 서버 값이 없다).
              */}
              <ul className="space-y-1.5" data-task-outputs="">
                {files.map((f) => {
                  const { name, dir, kind } = outputFileParts(f);
                  const Icon = OUTPUT_FILE_ICON[kind];
                  return (
                    <li key={f}>
                      <button
                        type="button"
                        onClick={() => void ApiClient.download(`/api/agent-tasks/${enc}/files/download?path=${encodeURIComponent(f)}`, name)
                          .catch((e) => notify({ tone: "error", message: t("downloadFailed", { error: e instanceof Error ? e.message : "error" }) }))}
                        className="flex min-h-10 w-full items-center gap-2.5 rounded-[var(--radius-element)] bg-surface-2 px-3 py-2.5 text-left text-sm text-fg hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                        title={`${t("artifactDownload")} — ${f}`}
                        data-output-kind={kind}
                      >
                        <Icon className="h-[15px] w-[15px] shrink-0 text-muted" aria-hidden />
                        <span data-output-name="" className="min-w-0 flex-1 truncate">{name}</span>
                        {dir && <span data-output-dir="" className="min-w-0 max-w-[45%] shrink truncate text-xs text-muted">{dir}</span>}
                        <Download className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </SideCard>
          )}

          {/* 작업 방향 지시(steering) — 실행 중·일시정지 작업에만. 취소·재시작 없이 교정. */}
          {(task.status === "running" || task.status === "paused") && (
            // 시안 "작업 방향 지시" 카드 — 여백 12/14(테두리 1 안쪽이라 11/13). 한 클래스라 cn 이 기본 p-4 를 걷는다
            <SideCard className="p-[11px_13px]">
              <SteeringInput taskId={taskId} variant="card" />
            </SideCard>
          )}

          {/* 브라우저 넘겨받기 — 로그인·CAPTCHA 처럼 사람이 해야 하는 단계. 샌드박스 실행 작업만(대상이 아니면 스스로 숨는다). */}
          {(task.status === "running" || task.status === "paused") && task.executor !== "local" && (
            <BrowserTakeover taskId={taskId} status={task.status} />
          )}

          {/* 체크포인트 분기(141) — 완료·실패·취소·일시정지 작업에서 지난 턴으로 갈라내기 */}
          {forkable && checkpoints.length > 0 && (
            <SideCard title={<span className="inline-flex items-center gap-1.5"><GitBranch className="h-4 w-4 text-muted" aria-hidden />{t("fork.title")}</span>}>
              <div className="flex flex-wrap items-center gap-2">
                <select value={forkTurn} onChange={(e) => setForkTurn(e.target.value)} aria-label={t("fork.pick")}
                  className="h-9 min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2 text-xs text-fg">
                  <option value="">{t("fork.pick")}</option>
                  {/* c.turn 은 0 기준 완료 턴(첫 턴 도중 체크포인트는 -1) — 표시는 완료한 턴 수로 */}
                  {checkpoints.map((c) => <option key={c.turn} value={String(c.turn)}>{t("fork.turnOption", { turn: c.turn + 1, messages: c.messages })}</option>)}
                </select>
                <Button size="sm" variant="outline" disabled={!forkTurn || forking} onClick={() => void forkFromCheckpoint()}>{t("fork.go")}</Button>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-muted">{t("fork.hint")}</p>
            </SideCard>
          )}

          {/* 공유 — 종료된 작업만(스냅샷 고정이라 진행 중 게시는 반쪽 기록이 굳는다). */}
          {terminal && <SharePanel taskId={taskId} />}

          {/* 실행 정보 — 시작 · 토큰 · 캐시 적중(서버가 준 값만) */}
          <TaskFacts task={task} />
        </aside>
      </div>

      {previewOpen && <PreviewDialog taskId={taskId} onClose={() => setPreviewOpen(false)} />}
    </PageFrame>
  );
}

/** 오른쪽 칸 아래 — 시작 시각·토큰·캐시 적중. 값이 없으면 줄을 그리지 않는다. */
function TaskFacts({ task }: { task: ApiAgentTask }) {
  const t = useTranslations("agentTasks");
  const locale = useLocale();
  const started = formatStartedAt(task.created_at, locale);
  const tokens = typeof task.total_tokens === "number" && task.total_tokens > 0 ? task.total_tokens : null;
  const hit = cacheHitPercent(task.cached_prompt_tokens, task.cache_reported_prompt_tokens);
  if (!started && tokens === null && hit === null) return null;
  return (
    <dl className="space-y-1 px-1 text-xs">
      {started && (
        <div className="flex items-baseline justify-between gap-2">
          <dt className="text-muted">{t("startedLabel")}</dt>
          {/* 시안 v2 날짜 형식("오늘 14:14" · "12월 2일 14:14", lib/date-format) — 목록과 같다. 전체 시각은 title */}
          <dd data-task-started="" className="truncate tabular-nums text-fg-2" title={started.full}>{started.short}</dd>
        </div>
      )}
      {tokens !== null && (
        <div className="flex items-baseline justify-between gap-2" title={t("tokensUsedHint")}>
          <dt className="text-muted">{t("tokensLabel")}</dt>
          <dd className="font-mono tabular-nums text-fg-2">{tokens.toLocaleString(locale)}</dd>
        </div>
      )}
      {hit !== null && (
        <div className="flex items-baseline justify-between gap-2"
          title={t("cacheHitHint", { cached: (task.cached_prompt_tokens ?? 0).toLocaleString(locale), prompt: (task.cache_reported_prompt_tokens ?? 0).toLocaleString(locale) })}>
          <dt className="text-muted">{t("cacheHitLabel")}</dt>
          <dd className="font-mono tabular-nums text-fg-2">{hit}%</dd>
        </div>
      )}
    </dl>
  );
}
