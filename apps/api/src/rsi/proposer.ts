/**
 * RSI 제안기 — 루브릭 하나를 구현 하나(프롬프트 지침·도구 가이드·절차·스킬 개정)로 옮겨 초안 후보로 저장한다.
 *
 * 모델이 정하는 것은 종류와 글뿐이다.
 *   · 표면과 범위는 루브릭에서 물려받는다. 답에 범위를 적을 자리가 없고, 범위가 정해지지 않은 루브릭은 옮기지 않는다
 *   · 도구 가이드는 근거 증거에 나온 도구만, 스킬 개정은 그 에이전트에 배정된 공용 스킬만 가리킬 수 있다. 스킬 개정은 RSI_PROPOSE_SKILL_REVISIONS 를 켰을 때만 제안한다
 *   · 편집 예산(글자·줄, 클라이언트가 싣는 표면은 바이트도)을 넘거나, 지시문·주소·승인 우회처럼 보이면 버린다
 *   · 경계 문장은 늘 글의 마지막 줄에 붙는다
 * 검증을 통과한 답도 비평(rsi/critic)을 거쳐야 저장된다. 저장한 후보는 초안이다. 원본 스킬도 프롬프트도 고치지 않는다 — 스킬 개정은 "그 범위에서 쓸 새 판" 의 제안이고, 적용은 게이트와 승인 뒤의 일이다.
 *
 * 모델은 서버 전체에 배정한 'agent' 만 쓴다(rsi/role-model). 여러 사용자의 증거에서 나온 글이라 개인 배정 모델로 보내지 않고, 비평은 다른 역할('judge')이 맡는다.
 *
 * @module rsi/proposer
 */
import type { Pool } from 'pg';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getConfig } from '../config/env';
import { RSI_CLIENT_GUIDANCE, RSI_CRITIC, RSI_PROPOSAL, RSI_TOOL_NAME_PATTERN } from '../config/rsi';
import { RSI_UNSCOPED_IDS } from '../config/rsi-gate';
import type { ProposableRubric, RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import type { FormatOption } from '../llm/types';
import { getProposalMessages, type ProposalPromptInput } from '../prompts/rsi-proposal';
import { getSkillRuntime } from '../runtime-ports/skill-runtime';
import { extractJson } from '../services/agent-spawn/output-schema';
import { createLogger } from '../utils/logger';
import { candidateHash, normalizeText, PROPOSABLE_KINDS, type CandidateContent, type CandidateRecord, type ProposableKind } from './candidate-types';
import { fitsSurface, itemMaxBytes, kindDelivered } from './client-limits';
import type { CandidateReview } from './critic';
import { startsWithToolHead, withBoundary, withoutToolName, withToolName } from './guidance-heads';
import { callWithinBudget, createRsiCall, type RsiLlmCall } from './llm-json';
import { roleModel } from './role-model';
import { openSurfaces } from './surfaces';
import { instructionLikeName, unsafeTextReason } from './text-guard';

const logger = createLogger('RsiProposer');

const sentence = z.string().trim().min(RSI_PROPOSAL.FIELD_MIN_CHARS);
/** 모델의 답 — 범위·표면·권한을 적을 자리가 없다. 모르는 항목이 있으면 버린다 */
export const proposalSchema = z.strictObject({
    kind: z.enum(PROPOSABLE_KINDS),
    target: z.string().trim(),
    replaces: z.string(),
    content: sentence,
    boundary: sentence,
    hypothesis: sentence.max(RSI_PROPOSAL.HYPOTHESIS_MAX_CHARS),
});
/** 모델에 보내는 모양 — 길이 제약은 받은 뒤 proposalSchema 가 본다(문법 엔진마다 지원이 다르다) */
const RESPONSE_FORMAT = z.toJSONSchema(z.strictObject({
    kind: z.enum(PROPOSABLE_KINDS), target: z.string(), replaces: z.string(), content: z.string(), boundary: z.string(), hypothesis: z.string(),
})) as unknown as FormatOption;

export interface ProposalSkill { id: string; name: string; content: string }
/** 이 루브릭으로 고를 수 있는 대상 */
export interface ProposalContext { rubric: ProposableRubric; skills: readonly ProposalSkill[] }

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** PURE: 어디에 적용할지 정해진 루브릭인가 — 전역을 뜻하는 값은 범위가 아니다 */
export const isScoped = (r: Pick<ProposableRubric, 'scope_id'>): boolean => !RSI_UNSCOPED_IDS.includes(r.scope_id.trim().toLowerCase());

/** 이 루브릭에 쓸 수 있는 종류 — 가리킬 대상이 없는 종류와 그 표면에 실리지 않는 종류는 보여 주지 않는다 */
function availableKinds({ rubric, skills }: ProposalContext): ProposableKind[] {
    return PROPOSABLE_KINDS.filter((kind) => kindDelivered(rubric.surface, kind) && (kind === 'tool_guide' ? rubric.tools.length > 0 : kind !== 'skill' || skills.length > 0));
}

function promptInput(ctx: ProposalContext): ProposalPromptInput {
    const { rubric } = ctx;
    return {
        rubric: {
            surface: rubric.surface, scope: `${rubric.scope_type}:${rubric.scope_id}`,
            behavior: rubric.behavior, context: rubric.context, boundary: rubric.boundary, counterexamples: rubric.counterexamples,
        },
        kinds: availableKinds(ctx).map((kind) => ({ kind, maxChars: RSI_PROPOSAL.CONTENT_MAX_CHARS[kind], maxLines: RSI_PROPOSAL.CONTENT_MAX_LINES[kind] })),
        maxBytes: itemMaxBytes(rubric.surface),
        tools: rubric.tools.slice(0, RSI_PROPOSAL.MAX_TOOLS),
        skills: ctx.skills,
    };
}

/** 제안기의 판 — 프롬프트가 바뀌면 달라진다. 어느 판이 만든 후보인지 나중에 견줄 수 있게 후보에 남긴다 */
export const EDITOR_ID = `proposer:${sha256(getProposalMessages({
    rubric: { surface: '', scope: '', behavior: '', context: '', boundary: '', counterexamples: [] },
    kinds: PROPOSABLE_KINDS.map((kind) => ({ kind, maxChars: RSI_PROPOSAL.CONTENT_MAX_CHARS[kind], maxLines: RSI_PROPOSAL.CONTENT_MAX_LINES[kind] })),
    maxBytes: RSI_CLIENT_GUIDANCE.ITEM_MAX_BYTES, tools: [], skills: [],
}).system).slice(0, 16)}`;

type ProposedContent = CandidateContent & { parentVersion: string | null; hypothesis: string };
export type ProposalVerdict = { ok: true; proposal: ProposedContent } | { ok: false; reason: string };
const no = (reason: string): ProposalVerdict => ({ ok: false, reason });

/** PURE: 모델의 답 하나를 검증한다. 어긋난 곳을 고쳐 살리지 않는다. */
export function validateProposal(raw: unknown, ctx: ProposalContext): ProposalVerdict {
    if (!isScoped(ctx.rubric)) return no('unscoped');
    const parsed = proposalSchema.safeParse(raw);
    if (!parsed.success) return no(`schema:${parsed.error.issues[0]?.path.join('.') || 'root'}`);
    const { kind, target, replaces, hypothesis } = parsed.data;
    if (!availableKinds(ctx).includes(kind)) return no('kind');
    if (kind !== 'skill' && replaces !== '') return no('replaces');

    let parentVersion: string | null = null;
    if (kind === 'skill') {
        const skill = ctx.skills.find((s) => s.id === target);
        if (!skill) return no('target');
        // 한 곳만 가리켜야 고칠 자리가 정해진다
        if (replaces !== '' && skill.content.split(replaces).length !== 2) return no('replaces');
        if (replaces.length > RSI_PROPOSAL.CONTENT_MAX_CHARS.skill) return no('edit_budget');
        parentVersion = sha256(skill.content);
    } else if (kind === 'tool_guide') {
        if (!ctx.rubric.tools.includes(target) || !new RegExp(RSI_TOOL_NAME_PATTERN).test(target)) return no('target');
        // 이름은 프롬프트에 글로 실린다 — 밖에서 온 이름이 지시가 되지 않게
        if (instructionLikeName(target)) return no('instruction_like');
        const guide = withoutToolName(parsed.data.content, target);
        // 이름을 붙이면 "bash 도구를 쓸 때: grep 도구를 쓸 때: …" 가 된다 — 어느 도구의 안내인지 알 수 없다
        if (startsWithToolHead(guide)) return no('other_tool');
        // 이름만 적고 할 일이 없는 글
        if (guide.trim().length < RSI_PROPOSAL.FIELD_MIN_CHARS) return no('schema:content');
    } else if (target !== '') return no('target');

    if (replaces !== '' && normalizeText(replaces) === normalizeText(parsed.data.content)) return no('no_change');
    const written = withBoundary(parsed.data.content, parsed.data.boundary);
    const content = kind === 'tool_guide' ? withToolName(written, target) : written;
    if (content.length > RSI_PROPOSAL.CONTENT_MAX_CHARS[kind] || content.split('\n').length > RSI_PROPOSAL.CONTENT_MAX_LINES[kind]) return no('edit_budget');
    if (!fitsSurface(ctx.rubric.surface, content)) return no('edit_budget');
    // 도구 이름은 위에서 따로 봤다 — 긴 이름을 비밀 값으로 잘못 보지 않게 쓴 글만 본다
    const unsafe = unsafeTextReason([written, hypothesis]);
    if (unsafe) return no(unsafe);
    const { surface, scope_type: scopeType, scope_id: scopeId } = ctx.rubric;
    return { ok: true, proposal: { kind, surface, scopeType, scopeId, target: target || null, replaces, content, parentVersion, hypothesis } };
}

/** 개정 대상으로 보여 줄 스킬 — 그 에이전트에 배정된 공용 스킬만. 개인 스킬과 확장이 설치한 스킬은 뺀다. 스킬 개정을 켜지 않았으면 없다(그러면 종류도 보이지 않는다) */
async function revisableSkills(rubric: ProposableRubric): Promise<ProposalSkill[]> {
    if (rubric.scope_type !== 'agent' || !getConfig().rsi.proposesSkillRevisions) return [];
    const skills = await getSkillRuntime().getSkillsForAgent(rubric.scope_id);
    return skills
        .filter((s) => (s.isPublic || s.createdBy === null) && s.extensionId === null && s.content !== '' && s.content.length <= RSI_PROPOSAL.SKILL_MAX_CHARS)
        .slice(0, RSI_PROPOSAL.MAX_SKILLS)
        .map(({ id, name, content }) => ({ id, name, content }));
}

export interface ProposalRunResult {
    saved: number;
    rejected: Record<string, number>;
    tokens: number;
    /** 토큰 상한 때문에 보지 못한 루브릭 수 */
    skippedForBudget: number;
    /** 답을 받았지만 후보가 되지 못한 루브릭. 모델을 부르지 못한 것은 넣지 않는다 — 장애로 루브릭을 버리지 않게 */
    failedRubrics: string[];
}

/** 후보가 될 수 있는 루브릭을 차례로 옮긴다. 사이클이 꺼져 있으면(RSI_CYCLE_ENABLED) 아무것도 읽지 않는다. 하나의 실패는 다음 것을 막지 않는다. */
export async function proposeCandidates(pool: Pool, repo: RsiCandidateRepository, p: {
    cycleId: string | null; tokenBudget: number; limit: number; review: CandidateReview; call?: RsiLlmCall; signal?: AbortSignal;
}): Promise<ProposalRunResult> {
    const result: ProposalRunResult = { saved: 0, rejected: {}, tokens: 0, skippedForBudget: 0, failedRubrics: [] };
    if (!getConfig().rsi.cycleEnabled || p.limit <= 0) return result;
    const reject = (reason: string): void => { result.rejected[reason] = (result.rejected[reason] ?? 0) + 1; };
    const model = await roleModel(pool, 'agent');
    const call = p.call ?? createRsiCall({ pool, role: 'agent', model, feature: 'rsi_proposal', format: RESPONSE_FORMAT, limits: RSI_PROPOSAL });
    const rubrics = await repo.listProposable({
        surfaces: openSurfaces(), minUsers: RSI_PROPOSAL.MIN_USERS, allowSingleOrg: getConfig().rsi.allowSingleOrgEvidence, maxAttempts: RSI_PROPOSAL.MAX_ATTEMPTS, limit: RSI_PROPOSAL.MAX_PENDING,
    });
    /** 이번 사이클에서 범위마다 새로 만든 수 — 읽어 온 open_in_scope 에는 아직 들어 있지 않다 */
    const added = new Map<string, number>();
    for (const rubric of rubrics) {
        if (result.saved >= p.limit || p.signal?.aborted || !getConfig().rsi.cycleEnabled) break;
        const scope = JSON.stringify([rubric.surface, rubric.scope_type, rubric.scope_id]);
        if (!isScoped(rubric)) { reject('unscoped'); continue; }
        if (rubric.open_in_scope + (added.get(scope) ?? 0) >= RSI_PROPOSAL.MAX_OPEN_PER_SCOPE) { reject('scope_full'); continue; }
        try {
            const ctx: ProposalContext = { rubric, skills: await revisableSkills(rubric) };
            const answer = await callWithinBudget(getProposalMessages(promptInput(ctx)), {
                call, tokenBudget: p.tokenBudget - result.tokens - RSI_CRITIC.RESERVE_TOKENS, maxOutputTokens: RSI_PROPOSAL.MAX_OUTPUT_TOKENS, signal: p.signal,
            });
            if (!answer) { result.skippedForBudget += 1; continue; }
            result.tokens += answer.tokens;
            const verdict = validateProposal(extractJson(answer.content), ctx);
            const fail = (reasons: readonly string[]): void => { reasons.forEach(reject); result.failedRubrics.push(rubric.id); };
            if (!verdict.ok) { fail([verdict.reason]); continue; }
            const record = toRecord(verdict.proposal, { rubricId: rubric.id, cycleId: p.cycleId, model, tokens: answer.tokens });
            const review = await p.review(record, rubric, { tokenBudget: p.tokenBudget - result.tokens, signal: p.signal });
            result.tokens += review.tokens;
            if (review.verdict === 'unavailable') {
                if (review.reason === 'budget') result.skippedForBudget += 1;
                else reject(`critic_${review.reason}`);
                continue;
            }
            if (review.verdict === 'reject') { fail(review.reasons.map((r) => `critic:${r}`)); continue; }
            const saved = await repo.insert({ ...record, budgetUsed: record.budgetUsed + review.tokens }, getConfig().rsi.candidateTtlDays);
            if (!saved) { fail(['duplicate']); continue; }
            result.saved += 1;
            added.set(scope, (added.get(scope) ?? 0) + 1);
        } catch (e) {
            reject('error');
            logger.warn(`후보 제안 실패(다음 루브릭으로): ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    logger.info(`후보 ${result.saved}건 저장, 버림 ${JSON.stringify(result.rejected)}, 토큰 ${result.tokens}, 예산 부족 ${result.skippedForBudget}`);
    return result;
}

function toRecord({ parentVersion, hypothesis, ...content }: ProposedContent, p: { rubricId: string; cycleId: string | null; model: string; tokens: number }): CandidateRecord {
    return {
        ...content, parentVersion, hypothesis, rubricId: p.rubricId, cycleId: p.cycleId,
        editorId: EDITOR_ID, generatorModel: p.model, budgetUsed: p.tokens, candidateHash: candidateHash(content),
    };
}
