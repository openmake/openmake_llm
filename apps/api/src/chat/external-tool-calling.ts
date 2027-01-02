/**
 * ============================================================
 * 외부 Tool Calling (OpenAI 호환) 단일 턴 처리
 * ============================================================
 * request-handler.ts 에서 분리 (파일 크기 가드 — 로직 책임 분리).
 * `/api/v1/chat/completions` 의 도구 대화 경로에서 호출되며, ChatRequestHandler
 * 상태에 의존하지 않는 순수 함수다 (leaf deps 만 import → 순환 없음).
 *
 * @module chat/external-tool-calling
 */

import { randomBytes } from 'crypto';
import type { LLMClient, ChatMessage, ToolDefinition } from '../llm';
import type { UsageMetrics } from '../llm/types';
import type { IProvider } from '../providers/i-provider';
import { getPromptConfig } from './prompt';
import { determineLanguagePolicy } from './language-policy';
import { getConfig } from '../config/env';
import { LANGUAGE_THRESHOLDS } from '../config/runtime-limits';
import { createLogger } from '../utils/logger';
import type { OpenAIToolCall } from './request-handler-types';
import { dropIncompleteCalls, isCutTurn, toHistoryToolCalls, type ChatHistoryEntry, type ToolConversation } from './tool-conversation';

const log = createLogger('ExternalToolCalling');

/**
 * 외부 Tool Calling 단일 턴 — 언어 감지 → 메시지 구성 → LLM 호출 → tool_calls 정규화.
 */
export async function processExternalToolCalling(params: {
    message: string;
    history?: ChatHistoryEntry[];
    /** 도구 차례까지 든 대화 — 마지막 사용자 글의 자리와 클라이언트의 생성 설정. 없으면 사용자 글이 맨 뒤다 */
    toolConversation?: ToolConversation;
    images?: string[];
    tools?: ToolDefinition[];
    tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
    client: LLMClient;
    /**
     * 외부 provider dispatch (Phase 2, 2026-07-26) — 요청 모델이 외부 fullId
     * ('chatgpt:*', 'openrouter:*' 등)로 해석된 경우 로컬 client 대신 이 어댑터로 호출.
     */
    externalProvider?: { provider: IProvider; modelId: string };
    onToken: (token: string) => void;
    abortSignal?: AbortSignal;
}): Promise<{
    response: string;
    tool_calls?: OpenAIToolCall[];
    finish_reason: 'stop' | 'tool_calls' | 'length';
    usage?: UsageMetrics;
}> {
    const { message, history, toolConversation, images, tools, tool_choice, client, externalProvider, onToken, abortSignal: _abortSignal } = params;

    // 언어 정책 결정 (메시지 기반 감지 — 외부 Tool Calling 경로는 userLanguagePreference 없음)
    const config = getConfig();
    let detectedLanguage: string = 'en'; // default fallback

    // 메시지 기반 언어 감지 항상 수행 (외부 API 요청은 사용자 설정 없으므로 메시지에서 감지)
    try {
        const languagePolicy = determineLanguagePolicy(message, {
            defaultLanguage: config.defaultResponseLanguage,
            enableDynamicResponse: true,
            minConfidenceThreshold: config.languageDetectionMinConfidence,
            shortTextThreshold: LANGUAGE_THRESHOLDS.SHORT_TEXT_LENGTH_EXTENDED,
            fallbackLanguage: config.languageFallbackLanguage,
            supportedLanguages: ['ko', 'en', 'ja', 'zh', 'es', 'fr', 'de', 'pt', 'ru', 'ar', 'hi', 'it', 'nl', 'sv', 'da', 'no', 'fi', 'th', 'vi', 'tr']
        });
        detectedLanguage = languagePolicy.resolvedLanguage;
    } catch (error) {
        log.warn('언어 감지 실패, 기본 언어 사용:', error);
    }

    // tool_choice가 "none"이면 도구 없이 호출
    const effectiveTools = tool_choice === 'none' || !tools?.length ? undefined : tools;

    // 시스템 프롬프트 구성
    const promptConfig = getPromptConfig(message, detectedLanguage);

    // 대화 히스토리 구성 (외부 입력 → 내부 ChatMessage 형식 변환)
    const messages: ChatMessage[] = [
        { role: 'system', content: promptConfig.systemPrompt },
    ];

    // history 에 섞인 system 메시지는 배열에 두지 않고 맨 앞 system 에 병합한다.
    //
    // 병합인 이유(드롭 아님) — OpenAI 호환 API 에서 system 은 호출자의 지시 계약이다.
    // convertMessages 가 클라이언트 system 을 history 에 그대로 싣는데, 이를 버리면 외부
    // CLI/에이전트가 자기 지시 없이 동작한다 (2026-08-20 라이브 실측: 드롭하던 일반 채팅
    // 경로에서 클라이언트 system 지시가 실제로 무시됨).
    //
    // 배열에 남기지 않는 이유 — 자체 system 이 index 0 을 차지하므로 history 의 system 은
    // 두 번째 system 이 된다. 이 형태의 수용 여부는 채팅 템플릿/provider 구현에 달려 있고,
    // 거부하는 구현은 400 "System message must be at the beginning" 을 낸다. 현행
    // qwen3.6-35b-a3b 에선 재현되지 않았으나(같은 실측), 구현에 의존하지 않도록 정규화한다.
    //
    // tools 없는 일반 채팅 경로의 동일 대응: services/chat-service/external-provider.ts
    const clientSystemParts: string[] = [];

    // 현재 사용자 메시지는 원래 있던 자리에 둔다 — 도구 차례를 잇는 요청은 그 뒤로 assistant·tool 이 온다
    const entries: ChatHistoryEntry[] = [...(history ?? [])];
    const userAt = toolConversation ? toolConversation.userAt : entries.length;
    if (userAt !== null) {
        entries.splice(userAt, 0, { role: 'user', content: message, ...(images && images.length > 0 && { images }) });
    }

    for (const h of entries) {
        if (h.role === 'system') {
            if (h.content) clientSystemParts.push(h.content);
            continue;
        }
        messages.push({
            role: h.role as ChatMessage['role'],
            content: h.content || '',
            ...(h.images && { images: h.images }),
            ...(h.role === 'assistant' && h.tool_calls?.length && { tool_calls: toHistoryToolCalls(h.tool_calls) }),
            ...(h.tool_call_id && { tool_call_id: h.tool_call_id }),
        });
    }

    if (clientSystemParts.length > 0) {
        messages[0].content = [promptConfig.systemPrompt, ...clientSystemParts].join('\n\n');
    }

    const options = toolConversation?.options;

    // 외부 provider 경로 — provider.streamChat 로 단일 턴 호출 후 동일 형태로 반환
    if (externalProvider) {
        let externalContent = '';
        const streamResult = await externalProvider.provider.streamChat(
            {
                messages,
                modelId: externalProvider.modelId,
                ...(effectiveTools ? { tools: effectiveTools } : {}),
                ...(effectiveTools && tool_choice !== undefined ? { tool_choice } : {}),
                ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
                ...(options?.num_predict !== undefined ? { maxTokens: options.num_predict } : {}),
                ...(_abortSignal ? { abortSignal: _abortSignal } : {}),
            },
            {
                onToken: (token: string) => {
                    externalContent += token;
                    onToken(token);
                },
            },
        );
        // 어댑터의 finishReason 은 계산값이라 상한 도달이 stop·tool_calls 로 보인다 — 상류 원문도 함께 본다
        return finishTurn(
            streamResult.content,
            externalContent,
            (streamResult.toolCalls ?? []).map((tc) => ({
                call: toOpenAIToolCall(tc.id, tc.name, tc.args),
                invalid: tc.argumentsInvalid === true,
            })),
            streamResult.finishReason === 'length' || streamResult.upstreamFinishReason === 'length' || streamResult.endedEarly === true,
            streamResult.usage,
        );
    }

    // LLM 호출 (단일 턴)
    let fullContent = '';
    const llmResponse = await client.chat(
        messages,
        // 샘플링은 클라이언트가 준 값만 싣는다 — 구 promptConfig.options(Gemini/GPT-OSS 시절 프리셋: top_k·repeat_penalty)
        // 가 로컬 Qwen 에 그대로 실리던 것을 제거. 주지 않으면 LLMClient 가 thinking 상태별 로컬 프리셋을 채운다.
        options,
        (token: string) => {
            // tool_calls JSON 토큰은 스트리밍에서 필터링
            if (!token.includes('tool_calls')) {
                fullContent += token;
                onToken(token);
            }
        },
        {
            ...(effectiveTools && { tools: effectiveTools, clientTools: true }),
            ...(tool_choice !== undefined && { tool_choice }),
            stall: {}, // 조용하면 끊는다(llm/stream-stall)
            // 클라이언트 중단 시 upstream 요청도 끊는다 — 외부 provider 분기(위)와 같은 처리.
            ...(_abortSignal && { signal: _abortSignal }),
        }
    );

    return finishTurn(
        llmResponse.content,
        fullContent,
        // id 는 늘 새로 붙인다 — 상류가 주지 않는 모델이 있고, 클라이언트는 이 값으로 결과를 돌려준다
        (llmResponse.tool_calls ?? []).map((tc) => ({
            call: toOpenAIToolCall(undefined, tc.function.name, tc.function.arguments),
            invalid: tc.argumentsInvalid === true,
        })),
        isCutTurn(llmResponse.metrics),
        llmResponse.metrics,
    );
}

function toOpenAIToolCall(id: string | undefined, name: string, args: unknown): OpenAIToolCall {
    return {
        id: id || `call_${randomBytes(12).toString('hex')}`,
        type: 'function',
        function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) },
    };
}

/** 온전한 호출만 돌려준다. 호출이 없으면 본문이 비었을 때 스트리밍으로 모은 글을 쓴다 */
function finishTurn(
    content: string | undefined,
    streamed: string,
    calls: Array<{ call: OpenAIToolCall; invalid: boolean }>,
    isCut: boolean,
    usage: UsageMetrics | undefined,
): { response: string; tool_calls?: OpenAIToolCall[]; finish_reason: 'stop' | 'tool_calls' | 'length'; usage?: UsageMetrics } {
    const { toolCalls, finishReason } = dropIncompleteCalls(calls, isCut);
    return toolCalls.length > 0
        ? { response: content || '', tool_calls: toolCalls, finish_reason: finishReason, ...(usage && { usage }) }
        : { response: content || streamed, finish_reason: finishReason, ...(usage && { usage }) };
}
