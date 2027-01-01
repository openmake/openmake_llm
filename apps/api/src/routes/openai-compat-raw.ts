/**
 * OpenAI 호환 `/api/v1/chat/completions` 의 **원본 호출 모드** (raw).
 *
 * 헤더 `X-OpenMake-Raw: 1`(또는 body.openmake.raw=true) 이면 채팅 파이프라인(에이전트 라우터·
 * 페르소나 시스템 프롬프트·내장 도구·thinking 요약·세션·로컬 폴백)을 전부 건너뛰고 요청한
 * 모델만 그대로 부른다. 벤치마크(openmake_bench)처럼 "모델 자체"를 재야 하는 클라이언트용이다.
 *
 * - 외부 provider fullId(`hasa:solar-open-100b`): 요청 사용자의 BYO 키로 provider 어댑터를 만들어 streamChat
 * - 로컬 모델(`retired-chat-model`, `local-llm:*`): LLMClient 로 직접 호출
 * - 요청의 messages·tools·temperature·max_tokens 만 전달하고 다른 것은 붙이지 않는다
 * - 실패해도 다른 모델로 폴백하지 않는다 (벤치는 실패를 실패로 봐야 한다)
 * - API 키 인증·rate limit 은 v1 라우터 미들웨어가 이미 적용한 상태
 *
 * @module routes/openai-compat-raw
 */

import type { Request, Response } from 'express';
import { ExternalKeysRepository } from '../data/repositories/external-keys-repo';
import { getPool } from '../data/models/unified-database';
import { createExternalProviderInstance, buildOAuthSessionPersist } from '../providers/provider-router';
import { parseFullModelId } from '../providers/i-provider';
import { getProviderCatalogEntry } from '../config/external-providers';
import { createClient } from '../llm/client';
import type { ChatMessage, ToolDefinition, UsageMetrics } from '../llm/types';
import { OpenAICompatService, type OpenAIChatCompletionRequest, type OpenAIMessage } from '../services/OpenAICompatService';
import { createLogger } from '../utils/logger';
import { abortOnClientDisconnect } from '../utils/abort-on-client-disconnect';
import { startSseKeepAlive, type SseKeepAlive } from '../utils/sse-keep-alive';
import { openAICompatQuotaEvent, rejectExhaustedQuotaBeforeStream, sendOpenAICompatQuotaError } from './openai-compat-quota-error';

const log = createLogger('OpenAICompatRaw');

const RAW_HEADER = 'x-openmake-raw';

/** raw 모드 요청인가 — 헤더 `X-OpenMake-Raw: 1|true` 또는 body.openmake.raw === true */
export function isRawRequest(req: Pick<Request, 'get'>, body: unknown): boolean {
    const h = req.get(RAW_HEADER);
    if (h && ['1', 'true', 'yes'].includes(h.trim().toLowerCase())) return true;
    const ext = (body as { openmake?: { raw?: unknown } } | null)?.openmake;
    return ext?.raw === true;
}

/** OpenAI 메시지 → 내부 ChatMessage (텍스트만. content-part 배열은 text 를 이어 붙인다) */
export function toChatMessages(messages: OpenAIMessage[]): ChatMessage[] {
    return messages.map((m) => {
        const content = typeof m.content === 'string'
            ? m.content
            : Array.isArray(m.content)
                ? m.content.map((p) => (p as { type?: string; text?: string }).type === 'text' ? ((p as { text?: string }).text ?? '') : '').join('')
                : '';
        const out: ChatMessage = { role: m.role, content };
        if (m.tool_calls?.length) {
            out.tool_calls = m.tool_calls.map((t) => ({
                id: t.id,
                type: 'function',
                function: { name: t.function.name, arguments: safeJson(t.function.arguments) },
            })) as unknown as ChatMessage['tool_calls'];
        }
        const tcid = (m as { tool_call_id?: string }).tool_call_id;
        if (tcid) out.tool_call_id = tcid;
        return out;
    });
}

function safeJson(s: string): Record<string, unknown> {
    try { const v = JSON.parse(s) as unknown; return v && typeof v === 'object' ? v as Record<string, unknown> : {}; } catch { return {}; }
}

/**
 * 요청 도구 → 내부 ToolDefinition. 인자 정의(JSON Schema)는 손대지 않고 그대로 모델에 보낸다 — `items`·중첩 `properties`·숫자 enum·
 * `["integer","null"]` 같은 타입 목록·`$defs` 까지. 기본 모드의 convertTools(최상위 type·description·enum 만 남긴다)와 다른 점이다.
 * 로컬 모델은 `strict` 를 비우면 서버가 켠다(llm/tool-strict) — 클라이언트가 준 값이 있으면 그 값을 따른다.
 */
export function toRawTools(tools: OpenAIChatCompletionRequest['tools']): ToolDefinition[] | undefined {
    if (!tools?.length) return undefined;
    return tools.map(({ function: fn }) => {
        const strict = (fn as { strict?: unknown }).strict;
        return {
            type: 'function',
            function: {
                name: fn.name,
                description: fn.description,
                // 내부 타입은 1단계 정의만 표현한다 — 값은 MCP 도구처럼 임의의 JSON Schema 다
                parameters: (fn.parameters ?? { type: 'object', properties: {} }) as ToolDefinition['function']['parameters'],
                ...(typeof strict === 'boolean' && { strict }),
            },
        };
    });
}

type OpenAIToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };

interface RawResult {
    content: string;
    thinking?: string;
    /** 인자가 온전한 호출만 — 잘린 호출은 dropIncompleteCalls 가 뺀다 */
    toolCalls: OpenAIToolCall[];
    usage: UsageMetrics;
    finishReason: 'stop' | 'length' | 'tool_calls';
}

/**
 * PURE: 출력이 잘려 인자가 불완전한 호출을 뺀다. 어댑터는 깨진 인자를 `{}` 로 바꿔 주므로 그대로 내보내면 클라이언트가 빈 인자로 실행한다.
 * 출력 상한에 닿은 턴의 **마지막** 호출이 빈 인자면 인자가 오기 전에 잘린 것으로 본다(인자 없는 호출과 구분할 수 없어 안전한 쪽).
 * 하나라도 빠졌으면 상류가 다른 사유를 줬어도 finish 는 length 다 — 도구 호출이 완성됐다는 tool_calls 로 끝내지 않는다.
 */
export function dropIncompleteCalls(
    calls: Array<{ call: OpenAIToolCall; invalid: boolean }>, hitLimit: boolean,
): { toolCalls: OpenAIToolCall[]; finishReason: 'length' | 'tool_calls' | 'stop' } {
    const complete = calls.filter(({ call, invalid }, i) =>
        !invalid && !(hitLimit && i === calls.length - 1 && call.function.arguments === '{}'));
    const cut = hitLimit || complete.length < calls.length;
    return { toolCalls: complete.map(({ call }) => call), finishReason: cut ? 'length' : complete.length > 0 ? 'tool_calls' : 'stop' };
}

interface RawTarget {
    kind: 'external' | 'local';
    providerId?: string;
    modelId: string;
}

/** 요청 모델 문자열을 호출 대상으로 해석. 알 수 없는 fullId 접두어는 로컬 이름으로 취급 */
export function resolveRawTarget(model: string): RawTarget {
    if (model.includes(':')) {
        try {
            const p = parseFullModelId(model);
            if (p.providerId === 'local-llm') return { kind: 'local', modelId: p.modelId };
            if (getProviderCatalogEntry(p.providerId)) return { kind: 'external', providerId: p.providerId, modelId: p.modelId };
        } catch { /* fullId 형식 아님 → 로컬 이름 */ }
    }
    return { kind: 'local', modelId: model };
}

/**
 * raw 호출을 수행해 OpenAI 형식으로 응답한다 (stream / non-stream 모두).
 * 호출 전 검증(model 존재·외부 키 등록)은 호출부(openai-compat.routes)가 끝낸 상태여야 한다.
 */
export async function handleRawCompletion(
    req: Request,
    res: Response,
    body: OpenAIChatCompletionRequest,
    opts: { userId: string | null; tools?: ToolDefinition[] },
): Promise<void> {
    const target = resolveRawTarget(body.model);
    const completionId = OpenAICompatService.generateCompletionId();
    const messages = toChatMessages(body.messages);
    // 클라이언트가 응답을 다 받기 전에 끊으면 upstream 도 중단. (req 'close' 는 본문 소비 직후에도 나므로 res 기준)
    const abortSignal = abortOnClientDisconnect(res);
    const startedAt = Date.now();
    let sse: SseKeepAlive | undefined;

    const writeChunk = (delta: { role?: string; content?: string; tool_calls?: unknown[] }, finishReason: string | null, extra?: Record<string, unknown>) => {
        const chunk = OpenAICompatService.buildStreamChunk({ id: completionId, model: body.model, delta, finishReason });
        sse?.write(`data: ${JSON.stringify(extra ? { ...chunk, ...extra } : chunk)}\n\n`);
    };

    const logClientClosed = (): void => {
        log.info(`raw ${target.kind} ${body.model} ${Date.now() - startedAt}ms finish=client_closed`);
    };

    if (body.stream === true) {
        // 로컬 모델의 이미 소진된 사용자 쿼터는 헤더 전에 429·503 (원본 호출은 강등 없이 LLMClient 가 바로 예약한다)
        if (await rejectExhaustedQuotaBeforeStream(res, { userId: opts.userId, localModel: target.kind === 'local', degradable: false })) return;
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
    }

    let result: RawResult;
    try {
        if (body.stream === true) {
            sse = startSseKeepAlive(res);
            writeChunk({ role: 'assistant' }, null);
        }
        result = await callTarget(target, messages, body, opts, abortSignal, (token) => {
            if (body.stream === true && !abortSignal.aborted) writeChunk({ content: token }, null);
        });
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (abortSignal.aborted) logClientClosed();
        else log.warn(`raw 호출 실패 (${body.model}): ${message}`);
        // 사용자 쿼터 초과·쿼터 저장소 장애는 upstream 실패(502)가 아니다 — 일반 경로와 같은 429·503 / 오류 이벤트
        if (body.stream === true) {
            if (!abortSignal.aborted) {
                sse?.write(`data: ${JSON.stringify(openAICompatQuotaEvent(err) ?? { error: { message, type: 'upstream_error' } })}\n\n`);
                sse?.write(OpenAICompatService.buildDoneEvent());
            }
            res.end();
        } else if (!sendOpenAICompatQuotaError(res, err)) {
            res.status(502).json({ error: { message, type: 'upstream_error', code: 'raw_upstream_failed' } });
        }
        return;
    } finally {
        sse?.stop(); // 아래는 기다림 없이 한 번에 쓴다
    }
    // 답을 다 보내기 전에 클라이언트가 떠났다 — 끝난 까닭과 토큰 수를 지어내지 않는다
    if (abortSignal.aborted) { logClientClosed(); res.end(); return; }

    const promptTokens = result.usage.prompt_tokens ?? OpenAICompatService.estimateTokens(messages.map((m) => m.content).join('\n'));
    const completionTokens = result.usage.completion_tokens ?? OpenAICompatService.estimateTokens(result.content);
    const usage = { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens };
    const finish = result.finishReason;
    log.info(`raw ${target.kind} ${body.model} ${Date.now() - startedAt}ms in=${promptTokens} out=${completionTokens} finish=${finish}`);

    if (body.stream === true) {
        if (result.toolCalls.length > 0) writeChunk({ tool_calls: OpenAICompatService.toStreamToolCalls(result.toolCalls) }, null);
        // 마지막 청크에 usage 동봉 (stream_options.include_usage 와 같은 위치) — 벤치가 정확 토큰 수를 읽는다
        writeChunk({}, finish, { usage });
        sse?.write(OpenAICompatService.buildDoneEvent());
        res.end();
        return;
    }

    const response = OpenAICompatService.buildResponse({
        id: completionId,
        model: body.model,
        content: result.content,
        finishReason: finish === 'tool_calls' ? 'tool_calls' : 'stop',
        promptTokens,
        completionTokens,
        toolCalls: result.toolCalls.length > 0 ? result.toolCalls : undefined,
    });
    res.json(finish === 'length' ? { ...response, choices: response.choices.map((c) => ({ ...c, finish_reason: 'length' })) } : response);
}

async function callTarget(
    target: RawTarget,
    messages: ChatMessage[],
    body: OpenAIChatCompletionRequest,
    opts: { userId: string | null; tools?: ToolDefinition[] },
    signal: AbortSignal,
    onToken: (token: string) => void,
): Promise<RawResult> {
    if (target.kind === 'external') {
        if (!opts.userId) throw new Error('external provider requires an API-key user');
        const repo = new ExternalKeysRepository(getPool());
        const keyRow = await repo.getByUserAndProvider(opts.userId, target.providerId!);
        if (!keyRow) throw new Error(`no '${target.providerId}' key registered for this account`);
        const plaintextKey = await repo.decryptKey(opts.userId, target.providerId!);
        if (!plaintextKey) throw new Error(`cannot decrypt '${target.providerId}' key`);
        const provider = createExternalProviderInstance(
            keyRow,
            plaintextKey,
            keyRow.authMethod === 'oauth' ? buildOAuthSessionPersist(repo, opts.userId, target.providerId!) : undefined,
        );
        let thinking = '';
        const r = await provider.streamChat(
            {
                messages,
                modelId: target.modelId,
                temperature: body.temperature,
                maxTokens: body.max_tokens,
                tools: opts.tools,
                tool_choice: body.tool_choice,
                abortSignal: signal,
            },
            { onToken, onThinking: (t) => { thinking += t; } },
        );
        return {
            content: r.content,
            thinking: r.thinking ?? (thinking || undefined),
            usage: r.usage ?? {},
            // 어댑터의 finishReason 은 계산값이라 상한 도달이 stop·tool_calls 로 보인다 — 상류 원문도 함께 본다
            ...dropIncompleteCalls((r.toolCalls ?? []).map((t) => ({
                call: { id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args ?? {}) } },
                invalid: t.argumentsInvalid === true,
            })), r.finishReason === 'length' || r.upstreamFinishReason === 'length'),
        };
    }

    // 로컬 (vLLM/LiteLLM) — 모델을 명시했으므로 ModelPool 자동 라우팅은 우회된다 (client.ts: manual)
    const client = createClient({ model: target.modelId, userId: opts.userId ?? undefined });
    const r = await client.chat(
        messages,
        { temperature: body.temperature, num_predict: body.max_tokens, top_p: body.top_p, stop: body.stop },
        (token) => { if (token) onToken(token); },
        { tools: opts.tools, tool_choice: body.tool_choice, signal },
    );
    const calls = (r.tool_calls ?? []).map((t, i): { call: OpenAIToolCall; invalid: boolean } => {
        const tc = t as unknown as { id?: string; function?: { name?: string; arguments?: unknown } };
        const args = tc.function?.arguments;
        return {
            call: {
                id: tc.id ?? `call_${i}`,
                type: 'function',
                function: { name: tc.function?.name ?? '', arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) },
            },
            invalid: t.argumentsInvalid === true,
        };
    });
    return {
        content: r.content ?? '',
        thinking: r.thinking,
        usage: r.metrics ?? {},
        ...dropIncompleteCalls(calls, r.metrics?.finish_reason === 'length'),
    };
}
