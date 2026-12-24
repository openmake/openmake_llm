/**
 * 크롤러가 끝나는 조건과 외부 글을 훑는 정규식 — 모델이 준 인자나 받은 페이지의 모양 때문에 오래 돌거나 서버를 멈추지 않는다(보안 점검 후속).
 */
import { SCRAPER_CONFIG } from '../../config/web-scraper';
import { MemoryStore } from '../../storage/memory-store';

const mockStore = new MemoryStore();
jest.mock('../../storage', () => ({ ...jest.requireActual('../../storage'), getKeyValueStore: () => mockStore }));
const safeFetch = jest.fn();
jest.mock('../../security/ssrf-guard', () => ({
    ...jest.requireActual('../../security/ssrf-guard'),
    safeFetch: (...args: unknown[]) => safeFetch(...args),
    validateOutboundUrl: jest.fn().mockResolvedValue(undefined),
}));

/** 페이지 읽기의 첫 단계 — jest 에서는 jsdom·브라우저가 대역이라 여기서 페이지를 준다 */
const readPage = jest.fn();
jest.mock('../web-scraper-handlers', () => ({
    resolveStructuredSource: (url: string) => readPage(url), resolveBlockedSource: async () => null, tryRssFallback: async () => null,
}));
jest.mock('playwright-core', () => ({ chromium: { launch: jest.fn().mockRejectedValue(new Error('playwright disabled in test')) } }));

import { crawlSite, mapSiteUrls, pathMatchesGlob } from '../web-scraper';

const SITE = 'https://site.example.com';
const page = (links: string[] = []) => ({ markdown: '본문', title: '제목', links });
/** 시작 페이지에 링크 200개. 나머지 페이지는 respond 가 정한다 */
function site(start: string, respond: (n: number) => Promise<unknown>): void {
    readPage.mockImplementation(async (url: string) => (url.endsWith(start)
        ? page(Array.from({ length: 200 }, (_, i) => `${SITE}${start}/p${i}`)) : respond(readPage.mock.calls.length)));
}

beforeEach(() => { safeFetch.mockReset().mockRejectedValue(new Error('연결 실패')); readPage.mockReset(); });
afterEach(() => jest.restoreAllMocks());

it('시간이 다 되면 새 페이지를 시작하지 않고 모은 것을 돌려준다', async () => {
    let now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    site('/slow', async () => { now += SCRAPER_CONFIG.CRAWL_TIME_BUDGET_MS / 2; return page(); });
    const result = await crawlSite(`${SITE}/slow`, { limit: 10, maxDepth: 1 });
    expect(result.stoppedBy).toBe('time');
    expect(result.pages).toHaveLength(3);
});

it('읽지 못하는 페이지가 많으면 링크를 다 돌지 않고 멈춘다', async () => {
    site('/broken', async (n) => (n % 2 ? page() : null));
    const result = await crawlSite(`${SITE}/broken`, { limit: 100, maxDepth: 1 });
    expect(result.stoppedBy).toBe('failures');
    expect(readPage.mock.calls.length).toBeLessThanOrEqual(SCRAPER_CONFIG.CRAWL_FAILURES_MAX * 2 + 1);
});

it('다 읽었으면 멈춘 까닭이 없다', async () => {
    site('/ok', async () => page());
    const result = await crawlSite(`${SITE}/ok`, { limit: 5, maxDepth: 1 });
    expect(result).toEqual({ pages: expect.any(Array) });
    expect(result.pages).toHaveLength(5);
});

it('닫히지 않은 <loc> 가 이어진 사이트맵도 바로 끝난다', async () => {
    const hostile = `<loc>${SITE}/a</loc><loc><![CDATA[${SITE}/b]]></loc><loc> </loc>${'<loc>'.repeat(300_000)}`;
    safeFetch.mockResolvedValueOnce(new Response(hostile)).mockResolvedValueOnce(new Response(''));
    const started = performance.now();
    expect(await mapSiteUrls(`${SITE}/`)).toEqual([`${SITE}/a`, `${SITE}/b`]);
    expect(performance.now() - started).toBeLessThan(2_000);
});

describe('pathMatchesGlob', () => {
    it.each([
        ['/admin/users', '/admin/*', true],
        ['/ko/admin/users', '/admin/*', true],
        ['/administrator', '/admin/*', false],
        ['/a/draft/x.html', '/a/*.html', true],
        ['/a.html/b', 'b*a', false],
        ['/a+b', 'a+b', true],
        ['/aab', 'a+b', false],
        ['/x', '*', true],
    ])('%s 는 %s 에 %s', (path, glob, expected) => {
        expect(pathMatchesGlob(path, glob)).toBe(expected);
    });

    it('`*` 가 많이 이어져도 바로 끝난다', () => {
        const started = performance.now();
        expect(pathMatchesGlob(`/${'a'.repeat(2_000)}`, `${'*a'.repeat(60)}b`)).toBe(false);
        expect(performance.now() - started).toBeLessThan(200);
    });
});
