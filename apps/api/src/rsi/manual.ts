/**
 * 관리자가 직접 쓴 후보 — 사이클이 낸 후보와 같은 문을 지나 초안으로 들어간다. 평가·판정·승인·카나리의 순서는 그 뒤로도 같다.
 *
 * 지나는 차례: kill-switch → 열린 표면인가 → 맞는 요청이 있는 범위인가 → 서버가 아는 도구인가 → 제안기의 글 검증(종류·글자·줄·바이트·지시문·개인정보) → 거부 원장 →
 * 하루 안에 비평 모델이 물렸는가 → 같은 글·대기 자리 → 비평(과적합 문구·겹침 → 모델) → kill-switch 를 한 번 더. 하나라도 걸리면 저장하지 않고 까닭을 돌려준다.
 * 물린 글은 거부 원장에 적지 않고, 비평 모델이 물린 것만 하루 동안 다시 받지 않는다.
 *
 * 사이클과 다른 것은 둘이다.
 *   · 근거가 되는 실패 증거가 없다. 루브릭은 관리자가 적은 글로 만들고, 사람이 쓴 것임을 따로 적는다(rsi_manual_rubrics). 쓴 관리자가 아닌 다른 관리자가 승인하고, 쓴 관리자의 계정이 지워지면 승인할 수 없다
 *   · 비평할 모델이 배정돼 있지 않으면 비평 없이 초안으로 둔다. 나중에 돌리기 전에는 판정이 보류되고 승인할 수 없다(rsi/manual-critique).
 *     모델이 있는데 답하지 못했거나 하루 예산이 다했으면 저장하지 않는다
 *
 * @module rsi/manual
 */
import type { Pool } from 'pg';
import { getAgentById } from '../agents/agent-data';
import { getConfig } from '../config/env';
import { RSI_MANUAL, RSI_PROPOSAL } from '../config/rsi';
import { insertAuditRow } from '../data/audit-chain';
import type { ProposableRubric } from '../data/repositories/rsi-candidate-repository';
import { RsiManualRepository, type ManualCandidate } from '../data/repositories/rsi-manual-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import type { TransactionClient } from '../data/retry-wrapper';
import { AppError, AuthorizationError } from '../utils/error-handler';
import { createLogger } from '../utils/logger';
import { authorTag } from './author-tag';
import { candidateHash, rejectionHashes, type CritiqueResult, type ProposableKind } from './candidate-types';
import { itemMaxBytes, kindDelivered } from './client-limits';
import { rsiConflict } from './conflict';
import type { EvidenceSurface } from './evidence-types';
import { assertKillSwitchReleased } from './kill-switch';
import { toolKnown } from './known-tools';
import { critiqueOnce, REFUSED_RECENTLY, type CritiqueDeps, type CritiqueMissing } from './manual-critique';
import { validateProposal } from './proposer';
import { criticAssigned } from './role-model';
import { openSurfaces } from './surfaces';

const logger = createLogger('RsiManual');

/** 제안기의 판이 들어가는 칸에 적는 이름 — 어느 판의 제안기가 냈는지 견줄 때 섞이지 않는다 */
export const MANUAL_EDITOR_ID = 'manual';
/** 직접 쓸 수 있는 종류 — 스킬 개정은 원문의 어디를 고칠지까지 정해야 하고 아직 평가로 잴 수 없어 뺀다 */
export const MANUAL_KINDS = ['prompt', 'tool_guide', 'procedural'] as const satisfies readonly ProposableKind[];
export const MANUAL_SCOPE_TYPES = ['task_type', 'agent', 'model'] as const;
type ManualScopeType = (typeof MANUAL_SCOPE_TYPES)[number];

export interface ManualProposal {
    surface: EvidenceSurface;
    kind: (typeof MANUAL_KINDS)[number];
    scope: { type: ManualScopeType; id: string };
    /** 도구 이름 — 도구 가이드일 때만 */
    target?: string;
    text: string;
    /** 적용하지 않는 경우 — 글의 마지막 줄에 붙는다 */
    boundary: string;
    /** 어떤 상황에서 왜 필요한가 */
    rationale: string;
}

/** 저장하지 않은 까닭 — 코드는 `RSI_` 에 첫 까닭을 붙인 것이고, 나머지와 겹친 지침은 details 에 있다 */
const refusal = (reasons: readonly string[], message: string, matched: readonly string[] = []): AppError =>
    new AppError(message, 409, true, `RSI_${reasons[0].toUpperCase().replace(/:.*/, '')}`, { reasons, matched });

/** PURE: 이 표면에서 지침을 가리는 데 쓰는 범위의 종류 — 에이전트 작업에는 담당 에이전트가 없고, 코딩 클라이언트는 작업 유형을 알려 주지 않는다 */
const scopeTypesOf = (surface: EvidenceSurface): readonly ManualScopeType[] =>
    MANUAL_SCOPE_TYPES.filter((type) => (type === 'task_type' ? (RSI_MANUAL.TASK_TYPES[surface]?.length ?? 0) > 0 : type !== 'agent' || surface !== 'agent_task'));

/** 이 범위에 맞는 요청이 있을 수 있는가 — 이름을 잘못 적은 지침은 평가하고 승인해도 아무에게도 실리지 않는다. 모델과 코딩 클라이언트의 에이전트 이름은 서버가 다 알지 못해 보지 않는다 */
function scopeReachable(surface: EvidenceSurface, { type, id }: ManualProposal['scope']): boolean {
    if (!scopeTypesOf(surface).includes(type)) return false;
    if (type === 'task_type') return RSI_MANUAL.TASK_TYPES[surface].includes(id);
    return type !== 'agent' || surface !== 'chat' || getAgentById(id) !== null;
}

/** 화면이 입력을 그리는 데 쓰는 것 — 지금 열린 표면과 표면마다 쓸 수 있는 종류·범위·상한 */
export const manualCandidateOptions = async (pool: Pool) => ({
    surfaces: openSurfaces().map((surface) => ({
        surface, scope_types: scopeTypesOf(surface), task_types: RSI_MANUAL.TASK_TYPES[surface] ?? [], max_bytes: itemMaxBytes(surface) ?? null,
        kinds: MANUAL_KINDS.filter((kind) => kindDelivered(surface, kind)).map((kind) => ({ kind, max_chars: RSI_PROPOSAL.CONTENT_MAX_CHARS[kind], max_lines: RSI_PROPOSAL.CONTENT_MAX_LINES[kind] })),
    })),
    min_chars: RSI_PROPOSAL.FIELD_MIN_CHARS, rationale_max_chars: RSI_PROPOSAL.HYPOTHESIS_MAX_CHARS,
    /** 비평할 모델이 있는가 — 없으면 올릴 수는 있지만, 배정하고 비평을 돌리기 전에는 승인할 수 없다 */
    critic_assigned: await criticAssigned(pool),
});

/** 비평하지 못한 까닭 → 응답. 물린 것이 아니므로 다시 올리면 된다 */
const MISSING: Record<Exclude<CritiqueMissing, 'no_model'>, () => AppError> = {
    running: () => rsiConflict('critique_running', '이 글을 지금 비평하고 있습니다. 끝난 뒤 다시 하세요'),
    admin_budget: () => new AppError('한 관리자가 하루에 쓸 수 있는 비평 몫(하루 예산의 절반)을 다 썼습니다. 지난 24시간에 쓴 것이 줄어들면 다시 할 수 있고, 다른 관리자는 할 수 있습니다', 429, true, 'RSI_CRITIQUE_BUDGET'),
    daily_budget: () => new AppError('직접 쓴 후보의 비평에 쓸 하루 예산(RSI_MANUAL_CRITIQUE_DAILY_TOKENS)이 남지 않았습니다. 지난 24시간에 쓴 것이 줄어들면 다시 할 수 있습니다', 429, true, 'RSI_CRITIQUE_BUDGET'),
    no_answer: () => new AppError('비평 모델의 답을 받지 못했습니다. 잠시 뒤 다시 하세요', 503, true, 'RSI_CRITIC_UNAVAILABLE'),
};
export const critiqueMissing = (missing: CritiqueMissing): AppError =>
    (missing === 'no_model' ? rsiConflict('no_critic_model', "비평할 모델이 없습니다 — 관리자 화면의 모델 배정 관리에서 '목표 판정'(judge)에 모델을 배정하거나 OMK_JUDGE_MODEL 을 정하세요") : MISSING[missing]());

export async function submitManualCandidate(pool: Pool, p: ManualProposal & { by: string }, deps: CritiqueDeps = {}): Promise<{ id: string; critique: CritiqueResult | null }> {
    await assertKillSwitchReleased();
    if (!openSurfaces().includes(p.surface)) throw refusal(['surface_closed'], '지침을 만들지 않는 표면입니다 — 코드 에이전트는 RSI_CODE_AGENT_SURFACE_ENABLED 를 켜야 합니다');
    if (!scopeReachable(p.surface, p.scope)) throw refusal(['scope_unreachable'], '이 표면에서 맞는 요청이 없는 범위입니다 — 승인해도 아무에게도 실리지 않습니다');
    if (p.target !== undefined && !(await toolKnown(p.surface, p.target))) throw refusal(['tool_unknown'], '이 표면에 그런 이름의 도구가 없습니다');

    const rubric: ProposableRubric = {
        id: '', surface: p.surface, scope_type: p.scope.type, scope_id: p.scope.id, behavior: p.text, context: p.rationale, boundary: p.boundary, counterexamples: [p.boundary],
        tools: p.target ? [p.target] : [], open_in_scope: 0,
    };
    const verdict = validateProposal({ kind: p.kind, target: p.target ?? '', replaces: '', content: p.text, boundary: p.boundary, hypothesis: p.rationale }, { rubric, skills: [] });
    if (!verdict.ok) throw refusal([verdict.reason], `후보로 쓸 수 없는 글입니다(${verdict.reason})`);
    const { parentVersion, ...content } = verdict.proposal;
    const draft: ManualCandidate = { ...content, editorId: MANUAL_EDITOR_ID, budgetUsed: 0, candidateHash: candidateHash(content) };

    const repo = new RsiManualRepository(pool);
    const limits = { maxPending: RSI_PROPOSAL.MAX_PENDING, maxOpenPerScope: RSI_PROPOSAL.MAX_OPEN_PER_SCOPE };
    // 물린 글은 같은 글의 후보가 남아 있기도 하다 — "이미 있다" 보다 "이미 물렸다" 가 맞는 까닭이다
    if (await new RsiRejectionRepository(pool).has(rejectionHashes(content))) throw refusal(['rejected_before'], '이미 물린 글입니다. 띄어쓰기나 문장부호만 고친 것도 같은 글로 봅니다');
    const saved = await critiqueOnce(pool, draft.candidateHash, { by: p.by, ...deps }, async (critique) => {
        const full = await repo.blockedBy(draft, limits);
        if (full) throw blocked(full);
        const review = await critique({ ...draft, rubricId: null, cycleId: null, parentVersion, generatorModel: null }, rubric);
        if (review.result === 'rejected') throw refusal(review.reasons, `비평에서 물렸습니다(${review.reasons.join(', ')})`, review.matched);
        if (review.result === null && review.missing !== 'no_model') throw critiqueMissing(review.missing);
        // 비평이 도는 사이에 누가 멈췄을 수 있다
        await assertKillSwitchReleased();
        const inserted = await repo.insert({ ...draft, budgetUsed: review.tokens }, {
            by: p.by, tag: authorTag(p.by), behavior: p.text, boundary: p.boundary, critique: review.result, ttlDays: getConfig().rsi.candidateTtlDays, ...limits,
            onCreated: (id, tx) => recordWritten(tx, id, p, review.result),
        });
        return { inserted, critique: review.result };
    });
    if (saved === 'running') throw critiqueMissing('running');
    if (saved === 'refused') throw refusal([REFUSED_RECENTLY], '지난 24시간 안에 비평에서 물린 글입니다. 고쳐서 올리세요 — 띄어쓰기나 문장부호만 고친 것도 같은 글로 봅니다');
    const { inserted, critique } = saved;
    if (!inserted) throw new AuthorizationError('관리자만 후보를 올릴 수 있습니다');
    if ('blocked' in inserted) throw blocked(inserted.blocked);
    logger.info(`관리자가 쓴 후보 ${inserted.id} — ${p.surface} ${p.scope.type}:${p.scope.id}, 비평 ${critique ?? '없음(배정된 모델 없음)'}`);
    return { id: inserted.id, critique };
}

/**
 * 누가 썼는지의 감사 기록 — 후보를 넣는 트랜잭션(tx)에 함께 적는다. 남기지 못하면 후보도 만들지 않는다: 근거가 없는 글이라 쓴 이의 기록이 유일한 출처다.
 * 같은 연결로 적으므로 후보의 트랜잭션이 연결을 쥔 채 풀에 하나를 더 달라고 하지 않는다. 알림이 없는 동작이라 AuditService 를 거치지 않아도 빠지는 것이 없다.
 */
async function recordWritten(tx: TransactionClient, id: string, p: ManualProposal & { by: string }, critique: CritiqueResult | null): Promise<void> {
    try {
        await insertAuditRow(tx, {
            action: 'rsi.candidate_written', userId: p.by, resourceType: 'rsi', resourceId: id,
            details: { reason: p.rationale, surface: p.surface, kind: p.kind, scope: `${p.scope.type}:${p.scope.id}`, critique },
        });
    } catch (e) {
        logger.error('직접 쓴 후보의 감사 기록 실패 — 후보를 만들지 않습니다:', e);
        throw new AppError('감사 기록을 남기지 못해 후보를 만들지 않았습니다. 잠시 뒤 다시 올리세요', 503, true, 'RSI_AUDIT_UNAVAILABLE');
    }
}

const BLOCKED = {
    duplicate: '같은 글의 후보가 이미 있습니다',
    pending_full: `결정을 기다리는 후보가 ${RSI_PROPOSAL.MAX_PENDING}건입니다. 먼저 결정하세요`,
    scope_full: `같은 표면과 범위에 후보와 지침이 이미 ${RSI_PROPOSAL.MAX_OPEN_PER_SCOPE}건입니다`,
} as const;
const blocked = ({ reason, matched }: { reason: keyof typeof BLOCKED; matched: string[] }): AppError => refusal([reason], BLOCKED[reason], matched);
