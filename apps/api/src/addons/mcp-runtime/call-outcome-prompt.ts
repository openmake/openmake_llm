/**
 * 도구 호출의 결과를 알 수 없을 때의 문구 — 프롬프트 파일(인라인 금지). 모델에게 돌아가는 도구 결과 문구다.
 *
 * @module addons/mcp-runtime/call-outcome-prompt
 */

/** 요청을 보낸 뒤 연결이 끊겼다 — 오류 분류기(tool-error-classifier)가 `실행 결과를 확인하지 못했습니다` 로 알아본다 */
export const unknownOutcomeNotice = (tool: string, cause: string): string =>
    `연결이 끊겨 도구의 실행 결과를 확인하지 못했습니다(${tool}: ${cause}). 실제로 실행됐을 수 있으니 결과를 먼저 확인하고, 반영되지 않았을 때만 다시 호출하세요.`;

/** 요청을 보낸 뒤 시간이 다 됐다 — 분류기가 `시간 안에 답이 오지 않아 …` 로 알아본다 */
export const timedOutNotice = (tool: string, cause: string): string =>
    `시간 안에 답이 오지 않아 도구의 실행 결과를 확인하지 못했습니다(${tool}: ${cause}). 실제로 실행됐거나 아직 실행 중일 수 있으니 결과를 먼저 확인하고, 반영되지 않았을 때만 다시 호출하세요.`;
