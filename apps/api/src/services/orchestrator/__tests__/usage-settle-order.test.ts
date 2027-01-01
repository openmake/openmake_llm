/** 로컬 모델 작업의 사용량 — 버킷을 정산한 뒤에 작업마다 원장에 적는다 */
let finish: (release: unknown) => void = () => undefined;
const settling = jest.fn((..._a: unknown[]) => new Promise((resolve) => { finish = resolve; }));
const ledger = jest.fn();
jest.mock('../../../llm/user-quota', () => ({
    settleUserQuota: (...a: unknown[]) => settling('settle', ...a),
    recordUserUsage: (userId: string, tokens: number) => settling('record', userId, tokens),
}));
jest.mock('../../cost/cost-ledger-service', () => ({ recordLlmCost: (...a: unknown[]) => ledger(...a), recordCost: jest.fn() }));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));

import { recordUsage } from '../orchestrate';

const done = (taskId: string, promptTokens: number, completionTokens: number) =>
    ({ taskId, capability: 'text.summarize', model: `local-${taskId}`, status: 'completed', ms: 1, usage: { promptTokens, completionTokens } }) as never;
const USER = { id: 'reservation', at: Date.UTC(2026, 11, 9, 23, 59, 59) };

test.each([
    ['예약이 있으면 그 예약을', { user: USER, serverKeys: new Map() }, ['settle', USER, 36]],
    ['예약이 없으면 쓴 만큼을', undefined, ['record', 'u1', 36]],
])('%s 정산한 뒤 작업마다 한 번씩 적는다', async (_name, reservations, settled) => {
    settling.mockClear(); ledger.mockClear();
    recordUsage('u1', [done('a', 30, 4), done('b', 2, 0)], undefined, reservations as never);
    await new Promise(setImmediate);
    expect(settling.mock.calls).toEqual([settled]);
    expect(ledger).not.toHaveBeenCalled();
    const release = jest.fn();
    finish(release);
    await new Promise(setImmediate);
    expect(ledger.mock.calls).toEqual([['local-a', 30, 4], ['local-b', 2, 0]].map(([model, promptTokens, completionTokens]) =>
        [expect.objectContaining({ userId: 'u1', model, promptTokens, completionTokens, external: false, onStored: release, occurredAt: reservations ? new Date(USER.at) : expect.any(Date) })]));
});
