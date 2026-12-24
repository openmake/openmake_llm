/**
 * RSI 가 모델을 부르는 한 가지 모양 — 시스템·사용자 메시지를 주고 JSON 글과 쓴 토큰을 받는다. 루브릭·제안·비평이 함께 쓴다.
 *
 * @module rsi/llm-json
 */
import { createClient } from '../llm';
import { estimateTokens } from '../llm/model-pool';
import type { FormatOption } from '../llm/types';

export interface RsiMessages { system: string; user: string }
export type RsiLlmCall = (messages: RsiMessages, signal?: AbortSignal) => Promise<{ content: string; tokens?: number }>;

export interface RsiLlmLimits { MAX_OUTPUT_TOKENS: number; TEMPERATURE: number; TIMEOUT_MS: number; MAX_RETRIES: number }

export function createRsiCall(p: { model: string; feature: string; format: FormatOption; limits: RsiLlmLimits }): RsiLlmCall {
    return async ({ system, user }, signal) => {
        let tokens: number | undefined;
        const client = createClient({
            model: p.model, timeout: p.limits.TIMEOUT_MS, maxRetries: p.limits.MAX_RETRIES, costContext: { feature: p.feature },
            onUsage: (u) => { tokens = (tokens ?? 0) + u.promptTokens + u.completionTokens; },
        });
        const response = await client.chat(
            [{ role: 'system', content: system }, { role: 'user', content: user }],
            { num_predict: p.limits.MAX_OUTPUT_TOKENS, temperature: p.limits.TEMPERATURE },
            undefined,
            { think: false, format: p.format, ...(signal ? { signal } : {}) },
        );
        return { content: response.content ?? '', ...(tokens !== undefined ? { tokens } : {}) };
    };
}

/** 남은 예산 안에서 한 번 부른다. 가장 길게 답해도 예산을 넘지 않을 때만 부르고, 아니면 null. 토큰을 알려 주지 않는 서버면 추정한다. */
export async function callWithinBudget(messages: RsiMessages, p: { call: RsiLlmCall; tokenBudget: number; maxOutputTokens: number; signal?: AbortSignal }): Promise<{ content: string; tokens: number } | null> {
    const promptTokens = estimateTokens(messages.system) + estimateTokens(messages.user);
    if (promptTokens + p.maxOutputTokens > p.tokenBudget) return null;
    const { content, tokens } = await p.call(messages, p.signal);
    return { content, tokens: tokens ?? promptTokens + estimateTokens(content) };
}
