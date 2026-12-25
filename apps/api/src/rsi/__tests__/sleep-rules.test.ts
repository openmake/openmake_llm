/**
 * 지침 정리의 판단(rsi/sleep-rules)과, 플래그가 꺼져 있으면 DB 를 읽지 않는 것.
 */
import type { Pool } from 'pg';
import { applySettingsOverlay } from '../../config/env';
import { RSI_SLEEP } from '../../config/rsi';
import { consolidateGuidance, mergedRubric } from '../sleep';
import { coApplies, isCrowded, mergeGroups, retireReason, scopeKey, suggestionFingerprint, surfaceState, type LiveGuidance } from '../sleep-rules';

const NOW = Date.parse('2026-12-20T00:00:00Z');
const daysAgo = (n: number): Date => new Date(NOW - n * 86_400_000);
const guidance = (id: string, over: Partial<LiveGuidance> = {}): LiveGuidance => ({
    id, promotion_id: `p${id}`, rubric_id: `r${id}`, kind: 'prompt', surface: 'chat', scope_type: 'agent', scope_id: 'coder', target: null, content: `글 ${id}`,
    behavior: 'b', context: 'c', boundary: 'd', counterexamples: ['e'], stage: 'active', canary_stage: null, stage_changed_at: daysAgo(60), paused_at: null, last_used_at: daysAgo(1), guided_days: 30,
    merged_stage: null, merged_canary_stage: null, ...over,
});
const ids = (groups: ReturnType<typeof mergeGroups>) => groups.map((g) => [g.reason, ...g.members.map((m) => m.id)]);

afterEach(() => applySettingsOverlay({}));

it('꺼져 있으면 DB 를 읽지 않는다', async () => {
    applySettingsOverlay({ RSI_ENABLED: 'false' });
    const query = jest.fn();
    expect(await consolidateGuidance({ query, connect: query } as unknown as Pool, { tokenBudget: 1_000_000 })).toMatchObject({ tokens: 0, checked: {}, suggested: { merge: 0, conflict: 0, retire: 0 } });
    expect(query).not.toHaveBeenCalled();
});

describe('은퇴', () => {
    it.each<[string, Partial<LiveGuidance>, string | null]>([
        ['요즘 실리는 것은 둔다', {}, null],
        ['오래 실린 적이 없다', { last_used_at: null }, 'unused'],
        ['그동안 주입이 거의 꺼져 있었으면 지침 탓이 아니다', { last_used_at: null, guided_days: RSI_SLEEP.IDLE_GUIDED_DAYS - 1 }, null],
        ['적용한 지 얼마 안 됐으면 기다린다', { last_used_at: null, stage_changed_at: daysAgo(RSI_SLEEP.IDLE_DAYS - 1) }, null],
        ['오래 멈춰 있다', { paused_at: daysAgo(RSI_SLEEP.IDLE_DAYS), last_used_at: null }, 'paused'],
        ['갓 멈춘 것은 실리지 않아도 둔다', { paused_at: daysAgo(1), last_used_at: null }, null],
        ['합친 것이 더 넓게 적용 중이다', { stage: 'canary', canary_stage: 'admin', merged_stage: 'canary', merged_canary_stage: 'all' }, 'superseded'],
        ['합친 것이 같은 넓이다', { merged_stage: 'active' }, 'superseded'],
        ['합친 것이 아직 더 좁으면 원본이 필요하다', { merged_stage: 'canary', merged_canary_stage: 'admin' }, null],
    ])('%s', (_name, over, reason) => {
        expect(retireReason(guidance('1', over), NOW)).toBe(reason);
    });
});

it('함께 실릴 수 있는 범위만 부딪힌다', () => {
    const agent = guidance('1');
    expect(coApplies(agent, guidance('2'))).toBe(true);
    expect(coApplies(agent, guidance('2', { scope_id: 'writer' }))).toBe(false);
    expect(coApplies(agent, guidance('2', { scope_type: 'model', scope_id: 'qwen3' }))).toBe(true);
    expect(coApplies(agent, guidance('2', { surface: 'agent_task' }))).toBe(false);
    const family = guidance('3', { scope_type: 'model', scope_id: 'qwen3' });
    expect(coApplies(family, guidance('4', { scope_type: 'model', scope_id: 'local-llm:qwen3-35b' }))).toBe(true);
    expect(coApplies(family, guidance('4', { scope_type: 'model', scope_id: 'qwen35' }))).toBe(false);
});

describe('합칠 묶음', () => {
    it('이어진 쌍을 한 묶음으로 만들고, 겹치지 않은 것은 두지 않는다', () => {
        const live = ['1', '2', '3', '4'].map((id) => guidance(id));
        expect(ids(mergeGroups(live, [['3', '2'], ['1', '2']], new Set()))).toEqual([['duplicate', '1', '2', '3']]);
        expect(mergeGroups(live, [], new Set())).toEqual([]);
    });

    it('범위·종류·도구가 다르거나 스킬 개정이면 겹쳐도 합치지 않는다', () => {
        const others: Array<Partial<LiveGuidance>> = [{ scope_id: 'writer' }, { scope_type: 'model' }, { kind: 'procedural' }, { kind: 'tool_guide', target: 'web' }];
        for (const over of others) expect(mergeGroups([guidance('1'), guidance('2', over)], [['1', '2']], new Set())).toEqual([]);
        expect(mergeGroups([guidance('1', { kind: 'skill', target: 's' }), guidance('2', { kind: 'skill', target: 's' })], [['1', '2']], new Set())).toEqual([]);
        expect(mergeGroups([guidance('1', { kind: 'tool_guide', target: 'web' }), guidance('2', { kind: 'tool_guide', target: 'shell' })], [['1', '2']], new Set())).toEqual([]);
    });

    it('넘침이 잦은 범위는 겹치지 않아도 묶고 먼저 본다. 한 묶음은 상한까지다', () => {
        const busy = Array.from({ length: RSI_SLEEP.MAX_MEMBERS + 2 }, (_, i) => guidance(String(i + 10), { scope_id: 'busy' }));
        const groups = mergeGroups([guidance('1'), guidance('2'), ...busy], [['1', '2']], new Set([scopeKey(busy[0])]));
        expect(ids(groups)).toEqual([['crowded', ...busy.slice(0, RSI_SLEEP.MAX_MEMBERS).map((g) => g.id)], ['duplicate', '1', '2']]);
        const chain = busy.map((g, i) => [g.id, busy[(i + 1) % busy.length].id] as const);
        for (const g of mergeGroups(busy, chain, new Set())) expect(g.members.length).toBeLessThanOrEqual(RSI_SLEEP.MAX_MEMBERS);
    });
});

it('넘침은 수와 비율을 모두 넘어야 잦은 것이다', () => {
    expect(isCrowded({ overflow: RSI_SLEEP.CROWDED_MIN_TURNS, turns: 10 })).toBe(true);
    expect(isCrowded({ overflow: RSI_SLEEP.CROWDED_MIN_TURNS - 1, turns: 5 })).toBe(false);
    expect(isCrowded({ overflow: 9, turns: 100 })).toBe(false);
});

it('지문은 순서를 타지 않고 까닭을 가린다. 표면의 모습은 지침과 넘침이 바뀌면 달라진다', () => {
    expect(suggestionFingerprint('merge', ['1', '2'])).toBe(suggestionFingerprint('merge', ['2', '1']));
    expect(suggestionFingerprint('merge', ['1', '2'])).not.toBe(suggestionFingerprint('conflict', ['1', '2']));
    expect(suggestionFingerprint('retire', ['1'], 'unused')).not.toBe(suggestionFingerprint('retire', ['1'], 'superseded'));
    const [a, b] = [guidance('1'), guidance('2')];
    const quiet = surfaceState([a, b], new Set());
    expect(surfaceState([b, a], new Set(['다른 범위']))).toBe(quiet);
    expect(surfaceState([a], new Set())).not.toBe(quiet);
    expect(surfaceState([a, b], new Set([scopeKey(a)]))).not.toBe(quiet);
});

it('합친 후보의 루브릭은 원본의 글을 그대로 잇는다', () => {
    expect(mergedRubric([guidance('1'), guidance('2', { behavior: 'b2', counterexamples: ['e', 'f'] })])).toEqual({ behavior: 'b\nb2', context: 'c', boundary: 'd', counterexamples: ['e', 'f'] });
});
