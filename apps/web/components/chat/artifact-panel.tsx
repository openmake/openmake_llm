"use client";

/**
 * 채팅 아티팩트 패널 — 시안 v2 "03 아티팩트 패널".
 *
 * 머리 두 줄: 1줄 = 종류 아이콘 · 제목 · 버전 메뉴 · 전체 화면 · 내보내기 메뉴 · 공유 · 닫기,
 *            2줄 = 미리보기 · 코드(· markdown 이면 문서) 탭 + 복사 · 댓글.
 * 본문은 둥근 보기 칸 하나이고 댓글은 칸 오른쪽 레일(좁으면 아래)로 연다. 맨 아래 상태 줄은 지금 알 수 있는 것만 적는다.
 *
 * 지키는 동작(시험이 고정한다):
 *  - 버전 목록·본문 응답의 경쟁 조건 — 대상(세션·아티팩트·열림)이 바뀌면 진행 중 요청을 취소하고 오래된 응답은 버린다.
 *  - 답변이 끝나면(isGenerating true→false) 버전 목록을 다시 읽는다(같은 id 의 새 버전은 done 전에 저장된다).
 *  - 미리보기는 ArtifactFrame(셸 `/artifact-frame.html` + sandbox iframe + MessagePort) — 안쪽에 손대지 않는다.
 *  - 첫 aside 의 --panel-w(저장 폭, 부모 행 폭으로 클램프).
 * 좁은 화면(lg 아래)에서 패널은 화면 전체 덮개라 useFocusTrap 으로 초점을 가두고 Esc 로 닫는다.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Check,
  ChevronDown,
  CloudOff,
  Code2,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileText,
  GitCompare,
  Loader2,
  Lock,
  Maximize2,
  MessageSquare,
  Minimize2,
  Share2,
  ShieldAlert,
  Square,
  Table2,
  WrapText,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { isArtifactInterrupted, useAppStore } from "@/lib/store";
import { requestGenerationStop } from "@/lib/generation-stop";
import { isoOf, useDateFormat } from "@/lib/date-format";
import type { Artifact } from "@/lib/store";
import { ApiClient, ApiError } from "@/lib/api-client";
import type { ApiSuccess } from "@openmake/shared-types";
import { isPreviewBlank, previewKindFor } from "@/lib/artifact-render";
import { appendAnonSessionId } from "@/lib/anon-session";
import { artifactFileName, downloadArtifact } from "@/lib/artifact-download";
import { useFocusTrap } from "@/components/ui/primitives";
import { ArtifactShareModal } from "./artifact-share-modal";
import { ArtifactComments } from "./artifact-comments";
import { ArtifactBody, countLines, type ArtifactView } from "./artifact-body";
import { ArtifactMenu, type ArtifactMenuEntry } from "./artifact-menu";
import { diffLines, LineDiffView, type LineDiff } from "./diff-view";
import { cn } from "@/lib/utils";
import { COPY_FEEDBACK_RESET_MS } from "@/lib/constants/ui-limits";

// 갤러리 상세 모달·시험이 패널 모듈에서 본문 렌더를 가져간다.
export { ArtifactBody } from "./artifact-body";

type ExportFormat = "pdf" | "docx" | "xlsx";
/** 서버 변환 포맷(kind 별) — 서버 exportByFormat 규칙과 짝. docx·xlsx 는 보고서(source_data) 가 아니면 서버가 409. */
const EXPORT_FORMATS_BY_KIND: Record<string, ExportFormat[]> = { html: ["pdf", "docx", "xlsx"], csv: ["xlsx"] };
/** 보고서 아티팩트만 되는 포맷 — 메뉴에 미리 적어 409 를 덜 만나게 한다. */
const REPORT_ONLY_FORMATS: Record<string, ExportFormat[]> = { html: ["docx", "xlsx"] };
const EXPORT_LABEL_KEY: Record<ExportFormat, "exportPdf" | "exportDocx" | "exportXlsx"> = { pdf: "exportPdf", docx: "exportDocx", xlsx: "exportXlsx" };

// ── 패널 폭 ── 고정 폭 대신 드래그로 조절, localStorage 영속.
const PANEL_MIN = 360;
const PANEL_DEFAULT = 560;
const PANEL_STORAGE_KEY = "omk_artifact_panel_w";
/** 패널이 열려도 채팅 칸에 남기는 최소 폭(px). */
const CHAT_MIN_W = 400;
/** 댓글 레일을 열면 패널을 이만큼 넓힌다(시안 560 → 680). 레일 폭은 240 — 넓힌 폭이 보기 칸 600 이상이면 오른쪽, 아니면 아래. */
const RAIL_EXTRA_W = 120;
/** 패널이 화면 전체 덮개가 되는 경계(Tailwind lg) — 이 위에선 채팅 옆 분할. */
const WIDE_QUERY = "(min-width: 64rem)";

/** 영속 아티팩트 행(REST) → store Artifact 매핑. */
interface PersistedArtifact {
  artifact_id: string;
  kind: string;
  title: string | null;
  language: string | null;
  content: string;
}

/** 버전 목록 한 행 — 서버는 행 전체를 주지만 패널은 번호와 저장 시각만 쓴다(시각은 없을 수도 있다). */
interface VersionRow {
  version: number;
  created_at?: string;
}

/** 이전 판 비교 상태 — 이전 판 본문을 읽는 중·실패·준비됨. 비교 결과는 지금 본문과 매번 다시 계산한다. */
type DiffState =
  | { from: number; status: "loading" | "failed" }
  | { from: number; status: "ready"; content: string };

/** 종류별 탭 — 미리보기가 있는 것은 미리보기·코드, markdown 은 문서 탭을 더한다. 나머지는 코드 하나. */
function tabsFor(kind: string, lang: string | null): ArtifactView[] {
  if (previewKindFor(kind, lang)) return ["preview", "code"];
  if (kind === "markdown") return ["preview", "code", "doc"];
  if (kind === "csv") return ["preview", "code"];
  return ["code"];
}

const TAB_ICON: Record<ArtifactView, typeof Eye> = { preview: Eye, code: Code2, doc: FileText };
const TAB_LABEL_KEY: Record<ArtifactView, "tabPreview" | "tabCode" | "tabDoc"> = { preview: "tabPreview", code: "tabCode", doc: "tabDoc" };

function subscribeWide(onChange: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
function readWide() {
  return typeof window === "undefined" || typeof window.matchMedia !== "function" || window.matchMedia(WIDE_QUERY).matches;
}

const ICON_BTN =
  "grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-50 pointer-coarse:h-11 pointer-coarse:w-11";
const TEXT_BTN =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] text-fg-2 transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-50 pointer-coarse:min-h-11";
/** 탭 줄 오른쪽 단추(줄바꿈 · 복사 · 댓글) — 시안 .x-pbar ghost sm 높이 26 · 좌우 10. 터치는 44(아이콘만일 때 폭도) */
const BAR_BTN =
  "inline-flex h-[26px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[13px] text-fg-2 transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11";

function DiffCounts({ diff }: { diff: LineDiff }) {
  const t = useTranslations("artifacts.panel");
  return (
    <span className="inline-flex items-center gap-1.5 font-mono">
      <span aria-hidden className="text-success">+{diff.additions}</span>
      <span aria-hidden className="text-danger">−{diff.deletions}</span>
      <span className="sr-only">
        {t("additions", { count: diff.additions })}, {t("deletions", { count: diff.deletions })}
      </span>
    </span>
  );
}

export function ArtifactPanel() {
  const t = useTranslations("artifacts");
  // 줄바꿈 토글 이름은 답 본문 코드 블록과 같은 글자를 쓴다
  const tCode = useTranslations("chat.citation.codeBlock");
  // 시트 머리 "중단"은 입력창 중단 단추와 같은 이름
  const tComposer = useTranslations("composer");
  const date = useDateFormat();
  const artifacts = useAppStore((s) => s.artifacts);
  const activeArtifactId = useAppStore((s) => s.activeArtifactId);
  const open = useAppStore((s) => s.artifactPanelOpen);
  const currentSessionId = useAppStore((s) => s.currentSessionId);
  const isGenerating = useAppStore((s) => s.isGenerating);
  const setActiveArtifact = useAppStore((s) => s.setActiveArtifact);
  const setArtifactPanelOpen = useAppStore((s) => s.setArtifactPanelOpen);
  const setArtifacts = useAppStore((s) => s.setArtifacts);

  const titleId = useId();
  const tabIdBase = useId();
  const [tab, setTab] = useState<ArtifactView>("preview");
  // 사용자가 탭을 직접 고른 아티팩트 id — 그 아티팩트에서는 빈 미리보기라도 고른 탭을 바꾸지 않는다
  const [tabPickedFor, setTabPickedFor] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
  // 코드 탭 긴 줄 꺾기 — 기본 끔(답 본문 코드 블록의 줄바꿈 토글과 같다)
  const [wrap, setWrap] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentCount, setCommentCount] = useState<{ id: string; count: number } | null>(null);
  // 미리보기 셸 CSP 에 막힌 외부 자원 호스트(걸러 낸 글자, 표시 전용) — 새 문서를 띄울 때 ArtifactFrame 이 비운다
  const [blockedHosts, setBlockedHosts] = useState<string[]>([]);
  // pdf/docx 서버 변환 상태 (P1 Phase 3) — busy 중 중복 실행 차단, 실패 메시지는 머리 밑 1줄.
  const [exportBusy, setExportBusy] = useState<ExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  // 버전 메뉴 — 활성 artifact 의 전체 버전 + 표시중 버전 override.
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [versionsAt, setVersionsAt] = useState<number | null>(null);
  const [override, setOverride] = useState<{ version: number; artifact: Artifact } | null>(null);
  const [diff, setDiff] = useState<DiffState | null>(null);
  const versionBodyRequest = useRef<AbortController | null>(null);
  const diffRequest = useRef<AbortController | null>(null);

  const isWide = useSyncExternalStore(subscribeWide, readWide, () => true);
  const active = artifacts.find((a) => a.id === activeArtifactId) ?? artifacts[artifacts.length - 1];
  // 서버에 그 본문이 있는지 — 생성 중이거나 아직 저장되지 않았으면(done 없이 끝난 답 · 아직 흐르는 답) 서버가 필요한 동작
  // (내보내기 변환 · 공유 · 댓글 · 버전)을 감춘다. 미리보기 · 코드 · 복사 · 원본 내려받기는 받은 본문으로 된다.
  const serverBacked = !!active && !active.streaming && !active.unsaved;
  // 끊겨 저장되지 않은 것 — 단추가 왜 없는지 한 줄로 알린다(지금 흐르는 답의 것은 아직 받는 중이라 알리지 않는다)
  const interrupted = useAppStore((s) => isArtifactInterrupted(s, s.artifacts.find((a) => a.id === s.activeArtifactId) ?? s.artifacts[s.artifacts.length - 1]));
  const visible = open && !!active;
  const closePanel = useCallback(() => setArtifactPanelOpen(false), [setArtifactPanelOpen]);
  // 좁은 화면의 전체 덮개 — 초점을 가두고 Esc 로 닫는다. 넓은 화면의 분할·전체 화면은 채팅과 나란한 영역이라 가두지 않는다.
  const asideRef = useFocusTrap<HTMLElement>(visible && !isWide, closePanel);

  const canComment = !!currentSessionId && !!active && !active.taskId && serverBacked;
  const railExtra = commentsOpen && canComment ? RAIL_EXTRA_W : 0;

  // ── 패널 가로 리사이즈 (데스크톱) ──
  const [panelWidth, setPanelWidth] = useState<number>(PANEL_DEFAULT);
  const draggingRef = useRef(false);

  // 패널 부모 행(채팅 + 패널) 폭 기준으로 채팅 영역 최소 폭 보장 위해 폭 클램프.
  // 패널이 아직 그려지지 않았으면(ref 없음) 창 폭으로 대신한다.
  const clampWidth = useCallback((w: number) => {
    const containerWidth = asideRef.current?.parentElement?.clientWidth || window.innerWidth;
    const maxW = Math.max(PANEL_MIN, containerWidth - CHAT_MIN_W);
    return Math.min(maxW, Math.max(PANEL_MIN, w));
  }, [asideRef]);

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
        // 패널은 화면 우측 → 보이는 폭 = 뷰포트 우측 끝 - 커서 X. 댓글 레일로 넓힌 만큼은 저장 폭에서 뺀다.
        setPanelWidth(clampWidth(window.innerWidth - ev.clientX - railExtra));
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
    [clampWidth, railExtra],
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

  // 마운트 복원은 패널이 닫힌 채(ref 없음) 실행될 수 있다 — 패널이 그려지면 부모 행 폭으로 다시 클램프.
  useEffect(() => {
    if (visible) setPanelWidth((w) => clampWidth(w));
  }, [visible, clampWidth]);

  // 닫히면 전체 화면·비교를 푼다(다시 열면 분할·최신 본문으로).
  useEffect(() => {
    if (open) return;
    setFullscreen(false);
    setDiff(null);
  }, [open]);

  const artifactId = active?.id;
  // Agent Task 산출물은 세션 artifacts 테이블에 없으므로 버전 조회를 생략한다.
  const canLoadVersions = open && !!active && serverBacked && !active.taskId;
  useEffect(() => {
    setOverride(null);
    setVersions([]);
    setDiff(null);
  }, [currentSessionId, artifactId]);

  // 대상 전환이 커밋되면 이전 본문·비교 응답이 상태를 쓰기 전에 취소한다.
  useLayoutEffect(() => () => {
    versionBodyRequest.current?.abort();
    versionBodyRequest.current = null;
    diffRequest.current?.abort();
    diffRequest.current = null;
  }, [currentSessionId, artifactId, open]);

  // 같은 id의 새 버전도 done 전에 저장되므로 답변이 끝나면 목록을 다시 읽는다.
  useEffect(() => {
    if (!currentSessionId || !artifactId || !canLoadVersions || isGenerating) return;
    const controller = new AbortController();
    void ApiClient.get<ApiSuccess<{ versions: VersionRow[] }>>(
      appendAnonSessionId(`/api/sessions/${encodeURIComponent(currentSessionId)}/artifacts/${encodeURIComponent(artifactId)}/versions`),
      { redirectOnUnauthorized: false, signal: controller.signal },
    ).then((res) => {
      if (controller.signal.aborted) return;
      setVersions(res.data?.versions ?? []);
      setVersionsAt(Date.now());
    }).catch(() => {
      /* 미저장·미인증 또는 취소 — 버전 목록 유지 */
    });
    return () => controller.abort();
  }, [currentSessionId, artifactId, canLoadVersions, isGenerating]);

  const stopDiff = () => {
    diffRequest.current?.abort();
    diffRequest.current = null;
    setDiff(null);
  };

  const selectVersion = async (v: number) => {
    if (!currentSessionId || !active) return;
    stopDiff();
    versionBodyRequest.current?.abort();
    const latest = versions.length ? versions[versions.length - 1].version : v;
    if (v === latest) {
      versionBodyRequest.current = null;
      setOverride(null);
      return;
    }
    const controller = new AbortController();
    versionBodyRequest.current = controller;
    try {
      const res = await ApiClient.get<ApiSuccess<{ kind: string; title: string; language: string | null; content: string; version: number }>>(
        appendAnonSessionId(`/api/sessions/${encodeURIComponent(currentSessionId)}/artifacts/${encodeURIComponent(active.id)}/v/${v}`),
        { redirectOnUnauthorized: false, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const d = res.data;
      setOverride({ version: v, artifact: { id: active.id, kind: d.kind, title: d.title, lang: d.language, content: d.content } });
    } catch {
      /* noop */
    } finally {
      if (versionBodyRequest.current === controller) versionBodyRequest.current = null;
    }
  };

  // 이전 판과 바뀐 줄 — 이전 판 본문은 같은 경로(/v/N)로 읽고, 대상이 바뀌면 위 layout effect 가 취소한다.
  const compareWith = async (from: number) => {
    if (!currentSessionId || !active) return;
    diffRequest.current?.abort();
    const controller = new AbortController();
    diffRequest.current = controller;
    setDiff({ from, status: "loading" });
    setTab("code");
    try {
      const res = await ApiClient.get<ApiSuccess<{ content: string }>>(
        appendAnonSessionId(`/api/sessions/${encodeURIComponent(currentSessionId)}/artifacts/${encodeURIComponent(active.id)}/v/${from}`),
        { redirectOnUnauthorized: false, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setDiff({ from, status: "ready", content: res.data?.content ?? "" });
    } catch {
      if (!controller.signal.aborted) setDiff({ from, status: "failed" });
    } finally {
      if (diffRequest.current === controller) diffRequest.current = null;
    }
  };

  // 표시 대상 — 버전 override 가 있으면 그 버전, 없으면 최신(store). 저장되지 않은 본문은 받은 그대로만 보인다.
  const shown = active?.unsaved ? active : override?.artifact ?? active;
  const shownContent = shown?.content ?? "";
  const diffBase = diff?.status === "ready" ? diff.content : null;
  const diffResult = useMemo(() => (diffBase === null ? null : diffLines(diffBase, shownContent)), [diffBase, shownContent]);

  if (!open || !active || !shown) return null;

  const latestVersion = versions.length ? versions[versions.length - 1].version : null;
  const shownVersion = override?.version ?? latestVersion;
  const shownIndex = versions.findIndex((v) => v.version === shownVersion);
  const prevVersion = shownIndex > 0 ? versions[shownIndex - 1].version : null;
  const canShare = !!currentSessionId && serverBacked;
  const visibleCommentCount = commentCount?.id === active.id ? commentCount.count : null;

  const tabs = tabsFor(shown.kind, shown.lang);
  // 본문이 오기 전에 끊긴 아티팩트처럼 미리보기에 그릴 것이 없으면 코드 탭을 먼저 연다(사용자가 탭을 고른 뒤에는 그대로)
  const previewBlank = !active.streaming && tabs.includes("preview") && isPreviewBlank(shown.kind, shown.lang, shown.content);
  const effectiveTab: ArtifactView = active.streaming
    ? "code"
    : previewBlank && tabPickedFor !== active.id
      ? "code"
      : tabs.includes(tab) ? tab : tabs[0];
  const pickTab = (next: ArtifactView) => {
    setTab(next);
    setTabPickedFor(active.id);
  };
  const previewKind = previewKindFor(shown.kind, shown.lang);
  const fileName = artifactFileName({ title: shown.title, kind: shown.kind, lang: shown.lang });
  const fileExt = fileName.slice(fileName.lastIndexOf(".") + 1);
  const lineCount = countLines(shown.content);
  const showDiff = effectiveTab === "code" && diff !== null;

  const versionTime = (row: VersionRow | undefined) => {
    if (!row?.created_at || versionsAt === null) return null;
    const at = Date.parse(row.created_at);
    // 시안 "v3 · 방금" · "v2 · 4분 전" — 형식은 lib/date-format 한 곳
    return Number.isFinite(at) ? date.relative(at, new Date(versionsAt)) : null;
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shown.content);
      setCopied(true);
      setTimeout(() => setCopied(false), COPY_FEEDBACK_RESET_MS);
    } catch {
      /* clipboard 불가 무시 */
    }
  };

  // 서버 변환 export — 영속 세션(채팅) 또는 task 산출물일 때 kind 별 포맷(html: pdf/docx/xlsx — docx·xlsx 는 보고서만, csv: xlsx).
  const exportFormats = EXPORT_FORMATS_BY_KIND[shown.kind] ?? [];
  const reportOnly = REPORT_ONLY_FORMATS[shown.kind] ?? [];
  const canExport = (!!currentSessionId || !!active.taskId) && serverBacked && exportFormats.length > 0;
  const runExport = async (target: ExportFormat) => {
    if ((!currentSessionId && !active.taskId) || exportBusy) return;
    setExportBusy(target);
    setExportError(null);
    try {
      const { downloadExportedArtifact } = await import("@/lib/artifact-download");
      await downloadExportedArtifact({
        ...(active.taskId ? { taskId: active.taskId } : { sessionId: currentSessionId ?? "" }),
        artifactId: active.id, format: target, title: shown.title,
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setExportError(t(target === "xlsx" ? "exportNoSourceXlsx" : "exportNoSource"));
      else if (e instanceof ApiError && e.status === 429) setExportError(t("exportRateLimited"));
      else if (e instanceof ApiError && e.status === 503) setExportError(t("exportDisabled"));
      else setExportError(t("exportFailed"));
    } finally {
      setExportBusy(null);
    }
  };

  const exportEntries: ArtifactMenuEntry[] = [
    { type: "heading", key: "heading", label: t("panel.exportLabel") },
    ...(canExport
      ? exportFormats.map((target): ArtifactMenuEntry => ({
          type: "item",
          key: target,
          value: target,
          label: t(EXPORT_LABEL_KEY[target]),
          icon: target === "xlsx" ? <Table2 className="h-4 w-4" /> : <FileText className="h-4 w-4" />,
          hint: exportBusy === target
            ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            : reportOnly.includes(target) ? t("panel.reportOnly") : undefined,
          disabled: exportBusy !== null,
          onSelect: () => void runExport(target),
        }))
      : []),
    ...(canExport ? [{ type: "separator", key: "sep" } as const] : []),
    {
      type: "item",
      key: "download",
      value: "download",
      label: t("panel.downloadFile", { ext: fileExt }),
      icon: <Download className="h-4 w-4" />,
      onSelect: () => downloadArtifact({ title: shown.title, kind: shown.kind, lang: shown.lang, content: shown.content }),
    },
    {
      type: "item",
      key: "copy",
      value: "copy",
      label: t("panel.copyContent"),
      icon: <Copy className="h-4 w-4" />,
      onSelect: () => void copy(),
    },
  ];

  const versionEntries: ArtifactMenuEntry[] = [
    { type: "heading", key: "heading", label: t("panel.versionHeading") },
    // 최신이 위 — 시안 .x-ver 메뉴(v3 → v1). versions 는 오래된 순이라 뒤집어 보인다.
    ...[...versions].reverse().map((row): ArtifactMenuEntry => ({
      type: "item",
      key: `v${row.version}`,
      value: String(row.version),
      label: `v${row.version}`,
      hint: [row.version === latestVersion ? t("latest") : null, versionTime(row)].filter(Boolean).join(" · ") || undefined,
      checked: row.version === shownVersion,
      onSelect: () => void selectVersion(row.version),
    })),
    ...(prevVersion !== null
      ? [
          { type: "separator", key: "sep" } as const,
          diff
            ? {
                type: "item" as const,
                key: "hide-diff",
                value: "hide-diff",
                label: t("panel.hideDiff"),
                icon: <GitCompare className="h-4 w-4" />,
                hint: diffResult ? <DiffCounts diff={diffResult} /> : undefined,
                onSelect: stopDiff,
              }
            : {
                type: "item" as const,
                key: "compare",
                value: "compare",
                label: t("panel.compare", { version: prevVersion }),
                icon: <GitCompare className="h-4 w-4" />,
                onSelect: () => void compareWith(prevVersion),
              },
        ]
      : []),
  ];

  const shownTime = versionTime(versions[shownIndex]);
  const onTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const enabled = tabs.filter((v) => !active.streaming || v === "code");
    const index = enabled.indexOf(effectiveTab);
    const keyMove: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: enabled.length - 1 };
    if (!(e.key in keyMove) || enabled.length === 0) return;
    e.preventDefault();
    const next = enabled[(keyMove[e.key] + enabled.length) % enabled.length];
    pickTab(next);
    document.getElementById(`${tabIdBase}-${next}`)?.focus();
  };

  return (
    <aside
      ref={asideRef}
      aria-labelledby={titleId}
      role={isWide ? undefined : "dialog"}
      aria-modal={isWide ? undefined : true}
      data-fullscreen={fullscreen || undefined}
      style={{
        ["--panel-w" as string]: `${panelWidth}px`,
        ["--panel-extra" as string]: `${railExtra}px`,
        ["--chat-min" as string]: `${CHAT_MIN_W}px`,
      }}
      onKeyDown={(e) => {
        // 넓은 화면의 전체 화면은 Esc 로 분할에 돌아간다(좁은 화면의 Esc 는 focus trap 이 패널을 닫는다).
        if (e.key === "Escape" && fullscreen && isWide) {
          e.stopPropagation();
          setFullscreen(false);
        }
      }}
      className={cn(
        "fixed inset-0 z-40 flex w-full flex-col bg-app",
        // 넓은 화면 전체 화면은 패널 행(page.tsx — 머리줄 아래)을 채운다. 머리줄은 화면 폭 그대로 남는다(시안 artifact 전체 화면).
        fullscreen
          ? "lg:absolute lg:inset-0 lg:z-30 lg:w-auto"
          : "lg:relative lg:inset-auto lg:z-auto lg:w-[calc(var(--panel-w)+var(--panel-extra))] lg:max-w-[calc(100%-var(--chat-min))] lg:border-l lg:border-border",
      )}
    >
      {/* 가로 리사이즈 핸들 — 데스크톱 분할에서만. 패널 좌측 가장자리를 드래그. */}
      {!fullscreen && (
        <div
          onMouseDown={startResize}
          onDoubleClick={() => setPanelWidth(clampWidth(PANEL_DEFAULT))}
          role="separator"
          aria-orientation="vertical"
          aria-label={t("resize")}
          title={t("resize")}
          className="absolute left-0 top-0 z-20 hidden h-full w-1.5 cursor-col-resize bg-transparent transition-colors hover:bg-accent/40 lg:block"
        />
      )}

      {/* 1줄 — 제목 · 버전 · 주 동작 */}
      <div className="flex h-13 shrink-0 items-center gap-2 pl-3 pr-2.5 lg:pl-4">
        <button type="button" onClick={closePanel} aria-label={t("closePanel")} className={cn(ICON_BTN, "lg:hidden")}>
          <ChevronDown className="h-5 w-5" />
        </button>
        {/* 종류 아이콘 26 · 모서리 8 · 아이콘 15 — 시안 .x-ph .ti .k */}
        <span aria-hidden className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[var(--radius-element)] bg-surface-3 text-fg-2">
          <FileCode2 className="h-[15px] w-[15px]" />
        </span>
        <h2 id={titleId} className="min-w-0 truncate font-sans text-sm font-medium tracking-normal text-fg">
          {shown.title}
        </h2>
        {active.streaming ? (
          <span className="inline-flex h-[26px] shrink-0 items-center gap-[5px] rounded-[var(--radius-element)] px-2 text-[13px] text-fg-2 ring-1 ring-inset ring-border">
            <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
            {t("generating")}
          </span>
        ) : active.unsaved ? null : versions.length > 1 && shownVersion != null ? (
          <ArtifactMenu
            testId="artifact-version-menu"
            value={String(shownVersion)}
            menuLabel={t("panel.versionHeading")}
            align="start"
            entries={versionEntries}
            // 버전 칩 — 시안 .x-ver 높이 26 · 모서리 8 · 사이 5 · 13px(터치 44). 글자를 꺾지 않아 메뉴 감싸개가 칩 폭 밑으로
            // 줄지 않는다(줄면 칩이 감싸개 밖으로 넘쳐 옆 단추를 덮는다) — 모자란 폭은 제목이 말줄임으로 낸다
            triggerClassName="inline-flex h-[26px] shrink-0 items-center gap-[5px] whitespace-nowrap rounded-[var(--radius-element)] px-2 text-[13px] text-fg-2 ring-1 ring-inset ring-border transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent pointer-coarse:min-h-11"
            trigger={
              <>
                <span className="sr-only">{t("versionSelect")}: </span>
                <span>v{shownVersion}</span>
                {/* 좁은 화면 시트에서도 "v2 · 3분 전" — 시안 모바일 머리(.x-ver). 360 보다 좁은 화면은 제목 자리를 위해 시각을 뺀다 */}
                {shownTime && (
                  <span className="text-muted max-[359px]:hidden">
                    · <time dateTime={isoOf(versions[shownIndex]?.created_at)} title={date.full(versions[shownIndex]?.created_at)}>{shownTime}</time>
                  </span>
                )}
                <ChevronDown aria-hidden className="h-[13px] w-[13px] text-muted" />
              </>
            }
          />
        ) : shownVersion != null ? (
          <span className="inline-flex h-[26px] shrink-0 items-center rounded-[var(--radius-element)] px-2 text-[13px] text-fg-2 ring-1 ring-inset ring-border">
            v{shownVersion}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {/*
            좁은 화면 시트는 화면을 덮어 입력창의 "중단"을 가린다 — 답을 만드는 동안 시트 머리에 같은 동작 · 같은 이름의 단추(44)를 둔다.
            시트를 저절로 여는 동작은 그대로다. 넓은 화면(분할 패널)은 입력창이 보이므로 그리지 않는다.
          */}
          {!isWide && isGenerating && (
            <button
              type="button"
              onClick={requestGenerationStop}
              aria-label={tComposer("stop")}
              data-testid="artifact-sheet-stop"
              className="mr-1 grid h-11 w-11 shrink-0 place-items-center rounded-full bg-fg text-surface transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent lg:hidden"
            >
              <Square aria-hidden className="h-3.5 w-3.5 fill-current" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setFullscreen((v) => !v)}
            aria-label={t("panel.fullscreen")}
            aria-pressed={fullscreen}
            title={fullscreen ? t("panel.splitView") : t("panel.fullscreen")}
            className={cn(ICON_BTN, "hidden lg:grid")}
          >
            {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
          <ArtifactMenu
            testId="artifact-export-menu"
            menuLabel={t("panel.exportLabel")}
            entries={exportEntries}
            triggerClassName={TEXT_BTN}
            trigger={
              <>
                {exportBusy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Download aria-hidden className="h-4 w-4" />}
                <span className="sr-only sm:not-sr-only">{t("panel.exportLabel")}</span>
              </>
            }
          />
          {canShare && (
            <button type="button" onClick={() => setShareOpen(true)} aria-label={t("shareLabel")} className={ICON_BTN}>
              <Share2 className="h-4 w-4" />
            </button>
          )}
          <button type="button" onClick={closePanel} aria-label={t("closePanel")} className={cn(ICON_BTN, "hidden lg:grid")}>
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 2줄 — 탭 + 복사 · 댓글 */}
      {/* 탭 줄 — 좁으면(패널 최소 360 · 모바일) 오른쪽 단추 글자를 감추고 아이콘만 남긴다(이름은 화면 낭독기용으로 남음).
          안쪽 폭 기준 25rem 아래 줄바꿈(모두 글자면 탭 160 + 단추 약 230), 23rem 아래 복사 · 댓글(390 화면 안쪽 368 은 글자 유지).
          그래도 모자라면(320) 단추 묶음이 다음 줄로 — 탭 글자를 꺾지 않는다 */}
      <div className="@container flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 pb-2.5 pl-3 pr-2.5 lg:pl-4">
        <div
          role="tablist"
          aria-label={t("panel.tabsLabel")}
          onKeyDown={onTabKeyDown}
          className="inline-flex gap-0.5 rounded-[10px] bg-surface-2 p-[3px]"
        >
          {tabs.map((value) => {
            const Icon = TAB_ICON[value];
            const selected = value === effectiveTab;
            return (
              <button
                key={value}
                id={`${tabIdBase}-${value}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${tabIdBase}-panel`}
                tabIndex={selected ? 0 : -1}
                disabled={!!active.streaming && value !== "code"}
                onClick={() => pickTab(value)}
                className={cn(
                  "inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-50 pointer-coarse:min-h-11",
                  selected
                    ? "bg-surface text-fg shadow-1 ring-1 ring-border"
                    : "text-muted hover:text-fg",
                )}
              >
                <Icon aria-hidden className="h-3.5 w-3.5" />
                {t(`panel.${TAB_LABEL_KEY[value]}`)}
              </button>
            );
          })}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {effectiveTab === "code" && !showDiff && (
            <button
              type="button"
              onClick={() => setWrap((v) => !v)}
              aria-pressed={wrap}
              className={cn(BAR_BTN, wrap && "text-accent hover:text-accent")}
            >
              <WrapText aria-hidden className="h-3.5 w-3.5" />
              <span className="@max-[25rem]:sr-only">{tCode("wrap")}</span>
            </button>
          )}
          {effectiveTab === "code" && (
            <button type="button" onClick={copy} className={BAR_BTN}>
              {copied ? <Check aria-hidden className="h-3.5 w-3.5 text-accent" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
              <span className="@max-[23rem]:sr-only">{copied ? t("panel.copied") : t("copy")}</span>
            </button>
          )}
          {canComment && (
            <button
              type="button"
              onClick={() => setCommentsOpen((v) => !v)}
              aria-pressed={commentsOpen}
              className={cn(BAR_BTN, commentsOpen && "bg-accent-soft text-accent ring-1 ring-inset ring-accent hover:bg-accent-soft hover:text-accent")}
            >
              <MessageSquare aria-hidden className="h-3.5 w-3.5" />
              <span className="@max-[23rem]:sr-only">{t("comments.toggle")}</span>
              {visibleCommentCount ? <span className="font-mono text-xs">{visibleCommentCount}</span> : null}
            </button>
          )}
        </div>
      </div>

      {interrupted && (
        <p data-testid="artifact-unsaved-notice" className="mx-2.5 mb-2 flex items-center gap-1.5 px-1 text-xs text-muted">
          <CloudOff aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <span>{t("panel.unsavedNotice")}</span>
        </p>
      )}

      {exportError && (
        <div className="mx-2.5 mb-2 rounded-md bg-danger-soft px-3 py-1.5 text-xs text-danger" role="alert">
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
        <div role="group" aria-label={t("panel.switcher")} className="flex shrink-0 gap-1 overflow-x-auto px-2.5 pb-2">
          {artifacts.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setActiveArtifact(a.id)}
              aria-pressed={a.id === active.id}
              className={cn(
                "max-w-48 shrink-0 truncate rounded-md px-2 py-1 text-xs transition-colors pointer-coarse:min-h-11",
                a.id === active.id ? "bg-accent text-accent-fg" : "text-muted hover:bg-surface-3 hover:text-fg",
              )}
            >
              {a.title}
            </button>
          ))}
        </div>
      )}

      {/* 보기 칸 — 본문 + 댓글 레일. 레일 위치는 칸 폭(container query)으로 정한다(aside 에 걸면 공유 모달의 fixed 가 갇힌다). */}
      {/* 보기 칸 아래 10 · 바닥 줄 12px(아래 10) — 시안 .x-pview margin 0 10 10 · .x-pfoot */}
      <div className="@container relative mx-2.5 mb-2.5 flex min-h-0 flex-1 overflow-hidden rounded-lg border border-border bg-surface">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col @min-[600px]:flex-row">
          <div
            role="tabpanel"
            id={`${tabIdBase}-panel`}
            aria-labelledby={`${tabIdBase}-${effectiveTab}`}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {showDiff && diff && (
              <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-surface-2 px-3 py-1.5 text-xs text-fg-2">
                <GitCompare aria-hidden className="h-3.5 w-3.5 text-muted" />
                <span className="font-mono">{t("panel.diffSummary", { from: diff.from, to: shownVersion ?? diff.from })}</span>
                {diff.status === "loading" && <span className="text-muted">{t("panel.diffLoading", { version: diff.from })}</span>}
                {diff.status === "failed" && <span className="text-danger">{t("panel.diffFailed")}</span>}
                {diffResult && <DiffCounts diff={diffResult} />}
                {diffResult && diffResult.additions + diffResult.deletions === 0 && <span className="text-muted">{t("panel.diffNone")}</span>}
                {diffResult?.approximate && <span className="text-muted">{t("panel.diffApprox")}</span>}
                <button type="button" onClick={stopDiff} className="ml-auto rounded px-1.5 py-0.5 text-muted hover:bg-surface-3 hover:text-fg pointer-coarse:min-h-11">
                  {t("panel.hideDiff")}
                </button>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-hidden">
              {showDiff ? (
                diffResult ? <LineDiffView diff={diffResult} /> : null
              ) : (
                <ArtifactBody
                  artifact={shown}
                  view={effectiveTab}
                  sessionId={active.unsaved ? null : currentSessionId}
                  version={shownVersion}
                  wrap={wrap}
                  onBlockedHostsChange={setBlockedHosts}
                />
              )}
            </div>
          </div>
          {commentsOpen && canComment && currentSessionId && (
            <section
              aria-label={t("comments.toggle")}
              className="flex h-[45%] min-h-[180px] shrink-0 flex-col border-t border-border @min-[600px]:h-auto @min-[600px]:min-h-0 @min-[600px]:w-60 @min-[600px]:border-l @min-[600px]:border-t-0"
            >
              <ArtifactComments
                sessionId={currentSessionId}
                artifactId={active.id}
                title={shown.title}
                onCountChange={(count) => setCommentCount({ id: active.id, count })}
              />
            </section>
          )}
        </div>
      </div>

      {/* 상태 줄 — 지금 알 수 있는 것만: 샌드박스 미리보기 여부(외부 연결 차단 · 막힌 외부 자원 수) · 파일 이름 · 줄 수 · 비교 결과 */}
      <div className="flex shrink-0 items-center gap-2 px-4 pb-2.5 text-xs leading-[1.45] text-muted">
        {effectiveTab === "preview" && previewKind && (
          <span data-testid="artifact-sandbox-note" title={t("panel.sandbox")} className="inline-flex min-w-0 items-center gap-1.5">
            <Lock aria-hidden className="h-[13px] w-[13px] shrink-0" />
            <span className="truncate">{t("panel.sandbox")}</span>
          </span>
        )}
        {/* 막힌 호스트는 셸이 알린 값을 걸러 낸 글자 — 표시에만 쓴다(아티팩트 스크립트가 흉내 낼 수 있다) */}
        {effectiveTab === "preview" && previewKind && blockedHosts.length > 0 && (
          <span
            role="status"
            data-testid="artifact-blocked-hosts"
            title={blockedHosts.join(", ")}
            className="inline-flex shrink-0 items-center gap-1 text-warn"
          >
            <ShieldAlert aria-hidden className="h-[13px] w-[13px]" />
            {t("panel.blockedExternal", { count: blockedHosts.length })}
            <span className="sr-only">: {blockedHosts.join(", ")}</span>
          </span>
        )}
        <span className="ml-auto flex min-w-0 items-center gap-2">
          {showDiff && diffResult && <DiffCounts diff={diffResult} />}
          <span className="truncate font-mono">{fileName}</span>
          <span className="shrink-0">· {t("panel.lines", { count: lineCount })}</span>
        </span>
      </div>
    </aside>
  );
}
