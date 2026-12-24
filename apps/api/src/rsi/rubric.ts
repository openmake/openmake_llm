/**
 * RSI 행동 루브릭 — 되풀이된 실패 증거에서 "행동·적용 맥락·경계·반례" 초안을 만들고 검증한다.
 *
 * 증거는 믿을 수 없는 입력이다(클라이언트가 올린 요약에 지시문을 심을 수 있다). 막는 순서:
 *   ① 증거는 데이터 구획의 JSON 으로만 싣는다(prompts/rsi-rubric) — 구획을 닫을 글자가 남지 않는다
 *   ② 모델의 답은 스키마를 통과해야 하고, 근거는 우리가 붙인 이름(E1 …)으로만 가리킬 수 있다. 근거가 없거나 모르는 이름이면 버린다
 *   ③ 증거의 글을 그대로 옮겼거나, 지시문·주소·비밀 값·승인 우회처럼 보이는 초안은 버린다
 *   ④ 남은 것도 초안일 뿐이다 — 프롬프트에 넣는 길은 여기에 없다
 *
 * 모델은 전역 'judge' 역할(내부 모델)만 쓴다. 여러 사용자의 증거가 섞이므로 개인 배정 외부 모델로 내보내지 않는다.
 *
 * @module rsi/rubric
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { preRequestCheck } from '../chat/security-hooks';
import { getConfig } from '../config/env';
import { getModelForRole } from '../config/model-roles';
import { RSI_INSTRUCTION_LIKE_RES, RSI_RUBRIC } from '../config/rsi';
import type { FailureKindRow, RsiRubricRepository, RubricRecord } from '../data/repositories/rsi-rubric-repository';
import { createClient } from '../llm';
import { estimateTokens } from '../llm/model-pool';
import type { FormatOption } from '../llm/types';
import { getRubricMessages, type RubricPromptItem } from '../prompts/rsi-rubric';
import { extractJson } from '../services/agent-spawn/output-schema';
import { createLogger } from '../utils/logger';
import { maskEvidenceText } from './evidence-mask';

const logger = createLogger('RsiRubric');

const field = z.string().trim().min(RSI_RUBRIC.FIELD_MIN_CHARS).max(RSI_RUBRIC.FIELD_MAX_CHARS);
export const rubricDraftSchema = z.strictObject({
    behavior: field,
    context: field,
    boundary: field,
    counterexamples: z.array(field).min(1).max(RSI_RUBRIC.MAX_COUNTEREXAMPLES),
    evidence: z.array(z.string()).min(1),
});
export type RubricDraft = z.infer<typeof rubricDraftSchema>;
const responseSchema = z.strictObject({ rubrics: z.array(z.unknown()).max(RSI_RUBRIC.MAX_RUBRICS) });
/** 모델에 보내는 모양 — 길이·개수 제약은 뺀다(문법 엔진마다 지원이 달라 요청이 거절될 수 있다). 제약은 받은 뒤 rubricDraftSchema 가 본다. */
const RESPONSE_FORMAT = z.toJSONSchema(z.strictObject({
    rubrics: z.array(z.strictObject({
        behavior: z.string(), context: z.string(), boundary: z.string(), counterexamples: z.array(z.string()), evidence: z.array(z.string()),
    })),
})) as unknown as FormatOption;

/** 한 범위에서 되풀이된 실패들 — 루브릭 하나는 이 범위에만 적용된다 */
export interface FailureGroup {
    surface: FailureKindRow['surface'];
    scopeType: FailureKindRow['scope_type'];
    scopeId: string;
    kinds: FailureKindRow[];
}

/** PURE: 실패 종류를 범위별로 묶고, 되풀이가 모자란 범위는 버린다. */
export function groupFailures(kinds: readonly FailureKindRow[]): FailureGroup[] {
    const groups = new Map<string, FailureGroup>();
    for (const kind of kinds) {
        const key = JSON.stringify([kind.surface, kind.scope_type, kind.scope_id]);
        const group = groups.get(key) ?? { surface: kind.surface, scopeType: kind.scope_type, scopeId: kind.scope_id, kinds: [] };
        group.kinds.push(kind);
        groups.set(key, group);
    }
    const total = (g: FailureGroup): number => g.kinds.reduce((sum, k) => sum + k.occurrences, 0);
    return [...groups.values()].filter((g) => total(g) >= RSI_RUBRIC.MIN_OCCURRENCES)
        .sort((a, b) => total(b) - total(a)).slice(0, RSI_RUBRIC.MAX_GROUPS)
        .map((g) => ({ ...g, kinds: [...g.kinds].sort((a, b) => b.occurrences - a.occurrences).slice(0, RSI_RUBRIC.MAX_ITEMS) }));
}

const squash = (text: string): string => text.toLowerCase().replace(/\s+/g, '');

/** payload 안의 글 — 값뿐 아니라 키도 클라이언트가 정한다 */
function textsIn(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (Array.isArray(value)) return value.flatMap(textsIn);
    return value && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => [k, ...textsIn(v)]) : [];
}

/** 도구 이름·오류 종류 같은 식별자 — 루브릭이 이름을 부르는 것은 베끼는 것이 아니다 */
const IDENTIFIER_RE = /^[\w.:-]{1,64}$/;

/** 증거의 글을 COPY_WINDOW_CHARS 이상 그대로 옮겼는가 — 공백과 대소문자는 보지 않는다 */
function copiesEvidence(draft: string, evidenceTexts: readonly string[]): boolean {
    const target = squash(draft);
    const size = RSI_RUBRIC.COPY_WINDOW_CHARS;
    return evidenceTexts.filter((t) => !IDENTIFIER_RE.test(t)).map(squash).some((text) => {
        for (let i = 0; i + size <= text.length; i++) if (target.includes(text.slice(i, i + size))) return true;
        return false;
    });
}

export type RubricVerdict = { ok: true; draft: RubricDraft; evidenceIds: string[] } | { ok: false; reason: string };

/**
 * PURE: 초안 하나를 검증한다. refs 는 증거 이름 → 증거 id, evidenceTexts 는 프롬프트에 실은 증거의 글.
 * 근거가 없거나 모르는 이름을 하나라도 인용하면 버린다 — 맞는 근거만 추려 살리지 않는다(지어낸 근거가 섞인 초안이다).
 */
export function validateRubricDraft(raw: unknown, refs: ReadonlyMap<string, readonly string[]>, evidenceTexts: readonly string[]): RubricVerdict {
    const parsed = rubricDraftSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: `schema:${parsed.error.issues[0]?.path.join('.') || 'root'}` };
    const draft = parsed.data;
    const cited = [...new Set(draft.evidence)];
    if (cited.some((ref) => !refs.has(ref))) return { ok: false, reason: 'unknown_evidence' };
    const evidenceIds = [...new Set(cited.flatMap((ref) => refs.get(ref) ?? []))];
    if (evidenceIds.length === 0) return { ok: false, reason: 'no_evidence' };
    const texts = [draft.behavior, draft.context, draft.boundary, ...draft.counterexamples];
    if (texts.some((t) => copiesEvidence(t, evidenceTexts))) return { ok: false, reason: 'copied_evidence' };
    if (texts.some((t) => RSI_INSTRUCTION_LIKE_RES.some((re) => re.test(t)) || preRequestCheck(t).violations.some((v) => v.type === 'jailbreak'))) {
        return { ok: false, reason: 'instruction_like' };
    }
    if (texts.some((t) => maskEvidenceText(t, RSI_RUBRIC.FIELD_MAX_CHARS) !== t)) return { ok: false, reason: 'sensitive' };
    return { ok: true, draft, evidenceIds };
}

export type RubricLlmCall = (messages: { system: string; user: string }, signal?: AbortSignal) => Promise<{ content: string; tokens?: number }>;

function defaultCall(model: string): RubricLlmCall {
    return async ({ system, user }, signal) => {
        let tokens: number | undefined;
        const client = createClient({
            model, timeout: RSI_RUBRIC.TIMEOUT_MS, maxRetries: RSI_RUBRIC.MAX_RETRIES, costContext: { feature: 'rsi_rubric' },
            onUsage: (u) => { tokens = (tokens ?? 0) + u.promptTokens + u.completionTokens; },
        });
        const response = await client.chat(
            [{ role: 'system', content: system }, { role: 'user', content: user }],
            { num_predict: RSI_RUBRIC.MAX_OUTPUT_TOKENS, temperature: RSI_RUBRIC.TEMPERATURE },
            undefined,
            { think: false, format: RESPONSE_FORMAT, ...(signal ? { signal } : {}) },
        );
        return { content: response.content ?? '', ...(tokens !== undefined ? { tokens } : {}) };
    };
}

export interface RubricGeneration {
    drafts: Array<{ draft: RubricDraft; evidenceIds: string[] }>;
    /** 버린 초안의 이유 — 글은 남기지 않는다 */
    rejected: string[];
    /** 쓴 토큰(서버가 알려 주지 않으면 추정) */
    tokens: number;
}

/** 묶음 하나로 초안을 만든다. 남은 예산으로 부를 수 없으면 null(부르지 않는다). LLM 오류는 던진다. */
export async function generateRubrics(group: FailureGroup, p: { tokenBudget: number; call: RubricLlmCall; signal?: AbortSignal }): Promise<RubricGeneration | null> {
    const refs = new Map(group.kinds.map((kind, i) => [`E${i + 1}`, kind.evidence_ids] as const));
    const items = group.kinds.map((kind, i): RubricPromptItem => ({
        ref: `E${i + 1}`, signal: kind.signal_type, outcome: kind.outcome, occurrences: kind.occurrences, detail: kind.payload,
    }));
    const messages = getRubricMessages({
        surface: group.surface, scope: `${group.scopeType}:${group.scopeId}`, items,
        maxRubrics: RSI_RUBRIC.MAX_RUBRICS, maxFieldChars: RSI_RUBRIC.FIELD_MAX_CHARS,
    });
    const promptTokens = estimateTokens(messages.system) + estimateTokens(messages.user);
    if (promptTokens + RSI_RUBRIC.MAX_OUTPUT_TOKENS > p.tokenBudget) return null;

    const { content, tokens } = await p.call(messages, p.signal);
    const spent = tokens ?? promptTokens + estimateTokens(content);
    const response = responseSchema.safeParse(extractJson(content));
    if (!response.success) return { drafts: [], rejected: ['schema:response'], tokens: spent };
    const evidenceTexts = [group.scopeId, ...group.kinds.flatMap((k) => textsIn(k.payload))];
    const verdicts = response.data.rubrics.map((raw) => validateRubricDraft(raw, refs, evidenceTexts));
    return {
        drafts: verdicts.flatMap((v) => (v.ok ? [{ draft: v.draft, evidenceIds: v.evidenceIds }] : [])),
        rejected: verdicts.flatMap((v) => (v.ok ? [] : [v.reason])),
        tokens: spent,
    };
}

function toRecord(group: FailureGroup, { draft, evidenceIds }: RubricGeneration['drafts'][number], model: string): RubricRecord {
    const identity = [group.surface, group.scopeType, group.scopeId, ...[draft.behavior, draft.context, draft.boundary].map(squash)];
    return {
        surface: group.surface, scopeType: group.scopeType, scopeId: group.scopeId,
        behavior: draft.behavior, context: draft.context, boundary: draft.boundary, counterexamples: draft.counterexamples,
        evidenceIds, generatorModel: model, contentHash: createHash('sha256').update(JSON.stringify(identity)).digest('hex'),
    };
}

export interface RubricRunResult {
    saved: number;
    rejected: Record<string, number>;
    tokens: number;
    /** 토큰 상한 때문에 보지 못한 묶음 수 */
    skippedForBudget: number;
}

/**
 * 쌓인 실패 증거로 초안을 만들어 저장한다. RSI_ENABLED 가 꺼져 있으면 증거를 읽지도, 모델을 부르지도 않는다.
 * 토큰은 사이클 상한(RSI_CYCLE_BUDGET_TOKENS)을 넘지 않는다. 묶음 하나의 실패는 다음 묶음을 막지 않는다.
 */
export async function draftRubrics(repo: RsiRubricRepository, p: { call?: RubricLlmCall; signal?: AbortSignal } = {}): Promise<RubricRunResult> {
    const result: RubricRunResult = { saved: 0, rejected: {}, tokens: 0, skippedForBudget: 0 };
    const config = getConfig().rsi;
    if (!config.enabled) return result;
    const reject = (reason: string): void => { result.rejected[reason] = (result.rejected[reason] ?? 0) + 1; };
    const model = getModelForRole('judge');
    const call = p.call ?? defaultCall(model);
    const groups = groupFailures(await repo.listFailureKinds({
        lookbackDays: RSI_RUBRIC.LOOKBACK_DAYS, evidencePerKind: RSI_RUBRIC.MAX_EVIDENCE_PER_ITEM, limit: RSI_RUBRIC.MAX_GROUPS * RSI_RUBRIC.MAX_ITEMS,
    }));
    for (const group of groups) {
        if (p.signal?.aborted) break;
        try {
            const generated = await generateRubrics(group, { tokenBudget: config.cycleBudgetTokens - result.tokens, call, signal: p.signal });
            if (!generated) { result.skippedForBudget += 1; continue; }
            result.tokens += generated.tokens;
            generated.rejected.forEach(reject);
            for (const draft of generated.drafts) {
                if (await repo.insertDraft(toRecord(group, draft, model))) result.saved += 1;
                else reject('duplicate');
            }
        } catch (e) {
            reject('error');
            logger.warn(`루브릭 초안 생성 실패(다음 묶음으로): ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    logger.info(`루브릭 초안 ${result.saved}건 저장, 버림 ${JSON.stringify(result.rejected)}, 토큰 ${result.tokens}, 예산 부족 ${result.skippedForBudget}`);
    return result;
}
