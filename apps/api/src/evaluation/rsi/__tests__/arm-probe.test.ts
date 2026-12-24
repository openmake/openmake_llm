/** 팔 조건 걸기 — 지침이 실제 프롬프트 경로에 실리고, 모든 모델 호출을 세며, 끝나면 원래대로 돌아가는지. */
const chat = jest.fn();
const processMessage = jest.fn();
jest.mock('../../../llm', () => {
    class LLMClient {
        config: { quotaExempt?: boolean };
        constructor(public model: string, quotaExempt = false) { this.config = { quotaExempt }; }
    }
    (LLMClient.prototype as unknown as { chat: unknown }).chat = function (...args: unknown[]) { return chat(...args); };
    return { LLMClient };
});
jest.mock('../../../services/ChatService', () => {
    class ChatService {}
    (ChatService.prototype as unknown as { processMessage: unknown }).processMessage = function (...args: unknown[]) { return processMessage(...args); };
    return { ChatService };
});

import { LLMClient } from '../../../llm';
import { getAgentTaskSystemPrompt } from '../../../prompts/agent-task-prompt';
import { ChatService } from '../../../services/ChatService';
import { installArmProbe, type ArmProbe } from '../arm-probe';

const client = (model = 'm', external = false): LLMClient => new (LLMClient as unknown as new (m: string, e: boolean) => LLMClient)(model, external);
const service = (): ChatService => new (ChatService as unknown as new () => ChatService)();
const messages = [{ role: 'user' as const, content: '가'.repeat(30) }];
const arm = (over: Partial<Parameters<ArmProbe['run']>[0]> = {}) => ({ instruction: '새 지침', seed: 42, remainingTokens: 1_000, ...over });

let probe: ArmProbe;
beforeEach(() => {
    chat.mockReset().mockResolvedValue({ content: 'ok', metrics: { prompt_tokens: 70, completion_tokens: 30 } });
    processMessage.mockReset().mockResolvedValue('응답');
    probe = installArmProbe();
});
afterEach(() => probe.uninstall());

test('후보 지침은 에이전트 작업 프롬프트와 채팅 요청에 실리고, 기준에는 실리지 않는다', async () => {
    const base = getAgentTaskSystemPrompt();
    const during = async (instruction: string | null): Promise<string> => {
        let prompt = '';
        await probe.run(arm({ instruction }), async () => { prompt = getAgentTaskSystemPrompt(); await service().processMessage({ message: 'q', turnSystemPromptPart: '기존 조각' } as never, () => undefined); });
        return prompt;
    };
    expect(await during('새 지침')).toBe(`${base}\n\n새 지침`);
    expect(processMessage.mock.calls[0][0]).toEqual({ message: 'q', turnSystemPromptPart: '기존 조각\n\n새 지침' });
    expect(await during(null)).toBe(base);
    expect(processMessage.mock.calls[1][0]).toEqual({ message: 'q', turnSystemPromptPart: '기존 조각' });
    expect(getAgentTaskSystemPrompt()).toBe(base);
});

test('모델을 여러 번 불러도 모두 더하고, 가장 많이 쓴 모델을 알려 준다', async () => {
    const { usage } = await probe.run(arm(), async () => { await client('small').chat(messages); await client('main').chat(messages); await client('main').chat(messages); });
    expect(usage).toEqual({ tokens: 300, unreportedCalls: 0, model: 'main', budgetExceeded: false });
});

test('로컬 모델에만 표본 시드를 싣고, 호출자가 정한 시드는 덮지 않는다', async () => {
    await probe.run(arm(), async () => { await client().chat(messages, { temperature: 0 }); await client().chat(messages, { seed: 7 }); await client('x', true).chat(messages, { temperature: 1 }); });
    expect(chat.mock.calls.map((c) => c[1])).toEqual([{ temperature: 0, seed: 42 }, { seed: 7 }, { temperature: 1 }]);
});

test('남은 예산을 다 쓰면 다음 호출을 막는다', async () => {
    const r = await probe.run(arm({ remainingTokens: 150 }), async () => { for (let i = 0; i < 5; i++) await client().chat(messages); });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ ok: false, usage: { tokens: 200, budgetExceeded: true } });
});

test('끊긴 호출은 보낸 글과 받은 글로 어림해 센다. 사용량을 알려 주지 않은 호출은 따로 센다', async () => {
    chat.mockImplementationOnce(async (_m, _o, onToken: (t: string) => void) => { onToken('나'.repeat(60)); throw new Error('ABORTED'); });
    const cut = await probe.run(arm(), () => client().chat(messages, undefined, () => undefined));
    expect(cut).toMatchObject({ ok: false, usage: { tokens: 30, unreportedCalls: 0 } });
    chat.mockResolvedValueOnce({ content: 'ok' });
    expect((await probe.run(arm(), () => client().chat(messages))).usage).toMatchObject({ tokens: 0, unreportedCalls: 1, model: null });
});

test('앞 팔에서 늦게 끝난 호출은 다음 팔에 섞이지 않는다', async () => {
    let release = (): void => undefined;
    chat.mockImplementationOnce(() => new Promise((r) => { release = () => r({ content: '', metrics: { prompt_tokens: 900 } }); }));
    let late: Promise<unknown> = Promise.resolve();
    await probe.run(arm(), async () => { late = client().chat(messages); });
    const second = await probe.run(arm(), async () => { release(); await late; await client().chat(messages); });
    expect(second.usage.tokens).toBe(100);
});

test('두 팔을 겹쳐 돌릴 수 없고, 걷어 내면 원래 함수로 돌아간다', async () => {
    await probe.run(arm(), async () => { await expect(probe.run(arm(), async () => 1)).rejects.toThrow(/아직 돌고 있다/); });
    probe.uninstall();
    await client().chat(messages, { temperature: 0 });
    expect(chat).toHaveBeenLastCalledWith(messages, { temperature: 0 });
});
