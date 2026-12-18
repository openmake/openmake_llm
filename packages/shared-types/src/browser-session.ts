/**
 * 공유 샌드박스 브라우저 — 1단계 계약 (2026-12-17).
 *
 * 작업마다 브라우저 하나를 에이전트와 사용자가 함께 쓴다. 제어는 `agent → handing_over → user → agent` 로 옮겨 가고,
 * 넘겨받기를 시작할 때마다 세대(`epoch`)가 오른다. 웹은 `active` 가 아니라 `control` 로 분기한다 —
 * 202(`handing_over`) 뒤의 `active:false` 는 끝난 것이 아니다.
 *
 * HTTP: `/api/agent-tasks/:taskId/browser-session`
 *   GET /            → BrowserSessionStatus
 *   POST /           → 201 BrowserTakeoverResult(control `user`) 또는 202(control `handing_over`)
 *   POST /release    → BrowserReleaseResult
 *
 * 규격 원문: openmake_llm-docs `proposals/2026-12-17-shared-sandbox-browser-contract.md` 2절.
 */

/** none = 세션 없음. */
export type BrowserControl = 'none' | 'agent' | 'handing_over' | 'user';

export type BrowserActionStatus = 'done' | 'failed' | 'not_run' | 'unknown';

export type BrowserNotRunReason =
  | 'user_control'     // 사용자가 조작 중
  | 'stale_screen'     // 지금 세대의 화면을 아직 보지 않음
  | 'user_takeover'    // 이 호출 도중 인계됨(남은 액션)
  | 'unresolved_write' // 확인되지 않은 쓰기가 있고 사용자가 재실행을 거절함
  | 'prior_running'    // 앞선 쓰기의 결과를 아직 확인하지 못함(재시작 대조 전·종결 저장 실패)
  | 'record_failed' | 'capacity' | 'task_ended';

export interface BrowserSessionStatus {
  active: boolean;          // 종전 의미 유지: control === 'user'
  eligible: boolean;
  reason?: 'not_owner' | 'not_sandbox' | 'workspace_gone' | 'task_ended';
  control: BrowserControl;
  epoch: number;            // 세션이 없으면 0
  restored: boolean;        // 지금 세대에서 브라우저를 새로 열어 폼 입력이 사라졌음
}

export type BrowserTakeoverResult = BrowserSessionStatus;

/**
 * `failed`(답변) = 반환은 됐고 답 저장만 실패 — 같은 세대로 다시 보내면 답변만 처리한다.
 * 액션 상태의 `failed` = 외부에 쓰지 않았음이 확실한 실패, `unknown` = 쓰기가 나갔을 수 있는 실패.
 */
export interface BrowserReleaseResult {
  released: boolean;
  answer: 'none' | 'answered' | 'already_answered' | 'expired' | 'failed';
  resumed: boolean;
}
