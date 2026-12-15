/**
 * 읽은 페이지의 출처 주소 = 리디렉션을 따라간 끝 주소 (extract_webpage · web_scrape).
 *
 * 배경(2026-12-05 운영 v1.162.4): 모델이 글 번호 없는 Discourse 주소 `…/t/<slug>/` 를 extract_webpage 로 읽었다. 서버는
 * `…/t/<slug>/17664` 로 301 이동해 본문을 받았는데 출처에는 요청 주소가 남아 사용자 눈에 잘린 가짜 주소로 보였다.
 *
 * 가져오기를 대역하지 않는다 — 실제 safeFetch(hop 마다 SSRF 검사)로 로컬 HTTP 서버에 붙는다(허용 목록 `SSRF_ALLOWED_HOSTS`).
 * 스크래퍼의 다른 단계(구조화·차단우회·RSS·Playwright)와 캐시 저장소만 막는다.
 */
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { MemoryStore } from '../../../storage/memory-store';

let mockStore: MemoryStore;
jest.mock('../../../storage', () => ({
    ...jest.requireActual('../../../storage'),
    getKeyValueStore: () => mockStore,
}));
jest.mock('../../../utils/web-scraper-handlers', () => ({
    resolveStructuredSource: jest.fn().mockResolvedValue(null),
    resolveBlockedSource: jest.fn().mockResolvedValue(null),
    tryRssFallback: jest.fn().mockResolvedValue(null),
}));
jest.mock('playwright-core', () => ({
    chromium: { launch: jest.fn().mockRejectedValue(new Error('playwright disabled in test')) },
}), { virtual: true });
// jest 설정은 jsdom·@mozilla/readability·turndown·turndown-plugin-gfm 을 **같은** 빈 대역 파일(__mocks__/empty.js, ESM shim)로
// 바꾼다 — 1단계의 HTML→본문 변환만 최소 대역으로 되살린다(주소 판정과 무관한 부분 — 본문이 비면 스크래퍼가 다음 단계로 넘어가
// 1단계 결과를 볼 수 없다). 네 이름이 한 파일로 풀리므로 대역도 하나에 모두 담는다(따로 jest.mock 하면 마지막 것만 남는다).
jest.mock('jsdom', () => ({
    __esModule: true,
    JSDOM: class {
        window: { document: { title: string; querySelectorAll: () => never[]; body: { innerHTML: string } } };
        constructor(html: string) {
            const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? '';
            this.window = { document: { title, querySelectorAll: () => [], body: { innerHTML: html } } };
        }
    },
    Readability: class { parse(): null { return null; } },
    default: class {
        use(): void { /* gfm 플러그인 자리 */ }
        turndown(html: string): string { return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }
    },
    gfm: {},
}));

import { webSearchTools } from '../tools';
import { webScrapeTool } from '../../web-scraper-tools';
import { scrapePage } from '../../../utils/web-scraper';

const extract = webSearchTools.find((t) => t.tool.name === 'extract_webpage')!;
const SLUG_PATH = '/t/proposal-draft-update-the-blocks-per-year-parameter-tokenomics-workstream-1-of-4/';
const PAGE_HTML = '<html><head><title>Proposal Draft: Update the Blocks Per Year Parameter</title></head><body><article>'
    + '<h1>Proposal Draft</h1>'
    + '<p>This proposal updates the blocks per year parameter so that inflation and staking rewards match the real block time.</p>'.repeat(5)
    + '</article></body></html>';

let server: http.Server;
let base = '';
const hits: string[] = [];
const before = process.env.SSRF_ALLOWED_HOSTS;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        hits.push(req.url ?? '');
        const redirects: Record<string, string> = {
            [SLUG_PATH]: `${SLUG_PATH}17664`,
            '/hop1': '/hop2',
            '/hop2': '/final',
            '/scrape-slug/': '/scrape-slug/17514',
        };
        const location = redirects[req.url ?? ''];
        if (location) { res.writeHead(301, { location }); res.end(); return; }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(PAGE_HTML);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}`;
    process.env.SSRF_ALLOWED_HOSTS = `127.0.0.1:${port}`;
});
afterAll(async () => {
    if (before === undefined) delete process.env.SSRF_ALLOWED_HOSTS; else process.env.SSRF_ALLOWED_HOSTS = before;
    await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
    mockStore = new MemoryStore();
    hits.length = 0;
});

const turn = () => ({ userId: '3', role: 'user' as const, sourceNumberBase: 0 });
const textOf = (r: { content: Array<{ text?: string }> }) => r.content[0].text ?? '';

describe('extract_webpage 출처 주소', () => {
    it('301 로 이동한 페이지는 끝 주소(글 번호 포함)를 출처로 — 요청 주소와 둘로 등록하지 않는다', async () => {
        const requested = `${base}${SLUG_PATH}`;
        const final = `${requested}17664`;
        const r = await extract.handler({ url: requested }, turn());
        expect(hits).toEqual([SLUG_PATH, `${SLUG_PATH}17664`]);
        expect(r.sources).toHaveLength(1);
        expect(r.sources?.[0]).toEqual(expect.objectContaining({ n: 1, url: final }));
        // 모델이 보는 머리말도 끝 주소 — 인용할 주소가 출처와 같다
        expect(textOf(r).startsWith(`[1] Proposal Draft: Update the Blocks Per Year Parameter\n   ${final}\n\n`)).toBe(true);
    });

    it('여러 번 이동하면 마지막 주소', async () => {
        const r = await extract.handler({ url: `${base}/hop1` }, turn());
        expect(r.sources?.[0].url).toBe(`${base}/final`);
    });

    it('이동이 없으면 모델이 넘긴 주소 그대로(조각 포함)', async () => {
        const r = await extract.handler({ url: `${base}/plain#intro` }, turn());
        expect(hits).toEqual(['/plain']);
        expect(r.sources?.[0].url).toBe(`${base}/plain#intro`);
    });

    it('같은 페이지를 요청 주소·끝 주소로 각각 읽으면 같은 출처 하나 — 두 번째는 처음 번호를 다시 쓴다', async () => {
        const context = turn();
        const final = `${base}${SLUG_PATH}17664`;
        const viaSlug = await extract.handler({ url: `${base}${SLUG_PATH}` }, context);
        const direct = await extract.handler({ url: final }, context);
        expect(viaSlug.sources).toEqual([expect.objectContaining({ n: 1, url: final })]);
        expect(direct.sources).toEqual([]);
        expect(textOf(direct).startsWith(`[1] Proposal Draft: Update the Blocks Per Year Parameter\n   ${final}\n\n`)).toBe(true);
        expect(context.sourceNumberBase).toBe(1);
    });
});

describe('web_scrape 출처 주소(1단계 safeFetch)', () => {
    it('301 로 이동한 페이지는 끝 주소를 출처로', async () => {
        const r = await webScrapeTool.handler({ url: `${base}/scrape-slug/` }, turn());
        expect(r.isError).toBe(false);
        expect(r.sources?.[0].url).toBe(`${base}/scrape-slug/17514`);
    });

    it('이동이 없으면 모델이 넘긴 주소 그대로', async () => {
        const r = await webScrapeTool.handler({ url: `${base}/scrape-plain` }, turn());
        expect(r.sources?.[0].url).toBe(`${base}/scrape-plain`);
    });

    it('scrapePage 캐시 히트도 끝 주소를 지닌다', async () => {
        const first = await scrapePage(`${base}/scrape-slug/`);
        const second = await scrapePage(`${base}/scrape-slug/`);
        expect(hits).toEqual(['/scrape-slug/', '/scrape-slug/17514']); // 두 번째는 캐시
        expect(first.finalUrl).toBe(`${base}/scrape-slug/17514`);
        expect(second.finalUrl).toBe(`${base}/scrape-slug/17514`);
    });

    it('이동이 없으면 finalUrl 을 두지 않는다(종전 결과와 같은 모양)', async () => {
        const result = await scrapePage(`${base}/scrape-plain-2`);
        expect(result).not.toHaveProperty('finalUrl');
    });
});
