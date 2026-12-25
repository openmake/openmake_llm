/**
 * ============================================================
 * llm/ — vLLM/LiteLLM client public API
 * ============================================================
 *
 * canonical 이름(`LLMClient`)만 노출.
 *
 * @module llm
 */
export { LLMClient, createClient } from './client';

/** 스트림으로 받은 답이 도중에 끊겼는지 — chat 이 돌려주는 `aborted` 를 읽는 방법이라 클라이언트와 함께 내놓는다 */
export { isCutAnswer, rejectCutAnswer } from './stream-abort';

export * from './types';

// (레거시 runAgentLoop/agent-loop.ts 는 2026-07-18 strategy 계층 폐기 2단계로 삭제 —
//  도구 호출 루프는 chat-service/external-provider 가 담당.)

export { getApiUsageTracker } from './usage-tracker';

// (구 호환 stub getApiKeyManager / getConnectionPool 은 제거됨 —
//  LiteLLM 단일 master key 운영 + OpenAI SDK 자체 connection 관리.)
