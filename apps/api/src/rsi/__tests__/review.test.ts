/**
 * 승인 화면의 규칙 — 어떤 상태에서 무엇을 할 수 있고, 못 하면 왜인지.
 */
import { RSI_CANARY_STAGE_ORDER } from '../../config/rsi';
import { RSI_GATE_VERSION } from '../../config/rsi-gate';
import { evaluationInput } from '../candidate-types';
import { nextStep, previousStep, type PromotionStep } from '../promotion';
import type { EvaluationRow } from '../../data/repositories/rsi-review-repository';
import { allowedActions, evaluationItem, type ActionContext } from '../review';

const NOW = Date.parse('2026-12-25T00:00:00Z');
type Row = Parameters<typeof allowedActions>[0];
const row = (over: Partial<Row> = {}): Row => ({
    status: 'gated', kind: 'prompt', scope_type: 'task_type', expires_at: new Date(NOW + 1000), verdict: 'pass', gate_version: RSI_GATE_VERSION, ring0_hash: 'r', stage: null, canary_stage: null, paused_at: null, manual: false, critique: null, written_by: null, author_tags: null, ...over,
});
const blocks = (over: Partial<Row>, context: Partial<ActionContext> = {}) =>
    Object.fromEntries(Object.entries(allowedActions(row(over), { stages: ['admin', 'opt_in'], now: NOW, killSwitch: false, injectionOff: false, ring0Hash: 'r', viewerTag: 'tag:root', secondApprover: true, criticAssigned: true, ...context })).map(([k, v]) => { expect(v.allowed).toBe(v.blocked_by === null); return [k, v.blocked_by ?? ('to' in v ? v.to : 'ok')]; }));

const MANUAL = { manual: true, critique: 'passed', written_by: 'root', author_tags: ['tag:root'] } satisfies Partial<Row>;
const CANARY = { status: 'canary', stage: 'canary', canary_stage: 'admin' } as const;
it.each<[string, Partial<Row>, object, Partial<ActionContext>?]>([
    ['승인 대기', {}, { judge: 'already_decided', approve: 'ok', reject: 'ok', remeasure: 'judgment_current', advance: 'not_approved', rollback: 'not_approved', demote: 'not_approved' }],
    ['판정 전', { status: 'draft', verdict: null }, { judge: 'ok', approve: 'not_judged', reject: 'ok', remeasure: 'not_judged' }],
    ['직접 쓴 것 — 비평 전', { ...MANUAL, status: 'draft', verdict: null, critique: null }, { critique: 'ok', judge: 'ok', approve: 'not_critiqued', reject: 'ok' }],
    ['직접 쓴 것 — 비평할 모델이 없음', { ...MANUAL, status: 'draft', verdict: null, critique: null }, { critique: 'no_critic_model', approve: 'not_critiqued' }, { criticAssigned: false }],
    ['직접 쓴 것 — 비평에서 물림', { ...MANUAL, status: 'draft', verdict: null, critique: 'rejected' }, { critique: 'already_critiqued', approve: 'critique_rejected' }],
    ['직접 쓴 것 — 비평하지 않았는데 판정을 통과해 있음', { ...MANUAL, critique: null }, { approve: 'not_critiqued' }],
    ['직접 쓴 것 — 다른 관리자가 봄', { ...MANUAL, written_by: 'root2', author_tags: ['tag:root2'] }, { critique: 'already_critiqued', approve: 'ok' }],
    ['직접 쓴 것끼리 합친 것 — 원본을 쓴 관리자가 봄', { ...MANUAL, written_by: 'root2', author_tags: ['tag:root2', 'tag:root'] }, { approve: 'own_candidate' }],
    ['직접 쓴 것 — 쓴 관리자가 봄', MANUAL, { approve: 'own_candidate', reject: 'ok' }],
    ['직접 쓴 것 — 쓴 관리자가 보지만 혼자 승인할 수 있음', MANUAL, { approve: 'ok' }, { secondApprover: false }],
    ['직접 쓴 것 — 쓴 관리자의 계정이 지워짐', { ...MANUAL, written_by: null, author_tags: ['tag:gone'] }, { approve: 'writer_deleted', reject: 'ok' }],
    ['직접 쓴 것 — 쓴 관리자의 계정이 지워졌으면 혼자 승인할 수 있어도 막음', { ...MANUAL, written_by: null, author_tags: ['tag:gone'] }, { approve: 'writer_deleted' }, { secondApprover: false }],
    ['사이클이 낸 것은 비평을 다시 돌리지 않음', { status: 'draft', verdict: null }, { critique: 'already_critiqued' }],
    ['보류', { status: 'sealed', verdict: 'hold' }, { judge: 'ok', approve: 'gate_not_passed' }],
    ['스킬 개정', { kind: 'skill' }, { approve: 'kind_not_supported', reject: 'ok' }],
    ['저장소 범위', { scope_type: 'repo' }, { approve: 'scope_not_supported' }],
    ['승인 전에 만료일이 지남', { expires_at: new Date(NOW) }, { approve: 'expired', reject: 'ok' }],
    ['만료됨', { status: 'expired' }, { judge: 'already_decided', approve: 'expired', reject: 'already_decided' }],
    ['물림', { status: 'rejected', verdict: 'reject' }, { judge: 'already_decided', approve: 'already_decided', reject: 'already_decided', demote: 'not_approved' }],
    ['승인됨', { status: 'approved', stage: 'approved', ring0_hash: 'old' }, { approve: 'already_decided', remeasure: 'already_decided', reject: 'already_decided', advance: 'canary:admin', rollback: 'narrowest', demote: 'ok' }],
    ['관리자 카나리', { status: 'canary', stage: 'canary', canary_stage: 'admin' }, { advance: 'canary:opt_in', rollback: 'approved', demote: 'ok' }],
    ['설정의 끝 단계', { status: 'canary', stage: 'canary', canary_stage: 'opt_in' }, { advance: 'widest', rollback: 'canary:admin', demote: 'ok' }],
    ['적용 중 만료일이 지남', { status: 'active', stage: 'active', expires_at: new Date(NOW) }, { advance: 'expired', rollback: 'expired', demote: 'ok' }],
    ['강등됨', { status: 'demoted', stage: 'demoted' }, { advance: 'already_decided', rollback: 'already_decided', resume: 'already_decided', demote: 'already_decided' }],
    ['재평가하지 않아 만료로 내려감', { status: 'expired', stage: 'demoted' }, { approve: 'expired', advance: 'already_decided', resume: 'already_decided', demote: 'already_decided' }],
    ['멈추지 않음', CANARY, { resume: 'not_paused' }],
    ['멈춤', { ...CANARY, paused_at: new Date(NOW) }, { advance: 'paused', rollback: 'approved', resume: 'ok', demote: 'ok' }],
    ['멈춘 채 만료일이 지남', { ...CANARY, paused_at: new Date(NOW), expires_at: new Date(NOW) }, { resume: 'expired', demote: 'ok' }],
    ['판정 뒤에 게이트 판이 바뀜', { gate_version: RSI_GATE_VERSION - 1 }, { approve: 'judgment_outdated', reject: 'ok', remeasure: 'ok' }],
    ['판정 뒤에 Ring 0 이 바뀜', { ring0_hash: 'old' }, { approve: 'judgment_outdated', reject: 'ok', remeasure: 'ok' }],
    ['Ring 0 을 읽지 못함', {}, { approve: 'judgment_outdated', remeasure: 'judgment_current' }, { ring0Hash: null }],
    ['낡은 채 만료일이 지남', { ring0_hash: 'old', expires_at: new Date(NOW) }, { approve: 'expired', remeasure: 'expired' }],
    ['보류한 판정이 낡음', { status: 'sealed', verdict: 'hold', ring0_hash: 'old' }, { judge: 'ok', remeasure: 'gate_not_passed' }],
    ['kill-switch 중 승인 대기', {}, { approve: 'kill_switch', reject: 'ok' }, { killSwitch: true }],
    ['kill-switch 중 카나리', CANARY, { advance: 'kill_switch', rollback: 'approved', demote: 'ok' }, { killSwitch: true }],
    ['kill-switch 중 멈춤', { ...CANARY, paused_at: new Date(NOW) }, { resume: 'kill_switch', demote: 'ok' }, { killSwitch: true }],
    ['주입이 꺼진 채 승인 대기', {}, { approve: 'ok', reject: 'ok' }, { injectionOff: true }],
    ['주입이 꺼진 채 승인됨', { status: 'approved', stage: 'approved' }, { advance: 'injection_off', demote: 'ok' }, { injectionOff: true }],
    ['주입이 꺼진 채 멈춤', { ...CANARY, paused_at: new Date(NOW) }, { advance: 'paused', rollback: 'approved', resume: 'ok', demote: 'ok' }, { injectionOff: true }],
    ['주입이 꺼진 채 설정의 끝 단계', { status: 'canary', stage: 'canary', canary_stage: 'opt_in' }, { advance: 'widest', rollback: 'canary:admin' }, { injectionOff: true }],
    ['주입도 꺼지고 kill-switch 도 켜짐', CANARY, { advance: 'kill_switch' }, { injectionOff: true, killSwitch: true }],
])('%s', (_name, over, want, context = {}) => {
    expect(blocks(over, context)).toMatchObject(want);
});

it('넓히기는 설정에 있는 단계로만 간다 — 그사이 설정에서 빠진 단계에 있으면 더 넓힐 수 없다', () => {
    const from = (canaryStage: PromotionStep['canaryStage'], stages: Parameters<typeof nextStep>[1]) => nextStep({ stage: 'canary', canaryStage }, stages);
    expect(from('all', RSI_CANARY_STAGE_ORDER)).toEqual({ stage: 'active', canaryStage: null });
    expect(from('all', ['admin', 'opt_in'])).toBeNull();
    expect(from('opt_in', ['admin', 'opt_in'])).toBeNull();
    expect(from('admin', ['admin', 'all'])).toEqual({ stage: 'canary', canaryStage: 'all' });
});

it('좁히기는 넓히기의 반대이고, 설정에서 빠진 단계는 건너뛴다', () => {
    const back = (from: PromotionStep, stages: Parameters<typeof previousStep>[1]) => previousStep(from, stages);
    expect(back({ stage: 'active', canaryStage: null }, ['admin', 'opt_in', 'all'])).toEqual({ stage: 'canary', canaryStage: 'all' });
    expect(back({ stage: 'canary', canaryStage: 'all' }, ['admin', 'all'])).toEqual({ stage: 'canary', canaryStage: 'admin' });
    expect(back({ stage: 'canary', canaryStage: 'admin' }, ['admin'])).toEqual({ stage: 'approved', canaryStage: null });
    expect(back({ stage: 'approved', canaryStage: null }, ['admin'])).toBeNull();
    expect(back({ stage: 'demoted', canaryStage: null }, ['admin'])).toBeNull();
});

it('평가에 넘길 후보는 계보를 담는다 — 새로 지은 글이면 부모를 적지 않는다', () => {
    const c = { id: '7', rubricId: '3', parentVersion: null, surface: 'chat' as const, content: '글' };
    expect(evaluationInput(c)).toEqual({ id: '7', rubricId: '3', surfaces: ['chat'], instruction: '글' });
    expect(evaluationInput({ ...c, parentVersion: 'v1' })).toMatchObject({ rubricId: '3', parentVersion: 'v1' });
});

describe('평가 결과의 토큰·지연 증가', () => {
    const measured = { key: 'a', taskType: 'agent-task', runs: 2, baselinePasses: 1, candidatePasses: 2, baselineTokens: 100, candidateTokens: 100, baselineLatencyMs: 50, candidateLatencyMs: 50, candidateErrors: 0 };
    const deltas = (split: string, cases: object[]) => {
        const { metrics } = evaluationItem({ split, status: 'completed', tokens_delta: 0, latency_delta: 0, case_results: cases } as unknown as EvaluationRow);
        return [metrics?.tokens_delta, metrics?.latency_delta];
    };
    it.each([
        ['잰 값이 0 이면 0 이다', [measured], [0, 0]],
        ['거의 다 쟀으면 그 값이다', [...Array(4).fill(measured), { ...measured, baselineTokens: 0, candidateLatencyMs: 0 }], [0, 0]],
        ['절반만 쟀으면 모르는 것이다', [{ ...measured, baselineTokens: 0, candidateLatencyMs: 0 }, measured], [null, null]],
        ['토큰만 재지 못했다', [{ ...measured, baselineTokens: 0, candidateTokens: 0 }], [null, 0]],
        ['지연의 한쪽만 쟀다', [{ ...measured, candidateLatencyMs: 0 }], [0, null]],
        ['후보가 실패한 케이스뿐이다', [{ ...measured, candidateErrors: 1 }], [null, null]],
        ['비용을 적지 않은 기록이다', [{ key: 'a', runs: 2 }], [null, null]],
        ['케이스가 없다', [], [null, null]],
    ])('재지 못한 것은 0 이 아니라 null 이다 — 탐색뿐 아니라 봉인·앵커도: %s', (_name, cases, expected) => {
        for (const split of ['pilot', 'sealed', 'anchor']) expect(deltas(split, cases)).toEqual(expected);
    });
});
