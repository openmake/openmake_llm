/**
 * 도구 호출이 사용자 서버가 뜨기를 기다리는 한 번 — 도구 실행 시간 제한과 호출자의 중단이 닿는다.
 * 기다림만 끝나고 시작은 이어진다: 같은 시작을 다른 호출과 채팅이 함께 쓴다.
 *
 * @module addons/mcp-runtime/pool-wait
 */
import { MCP_EXTERNAL_TOOL_LIMITS } from '../../config/timeouts';
import { createLogger } from '../../utils/logger';

const logger = createLogger('McpPoolWait');

/** ready 는 시작이 모두 끝났다(실패한 서버가 있어도), expired 는 시간이 다 됐다, aborted 는 호출자가 끊었다 */
export type PoolWait = 'ready' | 'expired' | 'aborted';

/** 기다리는 시간이 다 됐는데 부를 서버가 아직 뜨지 않았다 */
export class ServerStillStartingError extends Error {
    constructor(toolName: string) {
        super(`서버가 연결되지 않아 도구를 실행하지 않았습니다(아직 시작하는 중): ${toolName} — 잠시 뒤 같은 인자로 다시 호출하세요.`);
        this.name = 'ServerStillStartingError';
    }
}

/** 사용자 MCP 풀 보장 — supervisor 가 없으면(부팅 전·테스트) no-op, 실패는 도구 실패로 이어지게 삼킨다 */
async function startUserPool(userId: string, reason: string, since: number, signal: AbortSignal): Promise<void> {
    const { getLifecycleSupervisor } = await import('./lifecycle-supervisor');
    try {
        await getLifecycleSupervisor()?.ensureUserServers(userId, reason, { since, signal });
    } catch (e) {
        logger.warn(`사용자 MCP 풀 보장 실패 u=${userId} (${reason}): ${e instanceof Error ? e.message : String(e)}`);
    }
}

/** `since` 는 이 호출을 시작할 때의 해제 번호 — 그 뒤에 해제한 서버는 띄우지 않는다 */
export async function waitForUserPool(userId: string, reason: string, since: number, signal?: AbortSignal): Promise<PoolWait> {
    if (signal?.aborted) return 'aborted'; // 이미 끊은 호출 때문에 서버를 띄우지 않는다
    const stop = new AbortController(); // 기다리기를 그만두면 시작에 건 구독도 걷는다 — 시작은 이어진다
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    try {
        return await Promise.race([
            startUserPool(userId, reason, since, stop.signal).then((): PoolWait => 'ready'),
            new Promise<PoolWait>((resolve) => {
                timer = setTimeout(() => {
                    logger.warn(`사용자 MCP 서버가 아직 시작하는 중이라 더 기다리지 않는다 u=${userId} (${reason})`);
                    resolve('expired');
                }, MCP_EXTERNAL_TOOL_LIMITS.EXECUTION_TIMEOUT_MS);
                onAbort = () => resolve('aborted');
                signal?.addEventListener('abort', onAbort, { once: true });
            }),
        ]);
    } finally {
        stop.abort();
        clearTimeout(timer);
        if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
}
