"use client";

/**
 * 에이전트 작업 목록 `/agent-tasks` — 시안 07 의 머리(제목 · 부제) 모양을 따른다.
 * 탭: 작업(목록) · 예약 · 템플릿 · 트리거. 작업 한 줄을 누르면 상세 쪽(`/agent-tasks/<id>`)으로 간다.
 * 생성·실행은 채팅의 에이전트 모드에서 한다(이 화면은 목록·진행·승인·결과).
 */
import { useCallback, useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ChevronRight, Eye, LoaderCircle, RefreshCw, RotateCcw, Sparkles, Trash2, Users, X } from "lucide-react";
import { Badge, Button, PageFrame, PageHeader } from "@/components/ui/primitives";
import { RetryButton } from "@/components/ui/retry-button";
import { TriggersPanel } from "@/components/agent-tasks/triggers-panel";
import { ApiClient } from "@/lib/api-client";
import { useErrorText } from "@/lib/error-text";
import { notify } from "@/lib/toast";
import { AGENT_TASK_REFRESH_DELAY_MS } from "@/lib/constants/ui-limits";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { SchedulesPanel } from "./schedules-panel";
import { TemplatesPanel } from "./templates-panel";
import { PreviewDialog } from "./task-outputs";
import { VerificationBadge } from "./verification-badge";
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
  mapStatus,
  progressPercent,
  retryExecuteBody,
  type AgentTasksResponse,
  type ApiAgentTask,
  type TaskStatus,
} from "./task-model";
import { confirmDialog } from "@/lib/confirm-dialog";

type View = "tasks" | "schedules" | "templates" | "triggers";
const VIEWS: readonly View[] = ["tasks", "schedules", "templates", "triggers"];
type Filter = "all" | "active" | "done";
const FILTERS: readonly Filter[] = ["all", "active", "done"];
const matchesFilter = (f: Filter, x: ApiAgentTask): boolean =>
  f === "all" ? true : f === "active" ? ACTIVE_STATUSES.has(x.status) : isTerminal(x.status);

const STATUS_META: Record<TaskStatus, { labelKey: string; tone: "accent" | "success" | "neutral" }> = {
  running: { labelKey: "status.running", tone: "accent" },
  completed: { labelKey: "status.completed", tone: "success" },
  pending: { labelKey: "status.pending", tone: "neutral" },
};
/** 확인 대화상자에 싣는 목표 앞부분 길이(자) */
const CONFIRM_GOAL_CHARS = 40;
const THINKING_LEVELS: ReadonlySet<string> = new Set(["low", "medium", "high"]);

/** 화면 탭 — 작업 · 예약 · 템플릿 · 트리거(WAI-ARIA tabs: 좌우 화살표로 옮긴다) */
function ViewTabs({ view, onChange, panelId, taskCount }: { view: View; onChange: (v: View) => void; panelId: string; taskCount: number }) {
  const t = useTranslations("agentTasks.page");
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = VIEWS[(VIEWS.indexOf(view) + step + VIEWS.length) % VIEWS.length];
    onChange(next);
    document.getElementById(`${panelId}-tab-${next}`)?.focus();
  };
  return (
    <div role="tablist" aria-label={t("tabsLabel")} onKeyDown={onKeyDown} className="mb-4 flex flex-wrap gap-1 border-b border-border">
      {VIEWS.map((v) => {
        const selected = v === view;
        return (
          <button
            key={v}
            id={`${panelId}-tab-${v}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`${panelId}-${v}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(v)}
            className={cn(
              "-mb-px inline-flex h-10 items-center gap-1.5 border-b-2 px-3 text-sm font-medium transition",
              selected ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t(`tab.${v}`)}
            {v === "tasks" && taskCount > 0 && <span className="text-xs tabular-nums text-muted">{taskCount}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** 행 오른쪽 아이콘 동작 버튼 */
/** `retry` 는 누른 뒤 줄에서 사라지는 단추다 — 초점을 줄에 남긴다(RetryButton) */
function RowAction({ label, onClick, disabled, danger, retry, children }: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; retry?: boolean; children: React.ReactNode }) {
  const shared = {
    onClick, disabled, title: label, "aria-label": label,
    className: cn(
      "flex h-8 w-8 items-center justify-center rounded-md text-muted transition disabled:opacity-40 aria-disabled:opacity-40",
      danger ? "hover:bg-danger-soft hover:text-danger" : "hover:bg-accent-soft hover:text-accent",
    ),
  };
  return retry ? <RetryButton plain {...shared}>{children}</RetryButton> : <button type="button" {...shared}>{children}</button>;
}

export function AgentTasksListScreen() {
  const t = useTranslations("agentTasks");
  const errorText = useErrorText();
  const locale = useLocale();
  const router = useRouter();
  const panelId = useId();
  // 실데이터만 — 실패하면 빈 상태(목업으로 채우지 않는다)
  const [tasks, setTasks] = useState<ApiAgentTask[]>([]);
  const [loadedAt, setLoadedAt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>("tasks");
  const [filter, setFilter] = useState<Filter>("all");
  const [previewTaskId, setPreviewTaskId] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  // admin 전체 보기 — 백엔드 ?viewAll=true 재사용 (비관리자의 viewAll 은 서버가 무시).
  const isAdmin = useAppStore((s) => s.auth.currentUser?.role === "admin");
  const myUserId = useAppStore((s) => s.auth.currentUser?.id);
  const [viewAll, setViewAll] = useState(false);

  const loadTasks = useCallback(async () => {
    try {
      const res = await ApiClient.get<AgentTasksResponse>(viewAll ? "/api/agent-tasks?viewAll=true" : "/api/agent-tasks");
      setTasks(res?.data?.tasks ?? []);
      setLoadedAt(Date.now());
    } catch {
      // 401·네트워크 실패: 빈 상태 유지
    } finally {
      setLoading(false);
    }
  }, [viewAll]);

  useEffect(() => { void loadTasks(); }, [loadTasks]);

  /** execute·resume 은 detached 라 직후 GET 은 아직 failed — pending 으로 바꿔 버튼을 감추고(이중 실행 방지) 잠시 뒤 동기화한다. */
  const markPending = (id: string) => {
    setTasks((prev) => prev.map((x) => (x.id === id ? { ...x, status: "pending", error: undefined } : x)));
    setTimeout(() => void loadTasks(), AGENT_TASK_REFRESH_DELAY_MS);
  };

  async function run(task: ApiAgentTask, fn: () => Promise<unknown>, failKey: string, after: () => void | Promise<void>) {
    setActionLoading(task.id);
    try {
      await fn();
      await after();
    } catch (err) {
      notify({ tone: "error", message: t(failKey, { message: errorText(err, t("error"))}) });
    } finally {
      setActionLoading(null);
    }
  }
  const goal40 = (task: ApiAgentTask) => task.goal.slice(0, CONFIRM_GOAL_CHARS);
  const handleCancel = async (task: ApiAgentTask) => {
    if (!(await confirmDialog({ message: t("cancelConfirm", { goal: goal40(task) }), tone: "danger" }))) return;
    void run(task, () => ApiClient.post(`/api/agent-tasks/${task.id}/cancel`, {}), "cancelFailed", loadTasks);
  };
  const handleResume = (task: ApiAgentTask) =>
    void run(task, () => ApiClient.post(`/api/agent-tasks/${task.id}/resume`, {}), "resumeFailed", () => markPending(task.id));
  // 처음부터 재시도 — execute 가 failed/cancelled 작업의 fresh 재실행을 지원. 토큰을 다시 쓰므로 확인 후 실행.
  // 승인 정책은 작업 화면의 "다시 시도"와 같다 — 그 행의 실제 적용 정책(없으면 저장값)을 명시한다(목록 응답도 toPublicTask 라 두 값이 온다).
  const handleRetry = async (task: ApiAgentTask) => {
    if (!(await confirmDialog({ message: t("retryConfirm", { goal: goal40(task) }), confirmLabel: t("retryTitle") }))) return;
    void run(task, () => ApiClient.post(`/api/agent-tasks/${task.id}/execute`, retryExecuteBody(task)), "retryFailed", () => markPending(task.id));
  };
  const handleDelete = async (task: ApiAgentTask) => {
    if (!(await confirmDialog({ message: t("deleteConfirm", { goal: goal40(task) }), confirmLabel: t("deleteTitle"), tone: "danger" }))) return;
    void run(task, () => ApiClient.del(`/api/agent-tasks/${task.id}`), "deleteFailed", loadTasks);
  };

  // 장기 실행 체인: 후속 세그먼트는 접고 루트만 — 세그먼트 수는 서버 집계(chain_segment_count), 없으면 목록에 있는 같은 체인 행 수
  const rows = tasks.filter((x) => !x.continued_from_task_id);
  const counts: Record<Filter, number> = {
    all: rows.length,
    active: rows.filter((x) => matchesFilter("active", x)).length,
    done: rows.filter((x) => matchesFilter("done", x)).length,
  };
  const shown = rows.filter((x) => matchesFilter(filter, x));

  return (
    // 쪽 틀(시안 v2 .x-page — 에이전트 작업은 안쪽 최대 1120)
    <PageFrame width="wide">
      <PageHeader
        title={t("page.title")}
        description={t("pageDescription")}
        actions={
          <>
            {isAdmin && (
              <Button size="sm" variant="outline" onClick={() => setViewAll((v) => !v)} aria-pressed={viewAll} className={cn(viewAll && "border-accent text-accent")}>
                <Users className="h-3.5 w-3.5" aria-hidden />
                {t("viewAllToggle")}
              </Button>
            )}
            <Button size="sm" onClick={() => router.push("/")}>{t("chatCta")}</Button>
          </>
        }
      />

      <ViewTabs view={view} onChange={setView} panelId={panelId} taskCount={rows.length} />

      {view === "schedules" && <div id={`${panelId}-schedules`} role="tabpanel" aria-labelledby={`${panelId}-tab-schedules`}><SchedulesPanel /></div>}
      {view === "templates" && <div id={`${panelId}-templates`} role="tabpanel" aria-labelledby={`${panelId}-tab-templates`}><TemplatesPanel /></div>}
      {view === "triggers" && <div id={`${panelId}-triggers`} role="tabpanel" aria-labelledby={`${panelId}-tab-triggers`}><TriggersPanel /></div>}

      {view === "tasks" && (
        <div id={`${panelId}-tasks`} role="tabpanel" aria-labelledby={`${panelId}-tab-tasks`}>
          {loading ? (
            <div className="grid place-items-center py-24 text-center">
              <Sparkles className="mb-3 h-8 w-8 animate-pulse text-muted" aria-hidden />
              <p className="text-sm text-muted">{t("loading")}</p>
            </div>
          ) : rows.length === 0 ? (
            <div className="grid place-items-center py-24 text-center">
              <Sparkles className="mb-3 h-8 w-8 text-muted" aria-hidden />
              <p className="text-sm font-medium text-fg-2">{t("emptyTitle")}</p>
              <p className="mt-1 text-sm text-muted">{t("emptyDescription")}</p>
              <Button size="sm" variant="outline" className="mt-4" onClick={() => router.push("/")}>{t("chatCta")}</Button>
            </div>
          ) : (
            <>
              <div role="group" aria-label={t("page.filterLabel")} className="mb-3 flex flex-wrap gap-1.5">
                {FILTERS.map((f) => (
                  <button
                    key={f}
                    type="button"
                    aria-pressed={filter === f}
                    onClick={() => setFilter(f)}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-pill border px-3 text-xs font-medium transition",
                      filter === f ? "border-accent! bg-accent-soft text-accent" : "border-border bg-surface text-fg-2 hover:bg-surface-2",
                    )}
                  >
                    {t(`page.filter.${f}`)}
                    <span className="tabular-nums text-muted">{counts[f]}</span>
                  </button>
                ))}
              </div>
              {shown.length === 0 ? (
                <p className="py-12 text-center text-sm text-muted">{t("page.emptyFiltered")}</p>
              ) : (
                <ul className="space-y-2.5">
                  {shown.map((task) => (
                    <li key={task.id}>
                      <TaskRow
                        task={task}
                        tasks={tasks}
                        locale={locale}
                        loadedAt={loadedAt}
                        showOwner={viewAll && task.user_id != null && String(task.user_id) !== String(myUserId ?? "")}
                        acting={actionLoading === task.id}
                        onPreview={() => setPreviewTaskId(task.id)}
                        onResume={() => handleResume(task)}
                        onRetry={() => void handleRetry(task)}
                        onCancel={() => void handleCancel(task)}
                        onDelete={() => void handleDelete(task)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}

      {previewTaskId && <PreviewDialog taskId={previewTaskId} onClose={() => setPreviewTaskId(null)} />}
    </PageFrame>
  );
}

function TaskRow({ task, tasks, locale, loadedAt, showOwner, acting, onPreview, onResume, onRetry, onCancel, onDelete }: {
  task: ApiAgentTask;
  /** 체인 세그먼트 수를 셀 때 쓰는 전체 목록 */
  tasks: ApiAgentTask[];
  locale: string;
  /** 목록을 받은 시각 — 진행 중 작업의 경과 계산 기준(렌더 중 현재 시각을 읽지 않는다) */
  loadedAt: number;
  showOwner: boolean;
  acting: boolean;
  onPreview: () => void;
  onResume: () => void;
  onRetry: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const t = useTranslations("agentTasks");
  const status = mapStatus(task.status);
  const meta = STATUS_META[status];
  const chainSegments = task.chain_root_task_id === task.id
    ? task.chain_segment_count ?? Math.max(1, tasks.filter((x) => x.chain_root_task_id === task.id).length)
    : 0;
  const handedOff = task.status === "completed" && task.completion_path === "continued";
  // 기기 대기 주차(paused + device_wait) — 진행중으로 묶지 않고 따로 보인다(돌고 있지 않으니 회전 표시도 없다)
  const deviceWait = task.status === "paused" && task.waitReason === "device_wait";
  const pct = progressPercent(task);
  const thinking = task.thinking_level && THINKING_LEVELS.has(task.thinking_level) ? task.thinking_level : null;
  const priority = typeof task.priority === "number" && task.priority !== 0 ? task.priority : null;
  const started = formatStartedAt(task.created_at, locale);
  const end = task.completed_at ? new Date(task.completed_at).getTime() : loadedAt;
  const elapsed = elapsedSeconds(task.created_at, end);
  const tokens = typeof task.total_tokens === "number" && task.total_tokens > 0 ? task.total_tokens : null;
  const hit = cacheHitPercent(task.cached_prompt_tokens, task.cache_reported_prompt_tokens);
  const href = agentTaskPath(task.id);
  // mapStatus 는 completed/failed/cancelled 를 모두 "completed" 로 접는다 — 성공이 아닌 종료는 톤을 나눈다: 취소=warn, 실패=danger.
  const tone = task.status === "cancelled" ? "warn" : task.status === "failed" ? "danger" : handedOff ? "accent" : deviceWait ? "warn" : meta.tone;

  return (
    <article className="rounded-xl border border-border bg-surface p-5 shadow-1 transition hover:border-border-strong" data-task-id={task.id}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {/* 정체성 — 상태·체인·소유자·실행기 배지 */}
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={tone}>
              {status === "running" && !deviceWait && <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden />}
              {handedOff ? t("chainContinuedTag") : deviceWait ? t("status.waitingDevice") : t(meta.labelKey)}
              {task.status === "failed" && ` (${t("failedTag")})`}
              {task.status === "cancelled" && ` (${t("cancelledTag")})`}
            </Badge>
            {/* 검증 결과(하네스 V1) — 끝난 작업만. 다시 실행 중인 작업에는 지난 실행의 값이 남아 있을 수 있다 */}
            {isTerminal(task.status) && <VerificationBadge status={task.verification_status} />}
            {chainSegments > 0 &&<Badge tone="neutral">{t("chainRoot", { count: chainSegments })}</Badge>}
            {showOwner && task.user_id != null && <Badge tone="neutral">{t("ownerBadge", { id: String(task.user_id) })}</Badge>}
            {task.executor === "local" && <Badge tone="neutral">{t("localBadge")}</Badge>}
            {thinking && <Badge tone="neutral">{t("thinkingBadge", { level: t(`thinkingLevel.${thinking}`) })}</Badge>}
            {priority !== null && <Badge tone={priority > 0 ? "accent" : "neutral"}>{t("priorityBadge", { priority })}</Badge>}
          </div>

          {/* 목표 — 줄바꿈을 살려 앞 두 줄. 전체는 title 과 상세 쪽에서. */}
          <h3 className="mt-2">
            <Link href={href} title={task.goal} className="line-clamp-2 whitespace-pre-line text-[15px] font-semibold leading-snug text-fg hover:underline">
              {task.goal}
            </Link>
          </h3>

          {/* 실패 사유 — 알려진 코드는 번역, 재개 가능 사유는 resume 안내 병기 */}
          {task.status === "failed" && task.error && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="inline-flex items-center rounded-md border border-danger/40 bg-danger-soft px-2 py-0.5 font-medium text-danger" title={task.error}>
                {errorReasonLabel(t, task.error, task.failure_class)}
              </span>
              {RESUMABLE_ERROR_CODES.has(task.error) && task.resumable && <span className="text-muted">{t("errorReason.resumableHint")}</span>}
            </div>
          )}

          {/* 진행 한 줄 + 측정값 */}
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
            <div className="flex w-full items-center gap-2.5 sm:w-60">
              <div role="progressbar" aria-label={t("progressLabel")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-1.5 flex-1 overflow-hidden rounded-pill bg-surface-3">
                <div className="h-full rounded-pill" style={{ width: `${pct}%`, backgroundImage: BRAND_GRADIENT }} />
              </div>
              <span className="shrink-0 font-mono text-xs text-muted">
                <span className="text-fg-2">{pct}%</span> · {t("turnShort", { current: task.current_turn ?? 0, max: task.max_turns ?? 0 })}
              </span>
            </div>
            <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              <div className="flex items-baseline gap-1.5" title={started?.full}>
                <dt className="text-muted">{t("startedLabel")}</dt>
                <dd className="font-mono text-fg-2">{started?.short ?? "—"}</dd>
              </div>
              <div className="flex min-w-0 items-baseline gap-1.5">
                <dt className="text-muted">{t("modelLabel")}</dt>
                <dd className="max-w-48 truncate text-fg-2">{task.model || "Auto"}</dd>
              </div>
              <div className="flex items-baseline gap-1.5">
                <dt className="text-muted">{t("elapsedLabel")}</dt>
                <dd className="font-mono text-fg-2">{formatSeconds(t, elapsed)}</dd>
              </div>
              <div className="flex items-baseline gap-1.5" title={t("tokensUsedHint")}>
                <dt className="text-muted">{t("tokensLabel")}</dt>
                <dd className="font-mono tabular-nums text-fg-2">{tokens !== null ? tokens.toLocaleString(locale) : "—"}</dd>
              </div>
              {/* 캐시 적중률 — 모델 서버가 값을 준 작업에만 그린다(안 주면 줄 자체가 없다). */}
              {hit !== null && (
                <div className="flex items-baseline gap-1.5"
                  title={t("cacheHitHint", { cached: (task.cached_prompt_tokens ?? 0).toLocaleString(locale), prompt: (task.cache_reported_prompt_tokens ?? 0).toLocaleString(locale) })}>
                  <dt className="text-muted">{t("cacheHitLabel")}</dt>
                  <dd className="font-mono tabular-nums text-fg-2">{hit}%</dd>
                </div>
              )}
            </dl>
          </div>
        </div>

        {/* 동작 — 미리보기(끝난 작업) · 이어하기 · 처음부터 · 취소 · 삭제 · 상세 */}
        <div className="flex shrink-0 flex-col items-center gap-0.5 sm:flex-row">
          {isTerminal(task.status) && <RowAction label={t("previewTitle")} onClick={onPreview}><Eye className="h-3.5 w-3.5" /></RowAction>}
          {task.status === "failed" && task.resumable && <RowAction label={t("resumeTitle")} onClick={onResume} disabled={acting}><RotateCcw className="h-3.5 w-3.5" /></RowAction>}
          {(task.status === "failed" || task.status === "cancelled") && <RowAction label={t("retryTitle")} onClick={onRetry} disabled={acting} retry><RefreshCw className="h-3.5 w-3.5" /></RowAction>}
          {CANCELLABLE_STATUSES.has(task.status) && <RowAction label={t("cancelTitle")} onClick={onCancel} disabled={acting} danger><X className="h-3.5 w-3.5" /></RowAction>}
          <RowAction label={t("deleteTitle")} onClick={onDelete} disabled={acting} danger><Trash2 className="h-3.5 w-3.5" /></RowAction>
          <Link href={href} title={t("detailTitle")} aria-label={t("detailTitle")}
            className="flex h-8 w-8 items-center justify-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg">
            <ChevronRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </article>
  );
}
