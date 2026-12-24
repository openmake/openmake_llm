/**
 * ============================================================
 * External Provider — 추론만 온 턴 복구 테스트
 * ============================================================
 *
 * 회귀(2026-09-11): 로컬 thinking 턴이 본문 없이 깨진 추론만 내고 끝나자 스트림 파서가 그 추론을
 * 답변으로 승격해 `The user is "The user1. <tool_result> …` 가 답변으로 저장됐다.
 * 수정: 파서는 승격하지 않고 빈 본문을 돌려준다(llm/reasoning-only-recovery). 여기서는
 *   ① 빈 응답 방어(B)의 도구를 끈 재요청 1회가 정상 답변을 받는지
 *   ② 재요청도 본문이 없으면 추론을 올리지 않고 정해진 안내문으로 답하는지(D — 하네스 C3, 종전 최후 수단은 추론을 노출했다)
 * 를 고정한다.
 */

jest.mock('../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));
jest.mock('../chat/prompt', () => ({
    getExternalProviderSystemGuards: () => '[GUARD]',
}));
jest.mock('../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools: jest.fn().mockResolvedValue([
            { type: 'function', function: { name: 'web_search', description: '', parameters: {} } },
        ]),
        listTools: jest.fn().mockResolvedValue([]),
        executeTool: jest.fn().mockResolvedValue({ content: [{ type: 'text', text: '결과' }] }),
        getUserToolGroups: () => [],
        normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }),
        callUserServerTool: jest.fn().mockResolvedValue(null),
        runWithUserInputContext: (_c: unknown, fn: () => unknown) => fn(),
        ensureUserToolsForTask: jest.fn().mockResolvedValue(undefined),
        releaseUserToolsForTask: jest.fn().mockResolvedValue(undefined),
        onUserLogin: jest.fn(), onUserLogout: jest.fn(), onChatStart: jest.fn(), onChatEnd: jest.fn(),
        onServerReady: jest.fn(), shutdown: jest.fn(),
    }),
}));
const recordChatRequest = jest.fn();
jest.mock('../services/chat-service/chat-request-recorder', () => ({
    ...jest.requireActual('../services/chat-service/chat-request-recorder'),
    recordChatRequestFireAndForget: (...a: unknown[]) => recordChatRequest(...a),
}));
// env 파생 상수 고정 (jest .env 의존 테스트 방지): 턴 5, wall-clock 가드 off
jest.mock('../config/runtime-limits', () => {
    const actual = jest.requireActual('../config/runtime-limits');
    return {
        ...actual,
        AGENT_LOOP_LIMITS: { ...actual.AGENT_LOOP_LIMITS, MAX_TURNS: 5, MAX_WALL_CLOCK_MS: 0 },
    };
});

import { streamFromExternalProvider } from '../services/chat-service/external-fallback';
import { getEmptyAnswerNotice } from '../prompts/chat-empty-answer';

/** 2026-09-11 운영에서 답변으로 저장된 깨진 추론 원문 */
const GARBAGE_REASONING = 'The user is "The user1.\n<tool_result> 这个 is the2026-09-11:00 (</thinking>\n</functions>';

type Turn = { content: string; thinking?: string };

/** 턴마다 정해진 응답(본문·추론)을 돌려주는 fake 로컬 provider. 도구 호출은 하지 않는다. */
function makeResolved(turns: Turn[], calls: Array<{ hadTools: boolean }>) {
    let n = 0;
    return {
        providerId: 'local-llm',
        modelId: 'test-model',
        fullId: 'local-llm:test-model',
        provider: {
            getCapabilities: () => ({ vision: false, toolCalling: true }),
            streamChat: jest.fn().mockImplementation(async (opts: any, cbs: any) => {
                const turn = turns[Math.min(n, turns.length - 1)];
                n++;
                calls.push({ hadTools: Array.isArray(opts.tools) && opts.tools.length > 0 });
                if (turn.thinking) cbs?.onThinking?.(turn.thinking);
                if (turn.content) cbs?.onToken?.(turn.content);
                return {
                    content: turn.content,
                    ...(turn.thinking ? { thinking: turn.thinking } : {}),
                    toolCalls: [],
                    finishReason: 'stop',
                };
            }),
        },
    } as any;
}

const webSearchTool = {
    type: 'function' as const,
    function: { name: 'web_search', description: '웹 검색', parameters: { type: 'object', properties: {} } },
};

async function run(turns: Turn[]) {
    const calls: Array<{ hadTools: boolean }> = [];
    const streamed: string[] = [];
    const result = await streamFromExternalProvider(
        { currentUserContext: null, allowedTools: [webSearchTool] } as any,
        makeResolved(turns, calls),
        { message: 'ㅎㅇ', userId: 'guest', history: [] } as any,
        (token) => { if (token) streamed.push(token); },
        {},
    );
    return { result, calls, streamed: streamed.join('') };
}

describe('External Provider — 추론만 온 턴', () => {
    it('첫 턴이 추론만이면 도구를 끈 재요청 1회로 정상 답변을 받는다 — 깨진 추론은 답변에 없다', async () => {
        const answer = '안녕하세요! 무엇을 도와드릴까요?';
        const { result, calls, streamed } = await run([
            { content: '', thinking: GARBAGE_REASONING },
            { content: answer },
        ]);

        expect(calls.length).toBe(2);
        expect(calls[1].hadTools).toBe(false);
        expect(result).toBe(answer);
        expect(streamed).not.toContain('The user1');
    });

    // 하네스 C3 — 종전 최후 수단(추론을 답변으로 노출)은 CLAUDE.md "추론만 나온 턴" 과 어긋났다(깨진 추론이 답변으로 저장됨). 새 계약으로 고침.
    it('재요청도 추론만이면 추론을 답변으로 올리지 않고 정해진 안내문으로 답한다 — 추론은 답변·스트림 어디에도 없다', async () => {
        const { result, calls, streamed } = await run([
            { content: '', thinking: '첫 번째 추론' },
            { content: '', thinking: GARBAGE_REASONING },
        ]);

        expect(calls.length).toBe(2);
        expect(result).toBe(getEmptyAnswerNotice('ko'));
        expect(streamed).toBe(getEmptyAnswerNotice('ko'));
        expect(result).not.toContain('The user1');
        expect(streamed).not.toContain('두 번째');
        // RSI 증거가 "생각만 하다 끝난 턴" 을 그냥 빈 답과 구분한다
        expect(recordChatRequest).toHaveBeenLastCalledWith(expect.objectContaining({ errorCode: 'EMPTY_ANSWER', reasoningOnly: true }));
    });

    it('추론도 없이 두 번 다 빈 본문이면 빈 답변 대신 안내문으로 답하고, 요청 기록은 정상 완료와 구분한다(EMPTY_ANSWER)', async () => {
        recordChatRequest.mockClear();
        const { result, calls } = await run([{ content: '' }, { content: '' }]);
        expect(calls.length).toBe(2);
        expect(result).toBe(getEmptyAnswerNotice('ko'));
        expect(recordChatRequest).toHaveBeenCalledWith(expect.objectContaining({ status: 'error', errorCode: 'EMPTY_ANSWER', reasoningOnly: false }));
    });

    it('정상 답변은 종전처럼 ok 로 기록한다', async () => {
        recordChatRequest.mockClear();
        await run([{ content: '바로 답합니다.' }]);
        expect(recordChatRequest).toHaveBeenCalledWith(expect.objectContaining({ status: 'ok' }));
        expect(recordChatRequest.mock.calls[0][0]).not.toHaveProperty('errorCode');
    });

    it('정상 답변 턴에는 개입하지 않는다', async () => {
        const { result, calls } = await run([{ content: '바로 답합니다.', thinking: '짧은 추론' }]);

        expect(calls.length).toBe(1);
        expect(result).toBe('바로 답합니다.');
    });
});
