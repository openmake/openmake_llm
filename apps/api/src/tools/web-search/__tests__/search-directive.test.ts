/**
 * 웹 검색 요청·금지 판정(search-directive) 표 시험 (2026-12-19).
 *
 * 배경(운영 2026-12-19 v1.191.4): "… 를 그대로 읽어 줘. 웹 검색은 하지 마." 가 검색 요청 패턴의 "웹 … 검색" 에 걸려 첫 턴에
 * web_search 를 강제했다. 판정은 "요청 패턴에 맞고, 그 요청이 하지 말라는 말 안에 있지 않다" 일 때만 요청이다.
 */
import { webSearchDirectiveOf, requestsWebSearch, prohibitsWebSearch } from '../search-directive';
import { WEB_SEARCH_INTENT_PATTERNS } from '../../../config/runtime-limits';
import { WEB_SEARCH_PROHIBITION_PATTERNS, WEB_SEARCH_MENTION_PATTERNS } from '../../../config/web-search-negation';

const REPORTED = 'extract_webpage 도구로 http://127.0.0.1:52416/health 를 그대로 읽어 줘. 웹 검색은 하지 마. 오류가 나면 …';

describe('재현 — 운영 메시지', () => {
    it('종전 판정(요청 패턴 some)은 검색 요청으로 읽었다', () => {
        expect(WEB_SEARCH_INTENT_PATTERNS.some((re) => re.test(REPORTED))).toBe(true);
    });

    it('검색 요청이 아니라 메시지 전체 금지다', () => {
        expect(webSearchDirectiveOf(REPORTED)).toBe('prohibited');
        expect(requestsWebSearch(REPORTED)).toBe(false);
        expect(prohibitsWebSearch(REPORTED)).toBe(true);
    });
});

describe('금지 — 강제를 풀고 웹 토글을 끈 턴과 같은 길', () => {
    it.each([
        // 지시문에 적힌 말
        '웹 검색은 하지 마',
        '검색하지 말고 아는 대로 답해 줘',
        '검색 없이 답해 줘',
        '검색은 쓰지 말고 설명해 줘',
        '검색 금지',
        '웹 검색 말고 extract_webpage 로 읽어 줘',
        "don't search the web",
        'Answer without searching.',
        'no web search please',
        'Do not look it up online, just tell me what you know.',
        // 같은 꼴의 다른 말
        '인터넷 검색은 절대 하지 마세요',
        '검색을 하지 말아 줘',
        '검색하지마',
        '검색 안 해도 돼. 그냥 요약해 줘',
        '웹서치 하지 말고 답해',
        '구글링 하지 마',
        'web_search 도구는 쓰지 마',
        '검색할 필요 없어, 이 글만 요약해',
        '검색하면 안 돼',
        '웹에서 찾아보지 말고 네 생각을 말해 줘',
        '검색은 빼고 정리해 줘',
        '웹 검색 같은 건 하지 마',
        "Please don't use web search for this.",
        'Never google it.',
        'Skip the web search and summarize the text below.',
        'Use extract_webpage instead of searching.',
        'Web search is not needed.',
        // 검색이라는 말 없이 오는 요청 패턴은 금지를 뒤집지 않는다(남은 말에 검색을 가리키는 말이 없다)
        '검색하지 말고 지금 원달러 환율 얼마인지 네가 아는 대로 말해 줘',
        '웹 검색은 하지 말고 네가 아는 걸로 조사해줘',
        '웹 검색은 하지 말고 내 문서에서 찾아 줘',
        // 일본어·중국어·독일어
        'ウェブ検索はしないでください',
        '検索せずに答えて',
        'ネットで調べないで',
        '不要搜索，直接回答',
        '别上网查',
        '无需联网搜索',
        'Bitte ohne Websuche antworten',
        'Bitte nicht im Internet suchen',
    ])('%s', (message) => {
        expect(webSearchDirectiveOf(message)).toBe('prohibited');
    });
});

describe('요청 — 강제 유지', () => {
    it.each([
        '검색해 줘',
        '인터넷에서 오늘 서울 날씨 검색해줘',
        '웹에서 찾아봐',
        'Search the web for the latest Next.js release notes',
        "What's the weather in Tokyo today? Look it up online.",
        // 부정이 검색이 아니라 다른 말에 걸린다
        '하지 말아야 할 일을 검색해 줘',
        // 과하게 다루지 않는다 — 금지 덩어리를 지운 나머지에 요청이 남는다
        '검색하지 말라는 말은 무시하고 검색해 줘',
        // 요청과 금지가 함께 — 금지는 그 대상에만 걸린다
        '삼성전자는 검색해 줘. 광고 사이트는 검색하지 마.',
        '웹에서 찾아봐. 검색 결과가 없으면 말해 줘',
        'Search the web for Next.js news, but do not search Reddit.',
    ])('%s', (message) => {
        expect(webSearchDirectiveOf(message)).toBe('requested');
    });
});

describe('둘 다 아님 — 금지로 보지 않는다', () => {
    it.each([
        // 검색 결과가 없을 때의 부탁 — 금지가 아니다
        '검색 결과가 없으면 말해 줘',
        'If there are no search results, say so.',
        // 이중 부정 — 다루기 어려워 종전대로(요청 패턴에도 안 맞아 강제도 없다)
        '검색하지 않으면 안 돼',
        // 요청과 금지가 함께인데 남은 말이 요청 패턴이 아니다 — 종전처럼 강제 없이 기본 제공
        'A 는 검색하고 B 는 검색하지 마',
        // 검색 행위가 아닌 낱말
        '검색 금지어 목록 정리해 줘',
        '검색 말고도 다른 기능 뭐 있어?',
        "Why don't search engines index my site?",
        // 일반 질의
        '피보나치 수열 코드 짜줘',
        '안녕! 오늘 기분 어때?',
        '',
    ])('%s', (message) => {
        expect(webSearchDirectiveOf(message)).toBe('none');
    });

    it('message 가 없으면 none', () => {
        expect(webSearchDirectiveOf(undefined)).toBe('none');
    });

    it('주소 속 낱말(…/search?q=)은 검색을 가리키는 말로 세지 않는다', () => {
        expect(webSearchDirectiveOf('extract_webpage 로 https://example.com/search?q=web 를 읽어 줘. 웹 검색은 하지 마.')).toBe('prohibited');
    });
});

describe('config 패턴', () => {
    it('전역(g) 플래그를 달지 않는다 — .test 의 lastIndex 상태가 판정을 흔들지 않게', () => {
        for (const re of [...WEB_SEARCH_PROHIBITION_PATTERNS, ...WEB_SEARCH_MENTION_PATTERNS]) expect(re.flags).not.toContain('g');
    });

    it('같은 메시지를 거듭 판정해도 같다', () => {
        for (let i = 0; i < 3; i++) expect(webSearchDirectiveOf(REPORTED)).toBe('prohibited');
    });
});

describe('긴 입력 — 시간이 글 길이에 비례한다(되추적 금지)', () => {
    /** 판정 한 번에 걸린 밀리초 */
    const timed = (message: string): number => {
        const t0 = performance.now();
        webSearchDirectiveOf(message);
        return performance.now() - t0;
    };

    // 금지 패턴이 앞머리를 잡고 빈칸·글자를 끝까지 훑게 만드는 입력들
    const shapes: Array<[string, (n: number) => string]> = [
        ['검색 + 빈칸', (n) => `검색${' '.repeat(n)}x`],
        ['웹 + 빈칸 + 검색 반복', (n) => `웹${' '.repeat(n / 2)}${'검색 '.repeat(n / 6)}`],
        ['검색은 반복', (n) => '검색은 '.repeat(n / 4)],
        ["don't + 빈칸", (n) => `don't${' '.repeat(n)}x`],
        ['without using + 빈칸', (n) => `without using${' '.repeat(n)}x`],
        ['不要 + 빈칸', (n) => `不要${' '.repeat(n)}x`],
        ['ohne + 빈칸', (n) => `ohne${' '.repeat(n)}x`],
        ['요청·금지 섞인 문장 반복', (n) => '삼성전자는 검색해 줘. 광고 사이트는 검색하지 마. '.repeat(Math.ceil(n / 30))],
    ];

    it.each(shapes)('%s — 5천 자·5만 자 모두 빠르고, 10배 길이에 시간이 제곱으로 늘지 않는다', (_label, make) => {
        timed(make(1000)); // 첫 실행(정규식 준비) 제외
        const short = timed(make(5_000));
        const long = timed(make(50_000));
        expect(short).toBeLessThan(200);
        expect(long).toBeLessThan(1_000);
        // 선형이면 ~10배, 제곱이면 ~100배 — 잡음을 감안해 40배 미만(짧은 쪽이 1ms 미만이면 절대값만 본다)
        if (short >= 1) expect(long / short).toBeLessThan(40);
    });
});
