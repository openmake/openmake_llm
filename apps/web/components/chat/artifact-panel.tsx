"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X, Code2, Eye, Copy, Check, Play, Loader2, Download, Share2, PackageX, MessageSquare } from "lucide-react";
import { useTranslations } from "next-intl";
import { useAppStore } from "@/lib/store";
import type { Artifact } from "@/lib/store";
import { ApiClient, ApiError } from "@/lib/api-client";
import type { ApiSuccess } from "@openmake/shared-types";
import { buildArtifactSrcDoc, previewKindFor } from "@/lib/artifact-render";
import { checkRunnable } from "@openmake/config";
import { appendAnonSessionId } from "@/lib/anon-session";
import { ArtifactFrame } from "./artifact-frame";
import { ArtifactShareModal } from "./artifact-share-modal";
import { ArtifactComments } from "./artifact-comments";
import { downloadArtifact } from "@/lib/artifact-download";
import { Markdown } from "./markdown";
import { cn } from "@/lib/utils";
import { COPY_FEEDBACK_RESET_MS } from "@/lib/constants/ui-limits";

type ExportFormat = "pdf" | "docx" | "xlsx";
/** 서버 변환 포맷(kind 별) — 서버 exportByFormat 규칙과 짝. docx·xlsx 는 보고서(source_data) 가 아니면 서버가 409. */
const EXPORT_FORMATS_BY_KIND: Record<string, ExportFormat[]> = { html: ["pdf", "docx", "xlsx"], csv: ["xlsx"] };
const EXPORT_LABEL_KEY: Record<ExportFormat, "exportPdf" | "exportDocx" | "exportXlsx"> = { pdf: "exportPdf", docx: "exportDocx", xlsx: "exportXlsx" };

/** 영속 아티팩트 행(REST) → store Artifact 매핑. */
interface PersistedArtifact {
  artifact_id: string;
  kind: string;
  title: string | null;
  language: string | null;
  content: string;
}

/** 컨테이너 실행 결과(POST /api/artifacts/execute). */
interface ExecResult {
  runtime: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  truncated: boolean;
}

// 실행 가능 언어 판정 + import 정적 분석은 lib/artifact-runnable 로 분리.
// 언어만 보고 버튼을 노출하면 django 같은 외부 의존 코드에서 ModuleNotFoundError 만 보게 된다.

function CodeArtifactView({
  artifact,
  sessionId,
  version,
}: {
  artifact: Artifact;
  sessionId?: string | null;
  version?: number | null;
}) {
  const t = useTranslations("artifacts");
  const lang = (artifact.lang ?? "").toLowerCase().trim();
  const verdict = useMemo(() => checkRunnable(lang, artifact.content), [lang, artifact.content]);
  const runnable = verdict.runnable;
  // 언어는 지원하지만 외부 패키지 의존이라 실행이 불가능한 경우 — 버튼 대신 이유를 보여준다.
  const blockedDeps = !verdict.runnable && verdict.reason === "external-deps" ? verdict.packages : null;
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ExecResult | null>(null);
  const [restored, setRestored] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 재방문 복원 — 이 아티팩트의 마지막 실행 결과를 히스토리에서 불러온다(있으면).
  // 본인 아티팩트가 아니거나 실행 이력이 없으면 조용히 무시.
  useEffect(() => {
    if (!sessionId || !artifact.id || !runnable) return;
    let alive = true;
    (async () => {
      try {
        const res = await ApiClient.get<{ data: { executions: (ExecResult & { createdAt: string })[] } }>(
          `/api/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(artifact.id)}/executions?limit=1`,
        );
        const last = res.data?.executions?.[0];
        if (alive && last) {
          setResult(last);
          setRestored(true);
        }
      } catch {
        /* 이력 없음/권한 없음 — 무시 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [sessionId, artifact.id, runnable]);

  const run = async () => {
    setRunning(true);
    setError(null);
    setResult(null);
    setRestored(false);
    try {
      const res = await ApiClient.post<{ data: ExecResult }>("/api/artifacts/execute", {
        lang,
        code: artifact.content,
        // 아티팩트 컨텍스트 — 백엔드가 본인 아티팩트면 결과를 히스토리에 저장(자동).
        ...(sessionId && version != null ? { sessionId, artifactId: artifact.id, version } : {}),
      });
      setResult(res.data);
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.status === 503) setError(t("exec.disabled"));
        else if (e.status === 429) setError(t("exec.rateLimited"));
        else if (e.status === 400) setError(t("exec.unsupportedLang"));
        else if (e.status === 413) setError(t("exec.tooLarge"));
        else setError(e.message);
      } else {
        setError(t("exec.failed"));
      }
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      {runnable && (
        <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
          <button
            type="button"
            onClick={run}
            disabled={running}
            className="flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-fg transition hover:bg-accent-hover disabled:opacity-60"
          >
            {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            {running ? t("run.running") : t("run.run")}
          </button>
          <span className="text-[11px] text-faint">{t("run.sandbox", { lang })}</span>
        </div>
      )}
      {blockedDeps && (
        <div className="flex items-start gap-1.5 border-b border-border px-3 py-1.5 text-[11px] text-faint">
          <PackageX className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>{t("run.externalDeps", { packages: blockedDeps.join(", ") })}</span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto px-3">
        <Markdown content={"```" + (lang || "") + "\n" + artifact.content + "\n```"} />
        {error && (
          <div className="mb-3 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </div>
        )}
        {result && (
          <div className="mb-3 rounded-md border border-border bg-surface-2">
            <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-[11px] text-muted">
              <span>{t("output.title")}</span>
              <span className="font-mono">exit={result.exitCode ?? "—"}</span>
              <span className="font-mono">{result.durationMs}ms</span>
              {result.timedOut && <span className="text-danger">{t("output.timedOut")}</span>}
              {result.truncated && <span className="text-faint">{t("output.truncated")}</span>}
              {restored && <span className="ml-auto text-faint">{t("run.restored")}</span>}
            </div>
            {result.stdout && (
              <pre className="overflow-x-auto px-3 py-2 text-xs text-fg-2">{result.stdout}</pre>
            )}
            {result.stderr && (
              <pre className="overflow-x-auto border-t border-border px-3 py-2 text-xs text-danger">
                {result.stderr}
              </pre>
            )}
            {!result.stdout && !result.stderr && (
              <p className="px-3 py-2 text-xs text-faint">{t("output.empty")}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function CsvTable({ content }: { content: string }) {
  const rows = content
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(","));
  if (rows.length === 0) return null;
  const [head, ...body] = rows;
  return (
    <div className="overflow-auto p-3">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i} className="border border-border bg-surface-2 px-2.5 py-1.5 text-left font-medium text-fg">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className="border border-border px-2.5 py-1.5 text-fg-2">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ArtifactBody({
  artifact,
  view,
  sessionId,
  version,
}: {
  artifact: Artifact;
  view: "preview" | "code";
  sessionId?: string | null;
  version?: number | null;
}) {
  const { kind, lang, content, streaming } = artifact;

  // 스트리밍 중이거나 코드 뷰 선택 시 → 원본 표시
  if (view === "code" || streaming) {
    return (
      <div className="h-full overflow-auto px-3">
        <Markdown content={"```" + (lang ?? kind) + "\n" + content + "\n```"} />
      </div>
    );
  }
  if (kind === "markdown") {
    return (
      <div className="h-full overflow-auto p-4">
        <Markdown content={content} />
      </div>
    );
  }
  if (kind === "csv") return <CsvTable content={content} />;
  // 미리보기 가능(html/svg/mermaid/chart/react) — kind=code+웹 lang(예: ```html 펜스) 포함
  const previewKind = previewKindFor(kind, lang);
  if (previewKind) {
    return <ArtifactFrame html={buildArtifactSrcDoc(previewKind, content)} title={artifact.title} />;
  }
  if (kind === "code") return <CodeArtifactView artifact={artifact} sessionId={sessionId} version={version} />;
  // 미지원 kind → 코드 폴백
  return (
    <div className="h-full overflow-auto px-3">
      <Markdown content={"```\n" + content + "\n```"} />
    </div>
  );
}

export function ArtifactPanel() {
  const t = useTranslations("artifacts");
  const artifacts = useAppStore((s) => s.artifacts);
  const activeArtifactId = useAppStore((s) => s.activeArtifactId);
  const open = useAppStore((s) => s.artifactPanelOpen);
  const currentSessionId = useAppStore((s) => s.currentSessionId);
  const setActiveArtifact = useAppStore((s) => s.setActiveArtifact);
  const setArtifactPanelOpen = useAppStore((s) => s.setArtifactPanelOpen);
  const setArtifacts = useAppStore((s) => s.setArtifacts);

  const [view, setView] = useState<"preview" | "code">("preview");
  const [copied, setCopied] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  // pdf/docx 서버 변환 상태 (P1 Phase 3) — busy 중 중복 클릭 차단, 실패 메시지는 헤더 밑 1줄.
  const [exportBusy, setExportBusy] = useState<ExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  // 버전 피커 — 활성 artifact 의 전체 버전 + 표시중 버전 override.
  const [versions, setVersions] = useState<{ version: number }[]>([]);
  const [override, setOverride] = useState<{ version: number; artifact: Artifact } | null>(null);

  // ── 패널 가로 리사이즈 (데스크톱) ── 고정 폭 대신 드래그로 조절, localStorage 영속.
  const PANEL_MIN = 360;
  const PANEL_DEFAULT = 560;
  const PANEL_STORAGE_KEY = "omk_artifact_panel_w";
  const [panelWidth, setPanelWidth] = useState<number>(PANEL_DEFAULT);
  const draggingRef = useRef(false);
  const asideRef = useRef<HTMLElement>(null);

  // 패널 부모 행(채팅 + 패널) 폭 기준으로 채팅 영역 최소 400px 보장 위해 폭 클램프.
  // 패널이 아직 그려지지 않았으면(ref 없음) 창 폭으로 대신한다.
  const clampWidth = useCallback((w: number) => {
    const containerWidth = asideRef.current?.parentElement?.clientWidth || window.innerWidth;
    const maxW = Math.max(PANEL_MIN, containerWidth - 400);
    return Math.min(maxW, Math.max(PANEL_MIN, w));
  }, []);

  useEffect(() => {
    const saved = Number(localStorage.getItem(PANEL_STORAGE_KEY));
    if (Number.isFinite(saved) && saved >= PANEL_MIN) setPanelWidth(clampWidth(saved));
  }, [clampWidth]);

  useEffect(() => {
    try {
      localStorage.setItem(PANEL_STORAGE_KEY, String(Math.round(panelWidth)));
    } catch {
      /* 저장소 접근 불가 — 무시 */
    }
  }, [panelWidth]);

  useEffect(() => {
    const onResize = () => setPanelWidth((w) => clampWidth(w));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [clampWidth]);

  const startResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      draggingRef.current = true;
      const onMove = (ev: MouseEvent) => {
        if (!draggingRef.current) return;
        // 패널은 화면 우측 → 폭 = 뷰포트 우측 끝 - 커서 X.
        setPanelWidth(clampWidth(window.innerWidth - ev.clientX));
      };
      const onUp = () => {
        draggingRef.current = false;
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
    },
    [clampWidth],
  );

  // 세션 진입 시 영속 아티팩트 복원 (메모리에 없을 때만).
  // 세션 id 가 바뀔 때만이 아니라 목록이 비워질 때도 다시 돈다 — 대화 열기는 목록을 비우고 id 를 정하는데,
  // 지금 열린 대화를 사이드바에서 다시 열면 id 가 그대로라 빈 목록이 남아 칩이 제목 대신 "아티팩트"로 보였다(2026-11-25).
  // 조회를 기다리는 사이 스트림이 올린 아티팩트는 덮지도 버리지도 않고 저장본 뒤에 이어 붙인다.
  const hasArtifacts = artifacts.length > 0;
  useEffect(() => {
    if (!currentSessionId || hasArtifacts) return;
    const sid = currentSessionId;
    void (async () => {
      try {
        const res = await ApiClient.get<{ data?: { artifacts?: PersistedArtifact[] } }>(
          appendAnonSessionId(`/api/sessions/${sid}/artifacts`),
          { redirectOnUnauthorized: false },
        );
        const rows = res.data?.artifacts ?? [];
        const now = useAppStore.getState();
        // 그사이 다른 대화로 옮겼거나 새 대화가 됐으면 이 대화의 저장본을 올리지 않는다.
        if (rows.length === 0 || now.currentSessionId !== sid) return;
        const liveIds = new Set(now.artifacts.map((a) => a.id));
        setArtifacts([
          ...rows
            .filter((r) => !liveIds.has(r.artifact_id))
            .map((r) => ({
              id: r.artifact_id,
              kind: r.kind,
              title: r.title ?? r.artifact_id,
              lang: r.language,
              content: r.content,
              streaming: false,
            })),
          ...now.artifacts,
        ]);
      } catch {
        /* 미인증/없음 → 무시 */
      }
    })();
  }, [currentSessionId, hasArtifacts, setArtifacts]);

  const active = artifacts.find((a) => a.id === activeArtifactId) ?? artifacts[artifacts.length - 1];

  // 마운트 복원은 패널이 닫힌 채(ref 없음) 실행될 수 있다 — 패널이 그려지면 부모 행 폭으로 다시 클램프.
  const visible = open && !!active;
  useEffect(() => {
    if (visible) setPanelWidth((w) => clampWidth(w));
  }, [visible, clampWidth]);

  // 버전 목록 조회 — 미저장/미인증이면 null(버전 피커 숨김).
  const fetchVersions = useCallback(async (sessionId: string, artifactId: string): Promise<{ version: number }[] | null> => {
    try {
      const res = await ApiClient.get<ApiSuccess<{ versions: { version: number }[] }>>(
        appendAnonSessionId(`/api/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(artifactId)}/versions`),
        { redirectOnUnauthorized: false },
      );
      return res.data?.versions ?? [];
    } catch {
      return null;
    }
  }, []);

  // 활성 artifact 변경 시 버전 목록 로드 + override 초기화.
  // Agent Task 산출물(taskId)은 세션 artifacts 테이블에 없어 버전 조회가 404 — 요청 자체를 생략.
  useEffect(() => {
    setOverride(null);
    setVersions([]);
    if (!currentSessionId || !active || active.streaming || active.taskId) return;
    let alive = true;
    void fetchVersions(currentSessionId, active.id).then((v) => { if (alive && v) setVersions(v); });
    return () => { alive = false; };
    // active.id 만 의존 (content 변경 시 재조회 불필요)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSessionId, active?.id]);

  // 답변이 끝나면 버전 목록을 다시 읽는다 — 같은 id 의 새 버전은 답변이 끝날 때(done 전) 저장돼 id 가 그대로라
  // 위 효과가 돌지 않는다(2026-12-09 운영 라이브: v2 가 생겨도 열린 패널엔 버전 선택이 없었다). 보던 버전 선택은 두고 목록만.
  const isGenerating = useAppStore((s) => s.isGenerating);
  const wasGeneratingRef = useRef(isGenerating);
  useEffect(() => {
    const ended = wasGeneratingRef.current && !isGenerating;
    wasGeneratingRef.current = isGenerating;
    if (!ended || !currentSessionId || !active || active.streaming || active.taskId) return;
    let alive = true;
    void fetchVersions(currentSessionId, active.id).then((v) => { if (alive && v) setVersions(v); });
    return () => { alive = false; };
    // 답변 종료 전환에만 반응한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGenerating]);

  const selectVersion = async (v: number) => {
    if (!currentSessionId || !active) return;
    const latest = versions.length ? versions[versions.length - 1].version : v;
    if (v === latest) { setOverride(null); return; }
    try {
      const res = await ApiClient.get<ApiSuccess<{ kind: string; title: string; language: string | null; content: string; version: number }>>(
        appendAnonSessionId(`/api/sessions/${encodeURIComponent(currentSessionId)}/artifacts/${encodeURIComponent(active.id)}/v/${v}`),
        { redirectOnUnauthorized: false },
      );
      const d = res.data;
      setOverride({ version: v, artifact: { id: active.id, kind: d.kind, title: d.title, lang: d.language, content: d.content } });
    } catch {
      /* noop */
    }
  };

  if (!open || !active) return null;

  // 표시 대상 — 버전 override 가 있으면 그 버전, 없으면 최신(store).
  const shown = override?.artifact ?? active;
  const latestVersion = versions.length ? versions[versions.length - 1].version : null;
  const shownVersion = override?.version ?? latestVersion;
  const canShare = !!currentSessionId && !active.streaming;
  // 댓글(147) — 영속 채팅 세션의 아티팩트만(작업 산출물은 artifacts 테이블 밖). 열림 상태 훅은 early return 앞에 둔다
  const canComment = !!currentSessionId && !active.taskId && !active.streaming;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shown.content);
      setCopied(true);
      setTimeout(() => setCopied(false), COPY_FEEDBACK_RESET_MS);
    } catch {
      /* clipboard 불가 무시 */
    }
  };

  const canToggle = previewKindFor(shown.kind, shown.lang) !== null && !active.streaming;

  // 서버 변환 export — 영속 세션(채팅) 또는 task 산출물일 때 kind 별 포맷(html: pdf/docx/xlsx — docx·xlsx 는 보고서만, csv: xlsx).
  const exportFormats = EXPORT_FORMATS_BY_KIND[shown.kind] ?? [];
  const canExport = (!!currentSessionId || !!active.taskId) && !active.streaming && exportFormats.length > 0;
  const runExport = async (format: ExportFormat) => {
    if ((!currentSessionId && !active.taskId) || exportBusy) return;
    setExportBusy(format);
    setExportError(null);
    try {
      const { downloadExportedArtifact } = await import("@/lib/artifact-download");
      await downloadExportedArtifact({
        ...(active.taskId ? { taskId: active.taskId } : { sessionId: currentSessionId ?? "" }),
        artifactId: active.id, format, title: shown.title,
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setExportError(t(format === "xlsx" ? "exportNoSourceXlsx" : "exportNoSource"));
      else if (e instanceof ApiError && e.status === 429) setExportError(t("exportRateLimited"));
      else if (e instanceof ApiError && e.status === 503) setExportError(t("exportDisabled"));
      else setExportError(t("exportFailed"));
    } finally {
      setExportBusy(null);
    }
  };

  return (
    <aside
      ref={asideRef}
      style={{ ["--panel-w" as string]: `${panelWidth}px` }}
      className="fixed inset-0 z-40 flex w-full flex-col border-border bg-surface lg:relative lg:inset-auto lg:z-auto lg:w-[var(--panel-w)] lg:border-l"
    >
      {/* 가로 리사이즈 핸들 — 데스크톱만. 패널 좌측 가장자리를 드래그. */}
      <div
        onMouseDown={startResize}
        onDoubleClick={() => setPanelWidth(clampWidth(PANEL_DEFAULT))}
        role="separator"
        aria-orientation="vertical"
        aria-label={t("resize")}
        title={t("resize")}
        className="absolute left-0 top-0 z-20 hidden h-full w-1.5 cursor-col-resize bg-transparent transition-colors hover:bg-accent/40 lg:block"
      />
      <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        <span className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted">
          {shown.kind}
          {shown.lang ? `·${shown.lang}` : ""}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{shown.title}</span>
        {active.streaming && <span className="text-[11px] text-faint">{t("generating")}</span>}
        {versions.length > 1 && shownVersion != null && (
          <select
            value={shownVersion}
            onChange={(e) => selectVersion(Number(e.target.value))}
            aria-label={t("versionSelect")}
            className="rounded border border-border bg-surface-2 px-1.5 py-1 text-[11px] text-muted"
          >
            {versions.map((v) => (
              <option key={v.version} value={v.version}>
                v{v.version}{v.version === latestVersion ? ` (${t("latest")})` : ""}
              </option>
            ))}
          </select>
        )}
        {canToggle && (
          <button
            type="button"
            onClick={() => setView((v) => (v === "preview" ? "code" : "preview"))}
            aria-label={view === "preview" ? t("viewCode") : t("viewPreview")}
            className="grid h-7 w-7 place-items-center rounded text-muted transition hover:bg-surface-3 hover:text-fg"
          >
            {view === "preview" ? <Code2 className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        )}
        <button
          type="button"
          onClick={() => downloadArtifact({ title: shown.title, kind: shown.kind, lang: shown.lang, content: shown.content })}
          aria-label={t("download")}
          className="grid h-7 w-7 place-items-center rounded text-muted transition hover:bg-surface-3 hover:text-fg"
        >
          <Download className="h-4 w-4" />
        </button>
        {canExport && exportFormats.map((format) => (
          <button
            key={format}
            type="button"
            onClick={() => runExport(format)}
            disabled={exportBusy !== null}
            aria-label={t(EXPORT_LABEL_KEY[format])}
            className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted transition hover:bg-surface-3 hover:text-fg disabled:opacity-50"
          >
            {exportBusy === format ? "…" : format.toUpperCase()}
          </button>
        ))}
        {canComment && (
          <button
            type="button"
            onClick={() => setCommentsOpen((v) => !v)}
            aria-label={t("comments.toggle")}
            aria-pressed={commentsOpen}
            className={cn("grid h-7 w-7 place-items-center rounded transition hover:bg-surface-3 hover:text-fg", commentsOpen ? "text-accent" : "text-muted")}
          >
            <MessageSquare className="h-4 w-4" />
          </button>
        )}
        {canShare && (
          <button
            type="button"
            onClick={() => setShareOpen(true)}
            aria-label={t("shareLabel")}
            className="grid h-7 w-7 place-items-center rounded text-muted transition hover:bg-surface-3 hover:text-fg"
          >
            <Share2 className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          onClick={copy}
          aria-label={t("copy")}
          className="grid h-7 w-7 place-items-center rounded text-muted transition hover:bg-surface-3 hover:text-fg"
        >
          {copied ? <Check className="h-4 w-4 text-accent" /> : <Copy className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={() => setArtifactPanelOpen(false)}
          aria-label={t("closePanel")}
          className="grid h-7 w-7 place-items-center rounded text-muted transition hover:bg-surface-3 hover:text-fg"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {exportError && (
        <div className="border-b border-border bg-surface-2 px-3 py-1.5 text-[11px] text-danger" role="alert">
          {exportError}
        </div>
      )}

      {shareOpen && currentSessionId && (
        <ArtifactShareModal
          sessionId={currentSessionId}
          artifactId={active.id}
          onCloseAction={() => setShareOpen(false)}
        />
      )}

      {artifacts.length > 1 && (
        <div className="flex gap-1 overflow-x-auto border-b border-border px-2 py-1.5">
          {artifacts.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setActiveArtifact(a.id)}
              className={cn(
                "shrink-0 truncate rounded px-2 py-1 text-xs transition",
                a.id === active.id ? "bg-accent text-accent-fg" : "text-muted hover:bg-surface-3 hover:text-fg",
              )}
            >
              {a.title}
            </button>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden">
        <ArtifactBody artifact={shown} view={canToggle ? view : "preview"} sessionId={currentSessionId} version={shownVersion} />
      </div>
      {commentsOpen && canComment && currentSessionId && (
        <div className="h-[40%] min-h-[180px] border-t border-border">
          <ArtifactComments sessionId={currentSessionId} artifactId={active.id} title={shown.title} />
        </div>
      )}
    </aside>
  );
}
