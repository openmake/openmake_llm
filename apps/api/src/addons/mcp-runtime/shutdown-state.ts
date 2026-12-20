/**
 * MCP 런타임의 "종료 중" 표식 — Base 종료 절차가 첫 단계에서 포트 훅(`ToolRuntime.beginShutdown`)으로 켠다.
 *
 * 배포 재시작 때 프로세스 관리자(pm2 — 기본 treekill)는 종료 신호를 앱의 자식 프로세스에도 함께 보낸다. `docker run` 은 받은
 * 신호를 컨테이너로 넘기고(sig-proxy) `--init` 이 서버 프로세스에 전달해, 신호 처리기가 없는 서버는 감독기의 정리(shutdownAll)보다
 * 먼저 끝난다. 그 끊김은 장애가 아니라 종료의 일부다 — 표식이 켜진 뒤에는 크래시로 기록하지 않고, 새로 띄우거나 다시 잇지 않는다
 * (2026-12-20 운영 실측: context-mode 의 7일 크래시 21건 중 20건이 종료 신호와 같은 초).
 *
 * 프로세스당 한 번 켜지고 꺼지지 않는다(종료는 되돌릴 수 없다). 감독기가 아직 없을 때 켜져도 나중에 만든 감독기가 읽는다.
 *
 * @module addons/mcp-runtime/shutdown-state
 */

/** 종료 중 끊긴 인스턴스의 stopped 행에 남기는 사유 머리말 — 부팅 정리의 'process restart' 와 구분한다 */
export const MCP_SHUTDOWN_STOP_NOTE = 'process shutdown';

let started = false;

/** 종료 절차가 시작됐다 — 이후의 끊김은 정상 종료로 다룬다 */
export function beginMcpShutdown(): void {
    started = true;
}

export function isMcpShutdownStarted(): boolean {
    return started;
}

/** 테스트 전용 — 표식을 되돌린다 */
export function resetMcpShutdownForTest(): void {
    started = false;
}
