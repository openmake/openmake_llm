/**
 * 서버 사전 검색 근거 — 이 요청의 첫 턴 web_search 강제를 서버가 이미 충족했는지 판정한다(검색 실행 보장·중복 방지).
 *
 * 근거는 서버가 이 요청의 말로 검색해 결과 1건 이상을 모델 입력용 블록으로 만들었을 때만 생긴다(buildWebSearchContext).
 * 결과 0건·실패·건너뜀·안전망 문구(결과 없음 안내)는 근거가 아니다. 근거는 요청 객체에만 실리고(세션 캐시·이력에 남지 않는다)
 * 클라이언트 본문에서 받지 않는다 — REST 의 webSearchContext 는 클라이언트가 보낸 글이라 근거가 될 수 없다.
 *
 * 충족(covered)은 셋을 모두 확인했을 때만이다.
 * 1. 첫 턴 강제가 검색 의도에서 왔다(같은 검색 목적 — 통합·계획 도구 강제는 사전 검색으로 대신하지 않는다).
 * 2. 근거가 이 요청의 말에서 나왔다(말 지문 일치 — 다른 요청·말을 바꾼 하위 요청에 붙은 근거는 쓰지 않는다).
 * 3. 실제로 보낼 메시지에 그 블록이 글자 그대로 있다(조립·절단 뒤 빠졌으면 모델은 결과를 보지 못했다).
 *
 * @module tools/web-search/pre-search-evidence
 */
import { createHash } from 'crypto';
import type { ChatMessage } from '../../llm';

export interface PreSearchEvidence {
    /** 검색어를 고른 사용자 말의 지문(앞뒤 공백을 뺀 sha256) */
    messageDigest: string;
    /** 모델 입력에 넣은 검색 결과 블록 그대로 */
    block: string;
    /** 블록에 넣은 결과 수(1 이상) */
    resultCount: number;
}

/** 판정 결과 — covered 만 충족이고 나머지는 충족하지 않은 이유다(관측·시험용) */
export type PreSearchCoverage = 'covered' | 'not-search' | 'none' | 'no-results' | 'other-request' | 'not-delivered';

/** 사용자 말의 지문 — 근거를 만든 말과 강제를 정한 말이 같은지 본다 */
export const preSearchMessageDigest = (message: string): string => createHash('sha256').update((message ?? '').trim()).digest('hex');

/** 서버 사전 검색이 첫 턴 web_search 강제를 이 요청에서 충족했는가 */
export function preSearchCoverage(p: {
    /** 첫 턴 강제가 검색 의도(명시적 검색 요청·사실 꼬리 근거)에서 왔는가 */
    forcedWebSearch: boolean;
    evidence?: PreSearchEvidence;
    /** 강제를 정한 이 요청의 말 */
    message: string;
    /** 첫 턴에 실제로 보낼 메시지(조립·절단 뒤) */
    sent: readonly ChatMessage[];
}): PreSearchCoverage {
    if (!p.forcedWebSearch) return 'not-search';
    const e = p.evidence;
    if (!e) return 'none';
    if (!(e.resultCount > 0) || !e.block.trim()) return 'no-results';
    if (e.messageDigest !== preSearchMessageDigest(p.message)) return 'other-request';
    const delivered = p.sent.some((m) => (m.role === 'system' || m.role === 'user') && typeof m.content === 'string' && m.content.includes(e.block));
    return delivered ? 'covered' : 'not-delivered';
}
