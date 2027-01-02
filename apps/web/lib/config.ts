/**
 * 클라이언트 타이밍/한계 상수 (No-Hardcoding 정책).
 *
 * 폴링 간격·타임아웃·backoff 등 매직넘버를 한 곳에 명명 상수로 모은다.
 * NEXT_PUBLIC_* 환경변수로 빌드타임 오버라이드 가능(미설정 시 기본값).
 *
 * @module lib/config
 */

function envNum(v: string | undefined, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
}

/** 0 이 "끄기"인 설정 — envNum 은 0 을 기본값으로 되돌린다 */
function envNumOrOff(v: string | undefined, d: number): number {
  return v?.trim() && Number(v) === 0 ? 0 : envNum(v, d);
}

const WS_LIVENESS_TIMEOUT_MS = envNum(process.env.NEXT_PUBLIC_WS_LIVENESS_TIMEOUT_MS, 10_000);

export const CLIENT_TIMING = {
  /** 딥리서치 진행 폴링 간격(ms) */
  RESEARCH_POLL_MS: envNum(process.env.NEXT_PUBLIC_RESEARCH_POLL_MS, 2500),
  /** 딥리서치 폴링 일시 실패 시 재시도 간격(ms) */
  RESEARCH_POLL_RETRY_MS: envNum(process.env.NEXT_PUBLIC_RESEARCH_POLL_RETRY_MS, 4000),
  /** MCP 모니터링 자동 새로고침 간격(ms) */
  MCP_MONITORING_REFRESH_MS: envNum(process.env.NEXT_PUBLIC_MCP_MONITORING_REFRESH_MS, 30_000),
  /** RSI 카나리 지표 자동 새로고침 간격(ms) */
  RSI_CANARY_REFRESH_MS: envNum(process.env.NEXT_PUBLIC_RSI_CANARY_REFRESH_MS, 30_000),
  /** 도는 중인 RSI 제안 사이클을 다시 읽는 간격(ms) */
  RSI_CYCLE_POLL_MS: envNum(process.env.NEXT_PUBLIC_RSI_CYCLE_POLL_MS, 5_000),
  /** 도는 중인 RSI 제안 사이클을 스스로 다시 읽는 시간의 상한(ms) — 서버가 멈춰 끝나지 않는 사이클을 끝없이 묻지 않는다 */
  RSI_CYCLE_POLL_MAX_MS: envNum(process.env.NEXT_PUBLIC_RSI_CYCLE_POLL_MAX_MS, 600_000),
  /** 관리자의 결정에 답이 이만큼(ms) 없으면 사유 창을 닫을 수 있게 한다 — 요청은 끊지 않는다 */
  RSI_DECISION_WAIT_MS: envNum(process.env.NEXT_PUBLIC_RSI_DECISION_WAIT_MS, 15_000),
  /** 비평 모델을 부르는 결정에서 위의 시간(ms) — 서버가 비평을 기다리는 상한(`RSI.CRITIC.TIMEOUT_MS`, 1분)보다 길어야 한다 */
  RSI_CRITIQUE_WAIT_MS: envNum(process.env.NEXT_PUBLIC_RSI_CRITIQUE_WAIT_MS, 90_000),
  /**
   * 결정의 답을 이만큼(ms) 기다려도 없으면 결과를 모른다고 알리고 잠금을 푼다 — 답이 영영 오지 않으면 그 후보를 다시 정할 수 없고 되읽기도 끝나지 않는다.
   * 위의 두 시간보다 길어야 한다.
   */
  RSI_DECISION_GIVE_UP_MS: envNum(process.env.NEXT_PUBLIC_RSI_DECISION_GIVE_UP_MS, 180_000),
  /** 답을 못 받은 결정·저장 뒤에 서버의 상태를 다시 읽는 간격(ms) */
  RSI_RECHECK_MS: envNum(process.env.NEXT_PUBLIC_RSI_RECHECK_MS, 10_000),
  /** 신호 수집의 고지·설정을 저장하는 요청 하나를 기다리는 상한(ms) — 넘으면 끊고 다시 시도하게 한다 */
  RSI_COLLECTION_SAVE_TIMEOUT_MS: envNum(process.env.NEXT_PUBLIC_RSI_COLLECTION_SAVE_TIMEOUT_MS, 10_000),
  /** WebSocket 재연결 backoff 기본값(ms) — 실제 지연 = base * 2^attempt (MAX 상한) */
  WS_RECONNECT_BASE_MS: envNum(process.env.NEXT_PUBLIC_WS_RECONNECT_BASE_MS, 1000),
  /** 로그인 세션 선제 토큰 갱신 주기(ms) — 액세스 토큰 수명(기본 15분)보다 짧게.
   *  REST 를 안 쓰는 WS 채팅 전용 사용 중에도 쿠키를 신선하게 유지해 재연결 인증 보장. */
  TOKEN_REFRESH_INTERVAL_MS: envNum(process.env.NEXT_PUBLIC_TOKEN_REFRESH_INTERVAL_MS, 10 * 60 * 1000),
  /** 로그인 확인(/api/auth/me)이 서버 오류·네트워크로 실패했을 때 재시도 backoff 기본값(ms) — base * 2^attempt */
  AUTH_SYNC_RETRY_BASE_MS: envNum(process.env.NEXT_PUBLIC_AUTH_SYNC_RETRY_BASE_MS, 1000),
  /** 위 재시도 backoff 상한(ms) */
  AUTH_SYNC_RETRY_MAX_MS: envNum(process.env.NEXT_PUBLIC_AUTH_SYNC_RETRY_MAX_MS, 10_000),
  /** 위 재시도 최대 횟수 — 기본값이면 약 1분 동안 다시 묻는다 */
  AUTH_SYNC_RETRY_LIMIT: envNum(process.env.NEXT_PUBLIC_AUTH_SYNC_RETRY_LIMIT, 9),
  /** 요청이 많아(429) 서버가 다시 물을 때를 알려 주면 그만큼 기다린다. 그 상한(ms) — 서버가 세는 창(`RL_AUTH.windowMs`, 15분)과 같다 */
  AUTH_SYNC_BUSY_MAX_MS: envNum(process.env.NEXT_PUBLIC_AUTH_SYNC_BUSY_MAX_MS, 15 * 60_000),
  /** 로그인 확인의 답을 이만큼(ms) 기다려도 없으면 우선 손님으로 목록을 채운다 — 늦은 답은 오는 대로 반영한다. 0 이면 끝까지 기다린다 */
  AUTH_SYNC_WAIT_MS: envNumOrOff(process.env.NEXT_PUBLIC_AUTH_SYNC_WAIT_MS, 5000),
  /** 접속 토큰이 만료돼 닫힌 소켓이 토큰 갱신과 계정 확인을 기다리는 상한(ms) — 넘으면 이어받지 않고 다시 붙는다 */
  WS_RENEW_WAIT_MS: 10_000,
  /** WebSocket 재연결 backoff 상한(ms) */
  WS_RECONNECT_MAX_MS: envNum(process.env.NEXT_PUBLIC_WS_RECONNECT_MAX_MS, 10_000),
  /** WebSocket 생존 확인 — 마지막 수신 뒤 이만큼 조용하면 앱 ping(ms). half-open 소켓을 onclose 보다 먼저 알아챈다 */
  WS_LIVENESS_INTERVAL_MS: envNum(process.env.NEXT_PUBLIC_WS_LIVENESS_INTERVAL_MS, 15_000),
  /** 위 ping 뒤 이만큼 아무 수신도 없으면 죽은 소켓으로 보고 재연결(ms) */
  WS_LIVENESS_TIMEOUT_MS,
  /** 서버의 앱 ping 지원을 확인하기 전, 열린 뒤 아무것도 받지 못한 소켓을 버리고 다시 열 횟수 — 흐름(메인 채팅·비교 레인)마다, 재연결을 넘어 센다 */
  WS_LIVENESS_EARLY_RETRY_LIMIT: envNum(process.env.NEXT_PUBLIC_WS_LIVENESS_EARLY_RETRY_LIMIT, 1),
  /** 비교 레인 — 중단을 보냈거나 서버가 끝났다고 알린 생성의 종료 응답(aborted·done)을 살아 있는 소켓에서 기다리는 최대 시간(ms).
   *  WS_LIVENESS_TIMEOUT_MS 보다 길어야 한다(죽은 소켓은 생존 확인이 먼저 버리고 재연결 경로로 간다) —
   *  설정값이 짧으면 하한(WS_LIVENESS_TIMEOUT_MS + 1초)을 쓴다 */
  WS_TERMINAL_WAIT_MS: Math.max(envNum(process.env.NEXT_PUBLIC_WS_TERMINAL_WAIT_MS, 15_000), WS_LIVENESS_TIMEOUT_MS + 1_000),
  /** 채팅 소켓이 열리기 전에 보낸 메시지를 들고 연결을 기다리는 최대 시간(ms) — 넘기면 입력창에 되돌리고 끊김을 안내한다 */
  WS_SEND_WAIT_MS: envNum(process.env.NEXT_PUBLIC_WS_SEND_WAIT_MS, 15_000),
  /** 새로고침 뒤 답변 이어받기 표식의 유효 시간(ms) — 서버가 끊긴 생성을 이어 가는 유예(WS_STREAM_DETACH_GRACE_MS, 기본 5분)와 맞춘다.
   *  지나면 표식을 버리고 종전대로 새 대화로 연다 */
  STREAM_RESUME_MARKER_MAX_AGE_MS: envNum(process.env.NEXT_PUBLIC_STREAM_RESUME_MARKER_MAX_AGE_MS, 5 * 60_000),
  /** 새로고침 뒤 보던 대화 다시 열기 표식의 유효 시간(ms) — 새로고침은 곧바로 이어지므로, 오래된 표식은 버리고 새 대화로 연다 */
  OPEN_CHAT_MARKER_MAX_AGE_MS: envNum(process.env.NEXT_PUBLIC_OPEN_CHAT_MARKER_MAX_AGE_MS, 5 * 60_000),
  /** 설치한 MCP 서버의 연결 상태 재조회 간격(ms) — 첫 실행은 패키지를 받느라 오래 걸린다 */
  INSTALL_POLL_MS: envNum(process.env.NEXT_PUBLIC_INSTALL_POLL_MS, 2_000),
  /** 위 재조회 최대 횟수 — 기본값이면 1분. 그 뒤로는 사용자가 다시 확인한다 */
  INSTALL_POLL_LIMIT: envNum(process.env.NEXT_PUBLIC_INSTALL_POLL_LIMIT, 30),
  /** react-query staleTime(ms) */
  QUERY_STALE_MS: envNum(process.env.NEXT_PUBLIC_QUERY_STALE_MS, 30_000),
} as const;
