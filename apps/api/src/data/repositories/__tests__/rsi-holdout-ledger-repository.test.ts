/** 노출 원장 저장소 — 한 문장으로 적는지, 결과를 어떤 모양으로 돌려주는지(DB 없이). 실제 SQL 은 .db.test 가 본다. */
import type { Pool } from 'pg';
import { RsiHoldoutLedgerRepository, type HoldoutExposure } from '../rsi-holdout-ledger-repository';

const poolWith = (rows: unknown[] = []) => {
    const query = jest.fn().mockResolvedValue({ rows });
    return { query, repo: new RsiHoldoutLedgerRepository({ query } as unknown as Pool) };
};
const entry: HoldoutExposure = { split: 'sealed', caseId: 'd:a', caseHash: 'h', exposedTo: 'eval:rsi', exposure: 'evaluation', purpose: '봉인 평가' };

test('여러 건을 한 문장으로 적고, 없는 값은 null 이다', async () => {
    const { query, repo } = poolWith();
    await repo.record([{ ...entry, runId: 'r1' }, { ...entry, caseId: 'd:b', split: 'anchor' }]);
    expect(query).toHaveBeenCalledTimes(1);
    const [, params] = query.mock.calls[0] as [string, string[]];
    expect(JSON.parse(params[0])).toEqual([
        { split: 'sealed', case_id: 'd:a', case_hash: 'h', exposed_to: 'eval:rsi', exposure: 'evaluation', purpose: '봉인 평가', candidate_id: null, run_id: 'r1' },
        { split: 'anchor', case_id: 'd:b', case_hash: 'h', exposed_to: 'eval:rsi', exposure: 'evaluation', purpose: '봉인 평가', candidate_id: null, run_id: null },
    ]);
});

test('적을 것이 없으면 질의하지 않는다', async () => {
    const { query, repo } = poolWith();
    await repo.record([]);
    expect(query).not.toHaveBeenCalled();
});

test('요약은 숫자와 ISO 시각으로 돌려준다', async () => {
    const at = new Date('2026-12-25T00:00:00Z');
    const { repo } = poolWith([{ case_id: 'd:a', disclosures: '1', evaluations: '3', last_exposed_at: at }]);
    expect(await repo.summarize()).toEqual([{ caseId: 'd:a', disclosures: 1, evaluations: 3, lastExposedAt: at.toISOString() }]);
});

test('열람 조회는 글·루브릭·부모를 인자로 넘기고, 실행 이름과 상태로 돌려준다', async () => {
    const { query, repo } = poolWith([{ run_id: 'r1', split: 'sealed', status: 'invalid', same_content: true, protocol_hash: 'p', model_id: 'm', reevaluation: null }]);
    expect(await repo.listOpenings({ contentKey: 'k', rubricId: "r'", parentVersion: null })).toEqual([{ runId: 'r1', split: 'sealed', status: 'invalid', sameContent: true, protocolHash: 'p', modelId: 'm', reevaluation: null }]);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params).toEqual(['k', "r'", null]);
    expect(sql).toMatch(/EXISTS \(SELECT 1 FROM rsi_holdout_ledger/);
});
