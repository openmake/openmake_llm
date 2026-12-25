/**
 * 관리자가 직접 쓴 후보 — 사이클이 낸 후보와 같은 문을 지나 초안으로 들어간다. 평가·판정·승인·카나리의 순서는 그 뒤로도 같다.
 *
 * 지나는 차례: kill-switch → 열린 표면인가 → 맞는 요청이 있는 범위인가 → 제안기의 글 검증(종류·글자·줄·바이트·지시문·개인정보) → 거부 원장 →
 * 같은 글·대기 자리 → 비평(과적합 문구·겹침 → 모델). 하나라도 걸리면 저장하지 않고 까닭을 돌려준다.
 *
 * 사이클과 다른 것은 둘이다.
 *   · 근거가 되는 실패 증거가 없다. 루브릭은 관리자가 적은 글로 만들고, 사람이 쓴 것임을 따로 적는다(rsi_manual_rubrics)
 *   · 사이클을 돌릴 수 없는 설정(cycleBlockedBy)이면 비평 모델을 부르지 않는다. 그 까닭을 적어 두고 게이트의 판정이 드러낸다(not_critiqued).
 *     수집이나 사이클을 켜지 않아도 쓸 수 있게 하려는 것이다. 돌릴 수 있는데 모델이 답하지 못하면 저장하지 않는다
 *
 * @module rsi/manual
 */
import type { Pool } from 'pg';
import { getAgentById } from '../agents/agent-data';
import { getConfig } from '../config/env';
import { RSI_MANUAL, RSI_PROPOSAL } from '../config/rsi';
import { RsiCandidateRepository, type ProposableRubric } from '../data/repositories/rsi-candidate-repository';
import { RsiManualRepository, type ManualCandidate } from '../data/repositories/rsi-manual-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { AppError, AuthorizationError } from '../utils/error-handler';
import { createLogger } from '../utils/logger';
import { candidateHash, type ProposableKind } from './candidate-types';
import { itemMaxBytes, kindDelivered } from './client-limits';
import { createCritic } from './critic';
import { cycleBlockedBy, type CycleBlock } from './cycle';
import type { EvidenceSurface } from './evidence-types';
import { assertKillSwitchReleased } from './kill-switch';
import type { RsiLlmCall } from './llm-json';
import { validateProposal } from './proposer';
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
export const manualCandidateOptions = () => ({
    surfaces: openSurfaces().map((surface) => ({
        surface, scope_types: scopeTypesOf(surface), task_types: RSI_MANUAL.TASK_TYPES[surface] ?? [], max_bytes: itemMaxBytes(surface) ?? null,
        kinds: MANUAL_KINDS.filter((kind) => kindDelivered(surface, kind)).map((kind) => ({ kind, max_chars: RSI_PROPOSAL.CONTENT_MAX_CHARS[kind], max_lines: RSI_PROPOSAL.CONTENT_MAX_LINES[kind] })),
    })),
    min_chars: RSI_PROPOSAL.FIELD_MIN_CHARS, rationale_max_chars: RSI_PROPOSAL.HYPOTHESIS_MAX_CHARS,
    /** 비평을 건너뛰는 까닭 — 지금 올리면 "비평 없음" 으로 남는다 */
    critique_skipped: cycleBlockedBy(),
});

export async function submitManualCandidate(pool: Pool, p: ManualProposal & { by: string }, deps: { call?: RsiLlmCall } = {}): Promise<{ id: string; critique_skipped: CycleBlock | null }> {
    await assertKillSwitchReleased();
    if (!openSurfaces().includes(p.surface)) throw refusal(['surface_closed'], '지침을 만들지 않는 표면입니다 — 코드 에이전트는 RSI_CODE_AGENT_SURFACE_ENABLED 를 켜야 합니다');
    if (!scopeReachable(p.surface, p.scope)) throw refusal(['scope_unreachable'], '이 표면에서 맞는 요청이 없는 범위입니다 — 승인해도 아무에게도 실리지 않습니다');

    const rubric: ProposableRubric = {
        id: '', surface: p.surface, scope_type: p.scope.type, scope_id: p.scope.id, behavior: p.text, context: p.rationale, boundary: p.boundary, counterexamples: [p.boundary],
        tools: p.target ? [p.target] : [], open_in_scope: 0,
    };
    const verdict = validateProposal({ kind: p.kind, target: p.target ?? '', replaces: '', content: p.text, boundary: p.boundary, hypothesis: p.rationale }, { rubric, skills: [] });
    if (!verdict.ok) throw refusal([verdict.reason], `후보로 쓸 수 없는 글입니다(${verdict.reason})`);
    const { parentVersion, ...content } = verdict.proposal;
    const draft: ManualCandidate = { ...content, editorId: MANUAL_EDITOR_ID, budgetUsed: 0, candidateHash: candidateHash(content) };

    const repo = new RsiManualRepository(pool);
    const rejections = new RsiRejectionRepository(pool);
    const limits = { maxPending: RSI_PROPOSAL.MAX_PENDING, maxOpenPerScope: RSI_PROPOSAL.MAX_OPEN_PER_SCOPE };
    // 물린 글은 같은 글의 후보가 남아 있기도 하다 — "이미 있다" 보다 "이미 물렸다" 가 맞는 까닭이다
    if (await rejections.has(draft.candidateHash)) throw refusal(['rejected_before'], '이미 물린 글입니다. 띄어쓰기나 문장부호만 고친 것도 같은 글로 봅니다');
    const full = await repo.blockedBy(draft, limits);
    if (full) throw blocked(full);

    const critiqueSkipped = cycleBlockedBy();
    const critic = createCritic({
        candidates: new RsiCandidateRepository(pool), rejections, withoutModel: critiqueSkipped !== null, limits: RSI_MANUAL.CRITIC, ...(deps.call ? { call: deps.call } : {}),
    });
    const review = await critic({ ...draft, rubricId: null, cycleId: null, parentVersion, generatorModel: null }, rubric, { tokenBudget: getConfig().rsi.cycleBudgetTokens });
    if (review.verdict === 'unavailable') throw new AppError(`비평 모델의 답을 받지 못해 저장하지 않았습니다(${review.reason}). 잠시 뒤 다시 올리세요`, 503, true, 'RSI_CRITIC_UNAVAILABLE');
    if (review.verdict === 'reject') throw refusal(review.reasons, `비평에서 물렸습니다(${review.reasons.join(', ')})`, review.matched);

    const saved = await repo.insert({ ...draft, budgetUsed: review.tokens }, {
        by: p.by, behavior: p.text, boundary: p.boundary, critiqueSkipped, ttlDays: getConfig().rsi.candidateTtlDays, ...limits,
    });
    if (!saved) throw new AuthorizationError('관리자만 후보를 올릴 수 있습니다');
    if ('blocked' in saved) throw blocked(saved.blocked);
    logger.info(`관리자가 쓴 후보 ${saved.id} — ${p.surface} ${p.scope.type}:${p.scope.id}, 비평 ${critiqueSkipped ? `없음(${critiqueSkipped})` : '통과'}`);
    return { id: saved.id, critique_skipped: critiqueSkipped };
}

const BLOCKED = {
    duplicate: '같은 글의 후보가 이미 있습니다',
    pending_full: `결정을 기다리는 후보가 ${RSI_PROPOSAL.MAX_PENDING}건입니다. 먼저 결정하세요`,
    scope_full: `같은 표면과 범위에 후보와 지침이 이미 ${RSI_PROPOSAL.MAX_OPEN_PER_SCOPE}건입니다`,
} as const;
const blocked = ({ reason, matched }: { reason: keyof typeof BLOCKED; matched: string[] }): AppError => refusal([reason], BLOCKED[reason], matched);
