/**
 * 깨진 npx 캐시를 치운 뒤의 재설치 — 한 번만 메모리 상한과 연결 제한을 올려 띄운다 (L2 config).
 * 메모리 상한은 MCP_SANDBOX_INSTALL_MEMORY(기본 2g, sandbox-browser).
 *
 * 설치할 때만 평소보다 메모리를 훨씬 많이 쓰는 서버가 있다(격리 실측 최대: agentdb 3.10.1 1.06GB · agentic-flow 3.5.5 1.39GB ·
 * ruflo 3.88.29 1.51GB — 512m·1g 에서는 모두 죽고 2g 에서는 됐다). 설치한 뒤의 실행은 평소 상한으로 충분하다.
 *
 * @module config/mcp-install-recovery
 */
export const MCP_INSTALL_RECOVERY = {
    /** 설치하며 띄울 때 연결을 기다리는 시간 — 평소(SDK 기본 60초)로는 모자란다. 빈 캐시에서 ruflo 가 64초(CPU 1개) 걸려 약 세 배로 둔다 */
    CONNECT_TIMEOUT_MS: parseInt(process.env.MCP_INSTALL_CONNECT_TIMEOUT_MS || '', 10) || 180000,
    /** docker 명령(남은 컨테이너 찾기·없애기) 한 번의 제한 */
    DOCKER_TIMEOUT_MS: parseInt(process.env.MCP_INSTALL_RECOVERY_DOCKER_TIMEOUT_MS || '', 10) || 10000,
    /** 컨테이너를 없애 보는 횟수와 사이 간격 */
    REMOVE_ATTEMPTS: 3,
    REMOVE_RETRY_MS: 1000,
    /** 없애지 못한 설치 컨테이너를 다시 없애 보는 횟수와 사이 간격 — 다 써도 그 서버의 다음 시작과 앱 종료 때 다시 해 본다 */
    LEFTOVER_RETRIES: 10,
    LEFTOVER_RETRY_MS: parseInt(process.env.MCP_INSTALL_LEFTOVER_RETRY_MS || '', 10) || 60000,
} as const;
