/**
 * 스크래퍼 요청의 크기·시간 상한 — 큰 본문을 끝까지 받지 않고, 모든 요청이 취소 신호를 단다.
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
jest.mock('playwright-core', () => ({
    chromium: { launch: jest.fn().mockRejectedValue(new Error('playwright disabled in test')) },
}));

import { mapSiteUrls, scrapePage } from '../web-scraper';
import { resolveStructuredSource, tryRssFallback } from '../web-scraper-handlers';

const CHUNK_BYTES = 64 * 1024;
/** 상한의 세 배까지 내보내는 본문 — 상한이 없으면 전부 받는다 */
const TOTAL_CHUNKS = Math.ceil((SCRAPER_CONFIG.STRUCTURED_MAX_BODY_BYTES * 3) / CHUNK_BYTES);

/** 앞부분 `head` 뒤로 공백을 계속 보내는 응답. 실제로 꺼내 간 바이트를 센다. */
function hugeResponse(head: string, contentType: string): { response: Response; pulled: () => number } {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            if (sent >= TOTAL_CHUNKS) return controller.close();
            const chunk = Buffer.alloc(CHUNK_BYTES, 0x20);
            if (sent === 0) chunk.write(head);
            sent += 1;
            controller.enqueue(new Uint8Array(chunk));
        },
    }, { highWaterMark: 0 });
    return {
        response: new Response(body, { headers: { 'content-type': contentType } }),
        pulled: () => sent * CHUNK_BYTES,
    };
}

function signals(): Array<AbortSignal | undefined> {
    return safeFetch.mock.calls.map((call) => (call[1] as RequestInit | undefined)?.signal ?? undefined);
}

beforeEach(() => safeFetch.mockReset());

it('web_scrape 본 요청은 상한까지만 받는다', async () => {
    // 시험 환경의 jsdom 은 대역이라 변환은 실패한다 — 본문을 얼마나 받았는지만 본다
    const huge = hugeResponse('<p>앞부분 본문</p>', 'text/html');
    safeFetch.mockResolvedValueOnce(huge.response).mockResolvedValue(new Response('', { status: 404 }));
    await scrapePage('https://big.example.com/', { onlyMainContent: false }).catch(() => undefined);
    expect(huge.pulled()).toBeGreaterThan(0);
    expect(huge.pulled()).toBeLessThanOrEqual(SCRAPER_CONFIG.MAX_BODY_BYTES + CHUNK_BYTES);
});

it('web_map 의 사이트맵과 루트 페이지는 상한까지만 받고 취소 신호를 단다', async () => {
    const sitemap = hugeResponse('<loc>https://big.example.com/a</loc>', 'application/xml');
    const root = hugeResponse('<a href="https://big.example.com/b">b</a>', 'text/html');
    safeFetch.mockResolvedValueOnce(sitemap.response).mockResolvedValueOnce(root.response);
    expect(await mapSiteUrls('https://big.example.com/')).toEqual(['https://big.example.com/a', 'https://big.example.com/b']);
    for (const page of [sitemap, root]) {
        expect(page.pulled()).toBeLessThanOrEqual(SCRAPER_CONFIG.MAX_BODY_BYTES + CHUNK_BYTES);
    }
    expect(signals().every((signal) => signal instanceof AbortSignal)).toBe(true);
});

it('RSS 폴백은 페이지와 피드 후보를 모두 상한까지만 받고 취소 신호를 단다', async () => {
    const page = hugeResponse('<html>', 'text/html');
    const feed = hugeResponse('<nothing>', 'application/xml');
    safeFetch.mockResolvedValueOnce(page.response).mockResolvedValueOnce(feed.response)
        .mockResolvedValue(new Response('', { status: 404 }));
    expect(await tryRssFallback('https://feed.example.com/post')).toBeNull();
    for (const part of [page, feed]) {
        expect(part.pulled()).toBeLessThanOrEqual(SCRAPER_CONFIG.MAX_BODY_BYTES + CHUNK_BYTES);
    }
    expect(signals().length).toBeGreaterThan(2);
    expect(signals().every((signal) => signal instanceof AbortSignal)).toBe(true);
});

it.each([
    ['YouTube oEmbed', 'https://www.youtube.com/watch?v=abc'],
    ['HN', 'https://news.ycombinator.com/item?id=1'],
    ['공유 대화', 'https://chatgpt.com/share/abc'],
])('구조화 소스(%s)도 상한까지만 받고 취소 신호를 단다', async (_label, url) => {
    const huge = hugeResponse('{', 'application/json');
    safeFetch.mockResolvedValue(huge.response);
    expect(await resolveStructuredSource(url)).toBeNull();
    expect(huge.pulled()).toBeLessThanOrEqual(SCRAPER_CONFIG.STRUCTURED_MAX_BODY_BYTES + CHUNK_BYTES);
    expect(signals()[0]).toBeInstanceOf(AbortSignal);
});

it('HN 항목은 종전처럼 제목과 댓글로 바꾼다', async () => {
    safeFetch.mockResolvedValue(new Response(JSON.stringify({ title: 'T', children: [{ author: 'a', text: '댓글' }] })));
    const result = await resolveStructuredSource('https://news.ycombinator.com/item?id=2');
    expect(result?.markdown).toContain('# T');
    expect(result?.markdown).toContain('**a:** 댓글');
});

it('닫히지 않은 꺾쇠가 이어진 HN 글도 바로 끝난다', async () => {
    const text = `<p>본문</p> 1 < 2 <i>강조</i>${'<'.repeat(200_000)}`;
    safeFetch.mockResolvedValueOnce(new Response(JSON.stringify({ title: '글', text })));
    const started = performance.now();
    const result = await resolveStructuredSource('https://news.ycombinator.com/item?id=3');
    expect(result?.markdown).toContain('본문 1 < 2 강조<<');
    expect(performance.now() - started).toBeLessThan(2_000);
});
