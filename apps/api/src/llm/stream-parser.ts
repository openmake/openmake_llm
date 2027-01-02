/**
 * ============================================================
 * Stream Parser — OpenAI SSE delta → LLMClient 응답 정규화
 * ============================================================
 *
 * vLLM/LiteLLM 의 SSE 스트림(`data: {choices:[{delta:{...}}]}`) 을 파싱하여
 * LLMClient 시그니처와 호환되는 `(content, thinking)` 콜백으로 전달합니다.
 *
 * - delta.content → onToken(token, undefined)
 * - delta.reasoning → onToken('', thinking) — vLLM `--reasoning-parser` 결과
 * - delta.tool_calls → 누적 후 ChatMessage.tool_calls 로 반환
 * - usage → UsageMetrics.prompt_tokens/completion_tokens
 *
 * @module llm/stream-parser
 */
import type OpenAI from 'openai';
import type {
    ChatMessage,
    ChatRequest,
    UsageMetrics,
} from './types';
import { mentionsReasoningTag, parseReasoningTags } from './reasoning-tag-parser';
import { ArtifactStreamParser, type ArtifactStreamCallbacks } from './artifact-parser';
import { extractCoTFromContent } from './cot-extractor';
import { PseudoToolCallGate, stripPseudoToolCalls, recoverAgentHermes } from './pseudo-tool-call-parser';
import { parseToolCallArguments } from './tool-call-args';
import { createLogger } from '../utils/logger';
import { coerceChatCompletion } from './nonstream-body';
import { STREAM_TTFC_WARN_MS } from '../config/core-runtime-limits';
import { FALLBACK_REASONING_ONLY_NOTICE, mayBeUnfinishedReasoning, shouldPromoteReasoningOnly } from './reasoning-only-recovery';
import { readCachedPromptTokens } from './cached-prompt-tokens';
import { readUsageCostMicros } from './usage-cost';
import type { StreamDelta } from './stream-delta';
import { CALL_LIMIT_REACHED, isAbortedStream, isCutAnswer, markAborted } from './stream-abort';
import { toResponseFormat, toOpenAIMessages, toOpenAITools, toWireToolFields, applyOptionsToRequest } from './openai-request';
import { ToolNameCodec } from '../providers/tool-name-codec';

// 요청 변환 헬퍼는 openai-request.ts 로 분리 — 기존 import 경로 호환을 위해 re-export.
export { toResponseFormat, toOpenAIMessages, toOpenAITools, applyOptionsToRequest };

const log = createLogger('StreamParser');

type OpenAIChatChunk = {
    choices: Array<{
        delta?: {
            role?: string;
            content?: string;
            /** OpenAI/일부 vLLM 빌드의 reasoning 필드 */
            reasoning?: string;
            /** vLLM 0.21+ Qwen3 reasoning 모델의 thinking 토큰 필드 */
            reasoning_content?: string;
            /** OpenRouter 추론 블록 조각 — 받은 순서대로 이어 붙인 것이 전체(ChatMessage.reasoning_details) */
            reasoning_details?: unknown[];
            tool_calls?: Array<{
                index: number;
                id?: string;
                function?: { name?: string; arguments?: string };
                /** Gemini 3 thought signature 등 불투명 값 — 그대로 보존(ToolCall.extra_content) */
                extra_content?: Record<string, unknown>;
            }>;
        };
        finish_reason?: string | null;
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
};

type OpenAIChatResponse = {
    choices: Array<{
        message: {
            content?: string | null;
            /** OpenAI/일부 vLLM 빌드의 reasoning 필드 */
            reasoning?: string;
            /** vLLM 0.21+ Qwen3 reasoning 모델의 thinking 필드 */
            reasoning_content?: string;
            /** OpenRouter 추론 블록 — 불투명 값 그대로 보존(ChatMessage.reasoning_details) */
            reasoning_details?: unknown[];
            tool_calls?: Array<{
                id: string;
                function: { name: string; arguments: string };
                extra_content?: Record<string, unknown>;
            }>;
        };
        finish_reason?: string | null;
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
};

export async function streamChat(
    openai: OpenAI,
    request: ChatRequest,
    onToken: (token: string, thinking?: string) => void,
    extraBody?: Record<string, unknown>,
    signal?: AbortSignal,
    /**
     * 2026-05-26 Artifacts: 토큰 스트림에서 `<artifact>` 태그를 분리.
     * 제공 시 artifact 본문은 onToken 으로 가지 않고 onArtifact* 콜백으로만 발행.
     * 메시지 content 에는 `[[artifact:id]]` placeholder 만 남음.
     * 미제공 시 기존 동작 그대로 (backward compat).
     */
    artifactCallbacks?: ArtifactStreamCallbacks,
    /**
     * 첫 SSE 청크 수신 시 1회 호출 — "업스트림 생존" 신호.
     * content 토큰 없이 tool_calls delta 만 오는 응답에서도 발화하므로,
     * 호출자의 TTFT fast-fail 타이머 취소용으로 onToken 보다 정확하다.
     * (onToken 은 content/thinking 에만 발화 — tool-call-only 응답에서 fast-fail 이
     * 정상 스트림을 끊던 결함의 수정 지점, 2026-07-04.)
     */
    onActivity?: () => void,
    /** SSE 청크를 받을 때마다 호출 — 호출자의 무응답(청크 간격) 감시용. 본문 없이 도구 호출 인자만 오는 동안에도 발화한다. */
    onChunk?: (delta?: StreamDelta, held?: boolean) => void,
    /** 첫 도구 호출 조각이 왔을 때 1회 호출 — 추론만 이어지는 호출의 상한(chat-service/thinking-cap)이 세기를 멈춘다. */
    onToolCallStart?: () => void,
): Promise<ChatMessage & { metrics?: UsageMetrics; aborted?: true }> {
    // `server::tool` 은 OpenAI 함수 이름 규약 밖 — 이 요청의 wire 에서만 인코딩하고 받은 호출 이름은 되돌린다(로컬·게이트웨이·외부 직결 공통).
    const codec = new ToolNameCodec();
    const wireTools = toWireToolFields(request, codec);
    const responseFormat = toResponseFormat(request.format);
    const requestStartedAt = Date.now();
    const stream = await openai.chat.completions.create({
        model: request.gatewayPrefix ? `${request.gatewayPrefix}/${request.model}` : request.model,
        messages: toOpenAIMessages(request.messages, request.model, { providerId: request.providerId, codec }),
        stream: true,
        stream_options: { include_usage: true },
        ...applyOptionsToRequest(request.options),
        ...wireTools,
        ...(responseFormat && { response_format: responseFormat }),
        ...(extraBody ?? {}),
    } as never, signal ? { signal } : undefined);

    let content = '';
    let thinking = '';
    const toolBuffers = new Map<number, { id: string; name: string; jsonBuffer: string; extra?: Record<string, unknown> }>();
    const reasoningDetails: unknown[] = [];

    // Artifact parser — callbacks 제공 시 token 스트림을 본문/artifact 채널로 분리.
    // parser.onContent → 기존 onToken 으로 위임 (UI 가 즉시 보는 일반 토큰)
    // parser.onArtifactStart → 메시지 본문에 `[[artifact:id]]` placeholder 삽입 + 상위 콜백 발행
    // parser.onArtifactChunk/End → 상위 콜백만 (UI 의 우측 패널)
    const artifactParser: ArtifactStreamParser | null = artifactCallbacks
        ? new ArtifactStreamParser({
            onContent: (delta) => {
                content += delta;
                onToken(delta, undefined);
            },
            onArtifactStart: (info) => {
                const placeholder = `[[artifact:${info.id}]]`;
                content += placeholder;
                onToken(placeholder, undefined);
                artifactCallbacks.onArtifactStart(info);
            },
            onArtifactChunk: artifactCallbacks.onArtifactChunk,
            onArtifactEnd: artifactCallbacks.onArtifactEnd,
        })
        : null;
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    let cachedPromptTokens: number | undefined;
    let costUsdMicros: number | undefined; // 공급자 확정 비용(usage.cost) — 없으면 싣지 않는다
    let finishReason: string | null = null;

    // Streaming-time `</think>` boundary split (vLLM `--reasoning-parser` 미설정 환경 대응).
    //
    // 일부 reasoning chat_template 은 assistant turn 시작 토큰으로 `<think>` 를 *프롬프트에 prepend*
    // 하므로 모델 출력 스트림에는 여는 태그 없이 reasoning 본문 → `</think>` → 답변 순으로
    // 흘러나옴. 서버에 reasoning-parser 가 없으면 이 전체가 `delta.content` 로 도착하여,
    // 후처리 split 만으로는 *이미 UI 에 그려진 reasoning* 을 되돌릴 수 없음.
    //
    // 해결: chat_template_kwargs.enable_thinking 으로 reasoning 기대 여부 판단 후, 기대 시
    // 초기 토큰을 thinking 채널 (`onToken('', x)`) 로 라우팅. `</think>` 경계 발견 시 이후
    // 토큰을 content 채널 (`onToken(x, undefined)`) 로 전환. 부분 태그 탐지를 위해
    // 8바이트(`</think>` 길이) lookback 버퍼 유지 — 청크 경계에서 안전한 분할 보장.
    const kwargs = (extraBody?.chat_template_kwargs ?? {}) as { enable_thinking?: boolean };
    const THINK_CLOSE = '</think>';
    let pendingReasoning = '';
    let inReasoning = kwargs.enable_thinking !== false;
    // 서버가 `--reasoning-parser` 로 reasoning 을 `delta.reasoning_content` 필드로 분리해
    // 보내는 환경인지 여부. 한 번이라도 reasoning 필드를 받으면 true 로 고정되며, 이때
    // `delta.content` 는 이미 reasoning 이 제거된 clean 답변이므로 `<think>` 태그 기반
    // content-splitter(inReasoning)를 비활성화한다. 두 메커니즘은 서버 설정에 따라 상호
    // 배타적이며, 동시 활성 시 답변 content 가 pendingReasoning 으로 흡수→thinking 오분류→
    // recovery 가 reasoning+답변 전체를 content 로 승격하는 누수가 발생한다.
    let usesReasoningField = false;
    /** 본문 채널에서 닫는 추론 태그를 받았는가 */
    let closedByTag = false;

    // 텍스트로 새어나온 툴콜(`<tool_call><function=...>`) 게이트 — vLLM 이 tools 없는 요청에
    // 툴 파서를 적용하지 않아 원문이 content 로 흘러나오는 경우의 안전망. 캡처분은 사용자에게
    // 방출하지 않고, 스트림 종료 시 실제 tool_calls 로 복구한다.
    const pseudoGate = new PseudoToolCallGate();
    /** 게이트를 통과한 텍스트만 아티팩트 파서/사용자 채널로 내보낸다. */
    const pushVisible = (visible: string) => {
        if (!visible) return;
        if (artifactParser) {
            artifactParser.feed(visible);
        } else {
            content += visible;
            onToken(visible, undefined);
        }
    };
    const emitContent = (text: string) => pushVisible(pseudoGate.feed(text));

    let activityFired = false;
    for await (const raw of stream as unknown as AsyncIterable<OpenAIChatChunk>) {
        if (!activityFired) {
            activityFired = true;
            // TTFC(first-chunk) 관측 — fast-fail 진단용. 임계 초과 시에만 warn.
            const ttfcMs = Date.now() - requestStartedAt;
            if (ttfcMs > STREAM_TTFC_WARN_MS) {
                log.warn(`[TTFC] 첫 SSE 청크 ${ttfcMs}ms — model=${request.model} msgs=${request.messages.length} tools=${request.tools?.length ?? 0}`);
            }
            onActivity?.();
        }
        const choice = raw.choices?.[0];
        onChunk?.(choice?.delta, pseudoGate.isCapturing);
        // vLLM 0.21+ 는 reasoning 모델 출력을 `delta.reasoning_content` 로 보냄 (Qwen3).
        // 일부 빌드는 `delta.reasoning` 도 사용 — 두 필드 모두 수신하여 호환.
        // content 블록보다 먼저 처리하여, 같은 청크에 reasoning+content 가 공존해도
        // usesReasoningField 플래그가 content 평가 이전에 세팅되도록 한다.
        const reasoningDelta = choice?.delta?.reasoning ?? choice?.delta?.reasoning_content;
        if (reasoningDelta) {
            usesReasoningField = true;
            thinking += reasoningDelta;
            onToken('', reasoningDelta);
        }
        if (choice?.delta?.content) {
            const incoming = choice.delta.content;
            if (inReasoning && !usesReasoningField) {
                pendingReasoning += incoming;
                const closeIdx = pendingReasoning.indexOf(THINK_CLOSE);
                if (closeIdx >= 0) {
                    const reasoningPart = pendingReasoning.slice(0, closeIdx);
                    const contentPart = pendingReasoning.slice(closeIdx + THINK_CLOSE.length);
                    if (reasoningPart) {
                        thinking += reasoningPart;
                        onToken('', reasoningPart);
                    }
                    inReasoning = false;
                    closedByTag = true;
                    if (contentPart) emitContent(contentPart);
                    pendingReasoning = '';
                } else if (pendingReasoning.length > THINK_CLOSE.length) {
                    // 마지막 THINK_CLOSE.length 바이트는 부분 태그일 수 있어 유보, 나머지만 emit.
                    const safePrefix = pendingReasoning.slice(0, -THINK_CLOSE.length);
                    thinking += safePrefix;
                    onToken('', safePrefix);
                    pendingReasoning = pendingReasoning.slice(-THINK_CLOSE.length);
                }
            } else {
                emitContent(incoming);
            }
        }
        if (Array.isArray(choice?.delta?.reasoning_details)) reasoningDetails.push(...choice.delta.reasoning_details);
        if (choice?.delta?.tool_calls) {
            if (toolBuffers.size === 0 && choice.delta.tool_calls.length > 0) onToolCallStart?.();
            for (const tc of choice.delta.tool_calls) {
                let buf = toolBuffers.get(tc.index);
                if (!buf) {
                    buf = {
                        id: tc.id ?? `call_${tc.index}`,
                        name: tc.function?.name ?? '',
                        jsonBuffer: '',
                    };
                    toolBuffers.set(tc.index, buf);
                }
                if (tc.function?.name && !buf.name) buf.name = tc.function.name;
                if (tc.function?.arguments) buf.jsonBuffer += tc.function.arguments;
                if (tc.extra_content && !buf.extra) buf.extra = tc.extra_content;
            }
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        if (raw.usage) {
            promptTokens = raw.usage.prompt_tokens ?? promptTokens;
            completionTokens = raw.usage.completion_tokens ?? completionTokens;
            cachedPromptTokens = readCachedPromptTokens(raw.usage) ?? cachedPromptTokens;
            costUsdMicros = readUsageCostMicros(raw.usage) ?? costUsdMicros;
        }
    }

    // 스트림 종료 시 reasoning 버퍼 잔존 처리. `</think>` 가 끝까지 안 나타난 경우 —
    // (a) 모델이 reasoning 만 출력하고 답변 미생성 (finish_reason="length"): thinking 채널로 flush
    // (b) chat_template 이 `<think>` 를 prepend 하지 않은 모델인데 enable_thinking 만 true 였던 경우:
    //     실제로는 답변이었음 — 그러나 안전하게 thinking 으로 flush 후 아래 recovery 로직이
    //     content 가 비어있으면 thinking 을 본 답변으로 승격하여 사용자에게 노출.
    if (pendingReasoning) {
        thinking += pendingReasoning;
        onToken('', pendingReasoning);
        pendingReasoning = '';
    }

    // Pseudo tool call 게이트 flush — 유보 꼬리 방출 + 캡처분에서 tool call 복구.
    // (artifact flush 보다 먼저 — 잔여 텍스트가 아티팩트 파서를 거치도록)
    const pseudoFlush = pseudoGate.flush();
    pushVisible(pseudoFlush.emit);
    recoverAgentHermes(pseudoFlush, content, request, codec);
    if (pseudoFlush.unparsedRaw) {
        log.warn('[PseudoToolCall] 텍스트 툴콜 블록 복구 실패 — 본문 노출 차단 후 폐기: '
            + `raw=${pseudoFlush.unparsedRaw.slice(0, 200)}`);
    }

    // Artifact parser flush — 닫는 태그 없이 끝난 partial 도 emit
    artifactParser?.flush();

    const aborted = isAbortedStream(signal, toolBuffers.size + pseudoFlush.toolCalls.length); // 중단 시 부분 tool call 폐기 — stream-abort
    const toolCalls: ChatMessage['tool_calls'] = [];
    for (const buf of aborted ? [] : toolBuffers.values()) {
        // 인자 JSON 절단/불량은 {} 로 강등 + 관측 로그 + 표식(argumentsInvalid) — tool-call-args.
        const { args, invalid } = parseToolCallArguments(buf.jsonBuffer, buf.name);
        // vLLM 발급 id 보존 — agent-loop 다음 턴에서 tool 메시지 tool_call_id 와 일치 필요.
        // extra_content(Gemini 3 thought signature 등)는 다음 턴 재전송용으로 그대로 보존.
        toolCalls.push({ type: 'function', id: buf.id, ...(invalid && { argumentsInvalid: true }), ...(buf.extra && { extra_content: buf.extra }), function: { name: codec.restore(buf.name), arguments: args } });
    }

    // 네이티브 tool_calls 가 하나도 없을 때만 텍스트 툴콜을 승격한다 — 정상 파싱된 호출과
    // 중복 실행되지 않도록. 승격된 호출은 상위 tool loop 에서 실제로 실행된다.
    if (!aborted && toolCalls.length === 0 && pseudoFlush.toolCalls.length > 0) {
        log.warn(`[PseudoToolCall] 텍스트로 새어나온 툴콜 ${pseudoFlush.toolCalls.length}건 복구 — `
            + `tools=${pseudoFlush.toolCalls.map((c) => c.name).join(',')} (요청 tools=${request.tools?.length ?? 0}종)`);
        for (const c of pseudoFlush.toolCalls) {
            toolCalls.push({ type: 'function', id: c.id, function: { name: codec.restore(c.name), arguments: c.args } });
        }
    }

    // Defensive client-side reasoning-tag split (2026-05-19):
    // vLLM 에 `--reasoning-parser` 가 미설정이면 reasoning 모델의 `<think>...</think>`
    // 가 content 로 흘러나옴. 응답 최종 단계에서 분리하여 *저장되는 message* 는 clean 한
    // 본문만 보유 (chat history, 다음 턴 컨텍스트, UI 디스플레이 모두 정상화).
    const reasoningSplit = parseReasoningTags(content);
    if (reasoningSplit.thinking) {
        thinking = thinking ? `${thinking}\n${reasoningSplit.thinking}` : reasoningSplit.thinking;
    }

    // 2026-05-26: 평문 CoT 안전망 (Qwen3.6 등 reasoning 모델이 <think> 태그 없이 영문
    // chain-of-thought 를 평문으로 출력하는 case 대응. vLLM `--reasoning-parser qwen3`
    // flag 가 서버에 없을 때의 클라이언트 측 fallback).
    //
    // 흐름:
    //   1. content 시작에 "Here's a thinking process" 같은 sentinel 매칭 시 CoT 의심
    //   2. 결론 마커 ([Output], Final:, Output: 등) 이후 = 실제 답변
    //   3. 그 앞 = thinking 채널로 라우팅 → frontend 의 🤔 접이식 UI 활용
    //
    // heuristic 이라 false-positive 가능 — sentinel hit 안 되면 변경 없음 (안전).
    const cot = extractCoTFromContent(reasoningSplit.content);
    if (cot.detected) {
        log.info(`[CoT-Extractor] 평문 chain-of-thought 감지 — thinking 채널로 분리 (answer=${cot.answer.length}B, thinking=${cot.thinking.length}B)`);
        // streaming 클라이언트는 이미 raw content 받은 상태. final cleanup 에서 thinking 으로
        // 옮기되, UI 측은 응답 완료 후 cleanedContent path (done 페이로드) 또는 history
        // re-render 시점에 정정. content 채널로 재방송하지 않음 (이미 송신됨).
        thinking = thinking ? `${thinking}\n${cot.thinking}` : cot.thinking;
        // 단, streaming 으로 thinking 채널에 onToken('', x) 보내 frontend 접이식 UI 활성화
        if (cot.thinking) onToken('', cot.thinking);
        // reasoningSplit.content 를 정리된 answer 로 치환 — saveAssistantMessage 와 다음 턴
        // history 가 깨끗한 본문만 보유
        reasoningSplit.content = cot.answer;
    }

    // Reasoning-channel recovery (vLLM 운영자 reasoning-parser 오설정 워크어라운드):
    // 일부 vLLM 빌드는 enable_thinking=false 요청을 받고도 모델 출력 전체를 reasoning
    // 채널로 라우팅하여 content=null 을 반환. 이 경우 reasoning 을 본 답변으로 승격하여
    // 사용자에게 빈 화면이 보이지 않도록 한다. finish_reason="length" 면 절단 안내도 부착.
    // 단 thinking 을 명시 요청했고 서버가 추론을 분리해 보낸 정상 종료 턴은 승격하지 않는다(reasoning-only-recovery).
    // 길이로 끝난 답(상류가 끝냈거나 call-limits 가 끊었다)은 저장된다 — 쓰다 만 추론일 수 있는 글은 본문으로 올리지 않고,
    // 본문에 태그가 남았으면 어디까지 추론인지 확정할 수 없어 본문으로 돌려주지 않는다.
    const outOfLength = finishReason === 'length'
        || (signal?.reason === CALL_LIMIT_REACHED && isCutAnswer(markAborted(aborted, { metrics: { finish_reason: finishReason ?? undefined } })));
    const unfinished = outOfLength && mayBeUnfinishedReasoning({
        enableThinking: kwargs.enable_thinking, serverReasoningField: usesReasoningField, model: request.model, providerId: request.providerId,
        reasoningTag: closedByTag || !!reasoningSplit.thinking || /^\s*<think>/.test(thinking),
    });
    let finalContent = outOfLength && mentionsReasoningTag(content) ? '' : reasoningSplit.content;
    let finalThinking = thinking;
    if (!unfinished && !finalContent && thinking && toolCalls.length === 0 && shouldPromoteReasoningOnly({
        enableThinking: kwargs.enable_thinking, serverReasoningField: usesReasoningField,
        finishReason, model: request.model, thinkingChars: thinking.length, completionTokens,
    })) {
        // 2026-05-26: recovery 분기의 CoT extract 비활성 — false-positive 위험.
        // Qwen3.6 thinking 모드에서 코드 응답이 reasoning_content 로 전체 도착 + content 빈 채로
        // 종료되면, recovery 가 thinking 전체를 사용자에게 노출해야 함 (그것이 실제 답변).
        // CoT extractor 를 여기 적용하면 마지막 한 줄만 추출되어 코드 본문 truncate 됨.
        // (예: BinaryTree 코드가 thinking 안 + content="print(...)" 1줄만 → 응답 사실상 사라짐)
        //
        // 평문 CoT 노출 자체는 vLLM `--reasoning-parser qwen3` flag (서버 측) 가 정공.
        // heuristic 은 final cleanup 단계 (content 가 있을 때) 에만 유지.
        finalContent = thinking;
        finalThinking = '';
        // 스트리밍 클라이언트는 reasoning 델타를 별도 채널(onToken thinking 인자)로 받았기에,
        // content 채널에는 아무것도 보내지 않은 상태. 승격된 답변을 content 채널로 재방송.
        onToken(thinking, undefined);
        if (finishReason === 'length') {
            finalContent += '\n\n' + FALLBACK_REASONING_ONLY_NOTICE;
            onToken('\n\n' + FALLBACK_REASONING_ONLY_NOTICE, undefined);
        }
    }

    // 사후 안전망 — finish_reason='length' = max_tokens 도달로 응답 절단됨.
    // ModelPool 의 proactive routing 이 max_tokens 충분히 확보 못한 신호.
    // (num_predict<=1 은 warmup/probe 의 의도적 1토큰 호출 — 경고 노이즈 제외)
    if (finishReason === 'length' && !(request.options?.num_predict !== undefined && request.options.num_predict <= 1)) {
        log.warn(`[ModelPool] response truncated at max_tokens — model=${request.model} completion_tokens=${completionTokens}`);
    }

    return codec.bindResponse(markAborted(aborted, {
        role: 'assistant' as const,
        content: finalContent,
        ...(finalThinking && { thinking: finalThinking }),
        ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
        ...(reasoningDetails.length > 0 && { reasoning_details: reasoningDetails }),
        metrics: {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            ...(cachedPromptTokens !== undefined && { cached_prompt_tokens: cachedPromptTokens }),
            ...(costUsdMicros !== undefined && { cost_usd_micros: costUsdMicros }),
            ...(finishReason && { finish_reason: finishReason }),
        },
    }));
}

export async function nonStreamChat(
    openai: OpenAI,
    request: ChatRequest,
    extraBody?: Record<string, unknown>,
    signal?: AbortSignal,
): Promise<ChatMessage & { metrics?: UsageMetrics }> {
    const codec = new ToolNameCodec(); // streamChat 과 같은 규칙 — wire 에서만 인코딩, 받은 이름은 되돌린다
    const wireTools = toWireToolFields(request, codec);
    const responseFormat = toResponseFormat(request.format);
    const response = await openai.chat.completions.create({
        model: request.gatewayPrefix ? `${request.gatewayPrefix}/${request.model}` : request.model,
        messages: toOpenAIMessages(request.messages, request.model, { providerId: request.providerId, codec }),
        stream: false,
        ...applyOptionsToRequest(request.options),
        ...wireTools,
        ...(responseFormat && { response_format: responseFormat }),
        ...(extraBody ?? {}),
    } as never, signal ? { signal } : undefined);

    // 200 인데 choices 없음·본문이 문자열(비JSON Content-Type) — 문자열은 파싱, 그래도 없으면 재시도 가능한 502 (nonstream-body)
    const r = coerceChatCompletion<OpenAIChatResponse>(response, request.model);
    const choice0 = r.choices[0];
    const msg = choice0?.message ?? { content: '' };
    const finishReason = choice0?.finish_reason ?? undefined;
    const cachedPromptTokens = readCachedPromptTokens(r.usage);
    const costUsdMicros = readUsageCostMicros(r.usage);
    const toolCalls: ChatMessage['tool_calls'] = (msg.tool_calls ?? []).map((tc) => {
        // 인자 JSON 불량 — {} 강등 + 관측 로그 + 표식 (스트리밍 경로와 동일 원칙)
        const { args, invalid } = parseToolCallArguments(tc.function.arguments, tc.function.name);
        // vLLM 발급 id 보존 — non-stream 응답에서도 동일 원칙.
        return { type: 'function' as const, id: tc.id, ...(invalid && { argumentsInvalid: true as const }), ...(tc.extra_content && { extra_content: tc.extra_content }), function: { name: codec.restore(tc.function.name), arguments: args } };
    });

    // Defensive client-side reasoning-tag split (non-stream 동일 원칙):
    // vLLM `--reasoning-parser` 미설정 시 content 에 섞인 `<think>...</think>` 분리.
    // vLLM 0.21+ reasoning 모델은 `message.reasoning_content` 로도 thinking 전달 — 두 필드 모두 수신.
    const reasoningSplit = parseReasoningTags(msg.content ?? '');
    const serverReasoning = msg.reasoning ?? msg.reasoning_content;
    let combinedThinking = serverReasoning
        ? (reasoningSplit.thinking ? `${serverReasoning}\n${reasoningSplit.thinking}` : serverReasoning)
        : reasoningSplit.thinking;

    // 텍스트로 새어나온 툴콜 안전망 (non-stream 동일 원칙 — streamChat 의 게이트와 같은 계층).
    // CoT 판정 이전에 떼어낸다 — 툴콜 XML 이 평문 CoT 휴리스틱을 교란하지 않도록.
    const pseudoNS = stripPseudoToolCalls(reasoningSplit.content);
    recoverAgentHermes(pseudoNS, pseudoNS.content, request, codec);
    if (pseudoNS.unparsedRaw) {
        log.warn('[PseudoToolCall] non-stream 텍스트 툴콜 복구 실패 — 본문 노출 차단 후 폐기: '
            + `raw=${pseudoNS.unparsedRaw.slice(0, 200)}`);
    }
    reasoningSplit.content = pseudoNS.content;
    if (toolCalls.length === 0 && pseudoNS.toolCalls.length > 0) {
        log.warn(`[PseudoToolCall] non-stream 텍스트 툴콜 ${pseudoNS.toolCalls.length}건 복구 — `
            + `tools=${pseudoNS.toolCalls.map((c) => c.name).join(',')} (요청 tools=${request.tools?.length ?? 0}종)`);
        for (const c of pseudoNS.toolCalls) {
            toolCalls.push({ type: 'function', id: c.id, function: { name: codec.restore(c.name), arguments: c.args } });
        }
    }

    // 2026-05-26: 평문 CoT 안전망 (non-stream 동일 — streamChat 의 동일 원칙).
    const cotNS = extractCoTFromContent(reasoningSplit.content);
    if (cotNS.detected) {
        log.info(`[CoT-Extractor] non-stream 평문 CoT 감지 (answer=${cotNS.answer.length}B, thinking=${cotNS.thinking.length}B)`);
        combinedThinking = combinedThinking ? `${combinedThinking}\n${cotNS.thinking}` : cotNS.thinking;
        reasoningSplit.content = cotNS.answer;
    }

    // Reasoning-channel recovery (non-stream 동일 — streamChat 의 동일 원칙 적용).
    // content 비어있고 reasoning 만 채워진 경우 reasoning 을 본 답변으로 승격(예외 규칙도 streamChat 과 동일).
    const nsEnableThinking = (extraBody?.chat_template_kwargs as { enable_thinking?: boolean } | undefined)?.enable_thinking;
    const nsUnfinished = finishReason === 'length' && mayBeUnfinishedReasoning({
        enableThinking: nsEnableThinking, serverReasoningField: Boolean(serverReasoning), reasoningTag: !!reasoningSplit.thinking, model: request.model, providerId: request.providerId,
    });
    let finalContent = finishReason === 'length' && mentionsReasoningTag(msg.content ?? '') ? '' : reasoningSplit.content;
    let finalThinking = combinedThinking;
    if (!nsUnfinished && !finalContent && combinedThinking && toolCalls.length === 0 && shouldPromoteReasoningOnly({
        enableThinking: nsEnableThinking, serverReasoningField: Boolean(serverReasoning),
        finishReason, model: request.model, thinkingChars: combinedThinking.length, completionTokens: r.usage?.completion_tokens,
    })) {
        finalContent = combinedThinking;
        finalThinking = '';
        if (finishReason === 'length') {
            finalContent += '\n\n' + FALLBACK_REASONING_ONLY_NOTICE;
        }
    }

    // 사후 안전망 (nonStream) — Section 5.6 (num_predict<=1 warmup/probe 노이즈 제외)
    if (finishReason === 'length' && !(request.options?.num_predict !== undefined && request.options.num_predict <= 1)) {
        log.warn(`[ModelPool] response truncated at max_tokens — model=${request.model} completion_tokens=${r.usage?.completion_tokens ?? '?'}`);
    }

    return codec.bindResponse({
        role: 'assistant' as const,
        content: finalContent,
        ...(finalThinking && { thinking: finalThinking }),
        ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
        ...(Array.isArray(msg.reasoning_details) && msg.reasoning_details.length > 0 && { reasoning_details: msg.reasoning_details }),
        metrics: {
            prompt_tokens: r.usage?.prompt_tokens,
            completion_tokens: r.usage?.completion_tokens,
            ...(cachedPromptTokens !== undefined && { cached_prompt_tokens: cachedPromptTokens }),
            ...(costUsdMicros !== undefined && { cost_usd_micros: costUsdMicros }),
            ...(finishReason && { finish_reason: finishReason }),
        },
    });
}
