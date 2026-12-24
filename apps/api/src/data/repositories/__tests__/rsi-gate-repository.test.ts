/** 게이트에 넘길 기록 고르기 — 모델군의 다른 모델을 등록으로 알아보는지(DB 없이). 실제로 이어 돌리는 것은 evaluation/rsi 의 preregistration.db.test 가 본다. */
import type { Pool } from 'pg';
import { isGroupSibling, RsiGateRepository } from '../rsi-gate-repository';

const registration = { protocolHash: 'p', modelId: 'm' };
const row = (over: Partial<Parameters<typeof isGroupSibling>[0]> = {}) => ({ split: 'sealed' as const, protocolHash: 'p', modelId: 'n', protocol: { group: [{ id: 'm' }, { id: 'n' }] }, ...over });

test('빼는 것은 등록한 계획으로 잰 모델군의 다른 모델뿐이다', () => {
    expect(isGroupSibling(row(), registration)).toBe(true);
    expect(isGroupSibling(row({ split: 'anchor' }), registration)).toBe(true);
});

test.each([
    ['등록한 봉인 모델', row({ modelId: 'm' })], ['등록과 다른 프로토콜 — 모델군이라고 적혀 있어도', row({ protocolHash: 'q' })],
    ['등록한 계획의 모델군에 없는 모델', row({ modelId: 'o' })], ['모델군이 없는 계획', row({ protocol: {} })], ['모양이 다른 모델군', row({ protocol: { group: [null, 'n'] } })], ['탐색', row({ split: 'pilot' })],
])('%s 의 기록은 보인다', (_n, r) => {
    expect(isGroupSibling(r, registration)).toBe(false);
});

test('등록이 없으면 아무것도 빼지 않는다', () => {
    expect(isGroupSibling(row(), null)).toBe(false);
});

test('스스로 다른 모델을 봉인 모델이라고 적은 기록도 게이트에 넘긴다', async () => {
    const at = (n: number) => new Date(n);
    const stored = (run_id: string, protocol_hash: string, model_id: string, protocol: object, n: number) => ({
        run_id, split: 'sealed', candidate_id: '7', candidate_hash: 'h', protocol_hash, protocol, model_id, model_version: '1', status: 'completed', started_at: at(n), completed_at: at(n), case_results: [],
    });
    const group = [{ id: 'm' }, { id: 'n' }];
    const rows = [stored('own', 'p', 'm', { group }, 3), stored('sibling', 'p', 'n', { group }, 2), stored('foreign', 'q', 'n', { group, holdout: { model: { id: 'm' } } }, 1)];
    const query = jest.fn(async (sql: string) => {
        if (/FROM rsi_preregistrations/.test(sql)) return { rows: [{ candidate_hash: 'h', registration, registered_at: at(0) }] };
        if (/DISTINCT candidate_hash/.test(sql)) return { rows: [{ candidate_hash: 'h' }] };
        if (/DISTINCT run_id/.test(sql)) return { rows: rows.map(({ run_id }) => ({ run_id })) };
        return { rows: /FROM rsi_evaluations/.test(sql) ? rows : [] };
    });
    const { evaluations, ledger } = await new RsiGateRepository({ query } as unknown as Pool).getEvidence('7');
    expect(evaluations.map((e) => e.runId)).toEqual(['foreign', 'own']);
    expect(ledger.sealedRunIds).toEqual(['own', 'foreign']);
});
