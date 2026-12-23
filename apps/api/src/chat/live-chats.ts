/**
 * 지금 답을 만들고 있는 채팅 — 사용자별로 모아 두고, 그 사용자의 자격증명이 폐기되거나 계정이 닫히면 한꺼번에 중단한다(보안 점검 H-4·H-11).
 *
 * 폐기·비활성화·삭제는 새 요청만 막는다. 이미 인증을 통과한 채팅은 REST·OpenAI 호환 API 든 소켓이 끊긴 WS 든 도구 루프를 끝까지 돌며
 * 백그라운드 작업을 위임하거나 도구를 부를 수 있다. 모든 채팅이 지나는 ChatRequestHandler.processChat 이 여기에 등록한다.
 * 이 프로세스의 채팅만 중단한다(utils/event-bus 와 같은 한계).
 *
 * @module chat/live-chats
 */
import { getEventBus, stopsLiveWork, USER_AUTH_REVOKED, type UserAuthRevokedEvent } from '../utils/event-bus';
import { createLogger } from '../utils/logger';

const log = createLogger('LiveChats');
const live = new Map<string, Set<AbortController>>();

/** 채팅을 등록한 채로 run 을 돌린다. run 은 받은 signal 을 원래 signal 대신 쓴다. 사용자를 모르면(게스트) 등록하지 않는다 */
export async function withLiveChat<T>(
    userId: string | null, signal: AbortSignal | undefined, run: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
    if (!userId) return run(signal);
    const controller = new AbortController();
    const chats = live.get(userId) ?? new Set();
    live.set(userId, chats.add(controller));
    try {
        return await run(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
    } finally {
        chats.delete(controller);
        if (chats.size === 0 && live.get(userId) === chats) live.delete(userId);
    }
}

getEventBus().on(USER_AUTH_REVOKED, ({ userId, reason }: UserAuthRevokedEvent) => {
    const chats = live.get(userId);
    if (!chats || !stopsLiveWork(reason)) return;
    log.info(`[LiveChats] ${reason} → 진행 중 채팅 중단: userId=${userId} count=${chats.size}`);
    for (const controller of chats) controller.abort();
});
