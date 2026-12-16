"use client";

import { useQuery } from "@tanstack/react-query";
import { ApiClient } from "./api-client";

/** `longRunning: {}` 로 만들 때 서버가 주는 예산 — 체인 전체 시간(ms)·누적 토큰·세그먼트(작업) 수 */
export interface LongRunningDefaults { maxDurationMs: number; maxTotalTokens: number; maxSegments: number }

/** 서버 GET /api/agent-tasks/long-running/options 의 data — 꺼져 있으면 defaults 가 없다 */
interface LongRunningOptions {
  enabled: boolean;
  defaults?: LongRunningDefaults;
}

/** 장기 실행 안내를 다시 받기 전까지 쓰는 시간(ms) — 서버 설정이라 자주 바뀌지 않는다 */
const LONG_RUNNING_OPTIONS_STALE_MS = 5 * 60_000;

/**
 * 작성창 "장시간 실행" 토글이 보일지와 안내 문구의 숫자 — 숫자는 서버 설정이 원천이라 웹에 박지 않는다.
 * 켜져 있으면 기본 예산, 기능이 꺼진 서버·이 경로가 없는 옛 서버(404)·실패는 모두 null — 토글을 숨긴다.
 */
export function useLongRunningDefaults(enabled: boolean): LongRunningDefaults | null {
  const { data } = useQuery({
    queryKey: ["agent-task-long-running-options"],
    queryFn: () => ApiClient.get<{ data: LongRunningOptions }>("/api/agent-tasks/long-running/options"),
    enabled,
    staleTime: LONG_RUNNING_OPTIONS_STALE_MS,
    retry: false,
  });
  const options = data?.data;
  return options?.enabled === true && options.defaults ? options.defaults : null;
}

/**
 * 작업 생성 본문에 싣는 장기 실행 필드 — 켰을 때만 `longRunning: {}`(서버 기본 예산). 예산 숫자는 보내지 않는다.
 * 일반 JSON·multipart payload·청크 업로드 뒤 JSON 세 경로가 같은 값을 쓴다(lib/use-chat-socket startAgentTask).
 */
export function longRunningCreateField(on: boolean | undefined): { longRunning?: Record<string, never> } {
  return on ? { longRunning: {} } : {};
}
