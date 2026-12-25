/**
 * turn-gate — 산출 턴: 도구가 없는 마무리 턴에 들어가기 전에, 도구를 둔 채 산출물 파일부터 만들게 한 번 알린다.
 * 상한과 견주는 수는 캐시 적중 입력을 낮게 센 budgetTokens 이고, 기록에는 실제 누적도 남긴다.
 */
const addAgentTaskStep = jest.fn().mockResolvedValue(undefined);
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ addAgentTaskStep }) }));
const mockLimits = { FINAL_TURN_NUDGE_ENABLED: true, MAX_TOTAL_TOKENS: 1000, TOKEN_SOFT_RATIO: 0.7, DELIVER_FIRST_RATIO: 0.55, DELIVER_FIRST_TOKEN_RATIO: 0.55 };
jest.mock('../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../config/runtime-limits');
    return { ...actual, AGENT_TASK_LIMITS: new Proxy(actual.AGENT_TASK_LIMITS, { get: (t, k) => (k in mockLimits ? mockLimits[k as keyof typeof mockLimits] : t[k]) }) };
});
import { applyTurnResourceGates } from './turn-gate';
import { cleanConversationForFork } from './one-shot-notice';
import { getAgentTaskDeliverFirstNudge, getAgentTaskFinalTurnNudge } from '../../prompts/agent-task-prompt';
import { getContextFinalTurnNudge } from '../../prompts/agent-task-turn-loop';
import type { ChatMessage, ToolDefinition } from '../../llm/types';

const named = (name: string): ToolDefinition => ({ type: 'function', function: { name, description: '', parameters: { type: 'object', properties: {} } } });
const bash = named('bash');
const input = (over: Partial<Parameters<typeof applyTurnResourceGates>[0]> = {}): Parameters<typeof applyTurnResourceGates>[0] => ({
    taskId: 't', turn: 3, startTurn: 0, turnCeiling: 32, totalTokens: 0, searchCalls: 0, browserCalls: 0, approvalTimeouts: 0,
    tools: [bash], sandboxCfg: { approvalPolicy: 'none', deviceGatesShell: false } as never,
    conversation: [{ role: 'system', content: 's' }, { role: 'user', content: 'g' }] as ChatMessage[],
    flags: { searchLimitNotified: false, browserLimitNotified: false, finalTurnNotified: false, approvalDegradeNotified: false },
    stepNumber: 7, emitStep: jest.fn(), ...over,
});
const told = (p: { conversation: ChatMessage[] }): number => p.conversation.filter((m) => m.content === getAgentTaskDeliverFirstNudge()).length;

beforeEach(() => { addAgentTaskStep.mockClear(); mockLimits.DELIVER_FIRST_RATIO = 0.55; mockLimits.DELIVER_FIRST_TOKEN_RATIO = 0.55; });

describe('산출 턴 안내', () => {
    it('토큰이 0.55 를 넘으면 도구를 그대로 둔 채 한 번만 알리고 단계로 남긴다', async () => {
        const p = input({ totalTokens: 550 });
        const first = await applyTurnResourceGates(p);
        expect(first).toMatchObject({ effectiveTools: [bash], finalTurnReason: null, stepNumber: 8 });
        await applyTurnResourceGates({ ...p, turn: 4, totalTokens: 600 });
        expect(told(p)).toBe(1);
        expect(addAgentTaskStep).toHaveBeenCalledTimes(1);
        expect(addAgentTaskStep.mock.calls[0][0]).toMatchObject({ stepNumber: 7, stepType: 'deliver_first', content: expect.stringContaining('55%를 넘김(토큰 예산)') });
        expect(p.emitStep).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['토큰이 모자란다', { totalTokens: 549 }, 0], ['턴이 0.55 를 넘는다', { turn: 18 }, 1], ['턴이 모자란다', { turn: 17 }, 0],
        ['재개한 작업은 이번 실행의 턴만 센다', { turn: 24, startTurn: 16 }, 0], ['재개한 작업의 턴이 넘는다', { turn: 25, startTurn: 16 }, 1],
        ['시간이 넘는다', { timeRatio: 0.55 }, 1], ['시간이 모자란다', { timeRatio: 0.54 }, 0],
        ['쓸 도구가 없다', { totalTokens: 600, tools: [] }, 0],
        ['장기 실행이고 체인 예산이 남았다 — 상한에서 이어간다', { totalTokens: 600, chain: { canContinue: true, contextRatio: 0.1 } }, 0],
        ['장기 실행인데 체인 예산이 없다', { totalTokens: 600, chain: { canContinue: false, contextRatio: 0.1 } }, 1],
    ])('%s', async (_name, over, times) => {
        const p = input(over);
        await applyTurnResourceGates(p);
        expect(told(p)).toBe(times);
    });

    it('압축으로 안내가 대화에서 빠져도 같은 실행에서는 다시 넣지 않는다', async () => {
        const p = input({ totalTokens: 550 });
        await applyTurnResourceGates(p);
        const compacted = { ...p, turn: 5, conversation: p.conversation.slice(0, 2) };
        await applyTurnResourceGates(compacted);
        expect(told(compacted)).toBe(0);
    });

    it('마무리 턴에는 넣지 않는다 — 도구가 없어 따를 수 없다', async () => {
        const p = input({ totalTokens: 700 });
        expect((await applyTurnResourceGates(p)).effectiveTools).toEqual([]);
        expect(told(p)).toBe(0);
    });

    it.each([
        ['토큰은 묶인 비율에서 알린다', 0.65, { totalTokens: 650 }, '65%를 넘김(토큰 예산)'], ['턴은 적은 비율까지 기다린다', 0.65, { turn: 25 }, null],
        ['턴은 적은 비율에서 알린다', 0.65, { turn: 26 }, '80%를 넘김(턴)'], ['시간도 적은 비율까지 기다린다', 0.65, { timeRatio: 0.79 }, null],
        ['토큰 쪽이 0 이면 토큰으로는 알리지 않는다', 0, { totalTokens: 600 }, null], ['토큰 쪽이 0 이어도 턴은 알린다', 0, { turn: 26 }, '80%를 넘김(턴)'],
    ])('토큰만 따로 묶는다 — %s', async (_name, tokenRatio, over, note) => {
        mockLimits.DELIVER_FIRST_RATIO = 0.8;
        mockLimits.DELIVER_FIRST_TOKEN_RATIO = tokenRatio;
        const p = input(over);
        await applyTurnResourceGates(p);
        expect(told(p)).toBe(note ? 1 : 0);
        if (note) expect(addAgentTaskStep.mock.calls[0][0].content).toContain(note);
    });

    it('0 이면 끈다', async () => {
        mockLimits.DELIVER_FIRST_RATIO = 0;
        const p = input({ totalTokens: 600, turn: 30, timeRatio: 0.9 });
        await applyTurnResourceGates(p);
        expect(told(p)).toBe(0);
    });

    it('재개해도 대화에 이미 있으면 다시 넣지 않고, fork 는 물려받지 않는다', async () => {
        const p = input({ totalTokens: 600 });
        await applyTurnResourceGates(p);
        const resumed = input({ totalTokens: 600, conversation: JSON.parse(JSON.stringify(p.conversation)) as ChatMessage[] });
        await applyTurnResourceGates(resumed);
        expect(told(resumed)).toBe(1);
        expect(told({ conversation: cleanConversationForFork(p.conversation) })).toBe(0);
    });
});

describe('끊긴 시도로 마무리 기준에 닿았을 때', () => {
    /** 상한 1000, 마무리 700 — 끊긴 시도 하나가 cutTokens */
    const cut = (totalTokens: number, cutTokens: number, over: Parameters<typeof input>[0] = {}) =>
        input({ totalTokens, ...over, flags: { ...input().flags, cutTokens, ...over.flags } });

    it('안내한 적이 없고 두 번 더 부를 여유가 있으면, 도구를 둔 채 안내부터 하고 다음 턴에 마무리한다', async () => {
        const p = cut(750, 125);
        expect(await applyTurnResourceGates(p)).toMatchObject({ effectiveTools: [bash], finalTurnReason: null, beforeFinal: true });
        expect(told(p)).toBe(1);
        expect(await applyTurnResourceGates({ ...p, turn: 4 })).toMatchObject({ effectiveTools: [], finalTurnReason: 'tokens', beforeFinal: false });
    });

    it('한도로 일부 도구만 빠졌으면 남은 도구로 산출할 턴을 준다', async () => {
        const p = cut(750, 50, { tools: [named('web_search'), named('browser'), bash], searchCalls: Infinity, browserCalls: Infinity });
        expect(await applyTurnResourceGates(p)).toMatchObject({ effectiveTools: [bash], finalTurnReason: null, beforeFinal: true });
    });

    it('안내한 턴이 또 끊기면 마무리로 간다', async () => {
        const p = cut(750, 50);
        await applyTurnResourceGates(p);
        p.flags.cutTokens = 50;
        expect((await applyTurnResourceGates({ ...p, totalTokens: 800 })).finalTurnReason).toBe('tokens');
        expect(told(p)).toBe(1);
    });

    it.each<[string, Parameters<typeof applyTurnResourceGates>[0]]>([
        ['여유가 모자란다', cut(750, 126)],
        ['이미 안내했다', cut(750, 50, { flags: { ...input().flags, deliverFirstNotified: true } })],
        ['끊긴 것이 아니라 답을 받고 넘었다', input({ totalTokens: 750 })],
        ['쓸 도구가 없다', cut(750, 50, { tools: [] })],
        ['남은 턴이 없다', cut(750, 50, { turn: 31 })],
        ['검색 한도로 남은 도구가 없다', cut(750, 50, { tools: [named('web_search')], searchCalls: Infinity })],
        ['브라우저 한도로 남은 도구가 없다', cut(750, 50, { tools: [named('browser')], browserCalls: Infinity })],
    ])('곧바로 마무리한다 — %s', async (_name, p) => {
        const gate = await applyTurnResourceGates(p);
        expect(gate.effectiveTools).toEqual([]);
        expect(gate.finalTurnReason).not.toBeNull();
        expect(told(p)).toBe(0);
    });

    it('토큰 안내를 껐으면 곧바로 마무리하고, 이어갈 체인이 있으면 이어간다', async () => {
        mockLimits.DELIVER_FIRST_TOKEN_RATIO = 0;
        expect((await applyTurnResourceGates(cut(750, 50))).finalTurnReason).toBe('tokens');
        mockLimits.DELIVER_FIRST_TOKEN_RATIO = 0.55;
        const chained = cut(750, 50, { chain: { canContinue: true, contextRatio: 0.1 } });
        expect((await applyTurnResourceGates(chained)).continuationReason).toBe('tokens');
        // 잇지 못했으면 같은 턴의 관문을 체인 없이 다시 지난다(continuation-hook)
        expect((await applyTurnResourceGates({ ...chained, chain: undefined })).finalTurnReason).toBeNull();
        expect(told(chained)).toBe(1);
    });
});

describe('상한과 견주는 수', () => {
    it('마무리 전환은 예산 기준으로 가르고, 기록에는 두 상한 가운데 어느 쪽에 견준 수인지 적는다', async () => {
        expect((await applyTurnResourceGates(input({ totalTokens: 900, budgetTokens: 300 }))).finalTurnReason).toBeNull();
        addAgentTaskStep.mockClear();
        expect((await applyTurnResourceGates(input({ totalTokens: 900, budgetTokens: 700 }))).finalTurnReason).toBe('tokens');
        expect(addAgentTaskStep.mock.calls[0][0].content).toContain('누적 900 토큰, 캐시 적중분을 낮게 세면 700(상한 1000)');

        for (const [totalTokens, budgetTokens, text] of [[2100, 700, '누적 2100 토큰(실제 누적의 상한 3000)'], [700, 700, '누적 700 토큰(상한 1000)']] as const) {
            addAgentTaskStep.mockClear();
            await applyTurnResourceGates(input({ totalTokens, budgetTokens }));
            expect(addAgentTaskStep.mock.calls[0][0].content).toContain(text);
        }
    });

    it('마무리 턴의 글은 만들지 못한 산출물을 어떻게 이어 만들지 적게 한다', () => {
        for (const nudge of [getAgentTaskFinalTurnNudge('tokens'), getAgentTaskFinalTurnNudge('turns'), getContextFinalTurnNudge()]) {
            expect(nudge).toContain('작업 공간에 남아 있는 파일의 이름과 그것으로 이어서 만드는 방법');
        }
    });
});
