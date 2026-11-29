/** 토론 결과 전송 — 완성된 답변을 글자마다 보내면 WS 메시지 수만 개로 몰려 화면이 멈춘다(2026-11-29). */
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));
const startDiscussion = jest.fn();
jest.mock('../engine', () => ({ createDiscussionEngine: () => ({ startDiscussion }) }));
jest.mock('../config', () => ({
    ...jest.requireActual('../config'),
    DISCUSSION_FACTCHECK: { ...jest.requireActual('../config').DISCUSSION_FACTCHECK, ENABLED: false },
}));

import { DiscussionStrategy } from '../strategy';
import type { DiscussionStrategyContext } from '../strategy-types';

const ANSWER = '토론 결과 😀 '.repeat(2_500);

function run(overrides: Partial<DiscussionStrategyContext> = {}) {
    const tokens: string[] = [];
    const ctx = {
        req: { message: '주제', userLanguagePreference: 'ko' },
        client: {},
        onToken: (t: string) => { tokens.push(t); },
        formatDiscussionResult: () => ANSWER,
        ...overrides,
    } as unknown as DiscussionStrategyContext;
    return { tokens, done: new DiscussionStrategy().execute(ctx) };
}

describe('DiscussionStrategy — 결과 전송', () => {
    beforeEach(() => startDiscussion.mockResolvedValue({ totalTime: 1, participants: [] }));

    it('긴 결과를 묶음으로 보내고 합치면 반환한 답변과 같다', async () => {
        const { tokens, done } = run();
        const result = await done;
        expect(tokens.join('')).toBe(ANSWER);
        expect(result.response).toBe(ANSWER);
        expect(tokens.length).toBeLessThan(ANSWER.length / 10);
    });

    it('전송 중 중단되면 남은 묶음을 보내지 않는다', async () => {
        const ac = new AbortController();
        const tokens: string[] = [];
        const { done } = run({ abortSignal: ac.signal, onToken: (t: string) => { tokens.push(t); ac.abort(); } });
        await expect(done).rejects.toThrow('ABORTED');
        expect(tokens).toHaveLength(1);
    });

    it('토론이 실패하면 안내문을 보내고 그대로 반환한다', async () => {
        startDiscussion.mockRejectedValue(new Error('engine down'));
        const { tokens, done } = run();
        const result = await done;
        expect(result.response).toContain('오류가 발생했습니다');
        expect(tokens.join('')).toBe(result.response);
    });
});
