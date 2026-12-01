/**
 * 토론 채팅 모드 — 요청의 modes 로 켜지고, 턴(요청·모델·토큰·진행·중단)을 전략에 그대로 넘긴다.
 * 모드 모듈은 매니페스트 entry 로 실행 중에 불려 정적 import 그래프에 없다 — 이 파일이 그 모듈의 시험이다.
 */
const execute = jest.fn();
jest.mock('../strategy', () => ({
    DiscussionStrategy: class {
        execute = (...args: unknown[]) => execute(...args);
    },
}));

import { __setChatModesForTest, collectActiveModes, getChatModes, type ChatModeRunParams } from '../../../services/chat-service/chat-modes';
import { discussionChatMode } from '../chat-mode';
import type { DiscussionResult } from '../engine';

function params(overrides: Partial<ChatModeRunParams> = {}): ChatModeRunParams {
    return {
        req: { message: '주제', userLanguagePreference: 'ko' },
        client: { model: 'm' },
        onToken: jest.fn(),
        ...overrides,
    } as unknown as ChatModeRunParams;
}

beforeEach(() => {
    execute.mockReset().mockResolvedValue({ response: '답변' });
    __setChatModesForTest(null);
});
afterAll(() => __setChatModesForTest(null));

describe('discussion 채팅 모드', () => {
    it('매니페스트 진입점이 이 모드이고 WS·REST 모두 modes 로 켜진다', () => {
        expect(getChatModes()).toContain(discussionChatMode);
        for (const transport of ['ws', 'rest'] as const) {
            expect(collectActiveModes({ modes: { discussion: true } }, transport)).toEqual({ discussion: true });
        }
    });

    it('요청·모델·토큰·진행 콜백을 전략에 그대로 넘기고 응답 본문을 돌려준다', async () => {
        const onProgress = jest.fn();
        const p = params({ onProgress });
        execute.mockImplementation(async (ctx: { onProgress: (e: unknown) => void }) => {
            ctx.onProgress({ phase: 'discussing', message: '라운드 1/3', progress: 30 });
            return { response: '답변' };
        });

        await expect(discussionChatMode.run(p)).resolves.toBe('답변');

        const ctx = execute.mock.calls[0][0];
        expect(ctx.req).toBe(p.req);
        expect(ctx.client).toBe(p.client);
        expect(ctx.onToken).toBe(p.onToken);
        expect(onProgress.mock.calls).toEqual([[{ phase: 'discussing', message: '라운드 1/3', progress: 30 }]]);
    });

    it('중단 신호를 전략에 넘기고, 중단되면 중단 검사가 던진다', async () => {
        const ac = new AbortController();
        await discussionChatMode.run(params({ abortSignal: ac.signal }));
        const ctx = execute.mock.calls[0][0];
        expect(ctx.abortSignal).toBe(ac.signal);
        expect(() => ctx.checkAborted()).not.toThrow();
        ac.abort();
        expect(() => ctx.checkAborted()).toThrow('ABORTED');
    });

    it('결과는 토론 결과 제목이 있는 본문으로 만든다', async () => {
        await discussionChatMode.run(params());
        const body = execute.mock.calls[0][0].formatDiscussionResult({
            discussionSummary: '요약', finalAnswer: '종합 답변', participants: ['a', 'b'], opinions: [], totalTime: 1,
        } as unknown as DiscussionResult);
        expect(body).toContain('멀티 에이전트 토론 결과');
        expect(body).toContain('종합 답변');
    });
});
