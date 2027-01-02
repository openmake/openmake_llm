/**
 * 설치하다 메모리 상한에 걸려 죽은 MCP 서버를 알아보는 설정 (L2 config). 설치를 마칠 때 쓰는 상한은 MCP_SANDBOX_INSTALL_MEMORY(기본 2g).
 *
 * 새 판으로 올릴 때 옛 판의 npm 다운로드 캐시가 남아 있으면 npm 이 내려받기를 기다리지 않고 한꺼번에 풀어 메모리를 훨씬 많이 쓴다
 * (격리 실측 최대: agentdb 3.10.1 1.06GB · agentic-flow 3.5.5 1.39GB · ruflo 3.88.29 1.51GB — 512m·1g 에서는 모두 죽고 2g 에서는 됐다).
 * 설치한 뒤의 실행은 평소 상한으로 충분하다.
 *
 * @module config/mcp-install-recovery
 */
import type { McpConnectErrorCode } from './mcp-connect-errors';

export const MCP_INSTALL_RECOVERY = {
    /** docker 명령(기록 읽기·남은 컨테이너 없애기) 한 번의 제한 */
    DOCKER_TIMEOUT_MS: parseInt(process.env.MCP_INSTALL_RECOVERY_DOCKER_TIMEOUT_MS || '', 10) || 10000,
    /** 설치 컨테이너를 없애 보는 횟수와 사이 간격 */
    REMOVE_ATTEMPTS: 3,
    REMOVE_RETRY_MS: 1000,
    /** 기록을 찾는 기간의 앞뒤 여유 — 도커가 VM 안에서 돌면 시계가 조금 다르다. 실패했을 때만 이만큼 더 걸린다 */
    CLOCK_MARGIN_MS: parseInt(process.env.MCP_INSTALL_RECOVERY_CLOCK_MARGIN_MS || '', 10) || 2000,
} as const;

/**
 * npx 가 설치하는 동안만 설치 폴더에 두는 잠금 폴더(npm 11 libnpmexec). 스스로 끝나면 지우고, 강제로 죽으면 남는다 — 설치하다
 * 죽었다는 증거다. 남은 잠금은 60초 동안 다른 npx 가 그 폴더에 들어오지 못하게 하고, 잡고 있는 npx 는 1초마다 시각을 고친다.
 */
export const NPX_INSTALL_LOCK = 'concurrency.lock';

/** 레지스트리의 패키지 스펙(`이름`·`이름@판`) — 폴더·파일·주소 스펙은 npx 가 설치 폴더 이름을 다르게 정한다 */
export const NPX_REGISTRY_SPEC_RE = /^(?:@[\w.-]+\/)?\w[\w.-]*(?:@[^\s/:]+)?$/;

/** 메모리 부족이었는지 물어볼 연결 실패 — 띄운 프로세스가 죽거나 답하지 않은 것. 띄우기 전에 거절한 것은 묻지 않는다 */
export const MCP_INSTALL_RECOVERY_CODES: ReadonlySet<McpConnectErrorCode> = new Set<McpConnectErrorCode>(['process_exited', 'timeout', 'unknown']);
