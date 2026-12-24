/**
 * 아티팩트·보고서를 채팅 안에서 만드는 턴인가 — 도구 계획·배정 안내·위임 확정이 같은 답을 쓴다.
 * 웹소켓 처리부도 읽으므로 서비스 모듈을 불러오지 않는 자리에 둔다.
 *
 * @module services/chat-service/artifact-intent-turn
 */
import { ARTIFACT_INTENT_PATTERNS, REPORT_INTENT_PATTERNS } from '../../config/runtime-limits';
import type { ChatMessageRequest } from '../chat-service-types';

/**
 * PURE: 명시적 아티팩트(또는 보고서) 의도 턴인가 — 사용자 아티팩트 토글 또는 메시지 패턴.
 * 도구 억제(external-tool-plan)와 배정 안내의 위임 절 제외(external-system-prompt)가 공유한다.
 */
export function isArtifactIntentTurn(req: Pick<ChatMessageRequest, 'message' | 'artifactMode'>): boolean {
    const msg = req.message ?? '';
    const wantsReport = REPORT_INTENT_PATTERNS.some((re) => re.test(msg));
    return req.artifactMode === true || wantsReport || ARTIFACT_INTENT_PATTERNS.some((re) => re.test(msg));
}
