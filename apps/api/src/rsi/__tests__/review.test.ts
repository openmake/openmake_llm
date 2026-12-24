/**
 * 승인 화면의 규칙 — 어떤 상태에서 무엇을 할 수 있고, 못 하면 왜인지.
 */
import { evaluationInput } from '../candidate-types';
import { previousStep, type PromotionStep } from '../promotion';
import { allowedActions } from '../review';

const NOW = Date.parse('2026-12-25T00:00:00Z');
type Row = Parameters<typeof allowedActions>[0];
const row = (over: Partial<Row> = {}): Row => ({
    status: 'gated', kind: 'prompt', scope_type: 'task_type', expires_at: new Date(NOW + 1000), verdict: 'pass', stage: null, canary_stage: null, ...over,
});
const blocks = (over: Partial<Row>, stages: Parameters<typeof allowedActions>[1] = ['admin', 'opt_in']) =>
    Object.fromEntries(Object.entries(allowedActions(row(over), stages, NOW)).map(([k, v]) => { expect(v.allowed).toBe(v.blocked_by === null); return [k, v.blocked_by ?? ('to' in v ? v.to : 'ok')]; }));

it.each<[string, Partial<Row>, object]>([
    ['승인 대기', {}, { judge: 'already_decided', approve: 'ok', reject: 'ok', advance: 'not_approved', rollback: 'not_approved', demote: 'not_approved' }],
    ['판정 전', { status: 'draft', verdict: null }, { judge: 'ok', approve: 'not_judged', reject: 'ok' }],
    ['보류', { status: 'sealed', verdict: 'hold' }, { judge: 'ok', approve: 'gate_not_passed' }],
    ['스킬 개정', { kind: 'skill' }, { approve: 'kind_not_supported', reject: 'ok' }],
    ['저장소 범위', { scope_type: 'repo' }, { approve: 'scope_not_supported' }],
    ['승인 전에 만료일이 지남', { expires_at: new Date(NOW) }, { approve: 'expired', reject: 'ok' }],
    ['만료됨', { status: 'expired' }, { judge: 'already_decided', approve: 'expired', reject: 'already_decided' }],
    ['물림', { status: 'rejected', verdict: 'reject' }, { judge: 'already_decided', approve: 'already_decided', reject: 'already_decided', demote: 'not_approved' }],
    ['승인됨', { status: 'approved', stage: 'approved' }, { approve: 'already_decided', reject: 'already_decided', advance: 'canary:admin', rollback: 'narrowest', demote: 'ok' }],
    ['관리자 카나리', { status: 'canary', stage: 'canary', canary_stage: 'admin' }, { advance: 'canary:opt_in', rollback: 'approved', demote: 'ok' }],
    ['설정의 끝 단계', { status: 'canary', stage: 'canary', canary_stage: 'opt_in' }, { advance: 'widest', rollback: 'canary:admin', demote: 'ok' }],
    ['적용 중 만료일이 지남', { status: 'active', stage: 'active', expires_at: new Date(NOW) }, { advance: 'expired', rollback: 'expired', demote: 'ok' }],
    ['강등됨', { status: 'demoted', stage: 'demoted' }, { advance: 'already_decided', rollback: 'already_decided', demote: 'already_decided' }],
])('%s', (_name, over, want) => {
    expect(blocks(over)).toMatchObject(want);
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
