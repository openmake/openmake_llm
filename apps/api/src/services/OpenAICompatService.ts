import { randomBytes } from 'crypto';
import { listAvailableModels } from '../chat/profile-resolver';
import { createLogger } from '../utils/logger';
import { answeredCallsKey, toolQuestionKey, type ChatHistoryEntry, type ToolConversation } from '../chat/tool-conversation';

const logger = createLogger('OpenAICompatService');

/**
 * OpenAI Vision spec 의 content-part 블록.
 *
 * 지원 타입 (vLLM features/multimodal_inputs/ spec 기준):
 *   - text: 일반 텍스트 segment
 *   - image_url: base64 data URI / 외부 URL / file:// URL
 *   - video_url: 비디오 입력 (vLLM 비디오 모델 전용)
 *   - audio_url: 오디오 URL (vLLM 오디오 모델 전용)
 *   - input_audio: base64 인라인 오디오 (OpenAI 호환 형식)
 *
 * 현 default 모델 retired-chat-model(2026-09-02~) 는 vision 을 지원한다(요청당 이미지 8장 상한은
 * llm/prompt-image-cap 이 맞춘다). audio 는 미지원이라 ChatService gating 이 거절한다.
 */
export type OpenAIContentPart =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high'; uuid?: string } }
    | { type: 'video_url'; video_url: { url: string } }
    | { type: 'audio_url'; audio_url: { url: string } }
    | { type: 'input_audio'; input_audio: { data: string; format: string } };

export interface OpenAIMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    /**
     * 텍스트 또는 OpenAI Vision spec 의 content-part 배열.
     * vLLM/LiteLLM 도 이 표준을 지원하므로 외부 클라이언트가 이미지 첨부 시 반드시 배열 형태로 전달.
     */
    content: string | OpenAIContentPart[] | null;
    name?: string;
    tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
    tool_call_id?: string;
}

export interface OpenAIChatCompletionRequest {
    model: string;
    messages: OpenAIMessage[];
    temperature?: number;
    max_tokens?: number;
    top_p?: number;
    stream?: boolean;
    tools?: Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }>;
    tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
    n?: number;
    stop?: string | string[];
    presence_penalty?: number;
    frequency_penalty?: number;
    user?: string;
    /**
     * OpenMake 확장 (비표준): true 면 응답에서 추출된 artifacts 를 visibility='link' 로
     * 공유 뷰어에 발행하고 message.artifacts[].shareUrl 로 반환 (Discord gateway 용).
     */
    publish_artifacts?: boolean;
    /**
     * OpenMake 확장 (비표준): 문서 첨부(base64 원본) — Discord gateway 용.
     * 서버가 텍스트로 추출해 fileContext 로 주입한다. 이미지는 표준 image_url 경로를 쓴다.
     */
    files?: Array<{ name: string; type?: string; size?: number; data: string }>;
}

/** OpenMake 확장 — 응답에서 추출된 artifact (non-stream 전용, message.artifacts). */
export interface OpenAICompatArtifact {
    id: string;
    kind: string;
    title: string;
    language: string | null;
    version: number;
    content: string;
    /** publish_artifacts=true 로 발행된 경우의 공유 뷰어 URL */
    shareUrl?: string;
}

/**
 * OpenMake 확장 — 이번 턴에 모델이 delegate_agent_task 로 위임한 백그라운드 작업 (non-stream 전용, message.agent_tasks).
 * 완료 알림은 WS 이벤트·웹 푸시뿐이라 REST 클라이언트(Discord 봇)는 이 id 로 작업을 조회해 결과를 지켜본다.
 * created = 새로 만듦, duplicate = 같은 목표의 기존 작업을 재사용. 스트리밍 응답에는 싣지 않는다(범위 밖).
 */
export interface OpenAICompatAgentTask {
    id: string;
    goal: string;
    status: 'created' | 'duplicate';
}

interface OpenAIChatCompletionResponse {
    id: string;
    object: 'chat.completion';
    created: number;
    model: string;
    choices: Array<{
        index: number;
        message: { role: 'assistant'; content: string | null; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>; artifacts?: OpenAICompatArtifact[]; /** OpenMake 확장 — 작업 게이트 제안(이 요청은 agent-task 로 처리하는 편이 낫다는 판정 확률) */ task_suggestion?: { p_true: number }; agent_tasks?: OpenAICompatAgentTask[] };
        finish_reason: 'stop' | 'tool_calls' | 'length' | null;
    }>;
    usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    system_fingerprint?: string;
}

interface OpenAIChatCompletionChunk {
    id: string;
    object: 'chat.completion.chunk';
    created: number;
    model: string;
    choices: Array<{
        index: number;
        delta: { role?: string; content?: string; tool_calls?: unknown[]; artifacts?: OpenAICompatArtifact[] };
        finish_reason: string | null;
    }>;
}

interface OpenAIModelListResponse {
    object: 'list';
    data: Array<{
        id: string;
        object: 'model';
        created: number;
        owned_by: string;
    }>;
}

export class OpenAICompatService {
    static generateCompletionId(): string {
        return `chatcmpl-${randomBytes(12).toString('hex')}`;
    }

    /**
     * OpenAI 표준 content (string 또는 content-part 배열) 를 internal 형식으로 normalize.
     *
     * - string: 그대로 text 로 반환, images=[]
     * - array: text 블록만 concat, image_url 블록의 url 을 base64 또는 raw base64 로 추출
     *
     * vLLM/LiteLLM 호환 inbound payload 의 표준 변환 진입점입니다 (2026-05-19 추가).
     */
    private static normalizeContent(
        content: string | OpenAIContentPart[] | null | undefined,
    ): { text: string; images: string[] } {
        if (!content) return { text: '', images: [] };
        if (typeof content === 'string') return { text: content, images: [] };
        const texts: string[] = [];
        const images: string[] = [];
        for (const part of content) {
            if (part.type === 'text') {
                texts.push(part.text);
            } else if (part.type === 'image_url') {
                const url = part.image_url?.url ?? '';
                if (url) {
                    // 내부 images 배열 보관 규칙:
                    //   - `data:image/...;base64,XXX` → base64 부분만 추출 (buildImageDataUrl 이 재첨가)
                    //   - URL(`https://...` 등) → 그대로 보관 (request-handler 유입 단계가 data URL 로 바꾸거나 거부한다)
                    //   - raw base64 → 그대로 보관 (buildImageDataUrl 이 MIME 추론 후 wrapping)
                    const m = url.match(/^data:[^;]+;base64,(.*)$/);
                    images.push(m ? m[1] : url);
                }
            } else {
                // video_url / audio_url / input_audio — 현 default 모델(retired-chat-model)은 이미지만 지원하고
                // video/audio 는 미지원. ChatService 의 gating 이 오디오 첨부 시 400 throw 하므로
                // 여기선 silent drop 대신 warn 로깅으로 운영자가 인지 가능하게.
                // 향후 vision/audio 모델 도입 시 별도 mediaPart 필드로 라우팅 코드 추가 필요.
                logger.warn(`OpenAI content part type '${(part as { type: string }).type}' is not yet routed (only text/image_url currently bridged). Falling back to text-only summary.`);
            }
        }
        return { text: texts.join('\n').trim(), images };
    }

    /** 도구를 스스로 실행하는 클라이언트의 요청인가 — 도구 정의가 있거나 대화에 도구 호출·결과가 들어 있다 */
    static isToolConversation(request: Pick<OpenAIChatCompletionRequest, 'messages' | 'tools'>): boolean {
        return (request.tools?.length ?? 0) > 0
            || request.messages.some((m) => m.role === 'tool' || (m.role === 'assistant' && (m.tool_calls?.length ?? 0) > 0));
    }

    /** 모델에 넘길 생성 설정의 형식 오류. 없으면 null — 출력 상한은 사용량 예약의 기준이라 수가 아닌 값을 받지 않는다 */
    static generationOptionsError(request: OpenAIChatCompletionRequest): string | null {
        const { max_tokens: max, temperature, top_p: topP, stop } = request as unknown as Record<string, unknown>;
        if (max != null && !(Number.isSafeInteger(max) && (max as number) > 0)) return 'max_tokens must be a positive integer';
        if (temperature != null && !Number.isFinite(temperature)) return 'temperature must be a number';
        if (topP != null && !Number.isFinite(topP)) return 'top_p must be a number';
        if (stop != null && typeof stop !== 'string' && !(Array.isArray(stop) && stop.every((s) => typeof s === 'string'))) return 'stop must be a string or an array of strings';
        return null;
    }

    /**
     * 도구 대화 → 내부 형식. 마지막 사용자 글만 `message` 로 꺼내고(슬래시 명령·이미지 검사가 그 글에 적용된다)
     * 나머지는 그 뒤의 도구 차례까지 차례·id·인자 그대로 `history` 에 둔다.
     */
    static convertToolConversation(request: OpenAIChatCompletionRequest): {
        message: string; images: string[]; history: ChatHistoryEntry[]; toolConversation: ToolConversation;
    } {
        const { messages } = request;
        const userAt = messages.map((m) => m.role).lastIndexOf('user');
        const user = this.normalizeContent(userAt >= 0 ? messages[userAt].content : null);
        const questionKey = userAt < 0 ? null : toolQuestionKey(
            messages.slice(0, userAt).filter((m) => m.role === 'user').map((m) => this.normalizeContent(m.content).text),
            messages[userAt].content,
        );
        const options: NonNullable<ToolConversation['options']> = {
            ...(request.temperature != null && { temperature: request.temperature }),
            ...(request.max_tokens != null && { num_predict: request.max_tokens }),
            ...(request.top_p != null && { top_p: request.top_p }),
            ...(request.stop != null && { stop: request.stop }),
        };
        return {
            message: user.text,
            images: user.images,
            history: messages.filter((_, i) => i !== userAt).map((m) => {
                const { text, images } = this.normalizeContent(m.content);
                return {
                    role: m.role,
                    content: text,
                    ...(images.length > 0 && { images }),
                    ...(m.tool_calls?.length && { tool_calls: m.tool_calls }),
                    ...(m.tool_call_id && { tool_call_id: m.tool_call_id }),
                };
            }),
            toolConversation: {
                userAt: userAt >= 0 ? userAt : null,
                questionKey,
                answeredCallsKey: questionKey === null ? null : answeredCallsKey(questionKey, messages.slice(userAt + 1)),
                ...(Object.keys(options).length > 0 && { options }),
            },
        };
    }

    static convertMessages(messages: OpenAIMessage[]): { message: string; history: Array<{ role: string; content: string; images?: string[] }>; images: string[] } {
        if (messages.length === 0) {
            return { message: '', history: [], images: [] };
        }

        const lastUserIndex = [...messages].reverse().findIndex((m) => m.role === 'user');
        const resolvedLastUserIndex = lastUserIndex >= 0 ? messages.length - 1 - lastUserIndex : -1;

        const normalizeHistoryEntry = (m: OpenAIMessage) => {
            const { text, images } = this.normalizeContent(m.content);
            return {
                role: m.role,
                content: text,
                ...(images.length > 0 ? { images } : {}),
            };
        };

        if (resolvedLastUserIndex >= 0) {
            const lastUser = this.normalizeContent(messages[resolvedLastUserIndex].content);
            return {
                message: lastUser.text,
                history: messages.slice(0, resolvedLastUserIndex).map(normalizeHistoryEntry),
                images: lastUser.images,
            };
        }

        const lastFallback = this.normalizeContent(messages[messages.length - 1].content);
        return {
            message: lastFallback.text,
            history: messages.slice(0, -1).map(normalizeHistoryEntry),
            images: lastFallback.images,
        };
    }

    static buildResponse(params: {
        id: string;
        model: string;
        content: string;
        finishReason: 'stop' | 'tool_calls' | 'length';
        promptTokens: number;
        completionTokens: number;
        toolCalls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
        artifacts?: OpenAICompatArtifact[];
        taskSuggestion?: { pTrue: number };
        agentTasks?: OpenAICompatAgentTask[];
    }): OpenAIChatCompletionResponse {
        return {
            id: params.id,
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: params.model,
            choices: [
                {
                    index: 0,
                    message: {
                        role: 'assistant',
                        content: params.content,
                        ...(params.toolCalls && params.toolCalls.length > 0 ? { tool_calls: params.toolCalls } : {}),
                        ...(params.artifacts && params.artifacts.length > 0 ? { artifacts: params.artifacts } : {}),
                        ...(params.taskSuggestion ? { task_suggestion: { p_true: params.taskSuggestion.pTrue } } : {}),
                        ...(params.agentTasks && params.agentTasks.length > 0 ? { agent_tasks: params.agentTasks } : {}),
                    },
                    finish_reason: params.finishReason,
                },
            ],
            usage: {
                prompt_tokens: params.promptTokens,
                completion_tokens: params.completionTokens,
                total_tokens: params.promptTokens + params.completionTokens,
            },
        };
    }

    static buildStreamChunk(params: {
        id: string;
        model: string;
        delta: { role?: string; content?: string; tool_calls?: unknown[]; artifacts?: OpenAICompatArtifact[] };
        finishReason: string | null;
    }): OpenAIChatCompletionChunk {
        return {
            id: params.id,
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: params.model,
            choices: [
                {
                    index: 0,
                    delta: params.delta,
                    finish_reason: params.finishReason,
                },
            ],
        };
    }

    /** 스트리밍 `delta.tool_calls` 항목 — OpenAI 클라이언트는 `index` 로 같은 호출의 조각을 모은다(비스트리밍 응답에는 없다) */
    static toStreamToolCalls<T extends object>(toolCalls: readonly T[]): Array<T & { index: number }> {
        return toolCalls.map((call, index) => ({ index, ...call }));
    }

    static buildDoneEvent(): string {
        return 'data: [DONE]\n\n';
    }

    static estimateTokens(text: string): number {
        const trimmed = text.trim();
        if (!trimmed) {
            return 0;
        }

        const words = trimmed.split(/\s+/).filter(Boolean).length;
        return Math.ceil(words * 1.3);
    }

    static listModels(): OpenAIModelListResponse {
        const now = Math.floor(Date.now() / 1000);
        const models = listAvailableModels();
        return {
            object: 'list',
            data: models.map((model) => ({
                id: model.id,
                object: 'model',
                created: now,
                owned_by: 'openmake',
            })),
        };
    }
}
