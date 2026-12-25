/** 받다가 끊긴 시도의 토큰을 더한 뒤 다시 물을지 — 마무리 턴의 기준에서 멈추고, 마무리 턴 자신은 상한까지 다시 묻는다. */
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import { afterLostTokens } from '../turn-gate';
import { AgentTaskAbort, TurnFinalizeNeeded } from '../types';

const max = AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS;
const soft = max * AGENT_TASK_LIMITS.TOKEN_SOFT_RATIO;

test('마무리 기준 전이면 그대로 다시 묻는다', () => {
    expect(afterLostTokens(soft - 1, false)).toBeUndefined();
});

test('마무리 기준에 닿으면 마무리 턴으로 넘기고, 마무리 턴이면 다시 묻는다', () => {
    expect(afterLostTokens(soft, false)).toBeInstanceOf(TurnFinalizeNeeded);
    expect(afterLostTokens(soft, true)).toBeUndefined();
});

test.each([false, true])('상한을 넘으면 토큰 상한으로 끝낸다 — 마무리 턴 %s', (finalTurn) => {
    expect(afterLostTokens(max, true)).toBeUndefined();
    const err = afterLostTokens(max + 1, finalTurn);
    expect(err).toBeInstanceOf(AgentTaskAbort);
    expect(err).toMatchObject({ kind: 'token_limit' });
});

test('마무리 턴을 꺼 두었으면 기준에서 멈추지 않는다', () => {
    const off = jest.replaceProperty(AGENT_TASK_LIMITS as { FINAL_TURN_NUDGE_ENABLED: boolean }, 'FINAL_TURN_NUDGE_ENABLED', false);
    try { expect(afterLostTokens(soft, false)).toBeUndefined(); } finally { off.restore(); }
});
