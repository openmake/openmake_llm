/**
 * 내장 도구(web_search·web_scrape·agent task)의 결과·기본값 상한 (L2).
 *
 * No-Hardcoding 정책 ④ — 도구 구현에 흩어져 있던 스니펫 길이·결과 수·크롤 깊이 등
 * 튜닝 매직 넘버를 명명 상수로 모은다. 운영 배포별로 조정할 값이 아니라 내부 튜닝 값이므로
 * 평문 리터럴로 둔다(필요 시 env override 를 개별 추가).
 *
 * @module config/addon-tool-limits
 */

/** web_search / fact_check 내장 도구의 출력·결과 상한 */
export const WEB_SEARCH_TOOL_LIMITS = {
    /** web_search MCP 도구 출력(사용자 직접 표시)의 스니펫 요약 길이 */
    SNIPPET_CHARS: 100,
    /**
     * web_search 도구 1회 호출의 결과 수 — 결과마다 이 턴의 출처 번호를 1개씩 받는다(턴 출처 상한 TURN_SOURCES_MAX 의 한 항).
     * performWebSearch 기본값(30)과 같은 값을 명시해 넘긴다 — 15 를 넘으면 모든 provider 병렬 수집(고볼륨) 모드다.
     */
    MAX_RESULTS: 30,
    /** fact_check 도구가 교차검증용으로 수집하는 검색 결과 수 */
    FACT_CHECK_MAX_RESULTS: 5,
    /** SearXNG 기본 provider 요청 최대 결과 수 */
    SEARXNG_MAX_RESULTS: 15,
    /** Wikipedia 검색 API 결과 수 (API 최대치가 아닌 우리 튜닝 캡) */
    WIKIPEDIA_MAX_RESULTS: 5,
    /** Google News RSS 파싱 항목 상한 */
    GOOGLE_NEWS_MAX_ITEMS: 10,
    /**
     * Google News RSS 항목의 원 게시처 주소(`<source url="https://www.yna.co.kr">연합뉴스</source>`) — 1번 그룹.
     * 기사 링크가 news.google.com 중계 주소라 `site:` 범위 판정은 이 주소로 한다(SearchResult.siteUrl).
     */
    GOOGLE_NEWS_SOURCE_URL_ATTR: /<source\b[^>]*\burl="([^"]+)"/i,
    /** DuckDuckGo 관련 주제의 제목 폴백 절단 길이 */
    DDG_TITLE_MAX_CHARS: 80,
} as const;

/** extract_webpage(페이지 읽기 — tools/web-search/page-reader) — 본문 추출·이어 읽기 */
export const PAGE_READER_LIMITS = {
    /**
     * 한 번에 돌려주는 본문 글자 수 — 나머지는 offset 으로 이어 읽는다. 채팅 도구 결과 상한(MAX_TOOL_RESULT_CHARS, 기본 8000)
     * 안에 머리말(출처 번호·제목·주소)·이어 읽기 안내와 함께 들어가야 한다. 종전(정규식 태그 제거·3000자 절단)은 메뉴·광고
     * 글자가 앞을 채워 본문이 거의 남지 않았다. env: PAGE_READER_CHUNK_CHARS.
     */
    CHUNK_CHARS: Number(process.env.PAGE_READER_CHUNK_CHARS) || 6000,
    /** 받는 본문 바이트 상한 — 넘으면 앞부분만 변환한다(거대한 페이지가 메모리·변환 시간을 잡지 않게) */
    MAX_BODY_BYTES: 2 * 1024 * 1024,
    /** 이어 읽기용 변환 결과 보관 — 페이지 수 */
    CACHE_MAX_PAGES: 32,
    /** 이어 읽기용 변환 결과 보관 — 시간(ms). 첫 읽기(offset 0)는 늘 새로 받는다 */
    CACHE_TTL_MS: 10 * 60 * 1000,
    /** 본문으로 보지 않는 응답 종류 접두 — 받으면 읽지 않고 알린다(PDF·이미지 등을 글자로 풀어 쓰레기를 내지 않게) */
    TEXT_CONTENT_TYPES: ['text/', 'application/json', 'application/xml', 'application/xhtml+xml', 'application/rss+xml', 'application/atom+xml', 'application/ld+json'] as readonly string[],
} as const;

/** web_map / web_crawl 도구의 기본 인자 (사용자가 인자를 주지 않을 때) */
export const WEB_SCRAPER_TOOL_DEFAULTS = {
    /** web_map 기본 URL 수집 상한 */
    MAP_URL_LIMIT: 100,
    /** web_crawl 기본 크롤링 페이지 수 */
    CRAWL_PAGE_LIMIT: 10,
    /** web_crawl 기본 크롤링 깊이 */
    CRAWL_MAX_DEPTH: 2,
} as const;

/** list_agent_tasks 도구 목록 크기 상한 */
export const AGENT_TASK_LIST_LIMITS = {
    /** 기본 조회 개수 */
    DEFAULT: 10,
    /** 최대 조회 개수 */
    MAX: 30,
} as const;
