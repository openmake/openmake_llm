/**
 * 에이전트 작업 화면(목록 `/agent-tasks` · 상세 `/agent-tasks/<id>`)이 함께 쓰는 서버 응답 타입과 표시 규칙.
 *
 * 응답은 백엔드 `toPublicTask`(snake_case, `...rest` 를 그대로 싣는다)와 상세 라우트의 `{ task, steps }` 다.
 * 여기 없는 값(단계별 소요 시간·일시 정지 등)은 서버가 주지 않으므로 화면도 그리지 않는다.
 */
import type { useTranslations } from "next-intl";
import type { AgentTaskIsolation, AgentTaskStepDenial, ApiSuccess } from "@openmake/shared-types";
import { failureLabelKey } from "@/lib/agent-task-failure";
import { formatStamp } from "@/lib/date-format";

export type ApiTaskStatus = "pending" | "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
/** 목록의 큰 묶음 — paused 는 진행 중으로, 실패·취소는 종료로 접는다(배지 색은 원래 상태로 나눈다). */
export type TaskStatus = "running" | "completed" | "pending";

export type PlanStepStatus = "not_started" | "in_progress" | "completed" | "blocked";
export interface PlanStep {
  text: string;
  status: PlanStepStatus;
  note?: string;
  /** 완료 기준(Execution Graph 증분 4) — 모델이 적은 검증 조건. */
  doneWhen?: string;
  /** 선행 노드 번호(1-based). */
  after?: number[];
}

export interface ApiAgentTask {
  id: string;
  /** 추론 수준(184) */
  thinking_level?: string | null;
  goal: string;
  status: ApiTaskStatus;
  progress?: number;
  current_turn?: number;
  max_turns?: number;
  model?: string;
  created_at?: string;
  completed_at?: string;
  resumable?: boolean;
  plan?: PlanStep[] | null;
  /** 계획 낙관적 잠금 버전(139) */
  plan_version?: number;
  /** 분기 원천(141) */
  forked_from_task_id?: string | null;
  forked_from_turn?: number | null;
  total_tokens?: number | null;
  cached_prompt_tokens?: number | null;
  cache_reported_prompt_tokens?: number | null;
  /** Cowork D2: 실행 백엔드 — 'local' 이면 데스크톱 브리지 폴더에서 실행됨 */
  executor?: "sandbox" | "local";
  /** 폴더 선택(102) — 연결 루트 기준 실행 폴더 (folder_rel 컬럼) */
  folder_rel?: string | null;
  /** 로컬 실행 worktree 격리 상태(200) — NULL 은 해당 없음 */
  isolation?: AgentTaskIsolation | null;
  /** 시작 요청의 승인 정책(183) — all | high-risk | none, NULL 은 지정 없음 */
  approval_policy?: string | null;
  /** 실제로 적용되는 승인 정책(시안 v2 AG3) — 저장값이 있으면 그것, 없으면 시작된 작업의 실행기 기본값. 시작 전이면 오지 않는다 */
  effective_approval_policy?: string | null;
  /** 대기열 순번(1 부터) — 대기 중일 때만 */
  queuePosition?: number;
  /** 멈춘 작업이 기다리는 것 — device_wait(로컬 기기 연결) · hitl_parked(사용자 답) · model_wait(모델 서버 응답) · browser_takeover. 멈춘 작업에만 온다 */
  waitReason?: string;
  /** 실패 사유 (toPublicTask 가 노출하는 error 컬럼) */
  error?: string;
  /** 실패 분류 (failure_class 컬럼, 7종) */
  failure_class?: string | null;
  /** 최종 답변 본문 — toPublicTask 가 ...rest 로 그대로 노출한다(취소 작업은 null). */
  result?: string | null;
  /** 소유자 (toPublicTask 가 user_id 그대로 노출 — admin viewAll 에서 소유자 뱃지용) */
  user_id?: string | number;
  /** 큐 우선순위(131) — 예약 -1, 기본 0, 관리자 지정 >0 */
  priority?: number;
  /** 장기 실행 체인 — 체인이 아닌 작업은 모두 null */
  chain_root_task_id?: string | null;
  continued_from_task_id?: string | null;
  continued_by_task_id?: string | null;
  completion_path?: string | null;
  /** 완료 관문 검증 결과(하네스 V1) — passed · not_run · inconclusive · failed. null 은 미종료·이 값을 남기기 전의 작업 */
  verification_status?: string | null;
  /** 체인 세그먼트 수 — 목록 응답의 체인 루트 행에만 온다(서버 집계) */
  chain_segment_count?: number;
  /** 체인 요약 — 상세 응답에만, 체인 작업일 때만 온다 */
  chain?: {
    rootId: string;
    segmentIndex: number;
    segmentCount: number;
    continuedFrom: string | null;
    continuedBy: string | null;
    activeSegmentId: string | null;
    budget: { usedMs: number; usedTokens: number; segments: number; maxMs: number; maxTokens: number; maxSegments: number };
    cancelled: boolean;
  };
}

export interface ApiTaskStep {
  id: string;
  turn: number;
  type?: string;
  step_type?: string;
  content?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_output?: string;
  /** 스텝 기록 시점의 플랜 단계 인덱스(0-base, 088) — 없으면 플랜 외 구간 */
  plan_step_index?: number | null;
  /** 실행하지 않은 호출의 거절 표지(234) — 거절한 자리가 실은 구조. 없거나 null 이면 거절이 아니다(옛 스텝 포함). */
  denial?: AgentTaskStepDenial | null;
  created_at?: string;
}

export type AgentTasksResponse = ApiSuccess<{ tasks: ApiAgentTask[]; total: number }>;
export type AgentTaskDetailResponse = ApiSuccess<{ task: ApiAgentTask; steps: ApiTaskStep[] }>;
export type TaskFilesResponse = ApiSuccess<{ files: string[] }>;

export type TFn = ReturnType<typeof useTranslations>;

export const TERMINAL_STATUSES: ReadonlySet<ApiTaskStatus> = new Set(["completed", "failed", "cancelled"]);
/** 상세가 주기적으로 다시 읽는 상태 — 끝나지 않은 작업. */
export const ACTIVE_STATUSES: ReadonlySet<ApiTaskStatus> = new Set(["running", "paused", "pending", "queued"]);
/** 취소할 수 있는 상태 — 취소 API(agent-task-cancel.routes)가 받는 것과 같다. */
export const CANCELLABLE_STATUSES: ReadonlySet<ApiTaskStatus> = new Set(["running", "paused", "pending", "queued"]);

export const isTerminal = (s: ApiTaskStatus | undefined): boolean => !!s && TERMINAL_STATUSES.has(s);

export function mapStatus(s: ApiTaskStatus): TaskStatus {
  if (s === "running" || s === "paused") return "running";
  if (s === "completed" || s === "failed" || s === "cancelled") return "completed";
  return "pending";
}

/** 재개 가능한 사유 — resume 버튼과 시각적으로 연결. 실제 재개 가능 여부는 서버의 resumable(체크포인트 유무)로 함께 본다. */
export const RESUMABLE_ERROR_CODES: ReadonlySet<string> = new Set(["max_turns_exhausted", "interrupted", "server restarted", "interrupted_local_device", "recovery_limit"]);

/** 승인 정책 원값 — 표시 문구는 agentTasks.triggers.policies.* */
export const APPROVAL_POLICIES: ReadonlySet<string> = new Set(["all", "high-risk", "none"]);

/** 작업에 보일 승인 정책 — 실제 적용 정책(AG3)이 먼저, 이전 서버면 저장값. 알 수 없는 값이면 null(보이지도 보내지도 않는다). */
export function shownApprovalPolicy(task: Pick<ApiAgentTask, "approval_policy" | "effective_approval_policy">): string | null {
  const policy = task.effective_approval_policy ?? task.approval_policy;
  return policy && APPROVAL_POLICIES.has(policy) ? policy : null;
}

/**
 * "다시 시도"(POST /execute) 본문 — 작업 화면과 목록이 함께 쓴다. 그 작업에 보인 정책을 명시한다: 빼면 서버가 저장값 대신
 * 설치본 기본값·조직 하한으로 다시 돌려 정책과 실제가 어긋난다(저장값은 그대로 남아 계속 옛 정책이 보인다).
 * 보인 정책이 없으면 종전처럼 싣지 않는다. 서버는 조직 하한과 더 엄격한 쪽을 쓴다.
 */
export function retryExecuteBody(task: Pick<ApiAgentTask, "approval_policy" | "effective_approval_policy">): { approvalPolicy?: string } {
  const policy = shownApprovalPolicy(task);
  return policy ? { approvalPolicy: policy } : {};
}

/** 실패 사유 원문을 줄여 보이는 길이 — 전문은 title 로 */
const ERROR_LABEL_MAX_CHARS = 48;

/** 실패 사유 라벨: 알려진 코드·분류는 번역(lib/agent-task-failure), 그 외는 원문 축약(전문은 tooltip). */
export function errorReasonLabel(t: TFn, error: string, failureClass?: string | null): string {
  const key = failureLabelKey(error, failureClass);
  return key ? t(key) : error.length > ERROR_LABEL_MAX_CHARS ? `${error.slice(0, ERROR_LABEL_MAX_CHARS)}…` : error;
}

/** 경과 시간(초) — 시작이 없거나 거꾸로면 null. */
export function elapsedSeconds(start: string | undefined, endMs: number): number | null {
  if (!start) return null;
  const s = new Date(start).getTime();
  if (Number.isNaN(s) || Number.isNaN(endMs) || endMs < s) return null;
  return Math.round((endMs - s) / 1000);
}

export function formatSeconds(t: TFn, sec: number | null): string {
  if (sec === null) return "—";
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  return m > 0 ? t("elapsedMinSec", { m, s: String(r).padStart(2, "0") }) : t("elapsedSec", { s: r });
}

/** 산출물 파일 종류 — 행 아이콘을 고른다(시안 .x-perm 의 fileText · table) */
export type OutputFileKind = "table" | "code" | "image" | "text";

const OUTPUT_TABLE_EXT = new Set(["csv", "tsv", "xlsx", "xls", "ods"]);
const OUTPUT_IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"]);
const OUTPUT_CODE_EXT = new Set([
  "js", "jsx", "ts", "tsx", "mjs", "cjs", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs",
  "php", "sh", "bash", "zsh", "sql", "json", "yaml", "yml", "toml", "xml", "html", "css", "scss",
]);

/**
 * 산출물 경로를 행 표시로 나눈다 — 이름(시안처럼 파일 이름만 본문 글자로) · 폴더(오른쪽 옅은 글자, 없으면 "") · 종류(아이콘).
 * 전체 경로는 화면에서 사라지지 않는다 — 폴더 + 이름이 그대로 보이고, 행 title 에도 싣는다.
 */
export function outputFileParts(path: string): { name: string; dir: string; kind: OutputFileKind } {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const cut = clean.lastIndexOf("/");
  const name = cut >= 0 ? clean.slice(cut + 1) : clean;
  const dir = cut > 0 ? clean.slice(0, cut + 1) : "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  const kind: OutputFileKind = OUTPUT_TABLE_EXT.has(ext) ? "table" : OUTPUT_IMAGE_EXT.has(ext) ? "image" : OUTPUT_CODE_EXT.has(ext) ? "code" : "text";
  return { name: name || clean, dir, kind };
}

/**
 * 목록용 시작 시각 — "오늘 14:14" · "12월 2일 14:14"(다른 해는 연도까지), 전체 시각은 title 로 노출한다.
 * 형식은 lib/date-format 한 곳(시안 v2 형식).
 */
export function formatStartedAt(iso: string | undefined, locale: string, now: Date = new Date()): { short: string; full: string } | null {
  return formatStamp(iso, now, locale);
}

/** 제목으로 쓰는 목표 첫 줄의 최대 글자 수 — 넘치면 말줄임(전문은 목표 칸) */
const TITLE_MAX_CHARS = 120;

/** 작업 제목 — 서버에 제목 칸이 없어 목표의 첫 비어 있지 않은 줄을 쓴다. */
export function taskTitle(goal: string): string {
  const line = goal.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? goal.trim();
  return line.length > TITLE_MAX_CHARS ? `${line.slice(0, TITLE_MAX_CHARS)}…` : line;
}

/** 진행률(0~100) — 서버 값이 없으면 끝난 작업은 100, 그 밖은 0. */
export function progressPercent(t: Pick<ApiAgentTask, "progress" | "status">): number {
  if (typeof t.progress === "number") return Math.round(Math.max(0, Math.min(100, t.progress)));
  return mapStatus(t.status) === "completed" ? 100 : 0;
}

/** 상세 쪽 주소 — 옛 `?task=<id>` 딥링크도 이리로 넘긴다. */
export const agentTaskPath = (taskId: string): string => `/agent-tasks/${encodeURIComponent(taskId)}`;

/** 캐시 적중률(%) — 모델 서버가 값을 준 작업만. 안 주면 null(줄 자체를 그리지 않는다). */
export function cacheHitPercent(cached: number | null | undefined, reported: number | null | undefined): number | null {
  if (typeof cached !== "number" || !reported || reported <= 0) return null;
  return Math.min(100, Math.round((cached / reported) * 100));
}

/** 로고 두 색 그라디언트 — 진행 막대 채움(장식). 로고 보조색 변수가 없으면 강조색 · 보조색으로. */
export const BRAND_GRADIENT = "linear-gradient(90deg, var(--brand-blue, var(--accent)), var(--brand-green, var(--second)))";
