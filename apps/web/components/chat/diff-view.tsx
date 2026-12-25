"use client";

/**
 * git diff 뷰어 — 통합 diff 를 파일별로 그룹핑해 접기/펼치기 + 파일별 +/− 통계 + 총합 요약으로
 * 렌더한다. agent-task 코드 작업(openmake_code)의 step_type='diff' 스텝 표시에 사용.
 * parseUnifiedDiff 는 순수 함수(파일 경계 `diff --git` 기준 분할 + 라인 카운트).
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight, ChevronDown, Copy, Check, Download } from "lucide-react";
import { cn } from "@/lib/utils";
import { DIFF_COPY_FEEDBACK_RESET_MS } from "@/lib/constants/ui-limits";

interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  /** 파일 헤더(diff/index/---/+++)를 제외한 본문 라인(@@ 헝크 헤더 + 내용). */
  body: string[];
}

/** 통합 git diff 를 파일 단위로 파싱. `diff --git a/x b/x` 경계로 분할하고 +/− 라인을 센다. */
function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  const isMeta = (l: string) =>
    l.startsWith("diff --git ") || l.startsWith("index ") ||
    l.startsWith("--- ") || l.startsWith("+++ ") ||
    l.startsWith("new file mode ") || l.startsWith("deleted file mode ") ||
    l.startsWith("similarity index ") || l.startsWith("rename ");
  const push = () => { if (cur) files.push(cur); };

  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      push();
      const m = line.match(/ b\/(.+)$/);
      cur = { path: m ? m[1] : line.slice("diff --git ".length), additions: 0, deletions: 0, body: [] };
      continue;
    }
    if (!cur) {
      // 'diff --git' 헤더 없이 시작하는 diff(단일 파일 등) — 합성 버킷.
      cur = { path: "", additions: 0, deletions: 0, body: [] };
    }
    if (line.startsWith("+") && !line.startsWith("+++")) cur.additions++;
    else if (line.startsWith("-") && !line.startsWith("---")) cur.deletions++;
    if (!isMeta(line)) cur.body.push(line);
  }
  push();
  return files.filter((f) => f.body.length > 0 || f.additions > 0 || f.deletions > 0);
}

/** 두 본문의 줄 단위 비교 한 줄 — 같음·추가·삭제와 양쪽 줄 번호(없는 쪽은 null). */
export interface LineDiffRow {
  type: "same" | "add" | "del";
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export interface LineDiff {
  rows: LineDiffRow[];
  additions: number;
  deletions: number;
  /** LCS 표가 상한을 넘어 가운데를 통째로 바뀐 것으로 본 경우 */
  approximate: boolean;
}

/**
 * LCS 표 칸 수 상한(앞뒤 공통 줄을 뗀 나머지 n×m). 넘으면 줄을 맞추지 않고 가운데를 통째로 삭제+추가로 본다 —
 * 아티팩트는 최대 20MB 라 큰 두 판을 그대로 맞추면 탭이 멈춘다. 칸은 Uint16(LCS 길이 ≤ min(n,m) ≤ √상한 < 65536).
 */
const LINE_DIFF_MAX_CELLS = 4_000_000;

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** 이전 판 → 지금 판의 줄 단위 비교(순수 함수). 공통 앞뒤를 먼저 떼고 가운데만 LCS 로 맞춘다. */
export function diffLines(before: string, after: string): LineDiff {
  const a = splitLines(before);
  const b = splitLines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let endA = a.length;
  let endB = b.length;
  while (endA > head && endB > head && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - head;
  const m = endB - head;
  const ops: LineDiffRow["type"][] = [];
  const approximate = n * m > LINE_DIFF_MAX_CELLS;
  if (approximate || n === 0 || m === 0) {
    for (let i = 0; i < n; i++) ops.push("del");
    for (let j = 0; j < m; j++) ops.push("add");
  } else {
    // dp[i][j] = a[head+i..] 와 b[head+j..] 의 LCS 길이 — 뒤에서부터 채우고 앞에서부터 따라간다.
    const width = m + 1;
    const dp = new Uint16Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * width + j] = a[head + i] === b[head + j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[head + i] === b[head + j]) {
        ops.push("same");
        i++;
        j++;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        ops.push("del");
        i++;
      } else {
        ops.push("add");
        j++;
      }
    }
    while (i++ < n) ops.push("del");
    while (j++ < m) ops.push("add");
  }

  const rows: LineDiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  const same = (k: number) => {
    oldNo++;
    newNo++;
    rows.push({ type: "same", text: b[k], oldNo, newNo });
  };
  for (let k = 0; k < head; k++) same(k);
  let ai = head;
  let bi = head;
  let additions = 0;
  let deletions = 0;
  for (const op of ops) {
    if (op === "same") {
      oldNo++;
      newNo++;
      rows.push({ type: "same", text: b[bi++], oldNo, newNo });
      ai++;
    } else if (op === "del") {
      oldNo++;
      deletions++;
      rows.push({ type: "del", text: a[ai++], oldNo, newNo: null });
    } else {
      newNo++;
      additions++;
      rows.push({ type: "add", text: b[bi++], oldNo: null, newNo });
    }
  }
  for (let k = endB; k < b.length; k++) same(k);
  return { rows, additions, deletions, approximate };
}

const LINE_ROW_CLASS: Record<LineDiffRow["type"], string> = {
  same: "text-fg-2",
  add: "bg-success-soft text-fg",
  del: "bg-danger-soft text-fg-2",
};
const LINE_SIGN: Record<LineDiffRow["type"], string> = { same: " ", add: "+", del: "−" };

/** 줄 비교 결과를 지금 판 줄 번호와 함께 그린다 — 추가는 초록·삭제는 빨강, 색 말고도 +/− 기호로 구분한다. */
export function LineDiffView({ diff }: { diff: LineDiff }) {
  return (
    <div className="h-full overflow-auto py-3 font-mono text-[12.5px] leading-[1.75]">
      {diff.rows.map((row, i) => (
        <div key={i} data-diff={row.type} className={cn("flex min-w-max", LINE_ROW_CLASS[row.type])}>
          <span aria-hidden className="w-12 shrink-0 select-none pr-2 text-right text-muted">
            {row.type === "del" ? "" : row.newNo}
          </span>
          <span aria-hidden className={cn("w-5 shrink-0 select-none text-center", row.type === "add" ? "text-success" : row.type === "del" ? "text-danger" : "text-muted")}>
            {LINE_SIGN[row.type]}
          </span>
          <span className={cn("whitespace-pre pr-4", row.type === "del" && "line-through decoration-danger/60")}>{row.text || " "}</span>
        </div>
      ))}
    </div>
  );
}

function lineClass(line: string): string {
  if (line.startsWith("+") && !line.startsWith("+++")) return "bg-success-soft text-success";
  if (line.startsWith("-") && !line.startsWith("---")) return "bg-danger-soft text-danger";
  if (line.startsWith("@@")) return "text-accent";
  return "text-muted";
}

function FileSection({ file, defaultOpen }: { file: DiffFile; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="overflow-hidden rounded border border-border">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="group flex w-full items-center gap-2 bg-surface-2 px-2 py-1 text-left"
      >
        <Chevron className="h-3.5 w-3.5 shrink-0 text-faint" />
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-2 group-hover:text-fg group-hover:underline">{file.path || "diff"}</span>
        <span className="shrink-0 font-mono text-[11px] text-success">+{file.additions}</span>
        <span className="shrink-0 font-mono text-[11px] text-danger">−{file.deletions}</span>
      </button>
      {open && (
        <pre className="max-h-80 overflow-auto bg-surface-1 px-2 py-1 font-mono text-xs leading-relaxed">
          {file.body.map((line, i) => (
            <div key={i} className={cn("whitespace-pre-wrap break-words", lineClass(line))}>
              {line || " "}
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}

export function DiffView({ text }: { text: string }) {
  const t = useTranslations("chat");
  const [copied, setCopied] = useState(false);
  const files = parseUnifiedDiff(text);
  if (files.length === 0) return null;
  const additions = files.reduce((s, f) => s + f.additions, 0);
  const deletions = files.reduce((s, f) => s + f.deletions, 0);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), DIFF_COPY_FEEDBACK_RESET_MS);
    } catch { /* clipboard 미허용 환경 — 무시 */ }
  };
  const download = () => {
    // 사용자가 자신의 repo 에 `git apply changes.patch` 로 적용할 수 있는 표준 패치.
    const url = URL.createObjectURL(new Blob([text], { type: "text/x-patch" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "changes.patch";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mt-1 space-y-1">
      <div className="flex items-center gap-2 text-[11px]">
        <span className="text-muted">{t("diff.files", { count: files.length })}</span>
        <span className="font-mono text-success">+{additions}</span>
        <span className="font-mono text-danger">−{deletions}</span>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button" onClick={copy} title={t("diff.copy")}
            className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-muted hover:bg-surface-2"
          >
            {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
            {copied ? t("diff.copied") : t("diff.copy")}
          </button>
          <button
            type="button" onClick={download} title={t("diff.download")}
            className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-muted hover:bg-surface-2"
          >
            <Download className="h-3 w-3" /> .patch
          </button>
        </div>
      </div>
      <div className="space-y-1">
        {files.map((f, i) => (
          <FileSection key={i} file={f} defaultOpen={files.length === 1} />
        ))}
      </div>
    </div>
  );
}
