/**
 * 채팅 턴의 사용자 서버 띄우기 — 내부 전용 여부가 정해진 뒤에 시작하고, 도구 목록을 만들기 전에 잠깐 기다린다.
 *
 * 시작은 턴을 막지 않는다. 도구 목록은 지금 떠 있는 서버로 만들어지므로 목록을 만들기 직전에 띄우기가 끝나기를 기다리되,
 * 시작한 때부터 MCP_CHAT_START_WAIT_MS 까지만 기다린다. 늦는 서버는 계속 뜨고 다음 턴의 목록에 들어온다.
 *
 * @module services/chat-service/server-start
 */
import { MCP_CHAT_START_WAIT_MS } from '../../config/timeouts';
import { createLogger } from '../../utils/logger';

const logger = createLogger('ChatServerStart');

/**
 * 띄우기를 시작하고, 도구 목록을 만들기 전에 부를 기다림을 돌려준다.
 * 내부 전용 턴이거나 띄울 것이 없는 호출자(REST·Discord)면 아무것도 하지 않는다. 띄우기 실패는 턴을 막지 않는다.
 */
export function startUserServers(
    req: { startUserServers?: () => Promise<void>; abortSignal?: AbortSignal }, internalOnly: boolean | undefined,
): () => Promise<void> {
    const start = req.startUserServers;
    if (internalOnly || !start) return async () => undefined;
    const deadline = Date.now() + MCP_CHAT_START_WAIT_MS;
    const started = (async () => start())().catch((e: unknown) => {
        logger.warn(`사용자 서버 띄우기 실패: ${e instanceof Error ? e.message : String(e)}`);
    });
    const { abortSignal } = req;
    return async () => {
        const remaining = deadline - Date.now();
        if (remaining <= 0 || abortSignal?.aborted) return;
        let stop = (): void => undefined;
        const limit = new Promise<void>((resolve) => { stop = resolve; });
        const timer = setTimeout(stop, remaining);
        abortSignal?.addEventListener('abort', stop, { once: true });
        try {
            await Promise.race([started, limit]);
        } finally {
            clearTimeout(timer);
            abortSignal?.removeEventListener('abort', stop);
        }
    };
}
