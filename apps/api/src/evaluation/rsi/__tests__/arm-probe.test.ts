/** 팔 조건 걸기 — 지침이 실제 프롬프트 경로에 실리고, 모든 모델 호출을 세며, 끝나면 원래대로 돌아가는지. */
const chat = jest.fn();
jest.mock('../../../llm', () => {
    class LLMClient {
        config: { quotaExempt?: boolean };
        model: string;
        constructor(model: string | { model: string }, quotaExempt = false) { this.model = typeof model === 'string' ? model : model.model; this.config = { quotaExempt }; }
    }
    (LLMClient.prototype as unknown as { chat: unknown }).chat = function (...args: unknown[]) { return chat(...args); };
    return { LLMClient };
});
// 운영에서 지침이 실리는 조건 — 이 시험은 DB 없이 승격된 지침 하나를 돌려주게 한다
let mockEngaged = false;
jest.mock('../../../rsi/kill-switch', () => ({ isRsiInjectionAllowed: async () => true, readKillSwitch: async () => ({ engaged: mockEngaged }) }));

import { RSI_GUIDANCE } from '../../../config/rsi';
import { LLMClient } from '../../../llm';
import type { ChatMessage } from '../../../llm/types';
import { guidanceBlock } from '../../../prompts/rsi-guidance';
import { createProviderRoleClient } from '../../../providers/chatgpt-oauth/role-client';
import { resolveGuidance, setGuidanceSource, type GuidanceItem } from '../../../rsi/guidance';
import { createTaskGuidance } from '../../../services/agent-task/rsi-guidance';
import { rsiTurnContext } from '../../../services/chat-service/rsi-guidance';
import { installArmProbe, type ArmProbe } from '../arm-probe';
import { surfacesWithoutRoom, type Companions } from '../companion-guidance';
import { promptHashes } from '../real-executor';
import type { RsiSurface } from '../split-types';

const client = (model = 'm', external = false): LLMClient => new (LLMClient as unknown as new (m: string, e: boolean) => LLMClient)(model, external);
const messages = [{ role: 'user' as const, content: '가'.repeat(30) }];
const arm = (over: Partial<Parameters<ArmProbe['run']>[0]> = {}) => ({ instruction: '새 지침', surface: 'agent_task' as const, seed: 42, remainingTokens: 1_000, ...over });

let probe: ArmProbe;
beforeEach(() => {
    chat.mockReset().mockResolvedValue({ content: 'ok', metrics: { prompt_tokens: 70, completion_tokens: 30 } });
    probe = installArmProbe();
});
afterEach(() => probe.uninstall());

describe('재는 글 = 승격한 뒤에 싣는 글', () => {
    const TEXT = '오래 걸리는 명령은 나눠 실행한다.\n적용하지 않는 경우: 짧은 조회';
    const promoted = (surface: string): GuidanceItem => ({
        id: '7', kind: 'prompt', scope: surface === 'chat' ? { type: 'model', id: 'm' } : { type: 'task_type', id: 'sandbox:interactive' }, text: TEXT, expires_at: '2999-01-01T00:00:00.000Z', stage: 'active',
    });
    afterEach(() => setGuidanceSource());

    /** 운영 코드가 만드는 채팅 구획 */
    const chatBlock = async (): Promise<string | undefined> => (await rsiTurnContext({ userId: 'user-1', agentId: undefined, modelId: 'm' })).guidance?.block;
    /** 운영 코드가 첫 턴에 만드는 에이전트 작업의 시스템 글 */
    const taskSystem = async (): Promise<unknown> => {
        const conversation: ChatMessage[] = [{ role: 'system', content: '머리글\n\n사용자 메모리' }, { role: 'user', content: '목표' }];
        await createTaskGuidance({ conversation, userId: 'user-1', task: { goal: '목표', sandbox_mode: 'interactive' } as never, modelId: () => 'm', onNote: () => undefined })();
        return conversation[0].content;
    };
    const during = async <T>(over: Parameters<typeof arm>[0], fn: () => Promise<T>): Promise<T> => {
        const r = await probe.run(arm(over), fn);
        if (!r.ok) throw r.error;
        return r.value;
    };

    test.each([['chat', chatBlock], ['agent_task', taskSystem]] as const)('%s: 승격된 지침이 실리는 글과 글자까지 같다', async (surface, build) => {
        setGuidanceSource(async (a) => (a.surface === surface ? [{ ...promoted(surface), scope: { type: 'task_type', id: String(a.taskType) } }] : []));
        const live = await build();
        expect(live).toContain(guidanceBlock([TEXT]));
        setGuidanceSource(async () => []);
        expect(await during({ instruction: TEXT, surface }, build)).toBe(live);
    });

    test('기준에는 싣지 않고, 이미 승격된 지침도 팔이 도는 동안에는 섞이지 않는다', async () => {
        setGuidanceSource(async (a) => [{ ...promoted('chat'), scope: { type: 'task_type', id: String(a.taskType) } }]);
        expect(await during({ instruction: null, surface: 'chat' }, chatBlock)).toBeUndefined();
        expect(await during({ instruction: '새 지침', surface: 'chat' }, chatBlock)).toBe(guidanceBlock(['새 지침']));
        // 팔이 끝나면 승격 표를 읽는 운영의 길로 돌아간다(이 시험에는 DB 가 없어 아무것도 싣지 않는다)
        expect(await chatBlock()).toBeUndefined();
    });

    describe('적용 중인 지침과 함께', () => {
        const active = (surface: 'chat' | 'agent_task', texts: readonly string[]): GuidanceItem[] =>
            texts.map((text, i) => ({ ...promoted(surface), id: String(i + 1), scope: surface === 'chat' ? { type: 'model', id: 'm' } : { type: 'task_type', id: 'sandbox:interactive' }, text }));
        const together = (surface: 'chat' | 'agent_task', texts: readonly string[]): Companions => ({ agent_task: [], chat: [], code_agent: [], [surface]: active(surface, texts) });

        test.each([['chat', chatBlock], ['agent_task', taskSystem]] as const)('%s: 기준에도 싣고, 후보는 새로 승격한 지침이 놓일 자리에 놓인다', async (surface, build) => {
            const companions = together(surface, ['먼저 적용한 지침', '둘째 지침']);
            setGuidanceSource(async (a) => (a.surface === surface ? [...active(surface, ['먼저 적용한 지침', '둘째 지침', TEXT])] : []));
            const live = await build();
            expect(live).toContain(guidanceBlock(['먼저 적용한 지침', '둘째 지침', TEXT]));
            expect(await during({ instruction: TEXT, surface, companions }, build)).toBe(live);
            expect(await during({ instruction: null, surface, companions }, build)).toContain(guidanceBlock(['먼저 적용한 지침', '둘째 지침']));
        });

        test.each([['chat', chatBlock], ['agent_task', taskSystem]] as const)('%s: 여러 지침을 합친 후보는 운영처럼 원본을 대신한다 — 기준에는 원본이 그대로 실린다', async (surface, build) => {
            const rows = active(surface, ['원본 하나', '남는 지침', '원본 둘']);
            setGuidanceSource(async (a) => (a.surface === surface ? [...rows, { ...active(surface, [TEXT])[0], id: '9', replaces: ['1', '3'] }] : []));
            const live = await build();
            expect(live).toContain(guidanceBlock(['남는 지침', TEXT]));
            const companions: Companions = { agent_task: [], chat: [], code_agent: [], [surface]: rows.map((r) => (r.id === '2' ? r : { ...r, replaced: true as const })) };
            expect(await during({ instruction: TEXT, surface, companions }, build)).toBe(live);
            expect(await during({ instruction: null, surface, companions }, build)).toContain(guidanceBlock(['원본 하나', '남는 지침', '원본 둘']));
            const { baseline, candidate } = promptHashes(['p'], TEXT, { companions, surfaces: [surface] });
            const without = promptHashes(['p'], TEXT, { companions: together(surface, ['남는 지침']), surfaces: [surface] });
            expect(candidate).toBe(without.candidate);
            expect(baseline).not.toBe(without.baseline);
        });

        test('자리가 없으면 운영처럼 후보가 빠지고, 그 사실을 알린다 — 기준 팔에서는 알릴 것이 없다', async () => {
            const candidate = { surfaces: ['chat'] as RsiSurface[], instruction: '새 지침' };
            for (const texts of [Array.from({ length: RSI_GUIDANCE.MAX_ITEMS }, (_, i) => `지침 ${i}`), ['가'.repeat(RSI_GUIDANCE.MAX_CHARS)]]) {
                const companions = together('chat', texts);
                const run = async (instruction: string | null) => probe.run(arm({ instruction, surface: 'chat', companions }), chatBlock);
                expect(await run('새 지침')).toMatchObject({ ok: true, value: guidanceBlock(texts), usage: { candidateLeftOut: true } });
                expect((await run(null)).usage.candidateLeftOut).toBe(false);
                expect(await surfacesWithoutRoom(probe, candidate, companions, 'm')).toEqual(['chat']);
            }
            expect(await surfacesWithoutRoom(probe, candidate, together('chat', ['하나']), 'm')).toEqual([]);
        });

        test('무엇과 함께 쟀는지에 따라 프롬프트 해시가 다르다', () => {
            const hashes = (texts: readonly string[]) => promptHashes(['p'], TEXT, { companions: together('chat', texts), surfaces: ['chat'] });
            expect(hashes(['가']).baseline).not.toBe(hashes(['나']).baseline);
            expect(hashes(['가']).candidate).not.toBe(hashes(['가']).baseline);
            expect(hashes(['가'])).toEqual(hashes(['가']));
        });
    });

    test('다른 표면에는 싣지 않는다 — 채팅 후보는 채팅이 띄운 작업에 실리지 않는다', async () => {
        setGuidanceSource(async () => []);
        expect(await during({ surface: 'chat' }, taskSystem)).toBe('머리글\n\n사용자 메모리');
    });

    test('후보 프롬프트의 해시는 싣는 구획으로 센다', () => {
        const base = ['p'];
        expect(promptHashes(base, TEXT).candidate).toBe(promptHashes([...base, guidanceBlock([TEXT])], '').baseline);
    });
});

describe('코드 에이전트가 싣는 지침', () => {
    const active = (id: string, text: string, scope: GuidanceItem['scope'] = { type: 'model', id: 'm' }): GuidanceItem => ({ id, kind: 'prompt', scope, text, expires_at: '2999-01-01T00:00:00.000Z', stage: 'active' });
    const companions = (...items: GuidanceItem[]): Companions => ({ agent_task: [], chat: [], code_agent: items });
    const notes = async (over: Parameters<typeof arm>[0]) => {
        const r = await probe.run(arm({ surface: 'code_agent', ...over }), () => probe.clientNotes({ agentId: 'build', modelId: 'm' }));
        if (!r.ok) throw r.error;
        return { notes: r.value, left: r.usage.candidateLeftOut };
    };

    test('기준은 적용 중인 것만, 후보는 그 뒤에 자기를 싣는다 — 클라이언트처럼 한 줄로 편다', async () => {
        const all = companions(active('1', '시험을 먼저 읽는다'));
        expect(await notes({ instruction: null, companions: all })).toEqual({ notes: ['시험을 먼저 읽는다'], left: false });
        expect(await notes({ instruction: '새 지침\n둘째 줄', companions: all })).toEqual({ notes: ['시험을 먼저 읽는다', '새 지침 둘째 줄'], left: false });
        expect(await notes({ instruction: null })).toEqual({ notes: [], left: false });
    });

    test('여러 지침을 합친 후보는 원본을 대신한다 — 기준에는 원본이 그대로 실린다', async () => {
        const all = companions({ ...active('1', '원본'), replaced: true } as GuidanceItem, active('2', '남는 지침'));
        expect((await notes({ instruction: null, companions: all })).notes).toEqual(['원본', '남는 지침']);
        expect(await notes({ instruction: '합친 글', companions: all })).toEqual({ notes: ['남는 지침', '합친 글'], left: false });
    });

    test('운영에서 킬 스위치를 켜 두었어도 팔 안에서는 싣고, 팔 밖에서는 운영의 값을 그대로 본다', async () => {
        mockEngaged = true;
        try {
            expect((await notes({ instruction: '새 지침' })).notes).toEqual(['새 지침']);
            expect(await resolveGuidance({ userId: '', client: 'eval', surface: 'code_agent' })).toMatchObject({ kill_switch: true, items: [] });
        } finally {
            mockEngaged = false;
        }
    });

    test('다른 표면의 후보는 싣지 않는다', async () => {
        expect((await notes({ surface: 'chat', instruction: '채팅 지침' })).notes).toEqual([]);
    });

    test('클라이언트의 상한에 걸려 후보가 빠지면 알린다 — 서버의 상한 안이어도 그렇다', async () => {
        const full = companions(...Array.from({ length: 4 }, (_, i) => active(String(i + 1), String(i).repeat(1024))));
        expect(await notes({ instruction: '새 지침', companions: full })).toMatchObject({ left: true });
        expect(await notes({ instruction: null, companions: full })).toMatchObject({ left: false });
        const candidate = { surfaces: ['code_agent'] as RsiSurface[], instruction: '새 지침' };
        expect(await surfacesWithoutRoom(probe, candidate, full, 'm')).toEqual(['code_agent']);
        expect(await surfacesWithoutRoom(probe, candidate, companions(active('1', '하나')), 'm')).toEqual([]);
    });

    test('도는 팔이 없으면 답하지 않는다', async () => {
        await expect(probe.clientNotes({ modelId: 'm' })).rejects.toThrow(/도는 팔이 없다/);
    });
});

test('모델을 여러 번 불러도 모두 더하고, 가장 많이 쓴 모델을 알려 준다', async () => {
    const { usage } = await probe.run(arm(), async () => { await client('small').chat(messages); await client('main').chat(messages); await client('main').chat(messages); });
    expect(usage).toEqual({ tokens: 300, unreportedCalls: 0, estimatedCalls: 0, unreportedModels: [], model: 'main', budgetExceeded: false, candidateLeftOut: false });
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

describe('사용량이 다 오지 않은 호출', () => {
    /** 보낸 글 30자(32 + 메시지 4)와 받은 글 60자(63)의 어림 */
    const ESTIMATE = 99;
    const stream = (end: () => unknown) => async (_m: unknown, _o: unknown, onToken: (t: string) => void) => { onToken('나'.repeat(60)); return end(); };
    const signalled = (reply: object) => { const ac = new AbortController(); return { signal: ac.signal, answer: stream(() => { ac.abort(); return reply; }) }; };
    const call = (signal?: AbortSignal) => client().chat(messages, undefined, () => undefined, { signal });

    test('던지며 끊긴 호출은 보낸 글과 받은 글로 어림하고, 어림했다고 센다', async () => {
        chat.mockImplementationOnce(stream(() => { throw new Error('ABORTED'); }));
        expect(await probe.run(arm(), () => call())).toMatchObject({ ok: false, usage: { tokens: ESTIMATE, estimatedCalls: 1, unreportedCalls: 0 } });
    });

    test('시간이 다 되어 끊은 스트림은 던지지 않고 사용량 없이 돌아온다 — 어림해 세고, 사용량을 알려 주지 않은 것으로 세지 않는다', async () => {
        const { signal, answer } = signalled({ content: '나'.repeat(60), metrics: {}, aborted: true });
        chat.mockImplementationOnce(answer);
        expect((await probe.run(arm(), () => call(signal))).usage).toMatchObject({ tokens: ESTIMATE, estimatedCalls: 1, unreportedCalls: 0, unreportedModels: [], model: 'm' });
        // 글을 흘려 받지 않은 호출은 돌아온 답으로 센다
        chat.mockResolvedValueOnce({ content: '나'.repeat(60), aborted: true });
        expect((await probe.run(arm(), () => client().chat(messages))).usage).toMatchObject({ tokens: ESTIMATE, estimatedCalls: 1 });
    });

    test('신호가 꺼졌어도 답이 끝까지 왔으면 어림하지 않는다 — 사용량이 없으면 알려 주지 않은 것이다', async () => {
        const { signal, answer } = signalled({ content: 'ok', metrics: {} });
        chat.mockImplementationOnce(answer);
        expect((await probe.run(arm(), () => call(signal))).usage).toMatchObject({ tokens: 0, estimatedCalls: 0, unreportedCalls: 1, unreportedModels: ['m'], model: null });
    });

    test('끝 이유까지 온 답은 그 뒤에 끊겼어도 다 받은 것이다 — 사용량이 없으면 어림하지 않고 알려 주지 않은 것으로 센다', async () => {
        const { signal, answer } = signalled({ content: 'ok', metrics: { finish_reason: 'stop' }, aborted: true });
        chat.mockImplementationOnce(answer);
        expect((await probe.run(arm(), () => call(signal))).usage).toMatchObject({ tokens: 0, estimatedCalls: 0, unreportedCalls: 1 });
    });

    test('끊긴 호출을 다시 불러 통과해도 어림이 섞인 것을 알 수 있다. 끊겼어도 사용량이 다 왔으면 그 값을 쓴다', async () => {
        const { signal, answer } = signalled({ content: '', metrics: {}, aborted: true });
        chat.mockImplementationOnce(answer);
        expect(await probe.run(arm(), async () => { await call(signal); return call(); })).toMatchObject({ ok: true, usage: { tokens: ESTIMATE + 100, estimatedCalls: 1, unreportedCalls: 0 } });
        chat.mockResolvedValueOnce({ content: '나', metrics: { prompt_tokens: 7, completion_tokens: 2 }, aborted: true });
        expect((await probe.run(arm(), () => call())).usage).toMatchObject({ tokens: 9, estimatedCalls: 0, unreportedCalls: 0 });
    });

    test.each([
        ['출력이 없다', { content: 'ok', metrics: { prompt_tokens: 70 } }, 70, 1],
        ['답이 있는데 출력이 0 이다', { content: 'ok', metrics: { prompt_tokens: 70, completion_tokens: 0 } }, 70, 1],
        ['도구만 불렀는데 출력이 0 이다', { content: '', tool_calls: [{ function: { name: 'x', arguments: {} } }], metrics: { prompt_tokens: 70, completion_tokens: 0 } }, 70, 1],
        ['입력이 없다', { content: 'ok', metrics: { completion_tokens: 30 } }, 30, 1],
        ['답이 비어 출력이 0 이다', { content: '', metrics: { prompt_tokens: 70, completion_tokens: 0 } }, 70, 0],
    ])('한쪽만 온 사용량은 다 온 것이 아니다 — %s', async (_n, reply, tokens, unreportedCalls) => {
        chat.mockResolvedValueOnce(reply);
        expect((await probe.run(arm(), () => client().chat(messages))).usage).toMatchObject({ tokens, unreportedCalls, estimatedCalls: 0 });
    });

    test('어림은 도구 정의·도구 호출 인자·도구 결과까지 세고, JSON 에서도 실제보다 작지 않다', async () => {
        const estimate = async (sent: object[], tools?: object[]): Promise<number> => {
            chat.mockImplementationOnce(async () => { throw new Error('ABORTED'); });
            return (await probe.run(arm(), () => client().chat(sent as never, undefined, undefined, { tools: tools as never }))).usage.tokens;
        };
        const json = Array.from({ length: 40 }, (_, i) => ({ id: i, path: `src/file-${i}.ts`, ok: true })), chars = JSON.stringify(json).length;
        const base = await estimate(messages);
        // llm/exact-tokenizer 의 실측으로 JSON 은 글자마다 0.43 토큰쯤이다(0.25 × 1.05 ÷ 0.61)
        for (const grown of [
            await estimate(messages, json),
            await estimate([...messages, { role: 'assistant', content: '', tool_calls: [{ function: { name: 'x', arguments: { json } } }] }]),
            await estimate([...messages, { role: 'tool', content: JSON.stringify(json) }]),
        ]) expect(grown - base).toBeGreaterThanOrEqual(Math.floor(chars * 0.43));
    });
});

test('LLMClient.chat 을 덮어쓴 역할 클라이언트(OAuth provider)의 호출도 세고, 예산에 막고, 끝나면 원래대로 돌린다', async () => {
    const streamChat = jest.fn(async (): Promise<unknown> => ({ content: 'ok', usage: { prompt_tokens: 70, completion_tokens: 30 } }));
    const oauth = (): LLMClient => createProviderRoleClient({ provider: { streamChat } as never, modelId: 'o' });
    streamChat.mockResolvedValueOnce({ content: 'ok' });
    // 보조 역할은 다른 모델이 맡는다 — 어느 쪽의 사용량이 빠졌는지 이름으로 안다
    const { usage } = await probe.run(arm(), async () => { const c = oauth(); await c.chat(messages); await c.chat(messages); await client('judge').chat(messages); });
    expect(usage).toMatchObject({ tokens: 200, unreportedCalls: 1, unreportedModels: ['o'], model: 'judge' });
    // provider 는 신호로 끊으면 던지지 않고 받은 데까지 돌려주지만, 역할 클라이언트는 끊겼다는 표시를 옮기지 않는다
    const ac = new AbortController();
    streamChat.mockImplementationOnce(async () => { ac.abort(); return { content: '나'.repeat(60), finishReason: 'aborted' }; });
    const timedOut = await probe.run(arm(), () => oauth().chat(messages, undefined, undefined, { signal: ac.signal }));
    expect(timedOut.usage).toMatchObject({ tokens: 99, estimatedCalls: 1, unreportedCalls: 0 });
    streamChat.mockClear();
    const cut = await probe.run(arm({ remainingTokens: 150 }), async () => { const c = oauth(); for (let i = 0; i < 5; i++) await c.chat(messages); });
    expect([streamChat.mock.calls.length, cut.usage.budgetExceeded, cut.usage.tokens]).toEqual([2, true, 200]);
    const wrapped = createProviderRoleClient;
    probe.uninstall();
    expect(createProviderRoleClient).not.toBe(wrapped);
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
