/**
 * 채팅 도구 승인의 오염 문맥(W3 S3 taint) 판정 규칙 — 부모 채팅 도구 루프(`external-tool-batch`)와 채팅에서 띄운 서브에이전트
 * (`agent-task/subagent` — `delegate_expert`·`spawn_agents`)가 **같은 함수** 로 판정한다(한쪽만 고치면 두 경로가 갈라진다).
 *
 * 오염 문맥이어도 taint 로 묻지 않는 페이지 읽기 두 가지:
 *  ① 사용자가 이 메시지에 적은 주소(그 아래 페이지)를 읽는다(#2293, `CHAT_TOOL_APPROVAL.USER_URL_READ_TOOLS`).
 *  ② 이 답변에서 **오염 전에 고른 검색어** 의 결과 주소와 정확히 같은 주소를 읽는다(#2298, `CHAT_TOOL_APPROVAL.SEARCH_RESULT_READ_TOOLS`).
 * 서브에이전트에서 ①의 "사용자가 적은 주소" 는 **부모 턴의 사용자 원문** 이다 — 부모 모델이 서브에게 써 준 과제 글은 오염된 모델이 쓸 수 있어 근거가 아니다.
 * ②의 근거는 부모가 오염 전에 모은 결과 주소(서브를 띄울 때의 사본)와 서브 자신이 **오염되지 않은 배치에서** 한 검색의 결과다 —
 * 부모가 오염된 뒤 띄운 서브는 처음부터 오염이라 자신의 검색은 근거가 되지 않는다.
 *
 * 설정은 매 호출 `CHAT_TOOL_APPROVAL` 에서 읽는다(시험이 같은 객체의 값을 바꾼다).
 *
 * @module services/chat-service/chat-taint-rules
 */
import { CHAT_TOOL_APPROVAL } from '../../config/chat-approval';
import { exactUrlKey, isWithinMessageUrls } from '../../config/message-urls';

/** 완화의 근거 — 사용자가 이 메시지에 쓴 원문과, 이 답변에서 오염 전에 고른 검색어의 결과 주소(`exactUrlKey`). */
export interface TaintRuleContext {
    /** 사용자가 이 메시지에 쓴 글 — 스킬 명령이 펼친 글이 아니라 원문. 서브에이전트는 부모 턴의 원문. */
    said: string;
    searchResultUrls: ReadonlySet<string>;
}

/** PURE: 페이지 읽기 도구의 `url` 인자(문자열이 아니면 null) */
function urlArg(args: Record<string, unknown> | undefined): string | null {
    const url = args?.url;
    return typeof url === 'string' ? url : null;
}

/**
 * PURE: 사용자가 이 메시지에 적은 주소(그 아래 페이지)를 읽는 페이지 읽기 호출인가 — 외부 내용을 보고 새로 고른 곳이 아니라
 * 오염 문맥이어도 taint 로 묻지 않는다(설치의 isNewInstallPlace 와 같은 생각). 범위는 `isWithinMessageUrls`.
 */
export function readsUserGivenUrl(name: string, args: Record<string, unknown> | undefined, said: string): boolean {
    if (!CHAT_TOOL_APPROVAL.USER_URL_READ_TOOLS.has(name)) return false;
    const url = urlArg(args);
    return url !== null && isWithinMessageUrls(said, url);
}

/**
 * PURE: 이 답변에서 오염 전에 고른 검색어의 결과 주소와 **정확히 같은 주소** 를 읽는 페이지 읽기 호출인가 — 주소를 provider 가 정했으니
 * 외부 내용이 새 데이터를 실어 보낼 수 없어 오염 문맥이어도 taint 로 묻지 않는다. 쿼리·경로가 다르면 다른 주소다(`exactUrlKey`).
 */
export function readsSearchResultUrl(name: string, args: Record<string, unknown> | undefined, searchResultUrls: ReadonlySet<string>): boolean {
    if (!CHAT_TOOL_APPROVAL.SEARCH_RESULT_READ_TOOLS.has(name)) return false;
    const url = urlArg(args);
    const key = url === null ? null : exactUrlKey(url);
    return key !== null && searchResultUrls.has(key);
}

/**
 * PURE: 오염 문맥이어도 이 호출에 taint 판정을 적용하는가 — 읽기성 조회 예외(`TAINT_EXEMPT_TOOLS`)와 위 두 페이지 읽기는 적용하지 않는다.
 * 호출부는 오염 여부(`tainted`)·`TAINT_ENABLED` 와 함께 쓴다. 도구 자체의 등급이 정책상 승인 대상이면(정책 all) 이 값과 무관하게 묻는다.
 */
export function taintApplies(name: string, args: Record<string, unknown> | undefined, ctx: TaintRuleContext): boolean {
    return !CHAT_TOOL_APPROVAL.TAINT_EXEMPT_TOOLS.has(name)
        && !readsUserGivenUrl(name, args, ctx.said)
        && !readsSearchResultUrl(name, args, ctx.searchResultUrls);
}

/**
 * 검색 provider 가 돌려준 결과 주소를 이 답변의 근거 주소로 남긴다 — 호출부는 **오염 전에 고른 검색어** 의 결과만 넘긴다(검색 도구는
 * 배치가 시작할 때 오염되지 않았을 때만, 사전 주입 검색·오케스트레이터 검색은 external-provider). 읽은 페이지가 등록한 출처
 * (`readPage` — 리디렉션 끝 주소)는 provider 가 준 결과가 아니라 넣지 않는다.
 */
export function noteSearchResultUrls(target: { searchResultUrls: Set<string> }, sources: Iterable<{ url: string; readPage?: boolean }>): void {
    for (const s of sources) {
        const key = s.readPage === true ? null : exactUrlKey(s.url);
        if (key !== null) target.searchResultUrls.add(key);
    }
}
