/**
 * MCP 인스턴스 이력의 사유 글(last_error) 표시 — 순수 함수(화면 컴포넌트와 분리해 시험이 직접 본다).
 * crashed 행의 글만 오류다. 그 밖의 상태(starting·running·stopped)에 남은 글은 사유다 — 백엔드가 스스로 고친 기록(깨진 실행 캐시를
 * 치우고 다시 띄움)이나 정리 사유(재시작 때 고아 인스턴스 마감)라 오류 색으로 그리지 않는다.
 */

/**
 * 백엔드 MCP_RUNNER_CACHE_REPAIRED_NOTE(apps/api/src/addons/mcp-runtime/runner-cache-repair.ts)와 같은 머리말 — 백엔드는
 * `${머리말}: npx=<해시>` 로 남긴다. 웹은 서버 파일을 import 하지 않으므로 시험(mcp-instance-note)이 두 값을 대조한다.
 */
export const RUNNER_CACHE_REPAIRED_NOTE = "runner cache repaired";

export interface InstanceNoteView {
  /** 오류인가(crashed 행) — 아니면 보조 글씨 */
  error: boolean;
  /** 알려진 사유면 화면 문구 열쇠(mcpInstances.*), 아니면 null(원문 그대로) */
  messageKey: "runnerCacheRepaired" | null;
}

/** 원문을 볼 수 없는 사람에게 서버는 실패의 글 대신 `[원인 코드]` 만 준다(apps/api addons/mcp-runtime/connect-error-view.ts) — 그 코드, 아니면 null */
export const failureCodeOf = (note: string): string | null => /^\[([a-z_]+)\]$/.exec(note)?.[1] ?? null;

export function instanceNoteView(status: string, note: string): InstanceNoteView {
  const repaired = note === RUNNER_CACHE_REPAIRED_NOTE || note.startsWith(`${RUNNER_CACHE_REPAIRED_NOTE}:`);
  return { error: status === "crashed", messageKey: repaired ? "runnerCacheRepaired" : null };
}
