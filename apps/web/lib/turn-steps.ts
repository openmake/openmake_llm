/**
 * 답 한 번의 단계 줄 — 도구 호출을 사람이 읽는 줄로 바꾼다(시안 v2 .x-steps: "웹 검색 · “검색어”", "페이지 3곳 읽음 · 도메인").
 * 실시간 스트림에 이미 있는 것만 쓴다 — 도구 이름 · 상태 · 시간, 끝날 때 오는 인자 요약(서버가 가리고 자른 JSON), 웹검색 출처.
 * 순수 함수만 둔다. 문구는 components/chat/tool-call-cards.tsx 가 고른다.
 */
import type { SearchSourceRef } from "@openmake/shared-types";
import type { ToolCallView } from "./tool-calls";
import { toolKind } from "./turn-summary";

/** 페이지 줄에 이어 붙이는 도메인 수 — 넘치면 앞의 것만(시안 세 곳) */
export const STEP_DOMAINS_MAX = 3;

export type TurnStep =
  | { kind: "search"; query: string | null; status: ToolCallView["status"]; calls: ToolCallView[] }
  /** 읽은 곳 — 페이지 읽기 도구 호출 + 웹검색 출처(요약 알약의 "N곳 읽음"과 같은 수) */
  | { kind: "pages"; count: number; domains: string[]; status: ToolCallView["status"]; calls: ToolCallView[] }
  /**
   * 그 밖의 도구 한 번 — 거절된 호출(status denied)은 종류와 상관없이 이 줄이다(deniedReason: 승인 거절 사유 · deniedPolicy: 실행 안 정책 거절 종류 ·
   * deniedRetryAfterMs·deniedAt: 서킷 차단의 남은 시간과 그 결과를 받은 시각)
   */
  | {
      kind: "tool";
      name: string;
      status: ToolCallView["status"];
      durationMs?: number;
      deniedReason?: ToolCallView["deniedReason"];
      deniedPolicy?: ToolCallView["deniedPolicy"];
      deniedRetryAfterMs?: ToolCallView["deniedRetryAfterMs"];
      deniedAt?: ToolCallView["deniedAt"];
      calls: ToolCallView[];
    };

/** 검색어로 읽는 인자 이름 — 내장 웹 도구(web_search · fact_check · research_topic)의 인자 */
const QUERY_KEYS = ["query", "q", "search_query", "topic", "claim", "question"] as const;

/** 인자 요약에서 검색어 — JSON 이 잘렸으면(서버가 길이로 자름) 글자에서 찾는다. 없으면 null */
export function searchQueryOf(args: string | undefined): string | null {
  if (!args) return null;
  try {
    const parsed: unknown = JSON.parse(args);
    if (parsed && typeof parsed === "object") {
      for (const key of QUERY_KEYS) {
        const v = (parsed as Record<string, unknown>)[key];
        if (typeof v === "string" && v.trim()) return v.trim();
      }
    }
  } catch {
    /* 잘린 JSON — 아래에서 글자로 */
  }
  for (const key of QUERY_KEYS) {
    const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(args);
    if (m?.[1]?.trim()) return m[1].replace(/\\"/g, '"').replace(/…$/, "").trim() || null;
  }
  return null;
}

/** 주소의 호스트(www. 뗌) — 주소가 아니면 null */
export function hostOf(url: string): string | null {
  try {
    const host = new URL(url).hostname;
    return host ? host.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

/** 인자 요약에 든 주소들의 호스트 */
export function domainsOf(args: string | undefined): string[] {
  if (!args) return [];
  const hosts: string[] = [];
  for (const m of args.matchAll(/https?:\/\/[^\s"'\\,)\]}]+/g)) {
    const host = hostOf(m[0]);
    if (host) hosts.push(host);
  }
  return hosts;
}

const unique = (xs: string[]) => [...new Set(xs)];

/** 여러 호출의 상태를 하나로 — 하나라도 도는 중이면 도는 중, 아니면 하나라도 실패면 실패 */
function mergedStatus(calls: readonly ToolCallView[]): ToolCallView["status"] {
  if (calls.some((c) => c.status === "running")) return "running";
  if (calls.some((c) => c.status === "error")) return "error";
  return "done";
}

/**
 * 도구 호출 → 단계 줄. 순서는 호출 순서 그대로이되, 읽은 곳은 한 줄로 모은다:
 *  - 웹 검색은 호출마다 한 줄("웹 검색 · “검색어”", 검색어는 끝난 뒤에 온다)
 *  - 페이지 읽기 호출과 웹검색 출처는 한 줄("페이지 N곳 읽음 · 도메인 · 도메인") — 첫 읽기 호출 자리, 읽기 호출이 없으면 마지막 검색 바로 뒤
 *  - 그 밖의 도구는 호출마다 한 줄(이름 · 상태 · 시간)
 *  - 거절된 호출(승인을 받지 못했거나 정책이 막아 실행하지 않음 — SSRF 로 막힌 페이지 읽기 등)은 검색·읽기여도 호출마다 한 줄
 *    (이름 · 거절됨 · 사유) — 하지 않은 검색이 "웹 검색"으로, 읽지 않은 페이지가 "N곳 읽음"으로 보이지 않게
 */
export function buildTurnSteps(calls: readonly ToolCallView[], sources: readonly SearchSourceRef[] = []): TurnStep[] {
  const steps: TurnStep[] = [];
  const reads: ToolCallView[] = [];
  let pagesAt = -1;
  let lastSearchAt = -1;
  for (const call of calls) {
    const kind = toolKind(call.toolName);
    if (call.status === "denied") {
      steps.push({
        kind: "tool",
        name: call.toolName,
        status: "denied",
        ...(call.deniedReason ? { deniedReason: call.deniedReason } : {}),
        ...(call.deniedPolicy ? { deniedPolicy: call.deniedPolicy } : {}),
        ...(typeof call.deniedRetryAfterMs === "number" ? { deniedRetryAfterMs: call.deniedRetryAfterMs } : {}),
        ...(typeof call.deniedAt === "number" ? { deniedAt: call.deniedAt } : {}),
        calls: [call],
      });
    } else if (kind === "search") {
      steps.push({ kind: "search", query: searchQueryOf(call.args), status: call.status, calls: [call] });
      lastSearchAt = steps.length - 1;
    } else if (kind === "read") {
      if (pagesAt < 0) {
        pagesAt = steps.length;
        steps.push({ kind: "pages", count: 0, domains: [], status: "done", calls: [] });
      }
      reads.push(call);
    } else {
      steps.push({ kind: "tool", name: call.toolName, status: call.status, durationMs: call.durationMs, calls: [call] });
    }
  }
  const sourceCount = sources.length;
  if (pagesAt < 0 && sourceCount > 0) {
    pagesAt = lastSearchAt + 1;
    steps.splice(pagesAt, 0, { kind: "pages", count: 0, domains: [], status: "done", calls: [] });
  }
  if (pagesAt >= 0) {
    const domains = unique([
      ...sources.map((s) => s.source?.replace(/^www\./, "") || hostOf(s.url) || "").filter(Boolean),
      ...reads.flatMap((c) => domainsOf(c.args)),
    ]).slice(0, STEP_DOMAINS_MAX);
    steps[pagesAt] = { kind: "pages", count: reads.length + sourceCount, domains, status: mergedStatus(reads), calls: reads };
  }
  return steps;
}
