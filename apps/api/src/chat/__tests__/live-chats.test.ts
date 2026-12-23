/**
 * 자격증명 폐기 → 그 사용자의 진행 중 채팅 중단(보안 점검 H-4). REST·OpenAI 호환 API·WS 가 모두 processChat 을 지난다.
 */
import { emitUserAuthRevoked } from '../../utils/event-bus';
import { withLiveChat } from '../live-chats';
import { ChatRequestHandler } from '../request-handler';
import type { ChatRequestParams, ChatResult } from '../request-handler-types';

/** 중단될 때까지(또는 finish 를 부를 때까지) 도는 채팅 */
function openChat(userId: string | null, signal?: AbortSignal) {
    let seen: AbortSignal | undefined;
    let finish!: () => void;
    const done = withLiveChat(userId, signal, (s) => { seen = s; return new Promise<void>((resolve) => { finish = resolve; }); });
    return { get signal() { return seen; }, finish: async () => { finish(); await done; } };
}

describe('withLiveChat', () => {
    it('폐기된 사용자의 채팅을 모두 중단하고 다른 사용자는 그대로 둔다', async () => {
        const [a1, a2, b] = [openChat('A'), openChat('A'), openChat('B')];
        emitUserAuthRevoked({ userId: 'A', reason: 'credentials_revoked' });
        expect([a1, a2, b].map((c) => c.signal!.aborted)).toEqual([true, true, false]);
        await Promise.all([a1, a2, b].map((c) => c.finish()));
    });

    it.each(['account_disabled', 'account_deleted'] as const)('%s 도 진행 중 채팅을 중단한다(보안 점검 H-11)', async (reason) => {
        const chat = openChat('A');
        emitUserAuthRevoked({ userId: 'A', reason });
        expect(chat.signal!.aborted).toBe(true);
        await chat.finish();
    });

    it('역할·비밀번호 변경은 진행 중 답변을 끊지 않는다', async () => {
        const chat = openChat('A');
        for (const reason of ['role_changed', 'password_changed'] as const) emitUserAuthRevoked({ userId: 'A', reason });
        expect(chat.signal!.aborted).toBe(false);
        await chat.finish();
    });

    it('원래 중단 신호도 그대로 통하고, 끝난 채팅은 등록에서 빠진다', async () => {
        const client = new AbortController();
        const [first, second] = [openChat('A', client.signal), openChat('A')];
        client.abort();
        expect([first.signal!.aborted, second.signal!.aborted]).toEqual([true, false]);
        await second.finish();
        emitUserAuthRevoked({ userId: 'A', reason: 'credentials_revoked' });
        expect(second.signal!.aborted).toBe(false);
        await first.finish();
    });

    it('실패한 채팅도 등록에서 빠지고 오류는 그대로 전한다', async () => {
        let seen: AbortSignal | undefined;
        await expect(withLiveChat('A', undefined, async (s) => { seen = s; throw new Error('boom'); })).rejects.toThrow('boom');
        emitUserAuthRevoked({ userId: 'A', reason: 'credentials_revoked' });
        expect(seen!.aborted).toBe(false);
    });

    it('비로그인 채팅은 받은 신호를 그대로 쓴다', async () => {
        const client = new AbortController();
        const chat = openChat(null, client.signal);
        expect(chat.signal).toBe(client.signal);
        await chat.finish();
    });
});

it('processChat 은 폐기로 중단되는 신호로 답을 만든다', async () => {
    let seen: AbortSignal | undefined;
    const run = jest.spyOn(ChatRequestHandler as unknown as { runChat(p: ChatRequestParams): Promise<ChatResult> }, 'runChat').mockImplementation(async (p) => {
        emitUserAuthRevoked({ userId: 'A', reason: 'credentials_revoked' });
        seen = p.abortSignal;
        return {} as ChatResult;
    });
    await ChatRequestHandler.processChat({ message: 'q', userContext: { authenticatedUserId: 'A', userRole: 'user', userId: 'A' } } as ChatRequestParams);
    expect(seen!.aborted).toBe(true);
    run.mockRestore();
});
