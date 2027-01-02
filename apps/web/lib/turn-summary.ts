/**
 * 답 한 번(턴)의 활동 요약 — 생성 중엔 "지금 하는 일" 한 줄, 끝나면 "검색 1회 · 3곳 읽음 · 9초" 알약 하나.
 * 순수 함수만 둔다. 상태는 store(turnToolCalls·메시지의 toolCalls·turnStartedAt·elapsedMs)가 쥐고, 문구는 컴포넌트가 고른다
 * (components/chat/activity-line.tsx · turn-summary.tsx).
 *
 * 소요 시간은 이번 브라우저에서 잰 턴(보내기 → 끝), 다시 연 기록의 답은 서버가 저장한 생성 시간(responseTimeMs)이다.
 * 검색 횟수는 서버가 센 값(D12 — 생성 중 ws search_count, 다시 연 답은 저장값 searchCount)을 쓴다. 이 값이 없는 답(옛 답 ·
 * 이 기능 이전 서버)은 종전대로 도구 호출로 센다 — 다시 연 옛 답은 도구 호출이 남지 않아 횟수를 싣지 않는다(가짜 값 금지).
 */
import { SEARCH_TOOL_NAMES, bareToolName } from "@openmake/config";
import type { ToolCallView } from "./tool-calls";

export type TurnToolKind = "search" | "read" | "other";

/**
 * 도구 이름 → 활동 종류. 내장 웹 도구 이름(apps/api tools/web-search/tools.ts · tools/web-scraper-tools.ts)과 같다.
 * 검색으로 세는 이름은 서버 저장값과 같은 규칙(@openmake/config SEARCH_TOOL_NAMES)에서 온다.
 * 표에 없는 도구(외부 MCP·그 밖의 내장 도구)는 "도구 N회" 로 센다.
 */
export const TURN_TOOL_KINDS: Readonly<Record<string, Exclude<TurnToolKind, "other">>> = {
  ...Object.fromEntries(SEARCH_TOOL_NAMES.map((name) => [name, "search" as const])),
  web_scrape: "read",
  web_crawl: "read",
  web_map: "read",
  extract_webpage: "read",
};

export function toolKind(toolName: string): TurnToolKind {
  return TURN_TOOL_KINDS[bareToolName(toolName)] ?? "other";
}

export interface TurnSummaryInput {
  toolCalls?: readonly ToolCallView[];
  /** 웹검색 출처 수(search_sources — 다시 연 기록에도 남는다) */
  sources?: number;
  /** 서버가 센 이 답의 웹 검색 횟수(D12 — 사전 검색 포함). 있으면 도구 호출로 센 검색 수 대신 쓴다 */
  searchCount?: number;
  /** 생각(reasoning)이 있었는가 */
  reasoning?: boolean;
  /** 답 소요 시간 — 이번 브라우저에서 잰 턴 시간, 기록에서 연 답은 서버 저장값(없으면 없음) */
  elapsedMs?: number;
}

export interface TurnSummary {
  searches: number;
  /** 읽은 곳 — 페이지 읽기 도구 호출 + 웹검색 출처 */
  pages: number;
  /** 그 밖의 도구 호출 — 거절된 호출(승인을 받지 못해 실행하지 않음)은 검색·읽기여도 여기에 센다(단계 줄과 같은 규칙) */
  tools: number;
  thought: boolean;
  /** 정수 초(1초 미만도 1초) — 시간을 모르면 null */
  seconds: number | null;
}

const MS_PER_SECOND = 1000;

/** 요약 알약의 초 — 반올림, 최소 1초 */
export function summarySeconds(ms: number): number {
  return Math.max(1, Math.round(ms / MS_PER_SECOND));
}

/** 활동 한 줄의 경과 초 — 지난 초만(내림) */
export function elapsedSeconds(startedAt: number, now: number): number {
  return Math.max(0, Math.floor((now - startedAt) / MS_PER_SECOND));
}

/** 동작 줄 메타의 시간 — 소수 한 자리 문자열("9.2") */
export function metaSeconds(ms: number): string {
  return (Math.max(0, ms) / MS_PER_SECOND).toFixed(1);
}

export function summarizeTurn({ toolCalls = [], sources = 0, searchCount, reasoning = false, elapsedMs }: TurnSummaryInput): TurnSummary {
  let searches = 0;
  let reads = 0;
  let tools = 0;
  for (const call of toolCalls) {
    const kind = call.status === "denied" ? "other" : toolKind(call.toolName);
    if (kind === "search") searches += 1;
    else if (kind === "read") reads += 1;
    else tools += 1;
  }
  return {
    // 서버 값은 사전 검색까지 센 합계라 도구로 센 수보다 작지 않다 — 도착 순서가 엇갈려도 줄지 않게 큰 쪽을 쓴다
    searches: typeof searchCount === "number" && Number.isFinite(searchCount) && searchCount > 0 ? Math.max(searchCount, searches) : searches,
    pages: reads + Math.max(0, sources),
    tools,
    thought: reasoning,
    seconds: typeof elapsedMs === "number" && Number.isFinite(elapsedMs) && elapsedMs >= 0 ? summarySeconds(elapsedMs) : null,
  };
}

export type TurnSummaryPartKey = "searches" | "pages" | "tools" | "thought" | "thoughtSeconds" | "seconds";
export interface TurnSummaryPart {
  key: TurnSummaryPartKey;
  count: number;
}

/**
 * 알약에 보일 조각 — 순서: 검색 · 읽은 곳 · 도구 · 초. 생각만 한 답은 "생각 N초"(시간을 모르면 "생각함") 한 조각.
 * "생각함" 은 도구 활동이 없을 때만 싣는다(도구가 있으면 펼친 안에 생각이 함께 있다). 셀 것이 하나도 없으면 빈 배열 — 알약을 그리지 않는다.
 */
export function turnSummaryParts(s: TurnSummary): TurnSummaryPart[] {
  const parts: TurnSummaryPart[] = [];
  if (s.searches > 0) parts.push({ key: "searches", count: s.searches });
  if (s.pages > 0) parts.push({ key: "pages", count: s.pages });
  if (s.tools > 0) parts.push({ key: "tools", count: s.tools });
  if (parts.length === 0 && s.thought) {
    // 생각만 한 답은 "생각 4초" 한 조각(시안 v2) — 시간을 모르면(다시 연 기록) "생각함"
    return [s.seconds !== null ? { key: "thoughtSeconds", count: s.seconds } : { key: "thought", count: 1 }];
  }
  if (parts.length === 0) return [];
  if (s.seconds !== null) parts.push({ key: "seconds", count: s.seconds });
  return parts;
}

/** 알약 아이콘 — 웹(검색·읽기) > 도구 > 생각 */
export type TurnSummaryIcon = "web" | "tool" | "thought";
export function turnSummaryIcon(s: TurnSummary): TurnSummaryIcon {
  if (s.searches > 0 || s.pages > 0) return "web";
  if (s.tools > 0) return "tool";
  return "thought";
}

/** 생성 중 "지금 하는 일" — 승인 대기 > 도구 실행 > 아티팩트 > 보이지 않는 것을 만드는 중 > 생각 > 에이전트 > 스킬 > 분석 */
export type Activity =
  | { kind: "approval" }
  | { kind: "search" }
  | { kind: "read" }
  | { kind: "tool"; tool: string }
  | { kind: "thinking"; headline?: string }
  | { kind: "agent"; agent: string }
  | { kind: "skills"; skills: string[] }
  /** 아티팩트를 받는 중 — 파일 이름(시안 v2 "아티팩트 만드는 중 · dashboard.html", AR6) */
  | { kind: "artifact"; fileName: string }
  /** 모델이 만들고 있는데 아직 보일 글이 없다 — 도구 호출의 인자, 또는 그 밖의 답 */
  | { kind: "preparing"; making: Making }
  | { kind: "analyzing" };

/** 서버의 generation_progress 가 알리는 것 — 도구 호출을 쓰는 중이거나 답을 쓰는 중 */
export type Making = "tool" | "answer";

export interface ActivityInput {
  approvalPending?: boolean;
  activeTool?: string | null;
  /** 생각이 흐르는 중(본문 전) */
  thinking?: boolean;
  /** 생각 요약 헤드라인(thinking_summary) — 있으면 "생각하는 중" 대신 그 줄을 보인다 */
  thinkingHeadline?: string;
  agent?: { name: string } | null;
  skills?: readonly string[];
  /** 지금 받는 아티팩트의 파일 이름(artifact_start ~ artifact_end) */
  artifactFileName?: string | null;
  /** 보이는 글 없이 만드는 중인 것 */
  preparing?: Making | null;
}

export function currentActivity({ approvalPending, activeTool, thinking, thinkingHeadline, agent, skills = [], artifactFileName, preparing }: ActivityInput): Activity {
  if (approvalPending) return { kind: "approval" };
  if (activeTool) {
    const kind = toolKind(activeTool);
    return kind === "other" ? { kind: "tool", tool: activeTool } : { kind };
  }
  if (artifactFileName) return { kind: "artifact", fileName: artifactFileName };
  if (preparing) return { kind: "preparing", making: preparing };
  if (thinking) {
    const headline = thinkingHeadline?.trim();
    return headline ? { kind: "thinking", headline } : { kind: "thinking" };
  }
  if (agent) return { kind: "agent", agent: agent.name };
  if (skills.length > 0) return { kind: "skills", skills: [...skills] };
  return { kind: "analyzing" };
}
