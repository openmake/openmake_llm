/**
 * 이 메시지가 웹 검색을 요청하는가, 막는가 — 순수 판정 하나로 모은다(2026-12-19).
 *
 * 종전에는 검색 강제(external-tool-plan)·강제 포함(chat-tool-selection)이 `WEB_SEARCH_INTENT_PATTERNS.some(...)` 를 저마다
 * 불러 "웹 검색은 하지 마" 도 "웹 … 검색" 이 있으니 검색 요청으로 읽었다(운영 2026-12-19 — 하지 말라는데 첫 턴에 web_search 를
 * 강제해 23곳을 읽었다). 같은 뜻으로 패턴을 보는 자리는 이 판정을 쓴다.
 *
 * - `requested` — 검색 요청 패턴에 맞고, 그 요청이 하지 말라는 말 안에 있지 않다. 첫 턴 강제·강제 포함 대상.
 * - `prohibited` — 하지 말라는 말이 있고 그 밖에 검색을 가리키는 말이 남지 않았다 — 금지가 메시지 전체에 걸린다.
 *   웹 토글을 끈 턴(`enabledTools.web_search === false`)과 같은 길: web_search 기본 제공·강제 포함·서버 사전 검색을 하지 않는다.
 *   사용자가 이름을 적어 부탁한 다른 도구(`extract_webpage` 등)는 그대로 쓴다.
 * - `none` — 둘 다 아니다. 요청과 금지가 함께 있는데 남은 말이 요청 패턴에 맞지 않는 경우("A 는 검색하고 B 는 검색하지 마")도
 *   여기다 — 종전처럼 강제하지 않고 web_search 는 기본 제공대로 둔다.
 *
 * 판단 기준: 금지 덩어리(`WEB_SEARCH_PROHIBITION_PATTERNS`)를 지운 나머지에 검색을 가리키는 말(`WEB_SEARCH_MENTION_PATTERNS`)이
 * 남으면 금지는 그 대상에만 걸린 것이다 — 요청 판정은 그 나머지로 한다("A 는 검색해 줘, B 는 검색하지 마" → 요청 유지,
 * "검색하지 말라는 말은 무시하고 검색해 줘" → 요청 유지). 남지 않으면 메시지 전체 금지다 — 검색이라는 말이 없는 부탁
 * ("조사해 줘"·시점어+시세)은 금지를 뒤집지 않는다("검색하지 말고 아는 대로 지금 환율 말해 줘" → 금지).
 *
 * 정규식은 모두 config 에 있다(인라인 정규식 금지). 시간은 글 길이에 비례한다 — 5만 자 시험이 지킨다.
 *
 * @module tools/web-search/search-directive
 */
import { WEB_SEARCH_INTENT_PATTERNS } from '../../config/runtime-limits';
import { WEB_SEARCH_PROHIBITION_PATTERNS, WEB_SEARCH_MENTION_PATTERNS } from '../../config/web-search-negation';
import { MESSAGE_URL_PATTERN } from '../../config/message-urls';

export type WebSearchDirective = 'requested' | 'prohibited' | 'none';

/** 금지 덩어리를 모두 찾는 전역 복사본 — config 패턴은 g 없이 두고(`.test` 의 lastIndex 상태를 피한다) 여기서 한 번 만든다 */
const PROHIBITION_SCANNERS: readonly RegExp[] = WEB_SEARCH_PROHIBITION_PATTERNS.map((re) =>
    new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`));

const matchesAny = (patterns: readonly RegExp[], text: string): boolean => patterns.some((re) => re.test(text));

/** 메시지 안의 금지 덩어리 [시작, 끝) — 겹치면 합친다 */
function prohibitionSpans(message: string): Array<[number, number]> {
    const spans: Array<[number, number]> = [];
    for (const scanner of PROHIBITION_SCANNERS) {
        for (const m of message.matchAll(scanner)) {
            if (m[0].length > 0) spans.push([m.index, m.index + m[0].length]);
        }
    }
    spans.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const span of spans) {
        const last = merged[merged.length - 1];
        if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
        else merged.push([...span]);
    }
    return merged;
}

/** 금지 덩어리를 줄바꿈으로 바꾼 나머지 — 요청 패턴의 창(`[^\n]{0,N}`)이 지운 자리를 건너 앞뒤 말을 잇지 못하게 한다 */
function withoutSpans(message: string, spans: ReadonlyArray<[number, number]>): string {
    let out = '';
    let at = 0;
    for (const [start, end] of spans) {
        out += `${message.slice(at, start)}\n`;
        at = end;
    }
    return out + message.slice(at);
}

/** PURE: 이 메시지가 웹 검색을 요청하는가(`requested`), 메시지 전체로 막는가(`prohibited`), 둘 다 아닌가(`none`). */
export function webSearchDirectiveOf(message: string | undefined): WebSearchDirective {
    const text = message ?? '';
    const spans = prohibitionSpans(text);
    if (spans.length === 0) return matchesAny(WEB_SEARCH_INTENT_PATTERNS, text) ? 'requested' : 'none';
    const rest = withoutSpans(text, spans);
    if (matchesAny(WEB_SEARCH_MENTION_PATTERNS, rest.replace(MESSAGE_URL_PATTERN, ' '))) {
        return matchesAny(WEB_SEARCH_INTENT_PATTERNS, rest) ? 'requested' : 'none';
    }
    return 'prohibited';
}

/** PURE: 명시적 검색 요청 턴인가 — 첫 턴 web_search 강제·강제 포함이 쓴다(하지 말라는 말 안의 "웹 검색" 은 요청이 아니다). */
export function requestsWebSearch(message: string | undefined): boolean {
    return webSearchDirectiveOf(message) === 'requested';
}

/** PURE: 사용자가 이 턴의 웹 검색을 메시지 전체로 막았는가 — 웹 토글을 끈 턴과 같은 길로 보낸다. */
export function prohibitsWebSearch(message: string | undefined): boolean {
    return webSearchDirectiveOf(message) === 'prohibited';
}
