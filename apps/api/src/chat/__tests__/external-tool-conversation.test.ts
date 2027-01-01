/** 외부 provider 로 가는 도구 대화 — 로컬과 같은 대화·설정이 어댑터에 닿고, 잘린 호출을 내보내지 않는다 */
import { processExternalToolCalling } from '../external-tool-calling';

const TOOLS = [{ type: 'function' as const, function: { name: 'list', description: '', parameters: { type: 'object' as const, properties: {} } } }];
const HISTORY = [
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list', arguments: '{"path":"."}' } }] },
    { role: 'tool', content: 'a.txt', tool_call_id: 'c1' },
];

function run(result: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    const streamChat = jest.fn(async (..._a: unknown[]) => ({ content: '', ...result }));
    const done = processExternalToolCalling({
        message: '폴더를 봐', history: HISTORY, tools: TOOLS, client: {} as never, onToken: () => {},
        externalProvider: { provider: { streamChat } as never, modelId: 'vendor/model' },
        toolConversation: { userAt: 0, questionKey: 'q', answeredCallsKey: null, options: { temperature: 0.3, num_predict: 50 } },
        ...extra,
    });
    return { done, sent: () => streamChat.mock.calls[0][0] as Record<string, unknown> & { messages: Array<Record<string, unknown>> } };
}

describe('외부 provider 도구 대화', () => {
    it('사용자 글을 제자리에 두고 호출 id 와 결과 id 를 함께 넘긴다', async () => {
        const { done, sent } = run({ content: '됐습니다' });
        await expect(done).resolves.toEqual({ response: '됐습니다', finish_reason: 'stop' });
        expect(sent().messages.slice(1)).toEqual([
            { role: 'user', content: '폴더를 봐' },
            { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list', arguments: { path: '.' } } }] },
            { role: 'tool', content: 'a.txt', tool_call_id: 'c1' },
        ]);
        expect(sent()).toMatchObject({ temperature: 0.3, maxTokens: 50, tools: TOOLS });
    });

    it('상류가 상한에서 잘랐으면 불완전한 호출을 빼고 length 로 끝낸다', async () => {
        const { done } = run({
            finishReason: 'tool_calls', upstreamFinishReason: 'length',
            toolCalls: [{ id: 'a', name: 'list', args: { path: 'x' } }, { id: 'b', name: 'list', args: {}, argumentsInvalid: true }],
        });
        await expect(done).resolves.toMatchObject({ finish_reason: 'length', tool_calls: [{ id: 'a', function: { arguments: '{"path":"x"}' } }] });
    });

    it('상류가 끝났다고 하지 않고 끊겼으면 인자가 오지 않은 호출을 빼고 length 로 끝낸다', async () => {
        const { done } = run({ finishReason: 'tool_calls', endedEarly: true, toolCalls: [{ id: 'a', name: 'list', args: {} }, { id: 'b', name: 'list', args: { path: 'x' } }] });
        await expect(done).resolves.toMatchObject({ finish_reason: 'length', tool_calls: [{ id: 'b' }] });
    });

    it.each([{ finishReason: 'length' }, { finishReason: 'stop', upstreamFinishReason: 'length' }])('글만 잘려도 length 다: %j', async (reason) => {
        await expect(run({ content: '여기까', ...reason }).done).resolves.toEqual({ response: '여기까', finish_reason: 'length' });
    });

    it('도구가 없으면 tool_choice 도 보내지 않는다', async () => {
        const { done, sent } = run({ content: 'x' }, { tools: [], tool_choice: 'auto' });
        await done;
        expect(sent()).not.toHaveProperty('tools');
        expect(sent()).not.toHaveProperty('tool_choice');
    });

    it('toolConversation 이 없으면 사용자 글이 맨 뒤다', async () => {
        const { done, sent } = run({ content: 'x' }, { toolConversation: undefined });
        await done;
        expect(sent().messages.map((m) => m.role)).toEqual(['system', 'assistant', 'tool', 'user']);
    });
});
