"use client";

/**
 * 아티팩트 본문 렌더 — 채팅 패널과 갤러리 상세 모달(artifact-detail-modal)이 함께 쓴다.
 *
 * view:
 *  - preview: 종류별 렌더(마크다운 · CSV 표 · 샌드박스 iframe · 코드 실행 뷰)
 *  - code:    원문 줄 번호 보기(CodeLines — 패널 코드 탭). 미리보기가 없는 code 종류는 실행 뷰가 곧 코드 탭이다.
 *             코드 탭이 아닌 곳(갤러리 상세 모달 · preview)의 원문은 복사 단추가 있는 코드 블록(RawView) 그대로다.
 *  - doc:     markdown 종류의 읽는 문서 배치(가운데 단 · 큰 글자 · 문서 머리) — 다른 종류는 preview 와 같다.
 * 스트리밍 중에는 어느 view 든 원문을 보인다.
 */
import { useEffect, useMemo, useState } from "react";
import { Loader2, PackageX, Play } from "lucide-react";
import { useTranslations } from "next-intl";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import { checkRunnable } from "@openmake/config";
import { useErrorText } from "@/lib/error-text";
import type { Artifact } from "@/lib/store";
import { ApiClient, ApiError } from "@/lib/api-client";
import { buildArtifactSrcDoc, previewKindFor } from "@/lib/artifact-render";
import { cn } from "@/lib/utils";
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
  lines = false,
  wrap = false,
}: {
  artifact: Artifact;
  sessionId?: string | null;
  version?: number | null;
  /** 패널 코드 탭 — 원문을 줄 번호 보기로(복사 · 줄바꿈은 탭 줄). 아니면 복사 단추가 있는 코드 블록 */
  lines?: boolean;
  /** 줄 번호 보기에서 긴 줄 꺾기(패널 탭 줄 토글) */
  wrap?: boolean;
}) {
  const t = useTranslations("artifacts");
  const errorText = useErrorText();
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
        else setError(errorText(e, t("exec.failed")));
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
      <div className={cn("min-h-0 flex-1 overflow-auto", !lines && "px-3", lines && wrap && "overflow-x-hidden")}>
        {lines ? (
          <CodeLines content={artifact.content} lang={lang} wrap={wrap} scroll={false} />
        ) : (
          <Markdown content={"```" + (lang || "") + "\n" + artifact.content + "\n```"} />
        )}
        <div className={cn(lines && "px-3")}>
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

/** 본문에 든 가장 긴 ` 묶음보다 하나 긴 펜스 — 본문 속 ``` 가 펜스를 일찍 닫지 못하게 한다 */
function fenceFor(content: string): string {
  let longest = 0;
  for (const run of content.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}
const TRAILING_NEWLINE_RE = /\n$/;

/** hast 의 모양 중 줄 나누기에 쓰는 것만 */
interface CodeHastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: CodeHastNode[];
}

/** 노드 목록을 원문 줄마다 나눈다 — 여러 줄에 걸친 하이라이트 span(긴 주석 · 문자열)은 줄마다 같은 span 으로 다시 연다 */
function splitLines(nodes: CodeHastNode[]): CodeHastNode[][] {
  const lines: CodeHastNode[][] = [[]];
  for (const node of nodes) {
    if (node.type === "text" && typeof node.value === "string") {
      node.value.split("\n").forEach((part, i) => {
        if (i > 0) lines.push([]);
        if (part) lines[lines.length - 1].push({ type: "text", value: part });
      });
    } else if (node.type === "element" && node.children) {
      splitLines(node.children).forEach((segment, i) => {
        if (i > 0) lines.push([]);
        if (segment.length) lines[lines.length - 1].push({ ...node, children: segment });
      });
    } else {
      lines[lines.length - 1].push(node);
    }
  }
  return lines;
}

/**
 * rehype 플러그인 — 하이라이트한 code 를 원문 한 줄당 한 칸(data-code-line)으로 나눈다.
 * 줄 번호는 칸의 ::before(CSS counter, globals.css)라 복사 · 선택에 섞이지 않고, 줄바꿈을 켜도 번호가 그 줄 첫머리에 붙는다.
 */
function rehypeCodeLines() {
  const visit = (node: CodeHastNode) => {
    if (node.type === "element" && node.tagName === "code") {
      const lines = splitLines(node.children ?? []);
      // 마크다운 → HTML 변환이 code 끝에 붙인 줄바꿈이 만든 빈 칸은 줄이 아니다
      if (lines.length > 1 && lines[lines.length - 1].length === 0) lines.pop();
      node.children = lines.map((segment) => ({
        type: "element",
        tagName: "span",
        properties: { dataCodeLine: "" },
        children: [{ type: "element", tagName: "span", properties: {}, children: segment }],
      }));
      return;
    }
    node.children?.forEach(visit);
  };
  return (tree: CodeHastNode) => visit(tree);
}
const CODE_LINES_REHYPE_PLUGINS = [rehypeHighlight, rehypeCodeLines];
/** 하이라이트한 code 를 담는 pre — 글자 크기는 부모(data-code-lines)에서 받고 행간 1.75 는 직접 둔다
 *  (Astryx reset 이 pre 에 코드 행간 1.65 를 따로 입혀 부모 값이 내려오지 않는다). 줄바꿈을 켜면 긴 줄을 칸 안에서 꺾는다. */
const CODE_LINES_COMPONENTS: Components = {
  pre: ({ children }) => <pre className="m-0 pr-4 leading-[1.75] whitespace-pre">{children}</pre>,
};
const CODE_LINES_WRAP_COMPONENTS: Components = {
  pre: ({ children }) => <pre className="m-0 pr-4 leading-[1.75] whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</pre>,
};

/**
 * 패널 코드 탭의 줄 번호 보기 — 시안 .x-codev(12.5px · 행간 1.75 · 위아래 12, 번호 칸 44 · 오른쪽 16, 흐린 번호).
 * 답 본문용 코드 블록(머리 · 줄바꿈 · 복사)을 패널 보기 칸 안에 또 넣지 않는다 — 복사 · 줄바꿈은 패널 탭 줄 단추가 맡는다.
 * 원문 한 줄 = 한 칸(번호 + 코드)이라 줄바꿈을 켜도 번호와 줄이 어긋나지 않는다. 하이라이트는 답 본문과 같은 rehype-highlight.
 */
function CodeLines({ content, lang, wrap = false, scroll = true }: { content: string; lang: string; wrap?: boolean; scroll?: boolean }) {
  const code = content.replace(TRAILING_NEWLINE_RE, "");
  const fence = fenceFor(code);
  const body = (
    <div
      data-code-lines=""
      data-wrap={wrap || undefined}
      className={cn("py-3 font-mono text-[12.5px] leading-[1.75] text-fg", !wrap && "min-w-max")}
    >
      <ReactMarkdown rehypePlugins={CODE_LINES_REHYPE_PLUGINS} components={wrap ? CODE_LINES_WRAP_COMPONENTS : CODE_LINES_COMPONENTS}>
        {`${fence}${lang}\n${code}\n${fence}`}
      </ReactMarkdown>
    </div>
  );
  return scroll ? <div className={cn("h-full overflow-y-auto", wrap ? "overflow-x-hidden" : "overflow-x-auto")}>{body}</div> : body;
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
  wrap = false,
  onBlockedHostsChange,
}: {
  artifact: Artifact;
  view: ArtifactView;
  sessionId?: string | null;
  version?: number | null;
  /** 코드 탭 줄 번호 보기에서 긴 줄 꺾기 — 패널 탭 줄의 "줄바꿈" 토글(기본 끔, 답 본문 코드 블록과 같다) */
  wrap?: boolean;
  /** 미리보기(셸) CSP 에 막힌 외부 자원 호스트 — 패널 바닥 줄 표시용(ArtifactFrame 참고) */
  onBlockedHostsChange?: (hosts: string[]) => void;
}) {
  const { kind, lang, content, streaming } = artifact;
  const previewKind = previewKindFor(kind, lang);

  // 패널 코드 탭은 줄 번호 보기(복사는 탭 줄). 탭 줄이 없는 곳(갤러리 상세 모달)은 복사 단추가 있는 코드 블록 그대로.
  const lines = view === "code";
  // 스트리밍 중 → 원본 표시(패널은 스트리밍 중 코드 탭만 연다)
  if (streaming) return lines ? <CodeLines content={content} lang={lang ?? kind} wrap={wrap} /> : <RawView content={content} lang={lang ?? kind} />;
  // 미리보기가 없는 code 종류는 실행 뷰가 곧 코드 보기다(코드 탭 하나).
  if (kind === "code" && !previewKind) return <CodeArtifactView artifact={artifact} sessionId={sessionId} version={version} lines={lines} wrap={wrap} />;
  if (lines) return <CodeLines content={content} lang={lang ?? kind} wrap={wrap} />;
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
    return <ArtifactFrame html={buildArtifactSrcDoc(previewKind, content)} title={artifact.title} onBlockedHostsChange={onBlockedHostsChange} />;
  }
  // 미지원 kind → 코드 폴백
  return <RawView content={content} lang="" />;
}
