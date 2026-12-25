/**
 * RSI 이슈 초안 — 지침으로 풀리지 않는 실패 가운데 제품 코드의 결함으로 보이는 것을, 사람이 이슈 관리 도구에 옮길 글로 만든다.
 *
 * 서버는 코드를 고치지 않고, 저장소나 GitHub 를 부르지도 않는다. 초안은 관리자 API 에만 나오고, 받아들인다는 것은 사람이 가져갔다는 기록일 뿐이다.
 *   ① 고르기는 규칙이 한다 — 지침을 만들지 못했거나, 만든 지침이 물러났거나, 여러 사용자와 모델에서 같은 도구 오류가 난 루브릭
 *   ② 모델은 코드 결함인지 가리고 글만 쓴다. 재료는 루브릭과 신호의 이름·건수뿐이다(대화·작업·오류의 원문은 없다)
 *   ③ 건수와 까닭은 우리가 붙인다. 지시문·개인정보·파일 위치·평가 기준이 섞였거나, 자기개선의 규칙(Ring 0)이나 보호 장치를 바꾸라는 초안은 버린다
 *
 * 여러 사용자의 증거가 섞이므로 서버 전체에 배정한 'judge' 모델만 쓴다(rsi/role-model).
 *
 * @module rsi/issue
 */
import type { Pool } from 'pg';
import { z } from 'zod';
import { getConfig } from '../config/env';
import { RSI_CODE_LOCATION_RES, RSI_ISSUE, RSI_PROPOSAL, RSI_PROTECTED_RES } from '../config/rsi';
import { RSI_OVERFIT_RES } from '../config/rsi-text-rules';
import { RsiIssueRepository, type IssueRubric, type IssueSignal } from '../data/repositories/rsi-issue-repository';
import { RsiSuggestionRepository } from '../data/repositories/rsi-suggestion-repository';
import type { FormatOption } from '../llm/types';
import { getIssueMessages } from '../prompts/rsi-issue';
import { extractJson } from '../services/agent-spawn/output-schema';
import { createLogger } from '../utils/logger';
import type { EvidenceSurface } from './evidence-types';
import { callWithinBudget, createRsiCall, type RsiLlmCall } from './llm-json';
import { roleModel } from './role-model';
import { suggestionFingerprint, type SuggestionReason } from './sleep-rules';
import { openSurfaces } from './surfaces';
import { unsafeTextReason } from './text-guard';

const logger = createLogger('RsiIssue');

const answerSchema = z.strictObject({ code_defect: z.boolean(), title: z.string().trim(), problem: z.string().trim(), expected: z.string().trim() });
const field = z.string().min(RSI_ISSUE.FIELD_MIN_CHARS).max(RSI_ISSUE.FIELD_MAX_CHARS);
const textSchema = z.object({ title: z.string().min(RSI_ISSUE.FIELD_MIN_CHARS).max(RSI_ISSUE.TITLE_MAX_CHARS).regex(/^[^\n]+$/), problem: field, expected: field });
export type IssueText = z.infer<typeof textSchema>;
/** 모델에 보내는 모양 — 길이 제약은 받은 뒤에 본다(문법 엔진마다 지원이 다르다) */
const RESPONSE_FORMAT = z.toJSONSchema(z.strictObject({ code_defect: z.boolean(), title: z.string(), problem: z.string(), expected: z.string() })) as unknown as FormatOption;

const SURFACE_NAMES: Record<EvidenceSurface, string> = { agent_task: '에이전트 작업', chat: '채팅', code_agent: '코드 에이전트(클라이언트)' };
const REASON_NOTES: Partial<Record<SuggestionReason, string>> = {
    proposal_failed: '이 실패를 막을 지침을 여러 번 만들지 못했습니다.',
    guidance_failed: '이 실패를 막으려고 만든 지침이 평가나 카나리에서 물러났습니다.',
    widespread_error: '여러 사용자와 여러 모델에서 같은 도구가 같은 오류를 냈습니다.',
};

type TextProblem = 'instruction_like' | 'sensitive' | 'code_location' | 'protected' | 'overfit';
export type IssueVerdict = { ok: true; text: IssueText } | { ok: false; reason: 'schema' | 'not_code' | TextProblem };

/** PURE: 이슈에 실을 수 없는 글인가 — 모델이 쓴 글과, 본문에 그대로 붙는 도구·오류 이름에 같은 기준을 쓴다 */
function textProblem(texts: readonly string[]): TextProblem | null {
    const unsafe = unsafeTextReason([...texts]);
    if (unsafe) return unsafe;
    const matches = (patterns: readonly RegExp[]): boolean => texts.some((t) => patterns.some((re) => re.test(t)));
    if (matches(RSI_PROTECTED_RES)) return 'protected';
    if (matches(RSI_OVERFIT_RES)) return 'overfit';
    return matches(RSI_CODE_LOCATION_RES) ? 'code_location' : null;
}

/** PURE: 이름을 그대로 실어도 되는 신호 — 클라이언트의 도구 이름은 그쪽이 정한 글이다. 낱말을 이어 붙인 이름은 띄어 쓴 글로도 본다 */
export const quotableSignals = (signals: readonly IssueSignal[]): IssueSignal[] =>
    signals.filter((s) => textProblem([s.tool ?? '', s.error].flatMap((name) => [name, name.replace(/[_.-]+/g, ' ')])) === null);

/** PURE: 모델의 답을 검사한다. 코드 결함이 아니라고 했으면 not_code */
export function validateIssue(raw: unknown): IssueVerdict {
    const answer = answerSchema.safeParse(raw);
    if (!answer.success) return { ok: false, reason: 'schema' };
    if (!answer.data.code_defect) return { ok: false, reason: 'not_code' };
    const parsed = textSchema.safeParse(answer.data);
    if (!parsed.success) return { ok: false, reason: 'schema' };
    const texts = Object.values(parsed.data);
    const problem = textProblem(texts);
    if (problem) return { ok: false, reason: problem };
    return { ok: true, text: parsed.data };
}

const signalLine = (s: IssueSignal): string =>
    `- ${s.tool ? `도구 \`${s.tool}\` 의 \`${s.error}\` 오류` : `작업 실패 \`${s.error}\``} — 기록 ${s.occurrences}건, 사용자 ${s.users}명, 모델 ${s.models}가지`;

/** PURE: 옮겨 적을 본문. 숫자와 까닭은 모델이 아니라 기록에서 온다 */
export function issueBody(text: IssueText, rubric: Pick<IssueRubric, 'surface' | 'signals' | 'reasons'>): string {
    return [
        '## 무엇이 잘못되나', text.problem, '',
        '## 고쳐지면', text.expected, '',
        `## 재현 신호 (${SURFACE_NAMES[rubric.surface]}, 최근 ${RSI_ISSUE.LOOKBACK_DAYS}일)`, ...rubric.signals.map(signalLine), '',
        '## 지침으로 풀지 않는 까닭', ...rubric.reasons.map((r) => `- ${REASON_NOTES[r] ?? r}`), '',
        '---',
        '실패 기록에서 자동으로 만든 초안입니다. 원인은 확인되지 않았습니다. 사용자의 대화나 작업의 글은 들어 있지 않습니다.',
    ].join('\n');
}

/** PURE: 같은 실패면 같은 값 — 루브릭이 새로 만들어져도 같은 도구의 같은 오류로 초안을 다시 올리지 않는다 */
export function issueFingerprint(rubric: Pick<IssueRubric, 'surface' | 'signals'>): string {
    const [first] = rubric.signals;
    return suggestionFingerprint('issue', [JSON.stringify([rubric.surface, first.tool, first.error])]);
}

export interface IssueRunResult {
    suggested: number;
    /** 초안을 만들지 않은 까닭마다의 수 — 글은 남기지 않는다 */
    rejected: Record<string, number>;
    skippedForBudget: number;
    tokens: number;
    /** 다시 묻지 않을 루브릭 */
    reviewed: string[];
}

/** 이슈 초안을 만든다. 사이클이 꺼져 있으면(RSI_CYCLE_ENABLED) DB 를 읽지도, 모델을 부르지도 않는다. 루브릭 하나의 실패는 다음 것을 막지 않는다. */
export async function proposeIssues(pool: Pool, p: { tokenBudget: number; signal?: AbortSignal; call?: RsiLlmCall }): Promise<IssueRunResult> {
    const result: IssueRunResult = { suggested: 0, rejected: {}, skippedForBudget: 0, tokens: 0, reviewed: [] };
    const config = getConfig().rsi;
    if (!config.cycleEnabled) return result;
    const reject = (reason: string): void => { result.rejected[reason] = (result.rejected[reason] ?? 0) + 1; };
    const suggestions = new RsiSuggestionRepository(pool);
    const room = RSI_ISSUE.MAX_OPEN - (await suggestions.countOpen()).issues;
    if (room <= 0) return result;
    const rubrics = await new RsiIssueRepository(pool).listDefectRubrics({
        surfaces: openSurfaces(), lookbackDays: RSI_ISSUE.LOOKBACK_DAYS, minUsers: RSI_PROPOSAL.MIN_USERS, allowSingleOrg: config.allowSingleOrgEvidence, maxAttempts: RSI_PROPOSAL.MAX_ATTEMPTS,
        wideUsers: RSI_ISSUE.WIDE_USERS, wideModels: RSI_ISSUE.WIDE_MODELS, wideErrors: RSI_ISSUE.WIDE_ERRORS, maxSignals: RSI_ISSUE.MAX_SIGNALS, limit: Math.min(room, RSI_ISSUE.MAX_PER_CYCLE),
    });
    const model = await roleModel(pool, 'judge');
    const call = p.call ?? createRsiCall({ pool, role: 'judge', model, feature: 'rsi_issue', format: RESPONSE_FORMAT, limits: RSI_ISSUE });
    for (const found of rubrics) {
        if (p.signal?.aborted || !getConfig().rsi.cycleEnabled) break;
        const rubric = { ...found, signals: quotableSignals(found.signals) };
        if (rubric.signals.length === 0) { reject('unsafe_signal'); result.reviewed.push(rubric.id); continue; }
        try {
            const fingerprint = issueFingerprint(rubric);
            if (await suggestions.has(fingerprint)) { reject('duplicate'); result.reviewed.push(rubric.id); continue; }
            const { behavior, context, boundary, surface, reasons, signals } = rubric;
            const messages = getIssueMessages({ surface, reasons, rubric: { behavior, context, boundary }, signals, maxTitleChars: RSI_ISSUE.TITLE_MAX_CHARS, maxFieldChars: RSI_ISSUE.FIELD_MAX_CHARS });
            const answer = await callWithinBudget(messages, { call, tokenBudget: p.tokenBudget - result.tokens, maxOutputTokens: RSI_ISSUE.MAX_OUTPUT_TOKENS, signal: p.signal });
            if (!answer) { result.skippedForBudget += 1; continue; }
            result.tokens += answer.tokens;
            result.reviewed.push(rubric.id);
            const verdict = validateIssue(extractJson(answer.content));
            if (!verdict.ok) { reject(verdict.reason); continue; }
            const detail = { title: verdict.text.title, body: issueBody(verdict.text, rubric), generator_model: model };
            if (await suggestions.insertIssue({ rubricId: rubric.id, surface, scope: { type: rubric.scope_type, id: rubric.scope_id }, reasons, detail, fingerprint })) result.suggested += 1;
            else reject('duplicate');
        } catch (e) {
            reject('error');
            logger.warn(`루브릭 ${rubric.id} 의 이슈 초안 실패(다음 것으로): ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    logger.info(`이슈 초안 ${result.suggested}건, 만들지 않음 ${JSON.stringify(result.rejected)}, 토큰 ${result.tokens}, 예산 부족 ${result.skippedForBudget}`);
    return result;
}
