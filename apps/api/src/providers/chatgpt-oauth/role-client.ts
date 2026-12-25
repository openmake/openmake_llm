/**
 * ============================================================
 * ProviderRoleClient — IProvider 를 LLMClient 계약으로 감싼 어댑터
 * ============================================================
 *
 * 역할(role) 실행 경로(model-role-resolver)는 `LLMClient` 를 반환하는 계약이고,
 * 소비처(Agent Task 턴 루프·goal judge·spawn·review·research)가 전부
 * `client.chat()` / `client.derive()` 를 호출한다. 그런데 LLMClient 는
 * `baseUrl + Bearer apiKey` 로 Chat Completions 를 때리는 thin wrapper 라,
 * ChatGPT(OAuth) 처럼 **다른 호출 규약**(OAuth 세션 + Responses API)을 쓰는
 * provider 는 그 경로로 호출할 수 없다.
 *
 * 실제 증상 (2026-07-26 라이브): 역할에 chatgpt 모델을 배정하면 UI 는 "배정됨"
 * 인데 실행 시 Cloudflare `403 <html>` 이 나고 조용히 로컬로 폴백됐다.
 * 즉 배정이 무시되고 있었다.
 *
 * 해결: LLMClient 를 상속해 chat/derive 만 provider dispatch 로 대체한다.
 * 타입 정체성이 유지되므로 소비처는 한 줄도 바뀌지 않는다.
 *
 * @module providers/chatgpt-oauth/role-client
 */
import { LLMClient } from '../../llm';
import { markAborted } from '../../llm/stream-abort';
import type { ChatMessage, ToolDefinition, UsageMetrics } from '../../llm/types';
import type { IProvider } from '../i-provider';
import { ProviderError, PROVIDER_ERROR_HTTP_STATUS } from '../provider-errors';
import { createLogger } from '../../utils/logger';

const logger = createLogger('ProviderRoleClient');

interface ProviderRoleClientOptions {
    provider: IProvider;
    /** provider 내부 모델 id (fullId 의 model 부분) */
    modelId: string;
    /** 토큰 쿼터 enforcement 대상 사용자 (미지정 시 skip) */
    userId?: string;
    /**
     * 사용량 관측 훅 — BYOK 비용 귀속(external_provider_usage)에 쓴다.
     * API 키 provider 는 LLMClient 가 같은 훅을 호출하지만, 이 어댑터는 LLMClient
     * 본체를 우회하므로 여기서 직접 발화해야 기록이 남는다(2026-07-26 누락 확인).
     */
    onUsage?: (u: { model: string; promptTokens: number; completionTokens: number; costUsdMicros?: number }) => void;
}

/**
 * 서브클래스 정의를 **모듈 로드 시점이 아니라 최초 생성 시점**으로 미룬다.
 *
 * 최상위에서 `class X extends LLMClient` 를 평가하면, 이 모듈을 (전이적으로라도)
 * import 하는 모든 코드가 실제 LLMClient 클래스에 의존하게 된다. `../llm` 을
 * 모킹하는 테스트에서 AgentTaskService 를 import 하는 것만으로
 * "Class extends value undefined" 로 죽는다 (2026-07-26 실측: 3개 스위트).
 * 지연 평가하면 import 는 안전하고, 실제 사용 시점에만 실 클래스를 요구한다.
 */
let CachedCtor: (new (opts: ProviderRoleClientOptions) => LLMClient) | undefined;

function getProviderRoleClientCtor(): new (opts: ProviderRoleClientOptions) => LLMClient {
    if (CachedCtor) return CachedCtor;

    class ProviderRoleClientImpl extends LLMClient {
        private readonly provider: IProvider;
        private readonly modelId: string;
        private readonly onUsage?: ProviderRoleClientOptions['onUsage'];
        /** chat 이 advancedOptions.onChunk 를 부르지 않는다 — 호출자의 무응답 감시를 받지 않는다. 무응답은 provider 자체 감시(외부 스트림 기한)가 잡는다. */
        override readonly reportsStreamChunks = false;

        constructor(opts: ProviderRoleClientOptions) {
            // base LLMClient 는 타입 정체성 유지를 위해서만 초기화한다 (호출 경로는 전부 override).
            super({ model: opts.modelId, ...(opts.userId ? { userId: opts.userId } : {}) });
            this.provider = opts.provider;
            this.modelId = opts.modelId;
            if (opts.onUsage) this.onUsage = opts.onUsage;
        }

        /** timeout 등 파생은 provider 계층이 관리 — 동일 인스턴스를 그대로 돌려준다. */
        override derive(): LLMClient {
            return this;
        }

        override async chat(
            messages: ChatMessage[],
            options?: Parameters<LLMClient['chat']>[1],
            onToken?: (token: string, thinking?: string) => void,
            advancedOptions?: Parameters<LLMClient['chat']>[3],
        ): Promise<ChatMessage & { metrics?: UsageMetrics; aborted?: true; droppedToolText?: string }> {
            const onUsage = this.onUsage;
            const tools: ToolDefinition[] | undefined = advancedOptions?.tools;
            try {
                const result = await this.provider.streamChat(
                    {
                        messages,
                        modelId: this.modelId,
                        ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
                        ...(options?.num_predict !== undefined ? { maxTokens: options.num_predict } : {}),
                        ...(tools && tools.length > 0 ? { tools } : {}),
                        ...(advancedOptions?.tool_choice ? { tool_choice: advancedOptions.tool_choice } : {}),
                        ...(advancedOptions?.signal ? { abortSignal: advancedOptions.signal } : {}),
                    },
                    {
                        onToken: (token) => onToken?.(token),
                        onThinking: (thinking) => onToken?.('', thinking),
                    },
                );

                const promptTokens = result.usage?.prompt_tokens ?? 0;
                const completionTokens = result.usage?.completion_tokens ?? 0;
                const totalTokens = promptTokens + completionTokens;
                if (totalTokens > 0) {
                    // 외부 BYOK 는 로컬 토큰 쿼터 면제 (정책: LLMConfig.quotaExempt) —
                    // 검사·로컬 누적은 하지 않고 BYOK 비용 귀속만 수행한다.
                    try {
                        // 공급자 확정 비용(UsageMetrics.cost_usd_micros)이 있으면 원장·사용량 표가 그 값을 쓴다
                        onUsage?.({ model: this.modelId, promptTokens, completionTokens, ...(result.usage?.cost_usd_micros !== undefined && { costUsdMicros: result.usage.cost_usd_micros }) });
                    } catch { /* 관측 훅 실패는 호출 결과에 영향 없음 */ }
                }

                // 끊긴 답은 다른 클라이언트(llm/stream-parser)와 같이 알린다 — 잘린 인자가 {} 로 강등된 호출은 버리고 aborted 를 싣는다
                const aborted = result.finishReason === 'aborted';
                const toolCalls = aborted ? [] : result.toolCalls ?? [];
                if (aborted && result.toolCalls?.length) logger.warn(`role 경로 중단된 답 — 부분 tool call ${result.toolCalls.length}건 폐기`);

                return markAborted(aborted, {
                    role: 'assistant' as const,
                    content: result.content,
                    ...(result.thinking ? { thinking: result.thinking } : {}),
                    ...(toolCalls.length > 0
                        ? {
                            tool_calls: toolCalls.map((tc) => ({
                                id: tc.id,
                                type: 'function' as const,
                                ...(tc.argumentsInvalid && { argumentsInvalid: true as const }),
                                function: {
                                    name: tc.name,
                                    arguments: (tc.args ?? {}) as Record<string, unknown>,
                                },
                            })),
                        }
                        : {}),
                    ...(result.cutToolText && { droppedToolText: result.cutToolText }),
                    // 이 API 에는 끝 이유가 없다 — 길이 상한에 닿은 것과 다 받은 뒤 끊긴 것만 알리고, 정상 종료(stop)는 전처럼 모르는 것으로 둔다
                    metrics: { ...result.usage, ...(result.upstreamFinishReason && { finish_reason: result.upstreamFinishReason }) },
                });
            } catch (err) {
                if (err instanceof ProviderError) {
                    // 역할 경로의 폴백 규약(4xx 면 로컬 1회 강등 — agent-task/role-client.ts)이 `err.status` 를
                    // 보므로 provider 에러에도 같은 신호를 실어준다. 상태표는 REST 와 공유하는
                    // PROVIDER_ERROR_HTTP_STATUS 하나만 쓴다(2026-09-16 전용 표 제거).
                    Object.defineProperty(err, 'status', { value: PROVIDER_ERROR_HTTP_STATUS[err.code], enumerable: false });
                    logger.warn(`role 경로 provider 호출 실패 (${err.code}): ${err.message.slice(0, 120)}`);
                }
                throw err;
            }
        }
    }

    CachedCtor = ProviderRoleClientImpl;
    return CachedCtor;
}

/**
 * role 실행용 LLMClient 어댑터 생성 (provider dispatch).
 * 클래스가 아닌 팩토리인 이유는 위 getProviderRoleClientCtor 주석 참고.
 */
export function createProviderRoleClient(opts: ProviderRoleClientOptions): LLMClient {
    return new (getProviderRoleClientCtor())(opts);
}
