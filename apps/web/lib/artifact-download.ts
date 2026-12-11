/**
 * 아티팩트 본문을 종류/언어에 맞는 확장자로 파일 다운로드.
 * Claude Code Artifacts 의 "파일로 받기" 동등 — 외부 공유/보관용.
 */
import { OBJECT_URL_REVOKE_DELAY_MS } from "@/lib/constants/ui-limits";

const KIND_EXT: Record<string, string> = {
  html: "html",
  svg: "svg",
  markdown: "md",
  csv: "csv",
  mermaid: "mmd",
  chart: "json",
  react: "jsx",
};

const LANG_EXT: Record<string, string> = {
  python: "py",
  py: "py",
  javascript: "js",
  js: "js",
  typescript: "ts",
  ts: "ts",
  tsx: "tsx",
  jsx: "jsx",
  java: "java",
  go: "go",
  rust: "rs",
  ruby: "rb",
  php: "php",
  c: "c",
  cpp: "cpp",
  csharp: "cs",
  shell: "sh",
  bash: "sh",
  sql: "sql",
  json: "json",
  yaml: "yaml",
  html: "html",
  css: "css",
};

/** UUID(v4) 형태 문자열 — title 이 없어 artifact id(UUID)로 폴백된 경우 파일명으로 부적합. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeName(title: string): string {
  const t = (title || "").trim();
  // 빈 값 또는 UUID(제목 없이 id 로 폴백된 케이스)면 사람이 못 알아보는 파일명이 되므로 'artifact' 로.
  const base = !t || UUID_RE.test(t) ? "artifact" : t;
  return base.replace(/[^\w가-힣.-]+/g, "_").slice(0, 60) || "artifact";
}

function extFor(kind: string, lang: string | null): string {
  if (kind === "code" && lang) return LANG_EXT[lang.toLowerCase()] ?? "txt";
  return KIND_EXT[kind] ?? "txt";
}

/** 내려받을 때 쓰는 파일 이름 — 아티팩트 패널 상태 줄·내보내기 메뉴도 같은 이름을 보인다. */
export function artifactFileName(opts: { title: string; kind: string; lang: string | null }): string {
  return `${safeName(opts.title)}.${extFor(opts.kind, opts.lang)}`;
}

export function downloadArtifact(opts: { title: string; kind: string; lang: string | null; content: string }) {
  const blob = new Blob([opts.content], { type: "text/plain;charset=utf-8" });
  triggerBlobDownload(blob, artifactFileName(opts));
}

/** Blob 을 파일로 저장 — 다른 관리 화면(디버그 큐 재현 번들 등)도 이 경로를 쓴다 */
export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_REVOKE_DELAY_MS);
}

/** 게시 아티팩트의 정적 HTML(뷰어 index.html) 내려받기 — 외부 호스팅에 그대로 올릴 수 있다(F20.5 옵션). */
export async function downloadPublicationBundle(publicationId: string, title: string): Promise<void> {
  const { ApiClient } = await import("./api-client");
  const res = await ApiClient.get<{ data: { filename: string; html: string } }>(
    `/api/artifacts/publications/${encodeURIComponent(publicationId)}/bundle`,
  );
  const blob = new Blob([res.data.html], { type: "text/html;charset=utf-8" });
  triggerBlobDownload(blob, res.data.filename || `${safeName(title)}.html`);
}

/**
 * 서버 변환 export (P1 Phase 3) — 아티팩트를 pdf/docx/xlsx 로 변환해 다운로드.
 * pdf 는 모든 html 아티팩트, docx 는 보고서 아티팩트(reportdata 원본 보유)만, xlsx 는 csv 또는 보고서 아티팩트만 (서버 409).
 * 오류는 throw — 호출부(패널)가 상태 메시지로 표시.
 */
export async function downloadExportedArtifact(opts: {
  /** 채팅 아티팩트(artifacts 테이블)용 — taskId 미지정 시 필수 */
  sessionId?: string;
  /** Agent Task 산출물(스텝 저장분)용 — 지정 시 task 전용 엔드포인트로 라우팅 */
  taskId?: string;
  artifactId: string;
  format: "pdf" | "docx" | "xlsx";
  title: string;
}): Promise<void> {
  const { ApiClient } = await import("./api-client");
  const url = opts.taskId
    ? `/api/agent-tasks/${encodeURIComponent(opts.taskId)}/artifacts/${encodeURIComponent(opts.artifactId)}/export`
    : `/api/sessions/${encodeURIComponent(opts.sessionId ?? "")}/artifacts/${encodeURIComponent(opts.artifactId)}/export`;
  const res = await ApiClient.post<{ data: { filename: string; mime: string; dataBase64: string } }>(
    url,
    { format: opts.format },
  );
  const d = res.data;
  const bin = atob(d.dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: d.mime });
  triggerBlobDownload(blob, d.filename || `${safeName(opts.title)}.${opts.format}`);
}
