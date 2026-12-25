"use client";

/**
 * 작업의 결과물 표시 — 목표 블록, 결말(결과) 블록, 산출물(아티팩트) 뷰, 실행 기록 한 줄, 산출물 미리보기 대화상자.
 * 목록과 상세 쪽이 함께 쓴다.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Download, ExternalLink, LoaderCircle } from "lucide-react";
import type { ApiSuccess } from "@openmake/shared-types";
import { ArtifactFrame } from "@/components/chat/artifact-frame";
import { DiffView } from "@/components/chat/diff-view";
import { Badge, Button, Dialog } from "@/components/ui/primitives";
import { ApiClient } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { openSandboxedDocument } from "@/lib/open-sandboxed-document";
import { useTaskStepName } from "@/lib/task-step-name";
import { retryAtOf, useDeniedLabel, useRetryNow } from "@/lib/tool-denial-labels";
import { errorReasonLabel, isTerminal, type ApiAgentTask, type ApiTaskStep } from "./task-model";

/* ── 아티팩트 스텝 뷰 ──────────────────────────────────────
 * 에이전트 작업의 산출물은 step_type='artifact' 스텝에 ExtractedArtifact JSON 으로 실려 온다.
 * 일반 스텝과 같이 잘라 원시 JSON 을 보여주면 산출물을 확인할 수 없어(실측 16KB
 * HTML 이 1/4 지점에서 절단) 전용 뷰로 분리한다 — 제목·종류 헤더 + 본문 전체 + 다운로드/열기.
 */
export interface StepArtifact {
  id: string;
  kind: string;
  title: string;
  lang?: string | null;
  content: string;
}

/** 스텝 content(JSON 문자열)를 아티팩트로 파싱 — 형식이 다르면 null(일반 스텝으로 폴백). */
export function parseStepArtifact(raw: string): StepArtifact | null {
  try {
    const o = JSON.parse(raw) as Partial<StepArtifact>;
    if (typeof o?.content !== "string" || typeof o?.kind !== "string") return null;
    return {
      id: typeof o.id === "string" ? o.id : "artifact",
      kind: o.kind,
      title: typeof o.title === "string" ? o.title : "artifact",
      lang: o.lang ?? null,
      content: o.content,
    };
  } catch {
    return null;
  }
}

const ARTIFACT_MIME: Record<string, string> = {
  html: "text/html",
  svg: "image/svg+xml",
  markdown: "text/markdown",
  csv: "text/csv",
};
/** 새 탭에서 렌더하는 종류 — 그 밖은 내려받기만 */
const OPENABLE_KINDS: ReadonlySet<string> = new Set(["html", "svg"]);
/** Blob URL 해제까지 기다리는 시간 — 새 탭·다운로드가 주소를 읽을 틈 */
const BLOB_URL_REVOKE_MS = 60_000;
/** 실행 기록 한 줄에 싣는 본문 상한(자) — 전문은 공유·파일로 */
const STEP_BODY_MAX_CHARS = 4000;
const STEP_DIFF_MAX_CHARS = 20000;

export function ArtifactStepView({ artifact }: { artifact: StepArtifact }) {
  const t = useTranslations("agentTasks");
  const [open, setOpen] = useState(false);
  const mime = ARTIFACT_MIME[artifact.kind] ?? "text/plain";
  const ext = artifact.kind === "markdown" ? "md" : artifact.kind === "code" ? (artifact.lang || "txt") : artifact.kind;

  // Blob URL 은 클릭 시점에만 만들고 곧 해제 — 화면 수명 동안 누수되지 않게 한다.
  const withBlobUrl = (fn: (url: string) => void) => {
    const url = URL.createObjectURL(new Blob([artifact.content], { type: `${mime};charset=utf-8` }));
    fn(url);
    setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_REVOKE_MS);
  };
  const download = () => withBlobUrl((url) => {
    const a = document.createElement("a");
    a.href = url;
    a.download = `${artifact.id}.${ext}`;
    a.click();
  });
  // HTML/SVG 는 앱 origin 의 blob: 가 아니라 sandbox iframe 셸로 연다(산출물 스크립트가 쿠키·API 에 닿지 않게).
  const openTab = () =>
    OPENABLE_KINDS.has(artifact.kind)
      ? openSandboxedDocument(artifact.content, mime, artifact.title)
      : withBlobUrl((url) => window.open(url, "_blank", "noopener"));

  return (
    <div className="mt-1 rounded-md border border-accent/40 bg-surface-2">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-2 py-1.5">
        <Badge tone="accent">{artifact.kind}</Badge>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-fg">{artifact.title}</span>
        <span className="text-[11px] text-muted">{t("artifactSize", { chars: artifact.content.length })}</span>
        {OPENABLE_KINDS.has(artifact.kind) && (
          <Button size="sm" variant="outline" onClick={openTab} title={t("artifactOpen")} aria-label={t("artifactOpen")}>
            <ExternalLink className="h-3.5 w-3.5" />
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={download} title={t("artifactDownload")} aria-label={t("artifactDownload")}>
          <Download className="h-3.5 w-3.5" />
        </Button>
      </div>
      {/* 본문은 잘리지 않는다 — 기본은 접어 두고 토글로 전체를 연다. */}
      <pre className={cn("overflow-auto whitespace-pre-wrap break-words px-2 py-1.5 font-mono text-[11px] leading-relaxed text-muted", open ? "max-h-[32rem]" : "max-h-32")}>
        {artifact.content}
      </pre>
      <button type="button" onClick={() => setOpen((v) => !v)} className="w-full border-t border-border px-2 py-1 text-[11px] text-accent hover:bg-surface">
        {open ? t("templates.collapse") : t("templates.expand")}
      </button>
    </div>
  );
}

/* ── 프롬프트(goal) 블록 ───────────────────────────────────
 * goal 은 역할·절차·제약이 담긴 여러 줄 프롬프트다(실측 96줄). 줄바꿈을 보존하되
 * 기본은 접어 두고 토글로 전체를 연다.
 */
/** 접기 토글을 붙이는 길이(자) */
const GOAL_FOLD_CHARS = 200;

export function GoalBlock({ goal }: { goal: string }) {
  const t = useTranslations("agentTasks");
  const [open, setOpen] = useState(false);
  const multiline = goal.includes("\n") || goal.length > GOAL_FOLD_CHARS;
  return (
    <>
      <p className={cn("whitespace-pre-wrap break-words text-sm leading-relaxed text-fg-2", open ? "max-h-[28rem] overflow-auto" : "line-clamp-6")}>
        {goal}
      </p>
      {multiline && (
        <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 justify-self-start text-xs text-accent hover:underline">
          {open ? t("templates.collapse") : t("templates.expand")}
        </button>
      )}
    </>
  );
}

/* ── 결과 블록 ─────────────────────────────────────────────
 * 종료된 작업(완료/실패/취소)의 결말을 모아 보여준다 — 성공했는지·왜 끝났는지·산출물이 무엇인지.
 *   - 완료      → success 뱃지 + 최종 답변 + 산출물(아티팩트) 카드
 *   - 취소/실패 → warn/danger 뱃지 + 종료 사유 + 남은 본문(있으면)
 */
const RESULT_FOLD_CHARS = 300;

export function stepArtifacts(steps: ApiTaskStep[]): StepArtifact[] {
  return steps
    .filter((st) => (st.step_type ?? st.type) === "artifact")
    .map((st) => parseStepArtifact(st.tool_output || st.content || ""))
    .filter((a): a is StepArtifact => a !== null);
}

export function ResultBlock({ task, steps }: { task: ApiAgentTask; steps: ApiTaskStep[] }) {
  const t = useTranslations("agentTasks");
  const [open, setOpen] = useState(false);
  if (!isTerminal(task.status)) return null;

  const tone = task.status === "completed" ? "success" : task.status === "cancelled" ? "warn" : "danger";
  const labelKey = task.status === "completed" ? "status.completed" : task.status === "cancelled" ? "cancelledTag" : "failedTag";
  // 타임라인의 아티팩트 스텝을 결과 영역으로 끌어올린다 — 산출물이 결말의 핵심이다.
  const artifacts = stepArtifacts(steps);
  const body = (task.result ?? "").trim();

  return (
    <section className="rounded-lg border border-border bg-surface p-4" aria-label={t("resultLabel")}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Badge tone={tone}>{t(labelKey)}</Badge>
        <h2 className="text-sm font-semibold text-fg">{t("resultLabel")}</h2>
        {/* 종료 사유는 실패뿐 아니라 취소(aborted)에도 있다. */}
        {task.error && (
          <span
            className={cn(
              "inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium",
              task.status === "cancelled" ? "border-warn/40 bg-warn-soft text-warn" : "border-danger/40 bg-danger-soft text-danger",
            )}
            title={task.error}
          >
            {errorReasonLabel(t, task.error)}
          </span>
        )}
      </div>
      {body ? (
        <>
          <pre className={cn("whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-fg-2", open ? "max-h-[28rem] overflow-auto" : "line-clamp-6")}>
            {body}
          </pre>
          {(body.includes("\n") || body.length > RESULT_FOLD_CHARS) && (
            <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 text-xs text-accent hover:underline">
              {open ? t("templates.collapse") : t("templates.expand")}
            </button>
          )}
        </>
      ) : (
        <p className="text-xs text-muted">{t("noResultBody")}</p>
      )}
      {artifacts.length > 0 && (
        <div className="mt-3">
          <p className="mb-1 text-xs font-medium text-fg-2">{t("outputsLabel", { count: artifacts.length })}</p>
          <div className="space-y-2">
            {artifacts.map((a, i) => <ArtifactStepView key={`${a.id}-${i}`} artifact={a} />)}
          </div>
        </div>
      )}
    </section>
  );
}

/* ── 실행 기록 한 줄 ─────────────────────────────────────── */
export function StepEntry({ step, as: Tag = "li" }: { step: ApiTaskStep; as?: "li" | "div" }) {
  const t = useTranslations("agentTasks");
  const deniedLabel = useDeniedLabel();
  const stepName = useTaskStepName();
  // 서킷 차단의 남은 시간 기준 — 서버가 스텝을 기록한 시각(저장된 스텝을 나중에 열어도 지금 기준으로 다시 셈한다, 지났으면 시간을 빼고 보인다)
  const deniedSince = step.created_at ? Date.parse(step.created_at) : undefined;
  const now = useRetryNow([step.denial ? retryAtOf(step.denial, deniedSince) : null]);
  const body = step.tool_output || step.content || "";
  const stepType = step.step_type ?? step.type;
  const isDiff = stepType === "diff";
  // 아티팩트 스텝은 전용 뷰 — 파싱 실패 시 null 이라 일반 스텝으로 자연 폴백된다.
  const artifact = stepType === "artifact" ? parseStepArtifact(body) : null;
  const isTool = !artifact && (stepType === "tool_result" || !!step.tool_name);
  return (
    <Tag className="min-w-0">
      <div className="mb-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
        <Badge tone="neutral">{stepName(stepType ?? "step")}</Badge>
        {typeof step.plan_step_index === "number" && <Badge tone="accent">{t("planNode", { n: step.plan_step_index + 1 })}</Badge>}
        {step.tool_name && <span className="font-mono">{step.tool_name}</span>}
        {/* 실행하지 않은 호출 — 서버가 거절한 자리에서 실은 표지(denial)만 본다(본문 글로 되짚지 않는다). 없으면(옛 스텝 포함) 종전 그대로 */}
        {step.denial && <Badge tone="warn" data-step-denied="">{deniedLabel(step.denial, { since: deniedSince, now })}</Badge>}
      </div>
      {body && (artifact ? (
        <ArtifactStepView artifact={artifact} />
      ) : isDiff ? (
        <DiffView text={body.slice(0, STEP_DIFF_MAX_CHARS)} />
      ) : (
        <pre className={cn(
          "mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded px-2 py-1 text-xs leading-relaxed",
          isTool ? "bg-surface-2 font-mono text-muted" : "text-fg-2",
        )}>
          {body.slice(0, STEP_BODY_MAX_CHARS)}
        </pre>
      ))}
    </Tag>
  );
}

/* ── 산출물 미리보기 ──────────────────────────────────────
 * 목록 행에서 상세를 거치지 않고 산출물만 바로 확인한다.
 * 아티팩트는 갤러리와 같은 저장소(artifacts, session_id='task:<id>')에서 읽으므로 채팅 산출물과 같은 엔드포인트를 쓴다.
 */
interface ApiArtifactRow {
  artifact_id: string;
  version: number;
  kind: string;
  title: string;
  language: string | null;
  content: string;
}
type SessionArtifactsResponse = ApiSuccess<{ artifacts: ApiArtifactRow[]; total: number }>;

export function PreviewDialog({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const t = useTranslations("agentTasks");
  const [rows, setRows] = useState<ApiArtifactRow[] | null>(null);
  const [sel, setSel] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const sid = encodeURIComponent(`task:${taskId}`);
        const r = await ApiClient.get<SessionArtifactsResponse>(`/api/sessions/${sid}/artifacts`);
        if (!cancelled) setRows(r?.data?.artifacts ?? []);
      } catch {
        if (!cancelled) { setRows([]); setFailed(true); }
      }
    })();
    return () => { cancelled = true; };
  }, [taskId]);

  const cur = rows?.[sel];
  return (
    <Dialog open onClose={onClose} title={t("previewTitle")} className="max-h-[90vh] max-w-4xl overflow-y-auto">
      {rows === null ? (
        <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin text-muted" /></div>
      ) : rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted">{failed ? t("previewLoadError") : t("previewEmpty")}</p>
      ) : (
        <div className="space-y-2">
          {/* 산출물이 여러 개면 탭으로 전환 */}
          {rows.length > 1 && (
            <div className="flex flex-wrap gap-1">
              {rows.map((a, i) => (
                <button
                  key={`${a.artifact_id}-${i}`}
                  type="button"
                  onClick={() => setSel(i)}
                  aria-pressed={i === sel}
                  className={cn("rounded-md border px-2 py-1 text-xs", i === sel ? "border-accent! bg-accent-soft text-accent" : "border-border text-muted hover:bg-surface-2")}
                >
                  {a.title}
                </button>
              ))}
            </div>
          )}
          {cur && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="accent">{cur.kind}</Badge>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{cur.title}</span>
                <span className="text-[11px] text-muted">{t("artifactSize", { chars: cur.content.length })}</span>
              </div>
              {OPENABLE_KINDS.has(cur.kind) ? (
                // ArtifactFrame: sandbox="allow-scripts" (allow-same-origin 없음) 로 격리 렌더.
                <div className="h-[70vh] overflow-hidden rounded-md border border-border">
                  <ArtifactFrame html={cur.content} title={cur.title} />
                </div>
              ) : (
                <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-surface-2 p-3 font-mono text-xs leading-relaxed text-fg-2">
                  {cur.content}
                </pre>
              )}
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
