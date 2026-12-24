/**
 * ============================================================
 * Web Search Context Builder — 웹검색 → system 주입용 컨텍스트 문자열
 * ============================================================
 *
 * ws-chat-handler 의 pre-chat 웹검색 블록을 공유 헬퍼로 추출. 동일 로직을 여러
 * 경로(WS 채팅, REST /api/chat/structured)가 재사용해 "한 경로만 웹검색이 되고
 * 다른 경로는 안 되는" 분기 누락 버그를 방지한다.
 *
 * 동작(원본과 동일):
 *  1. 시사(current-events) 질의 감지 — 언어별 + 영어 키워드(첨부로 결과물을 만드는 요청은 때를 가리키는 말을 빼고 본다).
 *  2. 사용자가 명시적으로 끄지 않았고 (webSearchEnabled || 시사질의) 이면 검색 수행.
 *  3. 결과를 WEB_SEARCH_INJECTION 캡으로 포맷해 컨텍스트 문자열 생성.
 *  4. 시사질의인데 외부 데이터 0건이면 환각 방지 안전망 문구 주입.
 *
 * 사용자가 준 주소(URL)는 검색어 낱말로 넘기지 않는다(2026-12-05 운영 v1.162.4: "https://forum.cosmos.network 과
 * https://x.com/cosmoshub 를 조사해서 … 최근 1개월 …" 이 주소째 검색어가 되어 네이버 25건이 전부 무관 — 나무위키
 * 논란 문서·주식 글이 출처 1~18 로 저장됐다). 주소를 준 턴은 그 주소를 읽는 턴이라(URL 사전 분석·상시 노출
 * `extract_webpage`) 시사 낱말로 저절로 켜진 사전 검색은 하지 않고, 사용자가 켠 웹 검색(webSearchEnabled)만
 * 주소를 뺀 말로 검색한다. 주소가 없는 메시지의 검색어는 종전과 같다.
 *
 * @module mcp/web-search/build-search-context
 */
import { performWebSearch } from './search-orchestrator';
import { cleanSearchQuery } from './query-cleaner';
import { formatSearchSources, toSourceRefs } from './format-sources';
import type { SearchSourceRef } from './types';
import { ARTIFACT_INTENT_PATTERNS, REPORT_INTENT_PATTERNS, WEB_SEARCH_INJECTION } from '../../config/runtime-limits';
import { hasTaskDelegateIntent } from '@openmake/config';
import { getStaleDataWarning } from '../../config/stale-data-warning';
import {
    CURRENT_EVENTS_KEYWORDS,
    CURRENT_EVENTS_TIME_WORDS,
    WEB_SEARCH_TEMPLATES,
    getLocalizedTemplate,
} from '../../sockets/ws-chat-locales';
import { createLogger } from '../../utils/logger';
import { decideEgress } from '../../config/egress-policy';
import { MESSAGE_URL_PATTERN, URL_STRIPPED_QUERY_MIN_CHARS } from '../../config/message-urls';
import { preSearchMessageDigest, type PreSearchEvidence } from './pre-search-evidence';
import { prohibitsWebSearch } from './search-directive';

const logger = createLogger('WebSearchContext');

/**
 * 사전 검색어 — 사용자가 준 주소는 낱말로 넘기지 않는다. 주소가 없으면 종전 그대로(`cleanSearchQuery(message)`).
 * 주소를 빼고 남은 말이 `URL_STRIPPED_QUERY_MIN_CHARS` 보다 짧으면 undefined(검색하지 않음).
 */
function preSearchQuery(message: string, hasUserUrls: boolean): string | undefined {
    if (!hasUserUrls) return cleanSearchQuery(message);
    const query = cleanSearchQuery(message.replace(MESSAGE_URL_PATTERN, ' '));
    return query.length >= URL_STRIPPED_QUERY_MIN_CHARS ? query : undefined;
}

/** PURE: 결과물(파일·문서·아티팩트·보고서)을 만들어 달라는 말인가 — 채팅이 이미 쓰는 산출물 의도 목록 그대로 */
function asksForDeliverable(message: string): boolean {
    return hasTaskDelegateIntent(message) || [ARTIFACT_INTENT_PATTERNS, REPORT_INTENT_PATTERNS].some((list) => list.some((re) => re.test(message)));
}

interface BuildWebSearchContextResult {
    /** system 채널에 주입할 웹검색 컨텍스트 문자열 (없으면 ''). */
    webSearchContext: string;
    /** 시사 질의로 감지되었는지 여부. */
    isCurrentEventsQuery: boolean;
    /** 주입한 결과의 구조화 출처(F19.4) — 컨텍스트의 [출처 N] 과 같은 번호. 주입이 없으면 빈 배열 */
    sources: SearchSourceRef[];
    /** 사전 검색을 실제로 돌려 응답을 받았는가(결과 0건 포함, 실패 · 건너뜀은 false) — 답의 검색 횟수(D12)에 1회로 센다 */
    searched: boolean;
    /**
     * 첫 턴 web_search 강제를 대신할 수 있는 근거 — 결과 1건 이상을 블록으로 넣었을 때만(결과 0건·실패·건너뜀·안전망 문구는 없음).
     * `searched` 와 다르다: 검색 횟수는 0건도 세지만 근거는 모델이 볼 결과가 있어야 한다(pre-search-evidence)
     */
    evidence?: PreSearchEvidence;
}

/** 사전 검색을 하지 않는 턴의 결과 */
export const NO_PRE_SEARCH: BuildWebSearchContextResult = { webSearchContext: '', isCurrentEventsQuery: false, sources: [], searched: false };

/**
 * 웹검색을 수행하고 LLM 주입용 컨텍스트 문자열을 만든다.
 */
export async function buildWebSearchContext(opts: {
    message: string;
    userLang: string;
    /** 사용자 웹검색 토글 (UI webSearch=true). */
    webSearchEnabled: boolean;
    /** enabledTools.web_search === false 처럼 명시적으로 끈 경우. 메시지로 막은 턴("웹 검색은 하지 마")도 같이 본다(search-directive). */
    explicitlyDisabled?: boolean;
    signal?: AbortSignal;
    /** 원장 귀속 사용자(F25 PR-4) */
    userId?: string;
    /** 이번 메시지에 첨부(파일·이미지)가 있는가 — 첨부로 결과물을 만드는 요청은 때를 가리키는 말만으로 시사 질의가 되지 않는다 */
    hasAttachments?: boolean;
    /** 이 턴에 먼저 붙은 출처 수 — 결과 번호를 그 뒤부터 매긴다(기본 0) */
    numberOffset?: number;
}): Promise<BuildWebSearchContextResult> {
    const { message, userLang, webSearchEnabled, signal, numberOffset = 0 } = opts;
    // 사용자가 이 턴의 웹 검색을 메시지로 막았다 — 웹 토글을 끈 턴과 같다(사전 검색·시사 자동 검색을 하지 않는다, 2026-12-19)
    const userBlockedSearch = prohibitsWebSearch(message);
    if (userBlockedSearch && opts.explicitlyDisabled !== true) logger.info('[WebSearch] 사용자가 이 턴의 웹 검색을 막았다 — 사전 검색 건너뜀');
    const explicitlyDisabled = opts.explicitlyDisabled === true || userBlockedSearch;

    const langKeywords = getLocalizedTemplate(CURRENT_EVENTS_KEYWORDS, userLang);
    const allKeywords = [...langKeywords, ...(CURRENT_EVENTS_KEYWORDS['en'] || [])];
    const lowerMessage = message?.toLowerCase() ?? '';
    // 첨부로 결과물을 만드는 요청의 재료는 첨부다 — "현재·지금·최근" 한 낱말로 무관한 검색을 돌리지 않는다. 뉴스·선거 같은 주제어는 종전대로 본다.
    const timeWordsAlone = opts.hasAttachments === true && asksForDeliverable(message ?? '');
    const isCurrentEventsQuery = allKeywords.some(
        (keyword) => lowerMessage.includes(keyword.toLowerCase()) && !(timeWordsAlone && CURRENT_EVENTS_TIME_WORDS.has(keyword)),
    );

    let webSearchContext = '';
    let sources: SearchSourceRef[] = [];
    let searched = false;
    let evidence: PreSearchEvidence | undefined;

    // 반출 관문(config/egress-policy) — 민감 자료가 든 메시지는 검색어로 밖에 보내지 않는다.
    const internalOnly = !explicitlyDisabled && (webSearchEnabled || isCurrentEventsQuery) && decideEgress({ texts: [message] }).internalOnly;
    if (internalOnly) logger.info('[Egress] 내부 전용 메시지 — 사전 웹 검색 건너뜀');

    // 주소를 준 턴 — 시사 낱말로 저절로 켜진 사전 검색은 하지 않는다(읽을 곳을 사용자가 정했다). 사용자가 켠 웹 검색은
    // 주소를 뺀 말로 돌고, 남은 말이 없으면 하지 않는다. 주소가 없으면 종전 그대로.
    const userUrlCount = message?.match(MESSAGE_URL_PATTERN)?.length ?? 0;
    const searchWanted = !explicitlyDisabled && !internalOnly && (webSearchEnabled || isCurrentEventsQuery);
    const searchQuery = searchWanted && (userUrlCount === 0 || webSearchEnabled)
        ? preSearchQuery(message, userUrlCount > 0)
        : undefined;
    const skippedForUserUrls = searchWanted && searchQuery === undefined;
    if (skippedForUserUrls) logger.info(`[WebSearch] 주소를 준 턴(${userUrlCount}개) — 사전 검색 건너뜀`);

    if (searchQuery !== undefined) {
        try {
            const searchResults = await performWebSearch(searchQuery, {
                maxResults: WEB_SEARCH_INJECTION.COLLECT_MAX_RESULTS,
                language: userLang,
                preferRecent: isCurrentEventsQuery,
                signal,
                costUserId: opts.userId,
            });
            searched = true;
            if (searchResults.length > 0) {
                const tpl = getLocalizedTemplate(WEB_SEARCH_TEMPLATES, userLang);
                const body = formatSearchSources(searchResults, {
                    maxResults: WEB_SEARCH_INJECTION.MAX_RESULTS,
                    maxSnippetChars: WEB_SEARCH_INJECTION.MAX_SNIPPET_CHARS,
                    labeled: true,
                    sourceWord: tpl.sourceLabel,
                    contentWord: tpl.contentLabel,
                    separator: '\n',
                    numberOffset,
                });
                webSearchContext = `\n\n## 🔍 ${tpl.header} (${new Date().toLocaleDateString(tpl.locale)} )\n` +
                    `${tpl.instruction}\n\n${body}\n`;
                sources = toSourceRefs(searchResults, { maxResults: WEB_SEARCH_INJECTION.MAX_RESULTS, maxSnippetChars: WEB_SEARCH_INJECTION.MAX_SNIPPET_CHARS, numberOffset });
                if (sources.length > 0) evidence = { messageDigest: preSearchMessageDigest(message), block: webSearchContext, resultCount: sources.length };
            }
        } catch (e) {
            // 클라이언트 중단(abort)은 삼키지 않고 전파 — 이미 끊긴 signal 로 LLM 을 호출해
            // 헛된 upstream 요청·spurious 500 을 내는 것을 막는다. (호출부가 깔끔히 취소 처리)
            if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
            logger.error('웹 검색 실패:', e);
        }
    }

    // 시사 질의인데 외부 데이터를 얻지 못한 경우 환각 방지 안전망 주입.
    // 주소 때문에 사전 검색을 하지 않은 턴은 그 페이지가 근거다(URL 사전 분석 본문·실패 안내) — "웹 검색 결과가 없다·켜 달라"
    // 는 안내를 붙이지 않는다. 사용자가 끈 검색·반출 관문으로 막힌 검색은 종전대로 안내한다.
    // 메시지로 검색을 막은 턴도 주소를 줬으면 그 페이지가 근거다 — 종전(주소 턴)처럼 안내를 붙이지 않는다.
    const pageIsGround = skippedForUserUrls || (userBlockedSearch && userUrlCount > 0);
    if (isCurrentEventsQuery && !webSearchContext && !pageIsGround) {
        const warning = getStaleDataWarning(userLang);
        webSearchContext = `\n\n## ⚠️ ${warning.header}\n${warning.instruction}\n`;
    }

    return { webSearchContext, isCurrentEventsQuery, sources, searched, ...(evidence ? { evidence } : {}) };
}
