/**
 * 월 명세서의 단가 미등록 수량 — 원장 합계(0)만으로는 미등록과 명시적 0 을 가를 수 없어 라인마다 미등록 수량을 함께 싣는다.
 * 당월(on-demand)·물질화·물질화본 읽기(이 열 이전 = null) 세 경로. 금액·합계는 원장 그대로(소급 계산 없음).
 */
const summarizeBySubject = jest.fn();
const distinctUsers = jest.fn(async () => ['u1']);
const upsert = jest.fn(async () => 1);
const getSaved = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../../data/repositories/cost-ledger-repository', () => ({
    CostLedgerRepository: jest.fn().mockImplementation(() => ({ summarizeBySubject, distinctUsers })),
}));
jest.mock('../../../data/repositories/billing-statement-repository', () => ({
    BillingStatementRepository: jest.fn().mockImplementation(() => ({ upsert, get: getSaved })),
}));

import { buildStatement, getStatement, materializeMonth } from '../statement-service';

const ROWS = [
    { kind: 'llm.external', rate_key: 'hasa:qwen', unit: 'token_in', quantity: '300', cost_usd_micros: '0', unpriced_quantity: '300' },
    { kind: 'llm.external', rate_key: 'free:model', unit: 'token_in', quantity: '50', cost_usd_micros: '0', unpriced_quantity: '0' },
    { kind: 'llm.external', rate_key: 'mixed:model', unit: 'token_out', quantity: '40', cost_usd_micros: '900', unpriced_quantity: '10' },
];

beforeEach(() => { summarizeBySubject.mockReset(); upsert.mockClear(); getSaved.mockReset(); summarizeBySubject.mockResolvedValue(ROWS); });

test('당월 명세서: 라인마다 미등록 수량 — 미등록 300 과 명시적 0(미등록 0)이 같은 $0 이어도 갈린다, 합계는 원장 그대로', async () => {
    const st = await buildStatement('user', 'u1', '2026-12');
    expect(st?.lines.map((l) => [l.rateKey, l.usdMicros, l.unpricedQuantity])).toEqual([
        ['hasa:qwen', 0, 300], ['free:model', 0, 0], ['mixed:model', 900, 10],
    ]);
    expect(st?.totalUsdMicros).toBe(900);
    expect(st?.materialized).toBe(false);
});

test('물질화: 미등록 수량을 라인에 함께 저장한다', async () => {
    await materializeMonth('2026-11');
    const userLines = (upsert.mock.calls[0] as unknown[])[5] as Array<Record<string, unknown>>;
    expect(userLines.map((l) => [l.rate_key, l.unpriced_quantity])).toEqual([['hasa:qwen', 300], ['free:model', 0], ['mixed:model', 10]]);
    expect((upsert.mock.calls[0] as unknown[])[4]).toBe(900);
});

test('물질화본 읽기: 저장된 미등록 수량은 숫자, 이 열 이전 라인(NULL)은 null — 0(명시적)으로 바꾸지 않는다', async () => {
    getSaved.mockResolvedValue({
        statement: { total_usd_micros: '0' },
        lines: [
            { kind: 'llm.external', rate_key: 'hasa:qwen', unit: 'token_in', quantity: '300', usd_micros: '0', unpriced_quantity: '300.000000' },
            { kind: 'llm.external', rate_key: 'old:model', unit: 'token_in', quantity: '5', usd_micros: '0', unpriced_quantity: null },
        ],
    });
    const st = await getStatement('user', 'u1', '2026-11');
    expect(st?.materialized).toBe(true);
    expect(st?.lines.map((l) => [l.rateKey, l.unpricedQuantity])).toEqual([['hasa:qwen', 300], ['old:model', null]]);
    expect(summarizeBySubject).not.toHaveBeenCalled();
});
