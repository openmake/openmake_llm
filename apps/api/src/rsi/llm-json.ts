/**
 * RSI 가 모델을 부르는 한 가지 모양 — 시스템·사용자 메시지를 주고 JSON 글과 쓴 토큰을 받는다. 루브릭·제안·비평이 함께 쓴다.
 *
 * @module rsi/llm-json
 */
import type { Pool } from 'pg';
import { estimateTokens } from '../llm/model-pool';
import type { FormatOption } from '../llm/types';
import { roleClient, type RsiRole } from './role-model';

export interface RsiMessages { system: string; user: string }
export type RsiLlmCall = (messages: RsiMessages, signal?: AbortSignal) => Promise<{ content: string; tokens?: number }>;

export interface RsiLlmLimits { MAX_OUTPUT_TOKENS: number; TEMPERATURE: number; TIMEOUT_MS: number; MAX_RETRIES: number }

/** 역할에 배정된 모델을 부른다. model 은 rsi/role-model 의 roleModel 이 준 이름이다 — 부르는 쪽이 기록에도 같은 이름을 적는다 */
export function createRsiCall(p: { pool: Pool; role: RsiRole; model: string; feature: string; format: FormatOption; limits: RsiLlmLimits }): RsiLlmCall {
    return async ({ system, user }, signal) => {
        let tokens: number | undefined;
        const client = await roleClient(p.pool, p.role, p.model, {
            timeout: p.limits.TIMEOUT_MS, maxRetries: p.limits.MAX_RETRIES, costContext: { feature: p.feature },
            onUsage: (u) => { tokens = (tokens ?? 0) + u.promptTokens + u.completionTokens; },
        });
        const response = await client.chat(
            [{ role: 'system', content: system }, { role: 'user', content: user }],
            { num_predict: p.limits.MAX_OUTPUT_TOKENS, temperature: p.limits.TEMPERATURE },
            undefined,
            { think: false, format: p.format, ...(signal ? { signal } : {}) },
        );
        // 외부 모델의 클라이언트는 자기 훅을 쓰므로 답에 실린 사용량으로 센다
        const { prompt_tokens: input, completion_tokens: output } = response.metrics ?? {};
        const used = tokens ?? (input === undefined && output === undefined ? undefined : (input ?? 0) + (output ?? 0));
        return { content: response.content ?? '', ...(used !== undefined ? { tokens: used } : {}) };
    };
}

/** 남은 예산 안에서 한 번 부른다. 가장 길게 답해도 예산을 넘지 않을 때만 부르고, 아니면 null. 토큰을 알려 주지 않는 서버면 추정한다. */
export async function callWithinBudget(messages: RsiMessages, p: { call: RsiLlmCall; tokenBudget: number; maxOutputTokens: number; signal?: AbortSignal }): Promise<{ content: string; tokens: number } | null> {
    const promptTokens = estimateTokens(messages.system) + estimateTokens(messages.user);
    if (promptTokens + p.maxOutputTokens > p.tokenBudget) return null;
    const { content, tokens } = await p.call(messages, p.signal);
    return { content, tokens: tokens ?? promptTokens + estimateTokens(content) };
}
