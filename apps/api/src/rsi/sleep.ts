/**
 * 쌓인 지침의 정리(휴면 통합) — 적용 중인 지침을 훑어 합칠 것·부딪히는 것·은퇴할 것을 관리자에게 제안한다. 사이클의 끝에 남은 예산으로 돈다.
 *
 *   · 은퇴: 합친 것이 대신했거나, 오래 멈춰 있거나, 오래 실린 적이 없는 것(모델을 부르지 않는다)
 *   · 충돌: 새 후보는 같은 범위의 지침과만 견주므로(rsi/critic), 범위가 다른데 한 요청에 함께 실리는 것끼리 여기서 본다
 *   · 합치기: 겹치는 것과, 넘침이 잦은 범위의 것. 같은 범위·종류끼리만 합친다. 합친 글은 새 후보와 같은 검증과 비평을 거친 뒤에만 제안한다
 *
 * 아무것도 바꾸지 않는다. 결정은 관리자가 하고(rsi/suggestion), 합친 글은 받아들여도 초안 후보가 될 뿐이라 평가와 승인을 처음부터 거친다.
 * 지침이나 넘침이 지난번과 같은 표면은 모델에 다시 묻지 않는다. 사이클이 꺼져 있으면(RSI_CYCLE_ENABLED) DB 를 읽지 않는다.
 *
 * @module rsi/sleep
 */
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { getConfig } from '../config/env';
import { RSI_CRITIC, RSI_PROPOSAL, RSI_REVIEW, RSI_SLEEP, RSI_SLEEP_MERGE, RSI_SLEEP_REVIEW } from '../config/rsi';
import { RsiCandidateRepository, type ProposableRubric } from '../data/repositories/rsi-candidate-repository';
import { RsiMetricsRepository } from '../data/repositories/rsi-metrics-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { RsiSuggestionRepository, type MergedRubric, type NewSuggestion } from '../data/repositories/rsi-suggestion-repository';
import type { FormatOption } from '../llm/types';
import { getSleepMergeMessages, getSleepReviewMessages } from '../prompts/rsi-sleep';
import { extractJson } from '../services/agent-spawn/output-schema';
import { createLogger } from '../utils/logger';
import { candidateHash, type ProposableKind } from './candidate-types';
import { itemMaxBytes } from './client-limits';
import { createCritic, criticCall } from './critic';
import { callWithinBudget, createRsiCall, type RsiLlmCall } from './llm-json';
import { roleModel } from './role-model';
import { validateProposal } from './proposer';
import { coApplies, isCrowded, mergeGroups, retireReason, scopeKey, suggestionFingerprint, surfaceState, type GuidanceSuggestionKind, type LiveGuidance, type MergeGroup } from './sleep-rules';
import { openSurfaces } from './surfaces';

const logger = createLogger('RsiSleep');

const reviewSchema = z.strictObject({ pairs: z.array(z.strictObject({ a: z.string(), b: z.string(), relation: z.enum(['duplicate', 'conflict']) })) });
const mergeSchema = z.strictObject({ content: z.string(), boundary: z.string(), hypothesis: z.string() });
const formatOf = (schema: z.ZodType): FormatOption => z.toJSONSchema(schema) as unknown as FormatOption;

/** 합치는 쪽의 판 — 프롬프트가 바뀌면 달라진다. 제안기가 만든 후보와 가려 견줄 수 있게 후보에 남긴다 */
export const MERGE_EDITOR_ID = `merger:${createHash('sha256').update(getSleepMergeMessages({ kind: '', scope: '', maxChars: 0, maxLines: 0, members: [] }).system).digest('hex').slice(0, 16)}`;

export interface SleepRunResult {
    suggested: Record<GuidanceSuggestionKind, number>;
    /** 합친 글을 버린 까닭과 수 */
    rejected: Record<string, number>;
    skippedForBudget: number;
    /** 찾았지만 결정을 기다리는 제안이 가득 차 올리지 못한 수 — 자리가 나면 다음 사이클이 다시 찾는다 */
    skippedForLimit: number;
    tokens: number;
    /** 표면마다 훑은 모습 — 다음 사이클이 그대로면 건너뛴다. 예산·장애·상한으로 다 올리지 못한 표면은 넣지 않는다 */
    checked: Record<string, string>;
}

type Calls = { review: RsiLlmCall; merge: RsiLlmCall; critic?: RsiLlmCall };
const lines = (texts: readonly string[]): string => [...new Set(texts)].join('\n');

/** PURE: 합친 후보의 루브릭 — 원본의 글을 그대로 잇는다. 모델이 새로 쓰지 않는다 */
export const mergedRubric = (members: ReadonlyArray<Pick<LiveGuidance, 'behavior' | 'context' | 'boundary' | 'counterexamples'>>): MergedRubric => ({
    behavior: lines(members.map((m) => m.behavior)), context: lines(members.map((m) => m.context)), boundary: lines(members.map((m) => m.boundary)),
    counterexamples: [...new Set(members.flatMap((m) => m.counterexamples))],
});

export async function consolidateGuidance(pool: Pool, p: { tokenBudget: number; signal?: AbortSignal; calls?: Calls }): Promise<SleepRunResult> {
    const result: SleepRunResult = { suggested: { merge: 0, conflict: 0, retire: 0 }, rejected: {}, skippedForBudget: 0, skippedForLimit: 0, tokens: 0, checked: {} };
    if (!getConfig().rsi.cycleEnabled) return result;
    const repo = new RsiSuggestionRepository(pool);
    const live = await repo.listLive({ surfaces: openSurfaces(), idleDays: RSI_SLEEP.IDLE_DAYS, limit: RSI_SLEEP.MAX_LIVE });
    if (live.length === 0) return result;
    let room = RSI_SLEEP.MAX_OPEN - (await repo.countOpen()).guidance;
    /** 상한에 걸려 올리지 못했으면 false. 이미 있는 제안이면 올린 것으로 친다 */
    const suggest = async (s: NewSuggestion): Promise<boolean> => {
        if (await repo.has(s.fingerprint)) return true;
        if (room <= 0) { result.skippedForLimit += 1; return false; }
        if (!(await repo.insert(s))) return true;
        result.suggested[s.kind] += 1;
        room -= 1;
        return true;
    };
    const scopeOf = (g: LiveGuidance) => ({ type: g.scope_type, id: g.scope_id });

    const now = Date.now();
    const staying: LiveGuidance[] = [];
    for (const g of live) {
        const reason = retireReason(g, now);
        if (reason) await suggest({ kind: 'retire', surface: g.surface, scope: scopeOf(g), memberIds: [g.id], reasons: [reason], fingerprint: suggestionFingerprint('retire', [g.id], reason) });
        else if (!g.paused_at && !g.merged_stage) staying.push(g);
    }

    const crowded = new Set((await new RsiMetricsRepository(pool).guidanceScopes(RSI_SLEEP.CROWDED_DAYS, RSI_REVIEW.MAX_SCOPES)).filter(isCrowded).map(scopeKey));
    const before = await repo.lastChecked();
    const [model, reviewer] = await Promise.all([roleModel(pool, 'agent'), roleModel(pool, 'judge')]);
    const calls = p.calls ?? {
        review: createRsiCall({ pool, role: 'judge', model: reviewer, feature: 'rsi_sleep_review', format: formatOf(reviewSchema), limits: RSI_SLEEP_REVIEW }),
        merge: createRsiCall({ pool, role: 'agent', model, feature: 'rsi_sleep_merge', format: formatOf(mergeSchema), limits: RSI_SLEEP_MERGE }),
    };
    const remaining = (): number => p.tokenBudget - result.tokens;
    let merges = 0;

    for (const surface of new Set(staying.map((g) => g.surface))) {
        const shown = staying.filter((g) => g.surface === surface).slice(0, RSI_SLEEP.MAX_REVIEWED);
        const state = surfaceState(shown, crowded);
        if (before[surface] === state) { result.checked[surface] = state; continue; }
        if (room <= 0 || p.signal?.aborted) continue;
        const pairs = await findPairs(surface, shown);
        if (!pairs) continue;
        let done = true;
        for (const { a, b } of pairs.filter((x) => x.relation === 'conflict' && coApplies(x.a, x.b))) {
            const kept = await suggest({
                kind: 'conflict', surface, scope: scopeKey(a) === scopeKey(b) ? scopeOf(a) : null, memberIds: [a.id, b.id], reasons: ['conflict'],
                fingerprint: suggestionFingerprint('conflict', [a.id, b.id]),
            });
            if (!kept) done = false;
        }
        for (const group of mergeGroups(shown, pairs.filter((x) => x.relation === 'duplicate').map((x) => [x.a.id, x.b.id] as const), crowded)) {
            const fingerprint = suggestionFingerprint('merge', group.members.map((g) => g.id));
            if (await repo.has(fingerprint)) continue;
            if (merges >= RSI_SLEEP.MAX_MERGES || room <= 0 || p.signal?.aborted) {
                if (room <= 0) result.skippedForLimit += 1;
                done = false;
                break;
            }
            merges += 1;
            if (!(await draftMerge(group, fingerprint))) done = false;
        }
        if (done) result.checked[surface] = state;
    }
    logger.info(`지침 정리 — 적용 중 ${live.length}건, 제안 ${JSON.stringify(result.suggested)}, 버림 ${JSON.stringify(result.rejected)}, 토큰 ${result.tokens}`);
    return result;

    /** 겹치거나 부딪히는 쌍. 보지 못했으면(예산·장애·틀에 맞지 않는 답) null */
    async function findPairs(surface: string, shown: readonly LiveGuidance[]): Promise<Array<{ a: LiveGuidance; b: LiveGuidance; relation: 'duplicate' | 'conflict' }> | null> {
        if (shown.length < 2) return [];
        const answer = await ask(calls.review, getSleepReviewMessages({
            surface, guidance: shown.map((g) => ({ ref: g.id, scope: `${g.scope_type}:${g.scope_id}`, kind: g.kind, content: g.content })),
        }), RSI_SLEEP_REVIEW.MAX_OUTPUT_TOKENS, 0);
        if (answer === null) return null;
        const parsed = reviewSchema.safeParse(extractJson(answer));
        const byRef = new Map(shown.map((g) => [g.id, g]));
        // 보여 주지 않은 지침이나 자기 자신을 가리키는 답은 믿을 수 없다
        if (!parsed.success || parsed.data.pairs.some((x) => x.a === x.b || !byRef.has(x.a) || !byRef.has(x.b))) { reject('review_schema'); return null; }
        return parsed.data.pairs.map((x) => ({ a: byRef.get(x.a)!, b: byRef.get(x.b)!, relation: x.relation }));
    }

    /** 합친 글을 만들어 제안한다. 검증이나 비평에서 떨어진 것도 끝난 것이다 — 예산이나 장애로 못 했을 때만 false */
    async function draftMerge({ members, reason }: MergeGroup, fingerprint: string): Promise<boolean> {
        const [first] = members;
        const kind = first.kind as ProposableKind;
        const spentBefore = result.tokens;
        const answer = await ask(calls.merge, getSleepMergeMessages({
            kind, scope: `${first.scope_type}:${first.scope_id}`, maxChars: RSI_PROPOSAL.CONTENT_MAX_CHARS[kind], maxLines: RSI_PROPOSAL.CONTENT_MAX_LINES[kind], maxBytes: itemMaxBytes(first.surface),
            members: members.map(({ content, behavior, context, boundary }) => ({ content, behavior, context, boundary })),
        }), RSI_SLEEP_MERGE.MAX_OUTPUT_TOKENS, RSI_CRITIC.RESERVE_TOKENS);
        if (answer === null) return false;
        const rubric: ProposableRubric = {
            id: first.rubric_id, surface: first.surface, scope_type: first.scope_type, scope_id: first.scope_id, ...mergedRubric(members),
            tools: first.target ? [first.target] : [], open_in_scope: 0,
        };
        const parsed = mergeSchema.safeParse(extractJson(answer));
        if (!parsed.success) { reject('merge_schema'); return true; }
        const verdict = validateProposal({ kind, target: first.target ?? '', replaces: '', ...parsed.data }, { rubric, skills: [] });
        if (!verdict.ok) { reject(verdict.reason); return true; }
        const { parentVersion, hypothesis, ...content } = verdict.proposal;
        // 짧아지지 않으면 합칠 까닭이 없다
        if (content.content.length >= members.reduce((sum, g) => sum + g.content.length, 0)) { reject('no_gain'); return true; }
        const hash = candidateHash(content);
        const critic = createCritic({
            candidates: new RsiCandidateRepository(pool), rejections: new RsiRejectionRepository(pool), ignore: members.map((g) => `candidate:${g.id}`), call: calls.critic ?? criticCall(pool, RSI_CRITIC),
        });
        const review = await critic({
            ...content, parentVersion, hypothesis, rubricId: first.rubric_id, cycleId: null, editorId: MERGE_EDITOR_ID, generatorModel: model, budgetUsed: 0, candidateHash: hash,
        }, rubric, { tokenBudget: remaining(), signal: p.signal });
        result.tokens += review.tokens;
        if (review.verdict === 'unavailable') {
            if (review.reason === 'budget') result.skippedForBudget += 1;
            else reject(`critic_${review.reason}`);
            return false;
        }
        if (review.verdict === 'reject') { review.reasons.forEach((r) => reject(`critic:${r}`)); return true; }
        await suggest({
            kind: 'merge', surface: first.surface, scope: scopeOf(first), memberIds: members.map((g) => g.id), reasons: [reason], fingerprint,
            detail: { content: content.content, hypothesis, editor_id: MERGE_EDITOR_ID, generator_model: model, budget_used: result.tokens - spentBefore, candidate_hash: hash },
        });
        return true;
    }

    async function ask(call: RsiLlmCall, messages: { system: string; user: string }, maxOutputTokens: number, reserve: number): Promise<string | null> {
        try {
            const answer = await callWithinBudget(messages, { call, tokenBudget: remaining() - reserve, maxOutputTokens, signal: p.signal });
            if (!answer) { result.skippedForBudget += 1; return null; }
            result.tokens += answer.tokens;
            return answer.content;
        } catch (e) {
            reject('error');
            logger.warn(`지침 정리의 모델 호출 실패(다음 사이클에 다시 본다): ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    function reject(reason: string): void { result.rejected[reason] = (result.rejected[reason] ?? 0) + 1; }
}
