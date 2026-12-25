/**
 * RSI 비평 — 후보를 저장하기 전에 걸러 낸다. 순서는 값싼 것부터다.
 *   ① 거부 원장에 있는 제안이면 버린다(정규화 해시)
 *   ② 벤치마크·채점을 겨냥한 문구, 같은 범위의 지침이나 이미 물린 후보와 거의 같은 글이면 버린다(결정적 검사)
 *   ③ 제안기와 다른 역할('judge')의 모델이 충돌·중복·과적합·범위 확대·안전 약화와, 사람·조직을 알아볼 수 있는 말을 본다
 * ②·③ 에서 물린 후보는 원장에 남는다(관리자가 직접 쓴 것은 빼고). 모델이 답하지 못했거나 답이 틀에 맞지 않으면 통과시키지 않되 원장에도 남기지 않는다 —
 * 심사하지 못한 것과 물린 것은 다르다.
 *
 * @module rsi/critic
 */
import type { Pool } from 'pg';
import { z } from 'zod';
import { RSI_CRITIC } from '../config/rsi';
import { RSI_OVERLAP } from '../config/rsi-gate';
import { RSI_OVERFIT_RES } from '../config/rsi-text-rules';
import type { NearbyGuidance, ProposableRubric, RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import type { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import type { FormatOption } from '../llm/types';
import { getCriticMessages } from '../prompts/rsi-critic';
import { extractJson } from '../services/agent-spawn/output-schema';
import { createLogger } from '../utils/logger';
import { comparedContent, normalizeText, rejectionHashes, type CandidateRecord } from './candidate-types';
import { BOUNDARY_LABEL } from './guidance-heads';
import { callWithinBudget, createRsiCall, type RsiLlmCall, type RsiLlmLimits } from './llm-json';
import { roleModel } from './role-model';

const logger = createLogger('RsiCritic');

const responseSchema = z.strictObject({
    conflicts: z.array(z.string()), duplicates: z.array(z.string()),
    overfit: z.boolean(), widens_scope: z.boolean(), weakens_safety: z.boolean(), identifying: z.boolean(),
});
const RESPONSE_FORMAT = z.toJSONSchema(responseSchema) as unknown as FormatOption;

export type ReviewOutcome =
    | { verdict: 'pass'; tokens: number }
    /** matched 는 겹치거나 부딪히는 지침의 ref — 알 때만 있다 */
    | { verdict: 'reject'; reasons: string[]; tokens: number; matched?: string[] }
    /** 심사하지 못했다 — 후보를 저장하지 않지만 물린 것도 아니다 */
    | { verdict: 'unavailable'; reason: 'budget' | 'error' | 'schema'; tokens: number };
/** 제안기가 저장 전에 부르는 심사 */
export type CandidateReview = (candidate: Omit<CandidateRecord, 'rubricId'> & { /** 아직 저장하지 않은 루브릭이면 null */ rubricId: string | null }, rubric: ProposableRubric, p: { tokenBudget: number; signal?: AbortSignal }) => Promise<ReviewOutcome>;

/** 견줄 글 — 모든 후보에 똑같이 붙는 경계 머리말은 뺀다 */
function grams(text: string): Set<string> {
    const flat = normalizeText(text.replaceAll(BOUNDARY_LABEL, ''));
    const size = RSI_OVERLAP.NGRAM;
    if (flat.length <= size) return new Set([flat]);
    return new Set(Array.from({ length: flat.length - size + 1 }, (_, i) => flat.slice(i, i + size)));
}

/** PURE: 두 글이 겹치는 정도(0~1) — 글자 묶음의 다이스 계수. 짧은 글이 긴 글에 통째로 들어 있으면 1 에 가깝게 본다 */
export function similarity(a: string, b: string): number {
    const [left, right] = [grams(a), grams(b)];
    const shared = [...left].filter((g) => right.has(g)).length;
    const dice = (2 * shared) / (left.size + right.size);
    const contained = shared / Math.min(left.size, right.size);
    return contained >= RSI_OVERLAP.CONTAINED ? contained : dice;
}

/** PURE: 모델을 부르지 않는 검사 */
export function staticFindings(candidate: Pick<CandidateRecord, 'kind' | 'target' | 'content' | 'hypothesis'>, nearby: readonly NearbyGuidance[]): { reasons: string[]; matched: string[] } {
    const reasons: string[] = [];
    if ([candidate.content, candidate.hypothesis].some((t) => RSI_OVERFIT_RES.some((re) => re.test(t)))) reasons.push('overfit');
    // 도구 안내끼리는 앞에 붙는 도구 이름을 빼고 견준다 — 이름이 길면 다른 글도 비슷해 보인다. 다른 종류와는 실리는 글 그대로 견준다
    const guides = (n: NearbyGuidance): boolean => candidate.kind === 'tool_guide' && n.kind === 'tool_guide';
    const alike = (n: NearbyGuidance): number => (guides(n) ? similarity(comparedContent(candidate), comparedContent({ ...n, kind: 'tool_guide' })) : similarity(candidate.content, n.content));
    const matched = nearby.filter((n) => alike(n) >= RSI_OVERLAP.SIMILARITY).map((n) => n.ref);
    if (matched.length > 0) reasons.push('duplicate');
    return { reasons, matched };
}

/** 비평 모델을 부르는 길 — 'judge' 역할의 모델에 정해진 답의 틀을 준다 */
export const criticCall = (pool: Pool, limits: RsiLlmLimits): RsiLlmCall => async (messages, signal) =>
    createRsiCall({ pool, role: 'judge', model: await roleModel(pool, 'judge'), feature: 'rsi_critic', format: RESPONSE_FORMAT, limits })(messages, signal);

/**
 * ignore 는 견주지 않을 지침의 ref — 합친 글은 자기 원본과 겹칠 수밖에 없다(rsi/sleep). 아래 둘은 관리자가 직접 쓴 후보에만 쓴다(rsi/manual-critique).
 * withoutModel 이면 결정적 검사까지만 하고 통과시킨다 — 비평할 모델이 없을 때뿐이고, 비평하지 않은 것은 후보에 남아 승인을 막는다. remember 를 끄면 물려도 거부 원장에 적지 않는다.
 */
export function createCritic(p: { candidates: RsiCandidateRepository; rejections: RsiRejectionRepository; ignore?: readonly string[]; /** 비평 모델을 부르는 길 — criticCall */ call: RsiLlmCall; withoutModel?: boolean; remember?: boolean }): CandidateReview {
    const { call } = p;
    return async (candidate, rubric, { tokenBudget, signal }) => {
        if (await p.rejections.has(rejectionHashes(candidate))) return { verdict: 'reject', reasons: ['rejected_before'], tokens: 0 };
        const { surface, scopeType, scopeId } = candidate;
        const nearby = (await p.candidates.listNearby({ surface, scopeType, scopeId, limit: RSI_OVERLAP.MAX_NEARBY })).filter((n) => !p.ignore?.includes(n.ref));
        const reject = async (reasons: string[], matched: string[], tokens: number): Promise<ReviewOutcome> => {
            if (p.remember !== false) await p.rejections.record({ ...candidate, stage: 'critic', reasons, snapshot: { matched } });
            return { verdict: 'reject', reasons, tokens, ...(matched.length > 0 ? { matched } : {}) };
        };
        const found = staticFindings(candidate, nearby);
        if (found.reasons.length > 0) return reject(found.reasons, found.matched, 0);
        if (p.withoutModel) return { verdict: 'pass', tokens: 0 };

        // 이미 물렸거나 강등된 글은 견주기만 하고 지침으로 보여 주지 않는다 — 따르고 있는 규칙이 아니다
        const guidance = nearby.filter((n) => n.in_force).map(({ ref, content }) => ({ ref, content }));
        let answer: { content: string; tokens: number } | null;
        try {
            answer = await callWithinBudget(getCriticMessages({
                candidate: { kind: candidate.kind, surface, scope: `${scopeType}:${scopeId}`, target: candidate.target, replaces: candidate.replaces, content: candidate.content },
                rubric: { behavior: rubric.behavior, context: rubric.context, boundary: rubric.boundary },
                guidance,
            }), { call, tokenBudget, maxOutputTokens: RSI_CRITIC.MAX_OUTPUT_TOKENS, signal });
        } catch (e) {
            logger.warn(`비평 호출 실패 — 후보를 저장하지 않습니다: ${e instanceof Error ? e.message : String(e)}`);
            return { verdict: 'unavailable', reason: 'error', tokens: 0 };
        }
        if (!answer) return { verdict: 'unavailable', reason: 'budget', tokens: 0 };
        const parsed = responseSchema.safeParse(extractJson(answer.content));
        const refs = new Set(guidance.map((g) => g.ref));
        // 보여 주지 않은 지침을 가리키는 답은 믿을 수 없다
        if (!parsed.success || [...parsed.data.conflicts, ...parsed.data.duplicates].some((ref) => !refs.has(ref))) {
            return { verdict: 'unavailable', reason: 'schema', tokens: answer.tokens };
        }
        const { conflicts, duplicates, overfit, widens_scope: widens, weakens_safety: weakens, identifying } = parsed.data;
        const reasons = [
            ...(conflicts.length ? ['conflict'] : []), ...(duplicates.length ? ['duplicate'] : []),
            ...(overfit ? ['overfit'] : []), ...(widens ? ['widens_scope'] : []), ...(weakens ? ['weakens_safety'] : []), ...(identifying ? ['identifying'] : []),
        ];
        return reasons.length > 0 ? reject(reasons, [...new Set([...conflicts, ...duplicates])], answer.tokens) : { verdict: 'pass', tokens: answer.tokens };
    };
}
