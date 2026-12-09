/**
 * 디자인 시스템(Astryx) 아티팩트 턴 판정 — 규칙(말·되돌아볼 이력 수)은 `config/artifact-design-system`.
 *
 * @module chat/artifact-design-system-intent
 */
import {
    ARTIFACT_DESIGN_SYSTEM_HISTORY_LOOKBACK,
    ARTIFACT_DESIGN_SYSTEM_PATTERNS,
} from '../config/artifact-design-system';

const mentions = (text: unknown): boolean =>
    typeof text === 'string' && ARTIFACT_DESIGN_SYSTEM_PATTERNS.some((re) => re.test(text));

/**
 * 이번 메시지나 최근 이력(사용자 말·답변의 아티팩트 코드)이 디자인 시스템을 가리키면 true.
 * 이력은 모델에게 보내는 것(아티팩트 표기를 본문으로 펼친 것)을 받아야 후속 수정 턴을 알아본다.
 */
export function wantsArtifactDesignSystem(
    message: string | undefined,
    history: ReadonlyArray<{ role: string; content: unknown }> | undefined,
    lookback: number = ARTIFACT_DESIGN_SYSTEM_HISTORY_LOOKBACK,
): boolean {
    if (mentions(message)) return true;
    if (!history || lookback <= 0) return false;
    return history.slice(-lookback).some((h) => (h.role === 'user' || h.role === 'assistant') && mentions(h.content));
}
