/**
 * 봉인 결과 예측의 LLM 판정 — 규칙은 탐색 점수만 보고, 이쪽은 지침의 글을 읽는다. 켤 때만 쓴다(npm run eval:rsi -- … --judge).
 *
 * 'judge' 역할의 내부 모델에 한 번 묻는다. 답이 없거나 모양이 틀리면 판정 없이 규칙만 쓴다 — 판정이 실패해서 평가가 멈추면 안 된다.
 *
 * @module evaluation/rsi/outcome-judge
 */
import { z } from 'zod';
import { getModelForRole } from '../../config/model-roles';
import { createClient } from '../../llm';
import type { FormatOption } from '../../llm/types';
import { getOutcomeMessages, type OutcomePromptInput } from '../../prompts/rsi-outcome';
import { extractJson } from '../../services/agent-spawn/output-schema';
import { createLogger } from '../../utils/logger';

const logger = createLogger('RsiOutcomeJudge');
const TIMEOUT_MS = 120_000;
const MAX_OUTPUT_TOKENS = 200;
const answerSchema = z.strictObject({ probability: z.number().min(0).max(1) });
const RESPONSE_FORMAT = z.toJSONSchema(z.strictObject({ probability: z.number() })) as FormatOption;

/** 0~1 의 확률과 판정한 모델. 판정하지 못했으면 null */
export type OutcomeJudge = (input: OutcomePromptInput) => Promise<{ probability: number; model: string } | null>;
export type JudgeCall = (messages: { system: string; user: string }) => Promise<string>;

function defaultCall(model: string): JudgeCall {
    return async ({ system, user }) => {
        const client = createClient({ model, timeout: TIMEOUT_MS, maxRetries: 0, costContext: { feature: 'rsi_outcome_judge' } });
        const response = await client.chat(
            [{ role: 'system', content: system }, { role: 'user', content: user }], { num_predict: MAX_OUTPUT_TOKENS, temperature: 0 }, undefined, { think: false, format: RESPONSE_FORMAT },
        );
        return response.content ?? '';
    };
}

export function createOutcomeJudge(call?: JudgeCall): OutcomeJudge {
    return async (input) => {
        try {
            const model = getModelForRole('judge');
            const run = call ?? (model ? defaultCall(model) : null);
            if (!run) throw new Error('judge 역할에 모델이 없다');
            const parsed = answerSchema.safeParse(extractJson(await run(getOutcomeMessages(input))));
            if (!parsed.success) throw new Error('답의 모양이 다르다');
            return { probability: parsed.data.probability, model: model ?? 'injected' };
        } catch (e) {
            logger.warn(`판정하지 못해 규칙만 쓴다: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    };
}
