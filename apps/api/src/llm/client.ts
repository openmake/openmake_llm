import { guardedProviderFetch } from './execution-policy';
/**
 * ============================================================
 * LLMClient — vLLM/LiteLLM OpenAI-compatible thin wrapper
 * ============================================================
 *
 * 기존 LLMClient 외부 시그니처를 유지하면서 내부는 OpenAI Node SDK
 * 호출로 위임합니다 — 호출자 100+ 곳의 변경 최소화가 목표입니다.
 *
 * 위임 원칙:
 *   - chat()       → /v1/chat/completions (SSE 스트림)
 *   - generate()   → chat() 으로 위임 (vLLM /v1/completions 보다 안정적)
 *   - embed()      → /v1/embeddings
 *   - listModels() → /v1/models
 *   - isAvailable()→ /v1/models 호출 성공 여부
 *   - showModel — vLLM 미지원, 호환을 위해 빈 응답
 *   - webSearch/webFetch — MCP 도구 어댑터 위임
 *
 * @module llm/client
 */
import OpenAI, { APIConnectionError } from 'openai';
import { llmFetch } from './llm-fetch';
import { GATEWAY_NO_RETRY_HEADERS } from './gateway-headers';
import { getConfig } from '../config';
import { createLogger } from '../utils/logger';
import { withSpan } from '../observability/otel';
import { getApiUsageTracker } from './usage-tracker';
import { recordLlmCost } from '../services/cost/cost-ledger-service';
import { classifyLlmError, recordLlmRequestMetric, type LlmRequestClass } from './request-metrics';
import { reserveUserQuota, settleUserQuota, type QuotaReservation } from './user-quota';
import { streamChat, nonStreamChat } from './stream-parser';
import { isCutAnswer } from './stream-abort';
import { defaultStallLimits, withStallWatch, type StreamStallLimits } from './stream-stall';
import { createStreamTally } from './stream-tally';
import { ProviderError } from '../providers/provider-errors';
import { createCallLimiter, endedByLimit, noAnswerInTime, withOutputCap } from './call-limits';
import { deltaParts } from './stream-delta';
import { buildExtraBody } from './reasoning-adapter';
import { buildSchedulingFields, mergeExtraBody } from './scheduling-fields';
import { applyLocalSamplingPreset } from './sampling-preset';
import { applyLocalToolStrict } from './tool-strict';
import { selectModelByCapacityExact, estimateMessageTokens, estimateTokens } from './model-pool';
import { QUOTA_RESERVE } from '../config/runtime-limits';
import { MODEL_POOL_CONFIG, knownContext } from '../config/model-pool';
import { throttleExternalClient } from './external-throttle';
import {
    webSearch as webSearchAdapter,
    webFetch as webFetchAdapter,
} from './web-search-adapter';
import type {
    LLMConfig,
    ChatMessage,
    ChatRequest,
    ModelOptions,
    ThinkOption,
    FormatOption,
    ToolDefinition,
    UsageMetrics,
    ListModelsResponse,
    ShowModelResponse,
    WebSearchResponse,
    WebFetchResponse,
} from './types';

const logger = createLogger('LLMClient');

export class LLMClient {
    private openai: OpenAI;
    private config: LLMConfig;
    /**
     * 스트리밍 chat 이 SSE 청크마다 advancedOptions.onChunk 를 부르는가 — 호출자의 무응답 감시(에이전트 도구 턴)가 이 신호에 기대도 되는지.
     * chat 을 덮어써 이 신호를 주지 않는 어댑터는 false 로 덮는다(신호 없이 감시를 걸면 정상 응답도 첫 청크 기한에 끊긴다).
     */
    readonly reportsStreamChunks: boolean = true;

    constructor(config: Partial<LLMConfig> = {}) {
        const cfg = getConfig();
        this.config = {
            baseUrl: cfg.llmBaseUrl,
            apiKey: cfg.llmApiKey,
            model: cfg.llmDefaultModel,
            timeout: cfg.llmTimeout,
            ...config,
        };
        const { gateway, apiKey, providerId, quotaExempt, timeout } = this.config;
        if (gateway && (!quotaExempt || !apiKey || !gateway.masterKey || gateway.modelPrefix !== providerId)) {
            throw new Error('Invalid external role gateway configuration');
        }
        const baseURL = gateway ? gateway.url.replace(/\/+$/, '') + '/v1' : this.config.baseUrl;
        const headers = gateway ? { ...GATEWAY_NO_RETRY_HEADERS, 'x-api-key': apiKey! }
            : quotaExempt ? undefined : GATEWAY_NO_RETRY_HEADERS;
        const transport: typeof fetch = gateway
            ? (input, init) => llmFetch(input, { ...init, redirect: 'error' }) : llmFetch;
        this.openai = new OpenAI({
            baseURL, apiKey: gateway?.masterKey || apiKey || 'sk-no-key', timeout,
            fetch: quotaExempt && apiKey
                ? guardedProviderFetch(transport, (providerId ?? 'external') + ':' + baseURL, apiKey, gateway?.masterKey) : transport,
            ...(gateway ? { maxRetries: 0 } : this.config.maxRetries !== undefined && { maxRetries: this.config.maxRetries }),
            ...(headers && { defaultHeaders: headers }),
        });
        logger.debug(`LLMClient init: via=${gateway ? 'gateway' : quotaExempt ? 'direct' : 'local'} (model=${this.config.model})`);
    }

    get model(): string {
        return this.config.model;
    }

    /** 현재 SDK 요청 타임아웃(ms) — 파생 시 "더 짧게 만들지 않기" 판단에 쓴다. */
    get requestTimeout(): number {
        return this.config.timeout;
    }

    /**
     * 현재 설정(baseUrl/apiKey/model/userId 포함)을 유지한 채 일부만 덮어쓴
     * 파생 클라이언트를 만든다. role 해석된 외부 endpoint 클라이언트에
     * 전용 timeout 만 바꿔 쓰는 용도 (report-generator, review 류) —
     * createClient({ model: client.model }) 재파생은 외부 baseUrl 을 잃는다.
     * createClient 를 거치므로 로컬 파생은 local-llm 슬롯 규칙(#1656)을, 외부 파생(quotaExempt+providerId)은 같은 provider 스로틀을
     * 그대로 따른다 — 에이전트 작업 턴이 이 경로다. 스로틀 프록시에서 불려도 this 는 원본이라 감싸기는 한 겹만 생긴다.
     */
    derive(overrides: Partial<LLMConfig>): LLMClient {
        return createClient({ ...this.config, ...overrides });
    }

    setModel(model: string): void {
        this.config.model = model;
    }

    /**
     * 쿼터 예약(F25 PR-2) — 추정 토큰(입력 추정 + 출력 예약)을 선반영하고 응답 후 실측으로 정산한다.
     * 외부 BYOK provider 는 로컬 vLLM 용량을 쓰지 않으므로 면제(LLMConfig.quotaExempt).
     * per-user enforcement 는 KVStore 기반(멀티프로세스 정합). fail-open/closed 는 QUOTA_FAIL_MODE.
     */
    private async reserveQuota(messages: ChatMessage[], numPredict?: number, clientTools?: ToolDefinition[]): Promise<QuotaReservation | null> {
        if (this.config.quotaExempt) return null;
        const promptEstimate = messages.reduce((n, m) => n + estimateTokens(typeof m.content === 'string' ? m.content : '')
            + (m.tool_calls?.length ? estimateTokens(JSON.stringify(m.tool_calls.map((c) => c.function))) : 0), 0)
            + (clientTools?.length ? estimateTokens(JSON.stringify(clientTools)) : 0);
        // 수가 아닌 값이 섞이면 덧셈이 문자열이 되어 예약이 사라진다
        const outputReserve = typeof numPredict === 'number' && numPredict > 0 ? numPredict : QUOTA_RESERVE.OUTPUT_TOKENS;
        return reserveUserQuota(this.config.userId, promptEstimate + outputReserve, Date.now());
    }

    async chat(
        messages: ChatMessage[],
        options?: ModelOptions,
        onToken?: (token: string, thinking?: string) => void,
        advancedOptions?: {
            think?: ThinkOption;
            format?: FormatOption;
            tools?: ToolDefinition[];
            /** API 클라이언트가 보낸 도구 정의다 — 크기를 클라이언트가 정하므로 사용량 예약의 입력에 넣는다 */
            clientTools?: boolean;
            tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
            keep_alive?: string | number;
            /** OpenAI SDK request cancel — abort 시 upstream HTTP 요청 즉시 종료 (orphan 방지) */
            signal?: AbortSignal;
            /**
             * 첫 SSE 청크 수신 시 1회 호출 (streaming 한정) — 호출자의 TTFT
             * fast-fail 타이머 취소용. tool-call-only 응답에서도 발화한다.
             */
            onActivity?: () => void;
            /** 조용하면 끊는 감시 (streaming 한정) — 주면 켜고, 적지 않은 시한은 기본값을 쓴다. 끊으면 ProviderError(UPSTREAM_TIMEOUT). */
            stall?: Partial<StreamStallLimits>;
            /** 이 호출의 시간 상한(ms) — 적지 않으면 공통 상한(llm/call-limits) */
            maxCallMs?: number;
            /** SSE 청크를 받을 때마다 호출 (streaming 한정) — 호출자의 무응답(청크 간격) 감시용. */
            onChunk?: () => void;
            /** 첫 도구 호출 조각이 왔을 때 1회 호출 (streaming 한정). */
            onToolCallStart?: () => void;
            /** 요청 클래스(F06.2·F04.6) — 셰도우 계측·우선순위 부여 분류. 미지정은 unspecified */
            requestClass?: LlmRequestClass;
            /**
             * local-llm 슬롯(LOCAL_LLM_MAX_CONCURRENT>0) 훅 — 슬롯 Proxy(external-throttle)만 부르고 이 메서드는 읽지 않는다. 한도 0 이면 불리지 않는다.
             * onSlotWait: 슬롯을 기다리기 시작할 때(호출 직후 동기로 1회), onSlotAcquired: 슬롯을 받아 모델을 부르기 직전 1회.
             * 호출자가 그 사이(슬롯 대기)를 첫 청크 감시·호출 상한에서 빼는 데 쓴다(#1656).
             */
            onSlotWait?: () => void;
            onSlotAcquired?: () => void;
            /** 외부 provider 호출 조절(llm/provider-pacer) 대기의 상한 — 넘으면 보내지 않고 ProviderPacedError. 프록시만 읽는다 */
            maxPaceWaitMs?: number;
        },
    ): Promise<ChatMessage & { metrics?: UsageMetrics; aborted?: true; /** 끊긴 답에서 버린 도구 호출 조각 */ droppedToolText?: string }> {
        const reservation = await this.reserveQuota(messages, options?.num_predict, advancedOptions?.clientTools ? advancedOptions.tools : undefined);
        let settledTokens = 0;
        // 셰도우 계측(158) — 첫 청크(본문·추론·도구 호출)까지와 전체 시간
        const startedAt = Date.now();
        let firstChunkAt: number | null = null;
        const markFirstChunk = () => { if (firstChunkAt === null) firstChunkAt = Date.now(); };
        let routedModel = this.config.model;
        const metricBase = () => ({
            model: routedModel,
            providerId: this.config.quotaExempt ? 'external' : 'local-llm',
            requestClass: advancedOptions?.requestClass ?? 'unspecified' as const,
            userId: this.config.userId ?? null,
            costOwner: (this.config.quotaExempt ? 'user' : 'local') as 'user' | 'local',
        });
        try {

        // Model Pool routing — this.config.model 이 pool default 와 같을 때만 자동 선택.
        // 다른 model 로 인스턴스화 됐으면 manual 우회 (사용자 명시 모델 존중).
        const isDefaultModel = !this.config.quotaExempt && this.config.model === MODEL_POOL_CONFIG.defaultModel;
        const poolDecision = isDefaultModel
            ? await selectModelByCapacityExact(messages, { num_predict: options?.num_predict })
            : { model: this.config.model, source: 'manual' as const };

        if (poolDecision.source !== 'manual') {
            const droppedStr = poolDecision.droppedMessages
                ? ` dropped=${poolDecision.droppedMessages}`
                : '';
            logger.info(
                `[ModelPool] routed=${poolDecision.model} source=${poolDecision.source}` +
                ` input=~${poolDecision.inputTokens ?? '?'}${droppedStr}`,
            );
        }

        // 통계 영속화 — fire-and-forget (운영자 모니터링용, audit 패턴).
        // 실패해도 chat 자체는 계속 진행.
        void (async () => {
            try {
                const { getPool } = await import('../data/models/unified-database');
                await getPool().query(
                    `INSERT INTO model_pool_metrics (model, source, input_tokens, dropped_messages)
                     VALUES ($1, $2, $3, $4)`,
                    [
                        poolDecision.model,
                        poolDecision.source,
                        poolDecision.inputTokens ?? null,
                        poolDecision.droppedMessages ?? null,
                    ],
                );
            } catch (err) {
                logger.warn(`[ModelPool] metric INSERT 실패 (continue):`, err);
            }
        })();

        routedModel = poolDecision.model;
        const effectiveMessages = poolDecision.adjustedMessages ?? messages;
        const fitOptions: ModelOptions | undefined = poolDecision.adjustedMaxTokens !== undefined
            ? { ...(options ?? {}), num_predict: poolDecision.adjustedMaxTokens }
            : options;
        // 로컬 모델 샘플링 프리셋 — 호출자가 샘플링을 지정하지 않았을 때만 thinking ON/OFF 권장값을 채운다.
        // 외부 provider 클라이언트(quotaExempt)는 각자 기본값을 쓰므로 건너뛴다.
        // 상한 없이 나가는 호출이 없게 여기서 채운다 — 한도 예약과 입력 맞추기는 위에서 부른 쪽의 값으로 끝났다.
        const effectiveOptions = applyLocalSamplingPreset(
            withOutputCap(fitOptions, {
                external: this.config.quotaExempt === true, contextTokens: knownContext(poolDecision.model),
                inputTokens: () => Math.max(poolDecision.inputTokens ?? 0, estimateMessageTokens(effectiveMessages))
                    + estimateTokens(JSON.stringify([advancedOptions?.tools ?? [], effectiveMessages.flatMap((m) => m.tool_calls ?? [])])),
            }), advancedOptions?.think, { external: this.config.quotaExempt === true, modelId: poolDecision.model },
        );

        const request: ChatRequest = {
            ...(advancedOptions?.requestClass === 'agent_turn' && { recoverAgentHermes: true }),
            model: poolDecision.model,
            messages: effectiveMessages,
            ...(this.config.gateway && { gatewayPrefix: this.config.gateway.modelPrefix }),
            ...(this.config.providerId && { providerId: this.config.providerId }),
            stream: !!onToken,
            options: effectiveOptions,
            ...(advancedOptions?.think !== undefined && { think: advancedOptions.think }),
            ...(advancedOptions?.format && { format: advancedOptions.format }),
            // 빈 배열은 **보내지 않는다** — 업스트림이 400 으로 거절한다(2026-08-03 라이브 실측:
            // "`tools` must not be an empty array. Either provide at least one tool or omit the
            // field entirely."). 호출부가 도구를 전부 걸러낸 경우(자원 상한 도달 시 마무리 턴 등)
            // `[]` 가 그대로 실려 요청 자체가 실패하므로 length 로 판정한다. tool_choice 도 함께
            // 생략 — 도구 없는 요청에 tool_choice 만 남으면 같은 계열의 거절을 부른다.
            ...(advancedOptions?.tools?.length && {
                // 로컬 도구엔 strict 를 채워 vLLM 이 인자 스키마를 디코딩 단계에서 강제하게 한다(외부는 skip).
                tools: applyLocalToolStrict(advancedOptions.tools, { external: this.config.quotaExempt === true, modelId: poolDecision.model }),
                ...(advancedOptions.tool_choice !== undefined && { tool_choice: advancedOptions.tool_choice }),
            }),
        };
        // 실제 라우팅된 모델 기준으로 reasoning_effort 를 정규화한다(모델별 지원값 상이).
        const cfg = getConfig();
        const reasoning = buildExtraBody(advancedOptions?.think, poolDecision.model, this.config.providerId);
        const extraBody = mergeExtraBody(
            this.config.gateway && reasoning?.reasoning_effort
                ? { ...reasoning, allowed_openai_params: ['reasoning_effort'] } : reasoning,
            buildSchedulingFields({
                saltMode: cfg.llmPrefixCacheSaltMode, priorityEnabled: cfg.llmPriorityEnabled,
                external: this.config.quotaExempt === true, userId: this.config.userId,
                requestClass: advancedOptions?.requestClass, saltKey: cfg.apiKeyPepper,
            }),
        );

        const stall = advancedOptions?.stall && {
            ...defaultStallLimits({ external: this.config.quotaExempt === true, inputTokens: estimateMessageTokens(effectiveMessages) }), ...advancedOptions.stall,
        };
        const limiter = createCallLimiter({ model: poolDecision.model, signal: advancedOptions?.signal, maxMs: advancedOptions?.maxCallMs, capSent: effectiveOptions?.num_predict !== undefined });
        const tally = onToken ? createStreamTally({ model: poolDecision.model, requestClass: advancedOptions?.requestClass }) : undefined;
        return withSpan(
            'llm-client',
            'llm.chat',
            async (span) => {
                const received = await (onToken
                    ? withStallWatch(stall, { model: poolDecision.model, signal: limiter.signal }, (signal, touch) => {
                        signal?.addEventListener('abort', limiter.dispose, { once: true }); // 먼저 끝난 까닭 하나만 남긴다
                        return streamChat(
                        this.openai, request, (token, thinking) => { markFirstChunk(); onToken(token, thinking); }, extraBody, signal,
                        undefined, () => { markFirstChunk(); advancedOptions?.onActivity?.(); }, (delta, held) => { touch(); tally?.note(delta, held); limiter.note(deltaParts(delta)); advancedOptions?.onChunk?.(); }, advancedOptions?.onToolCallStart);
                    })
                    : nonStreamChat(this.openai, request, extraBody, limiter.signal)).catch((cause: unknown) => {
                    const err = limiter.end() ? noAnswerInTime(cause) : cause;
                    // 답을 받기 전에 끊은 호출도 답 도중에 끊긴 호출과 같게 적는다. 상류가 번호로 거절했거나 상류에 닿지 못한 것은 끊은 것이 아니다.
                    const stopped = (advancedOptions?.signal?.aborted || (err instanceof ProviderError && err.code === 'UPSTREAM_TIMEOUT')) && typeof (err as { status?: unknown } | null)?.status !== 'number' && !(err instanceof APIConnectionError);
                    tally?.end(stopped ? 'cut' : 'failed');
                    if (stopped) {
                        recordLlmRequestMetric({
                            ...metricBase(), ttftMs: onToken && firstChunkAt !== null ? firstChunkAt - startedAt : null, totalMs: Date.now() - startedAt, finishReason: 'aborted',
                            completionTokens: tally?.tokens() || null,
                        });
                    }
                    throw err;
                });
                const end = limiter.end();
                const result = end && isCutAnswer(received) ? endedByLimit(received, end, limiter.tokens()) : received;
                const cut = isCutAnswer(received);
                tally?.end(cut ? 'cut' : 'complete');
                recordLlmRequestMetric({
                    ...metricBase(),
                    ttftMs: onToken && firstChunkAt !== null ? firstChunkAt - startedAt : null,
                    totalMs: Date.now() - startedAt,
                    promptTokens: result.metrics?.prompt_tokens ?? null,
                    // 끊긴 호출에는 상류의 사용량이 없다 — 받은 글로 어림한다
                    completionTokens: result.metrics?.completion_tokens ?? result.metrics?.estimated_output_tokens ?? ((cut && tally?.tokens()) || null),
                    // 다 오기 전에 끊긴 답은 모델이 끝낸 것과 구별한다
                    finishReason: isCutAnswer(result) ? 'aborted' : result.metrics?.ended_by ?? result.metrics?.finish_reason ?? null,
                });
                const totalTokens =
                    (result.metrics?.prompt_tokens ?? 0) + (result.metrics?.completion_tokens ?? 0);
                if (totalTokens > 0) {
                    // 로컬 사용량 계정: 면제(외부 BYOK)면 로컬 대시보드·쿼터 버킷을 오염시키지
                    // 않도록 건너뛴다. BYOK 귀속(onUsage)은 면제와 무관하게 항상 수행.
                    if (!this.config.quotaExempt) {
                        getApiUsageTracker().record(totalTokens);  // 전역 aggregate (dashboard 관측용)
                        settledTokens = totalTokens;  // per-user 버킷은 finally 의 settle 이 예약분과 정산
                        // 비용 원장(F25) — 로컬 토큰. 단가는 cost_rates/env, 기본 0
                        recordLlmCost({
                            userId: this.config.userId, model: poolDecision.model, external: false,
                            promptTokens: result.metrics?.prompt_tokens ?? 0, completionTokens: result.metrics?.completion_tokens ?? 0,
                            costOwner: 'user', ctx: this.config.costContext,
                        });
                    }
                    try {
                        this.config.onUsage?.({
                            model: poolDecision.model,
                            promptTokens: result.metrics?.prompt_tokens ?? 0,
                            completionTokens: result.metrics?.completion_tokens ?? 0,
                            ...(result.metrics?.cost_usd_micros !== undefined && { costUsdMicros: result.metrics.cost_usd_micros }),
                        });
                    } catch { /* 관측 훅 실패는 호출 결과에 영향 없음 */ }
                }
                span.setAttribute('llm.prompt_tokens', result.metrics?.prompt_tokens ?? 0);
                span.setAttribute('llm.completion_tokens', result.metrics?.completion_tokens ?? 0);
                span.setAttribute('llm.response_chars', (result.content ?? '').length);
                // 컨텍스트 절단을 호출자에게 알린다 — 종전엔 위 로그 한 줄뿐이라 호출자는 대화가 잘린 줄 몰랐다.
                if (poolDecision.droppedMessages) result.metrics = { ...result.metrics, context_dropped_messages: poolDecision.droppedMessages };
                return result;
            },
            {
                attributes: {
                    'llm.model': poolDecision.model,
                    'llm.message_count': effectiveMessages.length,
                    'llm.stream': !!onToken,
                    'llm.has_tools': !!advancedOptions?.tools,
                    'llm.has_format': !!advancedOptions?.format,
                },
            },
        ).finally(() => limiter.dispose());
        } catch (err) {
            recordLlmRequestMetric({
                ...metricBase(),
                ttftMs: firstChunkAt !== null ? firstChunkAt - startedAt : null,
                totalMs: Date.now() - startedAt,
                errorCode: classifyLlmError(err),
            });
            throw err;
        } finally {
            // 예약 정산 — 성공은 실측 토큰, 오류·중단은 0(전액 환불). fail-open.
            void settleUserQuota(reservation, settledTokens);
        }
    }

    /**
     * /api/generate 호환 메서드 — 내부적으로 chat() 으로 위임.
     *
     * vLLM 의 /v1/completions 는 stop sequence 처리 등 미세한 quirks 가 있어
     * 표준화된 /v1/chat/completions 가 안정적입니다. system + user 단일 turn 으로 구성.
     *
     * 주의: 기존 LLMClient.generate() 의 context: number[] 반환은 지원하지 않습니다.
     * (호출자 7곳 검토 결과 context 사용처 없음 — 단일 호출만)
     */
    async generate(
        prompt: string,
        options?: ModelOptions,
        onToken?: (token: string) => void,
        images?: string[],
        advancedOptions?: {
            think?: ThinkOption;
            format?: FormatOption;
            system?: string;
            keep_alive?: string | number;
            /** chat() 와 동일 — fast-fail / warmup timeout 등 caller abort 전달 경로 */
            signal?: AbortSignal;
        },
    ): Promise<{ response: string; metrics?: UsageMetrics }> {
        const messages: ChatMessage[] = [];
        if (advancedOptions?.system) {
            messages.push({ role: 'system', content: advancedOptions.system });
        }
        messages.push({
            role: 'user',
            content: prompt,
            ...(images && images.length > 0 && { images }),
        });
        const result = await this.chat(
            messages,
            options,
            onToken ? (t) => onToken(t) : undefined,
            {
                ...(advancedOptions?.think !== undefined && { think: advancedOptions.think }),
                ...(advancedOptions?.format && { format: advancedOptions.format }),
                ...(advancedOptions?.signal && { signal: advancedOptions.signal }),
            },
        );
        return { response: result.content, metrics: result.metrics };
    }

    async listModels(): Promise<ListModelsResponse> {
        const list = await this.openai.models.list();
        return {
            models: list.data.map((m) => ({
                name: m.id,
                modified_at: '',
                size: 0,
                digest: '',
            })),
        };
    }

    /** vLLM 미지원 — 호환을 위해 빈 응답 반환 */
    async showModel(_model: string, _verbose?: boolean): Promise<ShowModelResponse> {
        return {
            modelfile: '',
            parameters: '',
            template: '',
            details: { parameter_size: '', quantization_level: '' },
            capabilities: ['completion'],
        };
    }

    async isAvailable(): Promise<boolean> {
        try {
            await this.openai.models.list();
            return true;
        } catch {
            return false;
        }
    }

    async webSearch(query: string, maxResults = 5): Promise<WebSearchResponse> {
        return webSearchAdapter(query, maxResults);
    }

    async webFetch(url: string): Promise<WebFetchResponse> {
        return webFetchAdapter(url);
    }
}

/**
 * LLMClient 생성 단일 진입점(derive() 파생도 여기를 거친다). 로컬 클라이언트(외부 provider 표식 quotaExempt 없음 — 채팅 본 루프,
 * 에이전트 작업·서브에이전트 턴(derive), 역할 보조 호출이 여기서 만든다)는 LOCAL_LLM_MAX_CONCURRENT>0 일 때 chat·generate 한 번 동안만
 * local-llm 슬롯을 잡도록 감싼다(#1656). 0(기본)이면 원본 그대로.
 * 외부 클라이언트(quotaExempt + providerId — model-role-resolver 가 만든다)는 여기서 그 provider 스로틀(세마포어·429 백오프·실행 힌트)로
 * 감싼다 — derive() 파생(에이전트 작업 턴·서브에이전트)도 스로틀을 잃지 않게. 감싸는 곳은 여기 한 곳뿐이다
 * (호출부가 다시 감싸면 같은 세마포어를 중첩 acquire 해 동시성 1 provider 에서 교착). providerId 없는 quotaExempt 는 원본 그대로.
 */
export const createClient = (config?: Partial<LLMConfig>): LLMClient => {
    const client = new LLMClient(config);
    if (!config?.quotaExempt) return throttleExternalClient(client, 'local-llm');
    return config.providerId ? throttleExternalClient(client, config.providerId, config.apiKey) : client;
};
