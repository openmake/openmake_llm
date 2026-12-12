/**
 * 채팅 모델 폴백의 도구 결과 문구(하네스 C2) — 앞선 모델이 실행하다 끊긴 부작용 호출을 폴백 모델이 다시 부를 때,
 * 실행하지 않고 도구 결과 자리에 넣는다.
 *
 * @module prompts/chat-model-fallback
 */

/** 결과를 모르는 부작용 호출 — 다시 실행하지 않고 모델이 사용자에게 알리게 한다. */
export function getFallbackUnknownOutcomeNotice(toolName: string): string {
    return `이 도구 호출(${toolName})은 앞선 모델이 실행하던 중 끊겨 결과를 알 수 없습니다. 이미 반영됐을 수 있으니 같은 호출을 반복하지 말고, 지금까지의 정보로 답하면서 이 동작의 결과를 확인하지 못했다고 사용자에게 알리세요.`;
}
