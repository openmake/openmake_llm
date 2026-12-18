/**
 * Agent Task 실시간 작업 화면 설정 — 터미널 출력은 작업 폴더 숨김 파일로, 브라우저 화면은 공유 브라우저에서 바로 찍어 보여 준다.
 *
 * 터미널 파일은 작업 변경분(diff)에서 빠진다(config/agent-task-tools CODE_DIFF_INTERNAL_FILES).
 *
 * @module config/agent-task-live-view
 */
function intEnv(raw: string | undefined, def: number): number {
    const n = parseInt(raw ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : def;
}

export const LIVE_VIEW = {
    /** 마스터 스위치 — TASK_SANDBOX_LIVE_VIEW=false 면 끈다. */
    ENABLED: process.env.TASK_SANDBOX_LIVE_VIEW !== 'false',
    /** 터미널 출력 꼬리 — 작업 폴더 기준. */
    TERMINAL_FILE: '.live-terminal.json',
    /** 브라우저 화면을 다시 찍는 최소 간격(ms) — 보는 창이 여럿이어도 이보다 자주 찍지 않는다. */
    FRAME_MIN_INTERVAL_MS: intEnv(process.env.TASK_SANDBOX_LIVE_FRAME_INTERVAL_MS, 700),
    /** 조회로 내보내는 프레임 크기 상한(byte). */
    FRAME_MAX_BYTES: intEnv(process.env.TASK_SANDBOX_LIVE_FRAME_MAX_BYTES, 2 * 1024 * 1024),
    /** 터미널 기록에 남기는 출력 꼬리 길이(자). */
    TERMINAL_TAIL_CHARS: intEnv(process.env.TASK_SANDBOX_LIVE_TERMINAL_TAIL_CHARS, 16000),
    /** 터미널 기록 파일을 다시 쓰는 최소 간격(ms). */
    TERMINAL_WRITE_MS: intEnv(process.env.TASK_SANDBOX_LIVE_TERMINAL_WRITE_MS, 500),
} as const;

/**
 * 공유 브라우저 실시간 화면(SSE) — 데몬의 화면 흐름(POST /stream)을 작업마다 exec 하나로 받아 보는 창에 나눠 준다.
 * 흐름을 못 쓰면(옛 이미지·한도·끊김) 화면이 종전 주기 조회로 돌아간다.
 */
export const BROWSER_STREAM = {
    /** 비상 끄기 — TASK_SANDBOX_BROWSER_STREAM=false 면 흐름을 열지 않고 화면이 주기 조회만 쓴다. */
    ENABLED: process.env.TASK_SANDBOX_BROWSER_STREAM !== 'false',
    /** 한 사용자의 동시 흐름 상한 */
    MAX_PER_USER: intEnv(process.env.TASK_SANDBOX_BROWSER_STREAM_MAX_PER_USER, 4),
    /** 이 서버의 동시 흐름 상한 */
    MAX_TOTAL: intEnv(process.env.TASK_SANDBOX_BROWSER_STREAM_MAX_TOTAL, 32),
    /** 동시에 화면을 받는 작업 수 상한(작업마다 docker exec 하나) */
    MAX_TASKS: intEnv(process.env.TASK_SANDBOX_BROWSER_STREAM_MAX_TASKS, 8),
    /** 흐름 하나의 최대 길이(ms) — 넘으면 끝내고 화면이 다시 연다(인증을 다시 확인한다) */
    MAX_DURATION_MS: intEnv(process.env.TASK_SANDBOX_BROWSER_STREAM_MAX_DURATION_MS, 10 * 60_000),
    /** 연결 유지 주석을 보내는 간격(ms) — 프록시의 유휴 끊김을 막는다 */
    HEARTBEAT_MS: 15_000,
    /** 제어권·세대를 다시 읽는 간격(ms) — 작업마다 한 번 */
    SESSION_RECHECK_MS: 1000,
    /** 토큰을 다시 확인하는 간격(ms) — 로그아웃(토큰 폐기)을 잡는다 */
    AUTH_RECHECK_MS: 60_000,
    /** 마지막 구독이 끝난 뒤 exec 를 남겨 두는 시간(ms) — 화면 전환 사이에 다시 붙는 비용을 줄인다 */
    IDLE_GRACE_MS: 5000,
    /** 데몬 연결이 끊겼을 때 다시 붙기 전 대기(ms)와, 화면을 한 장도 못 받고 연달아 끊긴 횟수의 상한 */
    RESTART_DELAY_MS: 2000,
    MAX_RESTART_FAILURES: 3,
    /** 받는 창 하나에 쌓아 두는 프레임 아닌 줄의 상한 — 넘으면 그 창을 끊는다 */
    MAX_PENDING_EVENTS: 32,
} as const;
