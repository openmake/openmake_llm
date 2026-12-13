/**
 * OpenAI 호환 스트림 청크 모양 — openai SDK 타입에 없는 provider 확장 필드(추론·불투명 값)까지 포함한다.
 * openai-compat-provider 의 스트림 루프에서 분리(파일 길이 가드).
 *
 * @module providers/openai-compat-stream-chunk
 */
export interface CompatStreamChunk {
    choices: Array<{
        delta?: {
            content?: string;
            /**
             * vLLM `--reasoning-parser` (deepseek_r1, qwen3, granite 등) 활성 시
             * 응답 chunk 에 reasoning 필드가 추가됨. OpenRouter Anthropic extended thinking
             * 응답도 동일 필드명 사용.
             */
            reasoning?: string;
            /** DeepSeek·Qwen 계열 등 외부 OpenAI 호환 provider 의 추론 필드명 */
            reasoning_content?: string;
            /** OpenRouter 추론 블록 조각 — 받은 순서대로 이어 붙여 그대로 보존 */
            reasoning_details?: unknown[];
            tool_calls?: Array<{
                index: number;
                id?: string;
                function?: { name?: string; arguments?: string };
                /** Gemini 3 thought signature 등 불투명 값 — 다음 턴 재전송용으로 그대로 보존 */
                extra_content?: Record<string, unknown>;
            }>;
        };
        /** 상류 종료 사유 원문 — 어댑터 결과의 upstreamFinishReason 으로 싣는다(외부 하네스 P1) */
        finish_reason?: string | null;
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
}
