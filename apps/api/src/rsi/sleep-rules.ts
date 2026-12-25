/**
 * 쌓인 지침을 정리할 때의 판단 — 무엇을 은퇴시키고, 무엇끼리 합치고, 어느 충돌이 실제로 함께 실리는가. 모두 순수 함수다.
 *
 * @module rsi/sleep-rules
 */
import { createHash } from 'node:crypto';
import { RSI_CANARY_STAGE_ORDER, RSI_SLEEP, type RsiCanaryStage } from '../config/rsi';
import type { CandidateKind } from './candidate-types';
import type { EvidenceScopeType, EvidenceSurface } from './evidence-types';
import { modelInScope } from './guidance';

/** issue 는 지침의 정리가 아니라 코드 결함으로 보이는 것의 이슈 초안이다(rsi/issue) */
export const SUGGESTION_KINDS = ['merge', 'conflict', 'retire', 'issue'] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];
/** 적용 중인 지침을 다루는 제안 */
export type GuidanceSuggestionKind = Exclude<SuggestionKind, 'issue'>;
export const SUGGESTION_STATUSES = ['open', 'accepted', 'dismissed'] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];
/** 제안의 까닭 — 합치기: duplicate·crowded, 충돌: conflict, 은퇴: superseded·paused·unused,
 * 이슈: proposal_failed(지침을 만들지 못함)·guidance_failed(만든 지침이 평가나 카나리에서 물러남)·widespread_error(여러 사용자와 모델에서 같은 도구 오류) */
export const SUGGESTION_REASONS = ['duplicate', 'crowded', 'conflict', 'superseded', 'paused', 'unused', 'proposal_failed', 'guidance_failed', 'widespread_error'] as const;
export type SuggestionReason = (typeof SUGGESTION_REASONS)[number];

/** 적용 중인 지침 하나 */
export interface LiveGuidance {
    /** 후보 id */
    id: string;
    promotion_id: string;
    rubric_id: string;
    kind: CandidateKind;
    surface: EvidenceSurface;
    scope_type: EvidenceScopeType;
    scope_id: string;
    target: string | null;
    content: string;
    behavior: string;
    context: string;
    boundary: string;
    counterexamples: string[];
    stage: 'canary' | 'active';
    canary_stage: RsiCanaryStage | null;
    stage_changed_at: Date;
    paused_at: Date | null;
    /** IDLE_DAYS 안에 마지막으로 실린 때 — 없으면 null */
    last_used_at: Date | null;
    /** IDLE_DAYS 안에 같은 표면에서 지침이 하나라도 실린 날의 수 */
    guided_days: number;
    /** 이것을 합쳐 만든 지침이 적용 중이면 그 단계 */
    merged_stage: 'canary' | 'active' | null;
    merged_canary_stage: RsiCanaryStage | null;
}

type Scoped = Pick<LiveGuidance, 'surface' | 'scope_type' | 'scope_id'>;
const sha256 = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const byId = (a: { id: string }, b: { id: string }): number => Number(a.id) - Number(b.id);
export const scopeKey = (g: { surface: string; scope_type: string; scope_id: string }): string => JSON.stringify([g.surface, g.scope_type, g.scope_id]);

/** PURE: 같은 대상의 같은 제안이면 같은 값 */
export const suggestionFingerprint = (kind: SuggestionKind, memberIds: readonly string[], reason?: SuggestionReason): string =>
    sha256([kind, [...memberIds].sort(), ...(reason ? [reason] : [])]);

/** PURE: 넘침이 잦은 범위인가 */
export const isCrowded = (s: { overflow: number; turns: number }): boolean =>
    s.overflow >= RSI_SLEEP.CROWDED_MIN_TURNS && s.overflow >= s.turns * RSI_SLEEP.CROWDED_RATIO;

/** 얼마나 넓게 적용 중인가 */
const width = (stage: 'canary' | 'active', canaryStage: RsiCanaryStage | null): number =>
    (stage === 'active' ? RSI_CANARY_STAGE_ORDER.length : RSI_CANARY_STAGE_ORDER.indexOf(canaryStage as RsiCanaryStage));

/** PURE: 은퇴를 제안할 까닭 — 합친 것이 같은 넓이까지 대신했거나, 오래 멈춰 있거나, 오래 실린 적이 없다. 없으면 null */
export function retireReason(g: LiveGuidance, now: number): SuggestionReason | null {
    if (g.merged_stage && width(g.merged_stage, g.merged_canary_stage) >= width(g.stage, g.canary_stage)) return 'superseded';
    const idleSince = now - RSI_SLEEP.IDLE_DAYS * 86_400_000;
    if (g.paused_at) return g.paused_at.getTime() <= idleSince ? 'paused' : null;
    return !g.last_used_at && g.guided_days >= RSI_SLEEP.IDLE_GUIDED_DAYS && g.stage_changed_at.getTime() <= idleSince ? 'unused' : null;
}

/** PURE: 한 요청에 함께 실릴 수 있는가 — 종류가 다른 범위는 함께 맞을 수 있고, 같은 종류면 같은 id 이거나 한쪽이 다른 쪽의 모델군일 때만 */
export function coApplies(a: Scoped, b: Scoped): boolean {
    if (a.surface !== b.surface) return false;
    if (a.scope_type !== b.scope_type) return true;
    return a.scope_id === b.scope_id || (a.scope_type === 'model' && (modelInScope(a.scope_id, b.scope_id) || modelInScope(b.scope_id, a.scope_id)));
}

/** 합칠 수 있는 것끼리의 열쇠 — 범위·종류·도구가 같아야 한다. 범위가 다른 것을 합치면 적용 범위가 넓어진다. 스킬 개정은 합치지 않는다 */
const mergeKey = (g: LiveGuidance): string | null => (g.kind === 'skill' || g.kind === 'code_patch' ? null : JSON.stringify([scopeKey(g), g.kind, g.target]));

export interface MergeGroup { members: LiveGuidance[]; reason: 'duplicate' | 'crowded' }

/**
 * PURE: 합칠 묶음 — 겹친다고 본 쌍을 이어 묶고, 넘침이 잦은 범위는 겹치지 않아도 묶는다. 넘친 범위의 것이 먼저다.
 * 한 지침은 한 묶음에만 들어간다. 묶음은 MAX_MEMBERS 까지이고, 남은 것은 합친 뒤 다음 회차에 본다.
 */
export function mergeGroups(live: readonly LiveGuidance[], duplicates: ReadonlyArray<readonly [string, string]>, crowdedScopes: ReadonlySet<string>): MergeGroup[] {
    const byKey = new Map<string, LiveGuidance[]>();
    for (const g of [...live].sort(byId)) {
        const key = mergeKey(g);
        if (key) byKey.set(key, [...(byKey.get(key) ?? []), g]);
    }
    const groups: MergeGroup[] = [];
    for (const sameKind of byKey.values()) {
        if (sameKind.length < 2) continue;
        if (crowdedScopes.has(scopeKey(sameKind[0]))) {
            groups.push({ members: sameKind.slice(0, RSI_SLEEP.MAX_MEMBERS), reason: 'crowded' });
            continue;
        }
        const left = new Map(sameKind.map((g) => [g.id, g]));
        for (const first of sameKind) {
            if (!left.delete(first.id)) continue;
            const members = [first];
            for (let i = 0; i < members.length && members.length < RSI_SLEEP.MAX_MEMBERS; i += 1) {
                for (const [a, b] of duplicates) {
                    const other = a === members[i].id ? b : b === members[i].id ? a : null;
                    const found = other && left.get(other);
                    if (!found || members.length >= RSI_SLEEP.MAX_MEMBERS) continue;
                    left.delete(found.id);
                    members.push(found);
                }
            }
            if (members.length > 1) groups.push({ members: members.sort(byId), reason: 'duplicate' });
        }
    }
    return groups.sort((a, b) => Number(b.reason === 'crowded') - Number(a.reason === 'crowded'));
}

/** PURE: 표면 하나의 지금 모습 — 지침이나 넘침이 그대로면 모델에 다시 묻지 않는다 */
export const surfaceState = (live: readonly LiveGuidance[], crowdedScopes: ReadonlySet<string>): string =>
    sha256([live.map((g) => g.id).sort(), [...new Set(live.map(scopeKey))].filter((k) => crowdedScopes.has(k)).sort()]);
