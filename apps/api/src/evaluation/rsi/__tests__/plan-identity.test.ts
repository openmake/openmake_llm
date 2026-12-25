/** 같은 계획인지의 셈 — 실행기와 관리자 화면이 함께 쓴다. 전에 실행기가 해시로 가르던 것과 같은 답인지 본다 */
import type { RsiCandidate } from '../candidate';
import { createPlan, planHash } from '../evaluation-plan';
import { isSamePlan } from '../plan-identity';

const candidate: RsiCandidate = { id: '7', rubricId: '3', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input = { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'ring-now' };
const plan = createPlan(candidate, input);
/** DB 를 다녀온 계획 — 값은 같고 키의 차례가 다르다 */
const stored = (p: object): object => Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(p)) as object).reverse());

test('저장한 계획과 같고, 예산만 올린 것도 같다', () => {
    expect(isSamePlan(stored(plan), plan)).toBe(true);
    expect(isSamePlan(stored({ ...plan, budgetTokens: plan.budgetTokens * 2 }), plan)).toBe(true);
    expect(isSamePlan(stored({ ...plan, groupBudgetTokens: 5 }), { ...plan, groupBudgetTokens: 9 })).toBe(true);
});

test('예산 밖의 것이 하나라도 다르면 다른 계획이다 — 해시로 가르던 때와 같은 답이다', () => {
    const others = [
        ...Object.keys(plan).filter((k) => !/budget/i.test(k)).map((k) => ({ ...plan, [k]: 'changed' })), { ...plan, added: 1 },
        createPlan(candidate, { ...input, ring0Hash: 'ring-later' }), createPlan({ ...candidate, instruction: '다르게 답한다' }, input), createPlan(candidate, { ...input, models: { pilot: model, holdout: { id: 'm', version: '2' } } }),
    ];
    expect(others.length).toBeGreaterThan(10);
    for (const other of others) expect([planHash(other) === planHash(plan), isSamePlan(stored(other), plan)]).toEqual([false, false]);
});
