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
