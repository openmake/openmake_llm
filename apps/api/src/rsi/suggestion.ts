/**
 * 정리 제안(rsi/sleep)에 대한 관리자의 결정.
 *   · 합치기를 받아들이면 초안 후보가 생긴다. 원본은 그대로 적용되고, 합친 것이 평가와 승인을 거쳐 적용되면 그때 원본이 빠진다(rsi/guidance)
 *   · 은퇴와 충돌을 받아들이면 지침 하나를 강등한다. 물린 것이 아니므로 거부 원장에 남기지 않는다
 *   · 이슈 초안을 받아들이면 사람이 옮겨 적었다는 기록만 남는다. 서버는 어디에도 보내지 않는다
 *   · 물리면 같은 제안을 한동안 다시 올리지 않는다
 *
 * @module rsi/suggestion
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RsiReviewRepository } from '../data/repositories/rsi-review-repository';
import { RsiSuggestionRepository, type IssueDraft, type MergeDraft, type RetiredDetail, type SuggestionRow } from '../data/repositories/rsi-suggestion-repository';
import { AppError, ValidationError } from '../utils/error-handler';
import { authorTag } from './author-tag';
import { rsiConflict } from './conflict';
import { demotePromotion } from './promotion';
import { mergedRubric } from './sleep';
import type { SuggestionKind, SuggestionStatus } from './sleep-rules';

const decided = (): AppError => rsiConflict('suggestion_decided', '이미 결정됐거나, 그사이 대상 지침이 내려간 제안입니다. 다시 불러온 뒤 결정하세요');

export function suggestionItem(row: SuggestionRow) {
    const { content, hypothesis, generator_model } = row.detail as Partial<MergeDraft>;
    const { title, body } = row.detail as Partial<IssueDraft>;
    const { retired_candidate_id: retired } = row.detail as Partial<RetiredDetail>;
    return {
        id: row.id, kind: row.kind, surface: row.surface, scope: row.scope_type && { type: row.scope_type, id: row.scope_id }, reasons: row.reasons, status: row.status,
        members: row.members.map((m) => ({ candidate_id: m.candidate_id, kind: m.kind, scope: { type: m.scope_type, id: m.scope_id }, target: m.target, content: m.content, status: m.status })),
        draft: content === undefined ? null : { content, hypothesis: hypothesis ?? '', generator_model: generator_model ?? null },
        rubric_id: row.rubric_id, issue: title === undefined ? null : { title, body: body ?? '', generator_model: generator_model ?? null },
        decided_by: row.decided_by, decided_at: row.decided_at, note: row.note, result_candidate_id: row.result_candidate_id, retired_candidate_id: retired ?? null, created_at: row.created_at,
    };
}

export const listSuggestions = async (pool: Pool, p: { status: SuggestionStatus | null; kind: SuggestionKind | null; limit: number }) =>
    (await new RsiSuggestionRepository(pool).list(p)).map(suggestionItem);

export interface SuggestionDecision {
    id: string;
    by: string;
    reason: string;
    /** 충돌에서 내릴 쪽의 후보 id */
    retire?: string;
}
/** 결정의 효과 — 새로 생긴 후보나 강등한 후보 */
export interface SuggestionOutcome { kind: SuggestionKind; status: SuggestionStatus; result_candidate_id: string | null; retired_candidate_id: string | null }

async function load(repo: RsiSuggestionRepository, id: string): Promise<SuggestionRow> {
    const row = await repo.get(id);
    if (!row) throw new AppError('제안을 찾을 수 없습니다', 404);
    if (row.status !== 'open') throw decided();
    return row;
}

export async function acceptSuggestion(pool: Pool, p: SuggestionDecision): Promise<SuggestionOutcome> {
    const repo = new RsiSuggestionRepository(pool);
    const row = await load(repo, p.id);
    if ((row.kind === 'conflict') !== (p.retire !== undefined)) throw new ValidationError(row.kind === 'conflict' ? '어느 지침을 내릴지 고르세요(retire)' : 'retire 는 충돌 제안에만 씁니다');
    const outcome = { kind: row.kind, status: 'accepted' as const, result_candidate_id: null, retired_candidate_id: null };
    if (row.kind === 'merge') {
        const originals = await repo.listRubrics(row.member_ids);
        const created = await repo.acceptMerge({ id: row.id, by: p.by, tag: authorTag(p.by), note: p.reason, rubric: mergedRubric(originals), draft: row.detail as MergeDraft, ttlDays: getConfig().rsi.candidateTtlDays });
        if (!created) throw decided();
        return { ...outcome, result_candidate_id: created };
    }
    if (row.kind === 'issue') {
        if (!(await repo.decide({ id: row.id, status: 'accepted', by: p.by, note: p.reason }))) throw decided();
        return outcome;
    }
    const retired = row.kind === 'retire' ? row.member_ids[0] : p.retire as string;
    if (!row.member_ids.includes(retired)) throw new ValidationError('제안에 들어 있는 지침만 내릴 수 있습니다');
    const promotionId = await new RsiReviewRepository(pool).promotionIdOf(retired);
    // 먼저 내린다 — 내린 뒤 기록에 실패하면 이 제안은 대상이 없어져 보존 정리가 지운다
    if (!promotionId || !(await demotePromotion(pool, { id: promotionId, by: p.by, reason: p.reason, ledger: { stage: 'admin', reasons: row.reasons }, mayReturn: true }))) throw decided();
    await repo.decide({ id: row.id, status: 'accepted', by: p.by, note: p.reason, retired });
    return { ...outcome, retired_candidate_id: retired };
}

export async function dismissSuggestion(pool: Pool, p: Omit<SuggestionDecision, 'retire'>): Promise<SuggestionOutcome> {
    const repo = new RsiSuggestionRepository(pool);
    const row = await load(repo, p.id);
    if (!(await repo.decide({ id: row.id, status: 'dismissed', by: p.by, note: p.reason }))) throw decided();
    return { kind: row.kind, status: 'dismissed', result_candidate_id: null, retired_candidate_id: null };
}
