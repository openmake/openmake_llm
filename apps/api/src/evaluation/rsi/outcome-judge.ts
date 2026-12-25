/**
 * 봉인 결과 예측의 LLM 판정 — 규칙은 탐색 점수만 보고, 이쪽은 지침의 글을 읽는다. 켤 때만 쓴다(npm run eval:rsi -- … --judge).
 *
 * 'judge' 역할의 모델에 한 번 묻는다. 답이 없거나 모양이 틀리면 판정 없이 규칙만 쓴다 — 판정이 실패해서 평가가 멈추면 안 된다.
 *
 * @module evaluation/rsi/outcome-judge
 */
import type { Pool } from 'pg';
import { z } from 'zod';
import type { FormatOption } from '../../llm/types';
import { getOutcomeMessages, type OutcomePromptInput } from '../../prompts/rsi-outcome';
import { createRsiCall } from '../../rsi/llm-json';
import { roleModel } from '../../rsi/role-model';
import { extractJson } from '../../services/agent-spawn/output-schema';
import { createLogger } from '../../utils/logger';

const logger = createLogger('RsiOutcomeJudge');
const LIMITS = { TIMEOUT_MS: 120_000, MAX_RETRIES: 0, MAX_OUTPUT_TOKENS: 200, TEMPERATURE: 0 };
const answerSchema = z.strictObject({ probability: z.number().min(0).max(1) });
const RESPONSE_FORMAT = z.toJSONSchema(z.strictObject({ probability: z.number() })) as FormatOption;

/** 0~1 의 확률과 판정한 모델. 판정하지 못했으면 null */
export type OutcomeJudge = (input: OutcomePromptInput) => Promise<{ probability: number; model: string } | null>;
export type JudgeCall = (messages: { system: string; user: string }) => Promise<string>;

/** 'judge' 역할의 서버 전체 배정(관리자 화면 → 환경변수)을 쓴다 — 후보를 비평한 것과 같은 모델이다. call 은 시험이 넣는다 */
export function createOutcomeJudge(pool: Pool, call?: JudgeCall): OutcomeJudge {
    return async (input) => {
        try {
            const model = await roleModel(pool, 'judge');
            if (!call && !model) throw new Error('judge 역할에 모델이 없다');
            const run: JudgeCall = call ?? (async (messages) => (await createRsiCall({ pool, role: 'judge', model, feature: 'rsi_outcome_judge', format: RESPONSE_FORMAT, limits: LIMITS })(messages)).content);
            const parsed = answerSchema.safeParse(extractJson(await run(getOutcomeMessages(input))));
            if (!parsed.success) throw new Error('답의 모양이 다르다');
            return { probability: parsed.data.probability, model: model || 'injected' };
        } catch (e) {
            logger.warn(`판정하지 못해 규칙만 쓴다: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    };
}
