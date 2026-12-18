/**
 * @module lib/constants/ui-limits
 * @description apps/web 공용 UI 타이밍 상수 (No-Hardcoding L2).
 * 인라인 매직 넘버 대신 여기의 명명 상수를 쓴다 — 값 변경은 동작에 직접 영향한다.
 */

/** 클립보드 복사 후 "복사됨" 배지를 되돌리기까지 대기(ms). */
export const COPY_FEEDBACK_RESET_MS = 1500;

/** diff 코드블록 복사 피드백 리셋 대기(ms). */
export const DIFF_COPY_FEEDBACK_RESET_MS = 2000;

/** 공유 링크 복사 피드백 리셋 대기(ms). */
export const SHARE_LINK_COPY_RESET_MS = 1600;

/** 스티어링 입력 "전송됨" 표시 리셋 대기(ms). */
export const STEERING_SENT_RESET_MS = 2500;

/** 설정 화면 저장 막대 — 저장한 뒤 막대에 "저장됨" 을 남겨 두는 시간(ms). 그 뒤엔 카드 안의 저장 시각 표시로 돌아간다. */
export const SETTINGS_SAVED_BAR_LINGER_MS = 2500;

/** 슬래시 명령 자동완성 debounce(ms). */
export const SLASH_COMMAND_DEBOUNCE_MS = 150;

/** 관리자 사용자 목록 — 검색어를 서버에 보내기까지 debounce(ms). */
export const ADMIN_USER_SEARCH_DEBOUNCE_MS = 300;

/** 관리자 사용자 목록 한 쪽의 줄 수 — 서버 상한(PAGINATION.USERS_MAX_LIMIT 100) 안. */
export const ADMIN_USERS_PAGE_SIZE = 20;

/** 에이전트 작업 상세 폴링 주기(ms). */
export const AGENT_TASK_DETAIL_POLL_MS = 2500;

/** 승인·재시도 등 액션 후 작업 목록 재조회 지연(ms). */
export const AGENT_TASK_REFRESH_DELAY_MS = 2000;

/** Blob object URL 해제까지 대기(ms) — 다운로드 트리거 후 정리. */
export const OBJECT_URL_REVOKE_DELAY_MS = 1000;

/** 통합 상태 표시(사이드바) 폴링 주기(ms) — 닫혀 있을 때. */
export const ACTIVITY_POLL_MS = 30_000;

/** 통합 상태 표시 패널을 열어 보고 있을 때 폴링 주기(ms). */
export const ACTIVITY_OPEN_POLL_MS = 5_000;

/** 브라우저 넘겨받기 — 스크린샷 폴링 주기(ms). */
export const BROWSER_TAKEOVER_POLL_MS = 1000;

/** 공유 브라우저 실시간 화면(SSE) — 연결이 이만큼(ms) 안에 열리지 않으면 닫고 주기 조회로 돌아간다. */
export const BROWSER_STREAM_CONNECT_TIMEOUT_MS = 5000;

/**
 * 공유 브라우저 실시간 화면 — 흐름이 열린 뒤 이만큼(ms) 화면이 한 장도 오지 않으면 닫고 주기 조회로 돌아간다(BROWSER_STREAM_RETRY_MS 뒤
 * 다시 열어 본다). 정상이면 첫 화면은 1초 안에 온다 — 서버 쪽 결함으로 제어 상태만 오고 화면이 오지 않아도 화면이 얼지 않게 한다.
 * 첫 화면 뒤의 공백은 보지 않는다(화면이 그대로면 프레임이 오지 않는 것이 정상이다).
 */
export const BROWSER_STREAM_FIRST_FRAME_TIMEOUT_MS = 6000;

/** 공유 브라우저 실시간 화면 — 끊긴 뒤(데몬·한도·네트워크) 주기 조회로 지내다 다시 열어 보는 간격(ms). */
export const BROWSER_STREAM_RETRY_MS = 15_000;

/** 브라우저 넘겨받기 — 입력을 보낸 뒤 화면을 다시 받기까지 대기(ms). */
export const BROWSER_TAKEOVER_INPUT_SETTLE_MS = 250;

/** 브라우저 넘겨받기 — 휠 스크롤을 모아 보내는 간격(ms). */
export const BROWSER_TAKEOVER_SCROLL_FLUSH_MS = 150;

/** 브라우저 넘겨받기 — 모아 보내는 스크롤 한 번의 상한(px). 서버 BROWSER_SESSION.SCROLL_MAX 기본값과 같다. */
export const BROWSER_TAKEOVER_SCROLL_STEP_MAX_PX = 5000;

/** 브라우저 넘겨받기 — 조합 입력칸 상한(자). 서버 BROWSER_SESSION.TEXT_MAX 기본값과 같다. */
export const BROWSER_TAKEOVER_TYPE_MAX_CHARS = 2000;

/** 브라우저 넘겨받기 — 인계 대기(handing_over) 중 상태를 다시 묻는 주기(ms). 규격: 웹이 GET 을 1초마다 확인. */
export const BROWSER_HANDOVER_POLL_MS = 1000;

/** 브라우저 넘겨받기 — 인계 대기가 이만큼(ms) 지나면 "중단하고 다시 열기"를 보인다. 서버의 액션 상한(20초)과 같다. */
export const BROWSER_HANDOVER_FORCE_AFTER_MS = 20_000;

/** 질문(ask_human) 답변 상한(자) — 서버 AGENT_TASK_HITL_ANSWER_MAX_CHARS 기본값과 같다("완료하고 돌려주기" 답 칸). */
export const HITL_ANSWER_MAX_CHARS = 4000;

/** 승인 거절 사유 입력 상한(자) — 서버(AGENT_TASK_APPROVAL_REJECT_REASON_MAX_CHARS 기본값)와 같다. 넘는 분량은 서버가 자른다. */
export const REJECT_REASON_MAX_CHARS = 500;

/** 채팅 카드가 대기 순번을 다시 읽는 주기(ms) — 줄을 선 동안만 돈다. */
export const QUEUE_POSITION_POLL_MS = 5000;
/** 번역 라벨이 없는 실패 사유 원문을 카드에 보일 때의 길이 상한. */
export const FAILURE_REASON_MAX_CHARS = 120;

/** 실시간 작업 화면 — 실행 중·탭이 보일 때 다시 읽는 주기(ms). */
export const LIVE_VIEW_POLL_MS = 1000;
/**
 * 실시간 작업 화면 — 흐름(SSE)에서 마지막 신호(화면·제어 상태)를 받은 뒤 이만큼(ms) 안이면 흐름이 살아 있다고 보고 "N초 전 화면"을
 * 띄우지 않는다(화면이 그대로면 프레임이 오지 않는 것이 정상이다). 서버는 데몬의 주기 신호(ping, 기본 5초 — 데몬 OMK_STREAM_PING_MS)마다
 * 제어 상태를 다시 보낸다 — 한 번 놓쳐도 살아 있게 그 두 배 남짓. 데몬 신호 간격을 이보다 길게 바꾸면 이 값도 늘린다.
 */
export const LIVE_VIEW_STREAM_ALIVE_MS = 12_000;
/** 실시간 작업 화면 터미널 — 맨 아래까지 남은 거리가 이 이하(px)일 때만 새 출력을 따라 내려간다. */
export const LIVE_VIEW_FOLLOW_TAIL_PX = 24;
/** 실시간 작업 화면·넘겨받기 — 진행 중 작업이 아직 대상 아님(작업 폴더 준비 전 등)일 때 다시 묻는 간격(ms). */
export const LIVE_VIEW_RECHECK_MS = 3000;
