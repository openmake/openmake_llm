/**
 * ============================================================
 * Web Scraper Config (L2) — UA · 구조화 소스 · 차단우회 정책
 * ============================================================
 * CLAUDE.md No-Hardcoding Policy 에 따라 스크래퍼 정책을 명명 상수로 외부화.
 * utils/web-scraper.ts · utils/web-scraper-handlers.ts · utils/impersonate-fetch.ts 에서 참조.
 *
 * @module config/web-scraper
 */

export const SCRAPER_CONFIG = {
    /**
     * 외부 요청 User-Agent. 봇임을 명시하던 'OpenMakeBot/1.0' 대신 현실적 브라우저 UA 로
     * UA 기반 약한 봇 차단을 통과한다. (TLS fingerprint 차단은 impersonate 경로 담당)
     */
    USER_AGENT: process.env.SCRAPER_USER_AGENT
        || 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',

    /** 구조화 소스 핸들러(YouTube oEmbed · HN Algolia) 사용 (기본 on) */
    STRUCTURED_SOURCE_ENABLED: process.env.SCRAPER_STRUCTURED_ENABLED !== 'false',

    /** RSS 폴백(본문 0일 때) 사용 (기본 on) */
    RSS_FALLBACK_ENABLED: process.env.SCRAPER_RSS_FALLBACK_ENABLED !== 'false',

    /**
     * 차단 우회(curl_cffi TLS 임퍼소네이션) — **기본 OFF**.
     * 운영 활성화: 서버에 `pip install curl_cffi` 후 SCRAPER_IMPERSONATE_ENABLED=true.
     * ToS 회색지대·유지보수 부담이 있어 옵트인.
     */
    IMPERSONATE_ENABLED: process.env.SCRAPER_IMPERSONATE_ENABLED === 'true',

    /** 차단 우회 허용 도메인 화이트리스트 (SSRF·남용 방지 — 명시 소셜 사이트만) */
    IMPERSONATE_WHITELIST: (process.env.SCRAPER_IMPERSONATE_WHITELIST
        || 'reddit.com,www.reddit.com,old.reddit.com,oauth.reddit.com')
        .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),

    /** curl_cffi 임퍼소네이션 브라우저 프로필 (curl_cffi 0.16 지원 목록 기준) */
    IMPERSONATE_TARGET: process.env.SCRAPER_IMPERSONATE_TARGET || 'chrome136',

    /**
     * 봇 챌린지 안내 페이지 판별 제목 패턴 (소문자 부분일치) — fetch/Playwright 가 챌린지
     * 페이지("Just a moment...")를 정상 본문으로 반환하던 갭 차단, 임퍼소네이션 폴백 트리거.
     */
    BOT_CHALLENGE_TITLE_PATTERNS: (process.env.SCRAPER_BOT_CHALLENGE_TITLES
        || 'just a moment,attention required,access denied,verify you are human,verifying you are human,security check')
        .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),

    /** 차단 우회 응답 최대 바이트 (메모리 보호) */
    IMPERSONATE_MAX_BYTES: parseInt(process.env.SCRAPER_IMPERSONATE_MAX_BYTES || '5000000', 10),

    /** 차단 우회 타임아웃 (ms) */
    IMPERSONATE_TIMEOUT_MS: parseInt(process.env.SCRAPER_IMPERSONATE_TIMEOUT_MS || '15000', 10),

    /** Playwright 폴백 브라우저 동시 실행 상한 — 넘치면 이 단계를 건너뛰고 다음 폴백으로 간다 (기본 2) */
    PLAYWRIGHT_MAX_CONCURRENT: parseInt(process.env.SCRAPER_PLAYWRIGHT_MAX_CONCURRENT || '2', 10),

    /** 프록시 예외 목록 — `<-loopback>` 은 루프백 주소도 프록시를 지나게 한다(기본은 직접 연결이라 가드를 비켜 간다) */
    BROWSER_PROXY_BYPASS: '<-loopback>',

    /**
     * 프록시를 비켜 가는 연결을 닫는 실행 인자 — QUIC(UDP), 브라우저 자체 이름 풀이(프록시 주소만 예외),
     * WebRTC 의 직접 UDP(인자 이름이 브라우저 종류마다 다르다 — headless shell 은 `force-` 가 붙은 쪽, Chrome 은 안 붙은 쪽).
     */
    BROWSER_NETWORK_ARGS: [
        '--disable-quic',
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
        '--webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ] as readonly string[],

    /**
     * 받는 본문 상한 — 넘으면 앞부분만 쓴다(기본 2MB, extract_webpage 의 PAGE_READER_LIMITS.MAX_BODY_BYTES 와 같은 값).
     * 렌더링한 HTML 은 글자 수로 센다.
     */
    MAX_BODY_BYTES: parseInt(process.env.SCRAPER_MAX_BODY_BYTES || String(2 * 1024 * 1024), 10),

    /**
     * 구조화 소스(oEmbed·HN 댓글 트리·공유 대화)의 본문 상한 — 잘리면 해석할 수 없어 페이지보다 넉넉히 둔다
     * (기본 5MB, 차단 우회 응답 상한과 같은 값).
     */
    STRUCTURED_MAX_BODY_BYTES: parseInt(process.env.SCRAPER_STRUCTURED_MAX_BODY_BYTES || '5000000', 10),

    /** 보조 요청(구조화 소스·사이트맵·RSS 후보) 하나의 타임아웃 (ms) — 여러 번 이어지므로 본 요청보다 짧다 */
    AUX_FETCH_TIMEOUT_MS: parseInt(process.env.SCRAPER_AUX_FETCH_TIMEOUT_MS || '15000', 10),

    /** 모델이 정할 수 있는 요청 타임아웃 범위 (ms) — 벗어나면 가까운 끝값으로 자른다 */
    REQUEST_TIMEOUT_MIN_MS: 1_000,
    REQUEST_TIMEOUT_MAX_MS: parseInt(process.env.SCRAPER_REQUEST_TIMEOUT_MAX_MS || '60000', 10),

    /** 모델이 정할 수 있는 web_map 의 URL 수, web_crawl 의 페이지 수·깊이의 상한 — 넘으면 이 값으로 자른다 */
    MAP_URLS_MAX: parseInt(process.env.SCRAPER_MAP_URLS_MAX || '1000', 10),
    CRAWL_PAGES_MAX: parseInt(process.env.SCRAPER_CRAWL_PAGES_MAX || '30', 10),
    CRAWL_DEPTH_MAX: parseInt(process.env.SCRAPER_CRAWL_DEPTH_MAX || '5', 10),
    /** 크롤링 한 번의 시간 — 지나면 새 페이지를 시작하지 않고 모은 것을 돌려준다 (ms) */
    CRAWL_TIME_BUDGET_MS: parseInt(process.env.SCRAPER_CRAWL_TIME_BUDGET_MS || '120000', 10),
    /** 크롤링 한 번에 실패해도 되는 페이지 수 — 페이지 수 상한은 읽은 페이지만 세므로 실패는 따로 센다 */
    CRAWL_FAILURES_MAX: parseInt(process.env.SCRAPER_CRAWL_FAILURES_MAX || '10', 10),

    /** python3 실행 경로 (curl_cffi 호출용) */
    PYTHON_BIN: process.env.SCRAPER_PYTHON_BIN || 'python3',

    /** 스크랩 결과 KVStore 캐시 (기본 on) — 동일 URL 반복 fetch 방지 (G1, 2026-08-08) */
    CACHE_ENABLED: process.env.SCRAPER_CACHE_ENABLED !== 'false',

    /** 스크랩 캐시 TTL (ms, 기본 30분) */
    CACHE_TTL_MS: parseInt(process.env.SCRAPER_CACHE_TTL_MS || String(30 * 60 * 1000), 10),

    /** 캐시 저장 상한 (bytes) — 초과 결과는 캐시하지 않음 (redis 메모리 보호) */
    CACHE_MAX_BYTES: parseInt(process.env.SCRAPER_CACHE_MAX_BYTES || '1000000', 10),

    /**
     * URL 정규화 시 제거할 트래킹 쿼리 파라미터 (G4). `*` 종결 항목은 prefix 매칭.
     * fragment(#...) 는 항목과 무관하게 항상 제거된다.
     */
    TRACKING_PARAMS: (process.env.SCRAPER_TRACKING_PARAMS
        || 'utm_*,gclid,fbclid,igshid,mc_cid,mc_eid,ref_src,spm,si,ck_subscriber_id')
        .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
} as const;

/**
 * 브라우저 유사 헤더 세트 (UA + Sec-CH-UA + Accept).
 * safeFetch 의 일반 경로에서 사용해 봇 식별 표면을 줄인다.
 */
export function browserHeaders(): Record<string, string> {
    return {
        'User-Agent': SCRAPER_CONFIG.USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
        'Sec-CH-UA': '"Chromium";v="120", "Not(A:Brand";v="24", "Google Chrome";v="120"',
        'Sec-CH-UA-Mobile': '?0',
        'Sec-CH-UA-Platform': '"macOS"',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'none',
        'Upgrade-Insecure-Requests': '1',
    };
}
