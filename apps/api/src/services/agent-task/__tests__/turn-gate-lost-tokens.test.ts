/** 토큰을 더한 뒤 어떻게 할지 — 끊긴 시도는 마무리 턴의 기준에서 멈추고(마무리 턴 자신은 상한까지 다시 묻는다), 마무리 턴이 받은 답은 상한을 넘겨도 버리지 않는다. */
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import { afterLostTokens, pastLimitAfterTurn, type TurnGateFlags } from '../turn-gate';
import { AgentTaskAbort, TurnFinalizeNeeded } from '../types';

const max = AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS;
const soft = max * AGENT_TASK_LIMITS.TOKEN_SOFT_RATIO;
const flagsOf = (): TurnGateFlags => ({ searchLimitNotified: false, browserLimitNotified: false, finalTurnNotified: false, approvalDegradeNotified: false });
const lost = (budget: number, finalTurn: boolean, flags = flagsOf()): Error | undefined => afterLostTokens(budget, finalTurn, flags, 123);

test('마무리 기준 전이면 그대로 다시 묻는다', () => {
    expect(lost(soft - 1, false)).toBeUndefined();
});

test('마무리 기준에 닿으면 마무리 턴으로 넘기고, 마무리 턴이면 다시 묻는다', () => {
    expect(lost(soft, false)).toBeInstanceOf(TurnFinalizeNeeded);
    expect(lost(soft, true)).toBeUndefined();
});

test('관문이 산출 안내를 먼저 할지 보게, 마무리로 넘길 때만 그 시도의 토큰을 적는다', () => {
    const noted = (budget: number, finalTurn: boolean): number | undefined => { const flags = flagsOf(); lost(budget, finalTurn, flags); return flags.cutTokens; };
    expect([noted(soft, false), noted(soft - 1, false), noted(soft, true), noted(max + 1, false)]).toEqual([123, undefined, undefined, undefined]);
});

test.each([false, true])('상한을 넘으면 토큰 상한으로 끝낸다 — 마무리 턴 %s', (finalTurn) => {
    expect(lost(max, true)).toBeUndefined();
    const err = lost(max + 1, finalTurn);
    expect(err).toBeInstanceOf(AgentTaskAbort);
    expect(err).toMatchObject({ kind: 'token_limit' });
});

test('마무리 턴을 꺼 두었으면 기준에서 멈추지 않는다', () => {
    const off = jest.replaceProperty(AGENT_TASK_LIMITS as { FINAL_TURN_NUDGE_ENABLED: boolean }, 'FINAL_TURN_NUDGE_ENABLED', false);
    try { expect(lost(soft, false)).toBeUndefined(); } finally { off.restore(); }
});

describe('답을 받은 뒤', () => {
    const ceiling = max * AGENT_TASK_LIMITS.ACTUAL_TOKEN_CEILING_RATIO;
    const stopped = expect.objectContaining({ kind: 'token_limit' });
    const after = (total: number, budget: number, finalTurn: boolean): unknown => { try { return pastLimitAfterTurn(total, budget, finalTurn); } catch (e) { return e; } };

    test.each<[string, number, number, boolean, unknown]>([
        ['상한까지는 그대로 간다', max, max, false, false],
        ['상한까지는 마무리 턴도 그대로 간다', max, max, true, false],
        ['받기로 한 턴이 아니면 넘었을 때 멈춘다', max + 1, max + 1, false, stopped],
        ['마무리 턴의 답은 받고 넘었다고 알린다', max + 1, max + 1, true, true],
        ['실제 누적의 상한까지는 받는다', ceiling, max + 1, true, true],
        ['실제 누적의 상한을 넘으면 마무리 턴도 멈춘다', ceiling + 1, max + 1, true, stopped],
    ])('%s', (_name, total, budget, finalTurn, expected) => {
        expect(after(total, budget, finalTurn)).toEqual(expected);
    });
});
