/**
 * 오케스트레이터 작업 배너 표시 규칙(순수 함수) — 실패 분류는 서버가 이벤트 reason·provider 로 보내고,
 * 웹은 문구가 있는 코드만 `chat.orchestrator.failure.<key>` 로 바꾼다. 그 밖은 서버 summary 원문을 그린다.
 */

/** 문구가 있는 실패 코드 → 문구 키. cancelled·failed·input·quota 등은 원문 summary 가 더 구체적이라 두지 않는다 */
const FAILURE_KEYS: Record<string, string> = {
  timeout: "timeout",
  unassigned: "unassigned",
  unsupported: "unavailable",
  disabled: "unavailable",
  skipped: "skipped",
  deadline: "deadline",
  timeout_queued: "timeoutQueued",
  unreachable: "unreachable",
  upstream: "upstream",
};

/** 실패 reason(·외부 provider) → 문구 키. 문구가 없는 코드·reason 없음(옛 서버)은 null */
export function orchestratorFailureMessage(reason?: string, provider?: string): { key: string; provider?: string } | null {
  const key = reason && Object.hasOwn(FAILURE_KEYS, reason) ? FAILURE_KEYS[reason] : undefined;
  if (!key) return null;
  if (key === "timeout" && provider) return { key: "timeoutExternal", provider };
  return { key };
}

/** 경과 시간(ms) → m:ss */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * 진행 배너를 그릴까 — 계획이 나오기 전(planning · 작업 0개)에는 그리지 않는다.
 * 그 사이는 답 자리의 활동 한 줄이 "생각하는 중"을 보인다(시안 v2). 계획은 대개 simple 로 끝나 배너 없이 답으로 넘어가므로,
 * 여기서 "질문 분석 중" 배너를 띄우면 모든 질문의 첫 순간에 활동 줄과 두 줄이 겹쳐 깜빡였다.
 */
export function showOrchestratorBanner(progress: { phase: string; tasks: ReadonlyArray<unknown> } | null | undefined): boolean {
  if (!progress) return false;
  return !(progress.phase === "planning" && progress.tasks.length === 0);
}

/** 실행 중 작업이 하나라도 있는가 — 1초 타이머를 돌릴지 */
export function hasRunningTask(tasks: ReadonlyArray<{ status: string }>): boolean {
  return tasks.some((t) => t.status === "running");
}
