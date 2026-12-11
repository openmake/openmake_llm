"use client";

/**
 * 아티팩트 본문 렌더 — 채팅 패널과 갤러리 상세 모달(artifact-detail-modal)이 함께 쓴다.
 *
 * view:
 *  - preview: 종류별 렌더(마크다운 · CSV 표 · 샌드박스 iframe · 코드 실행 뷰)
 *  - code:    원문(코드 펜스). 미리보기가 없는 code 종류는 실행 뷰가 곧 코드 탭이다.
 *  - doc:     markdown 종류의 읽는 문서 배치(가운데 단 · 큰 글자 · 문서 머리) — 다른 종류는 preview 와 같다.
 * 스트리밍 중에는 어느 view 든 원문을 보인다.
 */
import { useEffect, useMemo, useState } from "react";
import { Loader2, PackageX, Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { checkRunnable } from "@openmake/config";
import type { Artifact } from "@/lib/store";
import { ApiClient, ApiError } from "@/lib/api-client";
import { buildArtifactSrcDoc, previewKindFor } from "@/lib/artifact-render";
import { ArtifactFrame } from "./artifact-frame";
import { Markdown } from "./markdown";

export type ArtifactView = "preview" | "code" | "doc";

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

/** 본문 줄 수 — 끝의 줄바꿈 하나는 세지 않는다. */
export function countLines(content: string): number {
  if (!content) return 0;
  const n = content.split("\n").length;
  return content.endsWith("\n") ? n - 1 : n;
}

// 실행 가능 언어 판정 + import 정적 분석은 @openmake/config checkRunnable.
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
            className="flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-fg transition hover:bg-accent-hover disabled:opacity-60 pointer-coarse:min-h-11"
          >
            {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            {running ? t("run.running") : t("run.run")}
          </button>
          <span className="text-[11px] text-muted">{t("run.sandbox", { lang })}</span>
        </div>
      )}
      {blockedDeps && (
        <div className="flex items-start gap-1.5 border-b border-border px-3 py-1.5 text-[11px] text-muted">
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
              {result.truncated && <span>{t("output.truncated")}</span>}
              {restored && <span className="ml-auto">{t("run.restored")}</span>}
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
              <p className="px-3 py-2 text-xs text-muted">{t("output.empty")}</p>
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
    <div className="h-full overflow-auto p-3">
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

/** markdown 아티팩트의 읽는 문서 배치 — 문서 머리(제목 · 판 · 줄 수) + 가운데 단 본문. 서버 생성 설명서가 아니라 본문 그대로다. */
function DocView({ artifact, version }: { artifact: Artifact; version?: number | null }) {
  const t = useTranslations("artifacts.panel");
  const meta = [t("tabDoc"), version != null ? `v${version}` : null, t("lines", { count: countLines(artifact.content) })]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="h-full overflow-auto">
      <article className="mx-auto max-w-[68ch] px-6 py-7 sm:px-9">
        <header className="mb-5 border-b border-border pb-4">
          <h2 className="text-xl text-fg">{artifact.title}</h2>
          <p className="mt-1 text-xs text-muted">{meta}</p>
        </header>
        <div className="text-[15px] leading-7">
          <Markdown content={artifact.content} />
        </div>
      </article>
    </div>
  );
}

function RawView({ content, lang }: { content: string; lang: string }) {
  return (
    <div className="h-full overflow-auto px-3">
      <Markdown content={"```" + lang + "\n" + content + "\n```"} />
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
  view: ArtifactView;
  sessionId?: string | null;
  version?: number | null;
}) {
  const { kind, lang, content, streaming } = artifact;
  const previewKind = previewKindFor(kind, lang);

  // 스트리밍 중 → 원본 표시
  if (streaming) return <RawView content={content} lang={lang ?? kind} />;
  // 미리보기가 없는 code 종류는 실행 뷰가 곧 코드 보기다(코드 탭 하나).
  if (kind === "code" && !previewKind) return <CodeArtifactView artifact={artifact} sessionId={sessionId} version={version} />;
  if (view === "code") return <RawView content={content} lang={lang ?? kind} />;
  if (kind === "markdown") {
    if (view === "doc") return <DocView artifact={artifact} version={version} />;
    return (
      <div className="h-full overflow-auto p-4">
        <Markdown content={content} />
      </div>
    );
  }
  if (kind === "csv") return <CsvTable content={content} />;
  // 미리보기 가능(html/svg/mermaid/chart/react) — kind=code+웹 lang(예: ```html 펜스) 포함
  if (previewKind) {
    return <ArtifactFrame html={buildArtifactSrcDoc(previewKind, content)} title={artifact.title} />;
  }
  // 미지원 kind → 코드 폴백
  return <RawView content={content} lang="" />;
}
