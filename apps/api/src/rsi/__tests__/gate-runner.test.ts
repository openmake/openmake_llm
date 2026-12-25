/**
 * 게이트 실행 — 판정이 후보의 상태와 원장에 맞게 남는지, 어떤 경우에도 승인된 상태로 옮기지 않는지(DB 는 흉내).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Pool } from 'pg';
import { withBoundary } from '../../prompts/rsi-proposal';
import type { GateReport } from '../gate';
import * as gate from '../gate';
import { judgeCandidate, readRing0Hash } from '../gate-runner';

const candidate = {
    id: '7', rubricId: '3', candidateHash: 'h'.repeat(64), kind: 'prompt', surface: 'chat', scopeType: 'agent', scopeId: 'writer', replaces: '',
    content: withBoundary('오래 걸리는 명령은 나눠 실행한다', '짧은 조회'), hypothesis: '끊기는 작업이 줄어든다', status: 'draft', evidenceCount: 2,
};
const query = jest.fn();
const pool = { query } as unknown as Pool;
const callsOf = (part: string) => query.mock.calls.filter(([sql]) => String(sql).includes(part)).map(([, params]) => params as unknown[]);
let row: (typeof candidate & { manual?: { critique: string } }) | null;
let nearby: object[];
let recorded: object[];

function verdict(v: GateReport['verdict'], reasons: string[] = [], id: GateReport['conditions'][number]['id'] = 'sealed') {
    const report: GateReport = {
        version: 1, verdict: v, requiresApproval: true, breaks: { sealed: [], anchor: [], anchorRepeated: [] }, numbers: null, exchange: null,
        conditions: [{ id, result: reasons.length ? 'fail' : 'pass', reasons }, { id: 'cost', result: 'hold', reasons: ['not_evaluated'] }],
    };
    return jest.spyOn(gate, 'evaluateGate').mockReturnValue(report);
}

beforeEach(() => {
    jest.restoreAllMocks();
    query.mockReset();
    [row, nearby, recorded] = [candidate, [], [{ id: '1' }]];
    query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM rsi_candidates c WHERE id')) return { rows: row ? [row] : [] };
        if (sql.includes('AS in_force')) return { rows: nearby };
        if (sql.includes('INTO rsi_gate_reports')) return { rows: recorded };
        if (sql.includes(`exposure = 'disclosure'`)) return { rows: [{ case_id: 'golden:a' }] };
        if (sql.includes('run_id FROM rsi_holdout_ledger')) return { rows: [{ run_id: 'r' }] };
        return { rows: [] };
    });
});

it('평가 기록이 없으면 보류하고 후보의 상태를 바꾸지 않는다', async () => {
    const report = await judgeCandidate(pool, '7', { by: 'judge-admin' });
    expect(report.verdict).toBe('hold');
    expect(callsOf('INTO rsi_gate_reports')[0].slice(0, 2)).toEqual(['7', null]);
    expect(callsOf('INTO rsi_rejections')).toEqual([]);
});

it.each([['pass', 'gated'], ['review', 'gated'], ['reject', 'rejected'], ['hold', null]] as const)('%s 이면 후보를 %s 로 옮긴다 — 승인된 상태로 옮기는 판정은 없다', async (v, status) => {
    verdict(v, v === 'reject' ? ['regressed', 'no_gain'] : []);
    await judgeCandidate(pool, '7', { by: 'judge-admin' });
    const [params] = callsOf('INTO rsi_gate_reports');
    expect([params[1], params[3]]).toEqual([status, v]);
    expect(query.mock.calls.some(([, p]) => (p as unknown[] | undefined)?.some((x) => ['approved', 'canary', 'active'].includes(x as string)))).toBe(false);
});

it('물리면 어긴 조건만 이유로 원장에 남긴다. 보류한 조건은 적지 않는다', async () => {
    verdict('reject', ['regressed', 'no_gain']);
    await judgeCandidate(pool, '7', { by: 'judge-admin' });
    const [params] = callsOf('INTO rsi_rejections');
    expect(params.slice(0, 4)).toEqual([candidate.candidateHash, 'gate', ['sealed:regressed', 'sealed:no_gain'], '3']);
    expect(String(params.at(-1))).not.toContain('나눠 실행');
});

it('직접 쓴 글은 재어 본 결과로 물렸을 때만 원장에 남긴다 — 비평이나 형식으로만 물린 글이 사이클이 낼 같은 글을 막지 않게', async () => {
    const ledgered = async (reason: string, id: 'form' | 'sealed') => {
        const before = callsOf('INTO rsi_rejections').length;
        verdict('reject', [reason], id);
        await judgeCandidate(pool, '7', { by: 'judge-admin' });
        return callsOf('INTO rsi_rejections').length - before;
    };
    expect(await ledgered('edit_budget', 'form')).toBe(1);
    row = { ...candidate, manual: { critique: 'rejected' } };
    expect([await ledgered('critique_rejected', 'form'), await ledgered('regressed', 'sealed')]).toEqual([0, 1]);
    expect(callsOf('INTO rsi_gate_reports').map((p) => p[1])).toEqual(['rejected', 'rejected', 'rejected']);
});

it('노출 기록과 경계·겹침을 게이트에 넘긴다', async () => {
    const evaluate = verdict('hold');
    nearby = [
        { ref: 'candidate:7', content: candidate.content, in_force: true }, { ref: 'candidate:8', content: candidate.content, in_force: false }, { ref: 'f2:x', content: candidate.content, in_force: true },
    ];
    await judgeCandidate(pool, '7', { by: 'judge-admin' });
    const passed = evaluate.mock.calls[0][0];
    // 자기 자신과 이미 물린 후보는 겹친 것으로 보지 않는다
    expect(passed.candidate).toMatchObject({ id: '7', hasBoundary: true, overlaps: ['f2:x'], evidenceCount: 2 });
    expect(passed).toMatchObject({ registration: null, evaluations: [], ledger: { disclosedCases: ['golden:a'], sealedRunIds: ['r'] }, ring0Hash: expect.stringMatching(/^[0-9a-f]{64}$/) });

    row = { ...candidate, content: '경계가 없는 글' };
    await judgeCandidate(pool, '7', { by: 'judge-admin' });
    expect(evaluate.mock.calls[1][0].candidate.hasBoundary).toBe(false);
});

it('없는 후보는 404, 이미 결정된 후보와 판정 중에 상태가 바뀐 후보는 409', async () => {
    row = null;
    await expect(judgeCandidate(pool, '7', { by: 'judge-admin' })).rejects.toMatchObject({ statusCode: 404 });
    for (const status of ['gated', 'approved', 'rejected', 'expired']) {
        row = { ...candidate, status };
        await expect(judgeCandidate(pool, '7', { by: 'judge-admin' })).rejects.toMatchObject({ statusCode: 409 });
    }
    expect(callsOf('INTO rsi_gate_reports')).toEqual([]);
    [row, recorded] = [candidate, []];
    await expect(judgeCandidate(pool, '7', { by: 'judge-admin' })).rejects.toMatchObject({ statusCode: 409 });
});

it('Ring 0 해시는 저장소의 매니페스트에서 읽고, 없거나 깨졌으면 null 이다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rsi-gate-'));
    try {
        const file = join(dir, 'm.json');
        expect(await readRing0Hash(file)).toBeNull();
        for (const [text, want] of [['{', null], ['{"ring0Hash":""}', null], ['{"ring0Hash":"abc"}', 'abc']] as const) {
            writeFileSync(file, text);
            expect(await readRing0Hash(file)).toBe(want);
        }
        expect(await readRing0Hash()).toBe(await readRing0Hash(resolve(__dirname, '../../../../../docs/rsi/ring0-manifest.json')));
    } finally { rmSync(dir, { recursive: true }); }
});
