/**
 * `site:` 로 범위를 지정한 검색 — 범위 밖 결과는 백과가 아니어도 쓰지 않는다.
 *
 * 배경(2026-12-05 운영 v1.162.9, 오케스트라가 운영 로그로 확인): "https://forum.cosmos.network 과 https://x.com/cosmoshub 를 조사해서 …"
 * 에 Planner 가 `site:forum.cosmos.network LT1629`·`site:x.com cosmoshub LT1629` 범위 검색을 세웠다. SearXNG·DuckDuckGo 는 0건,
 * 범위를 지키지 않는 네이버 웹문서가 10건씩 냈는데 #2267 은 범위 밖 **백과**만 걸러 forum.astar.network·forum.xx.network·hyra.network·
 * www.pyth.network·zuzu.network·stargate.cosmos.network 가 그대로 턴 출처 2~8 이 됐다. 범위는 연산자 의미대로 하위 도메인을 포함한다 —
 * `site:x.com` 의 help.x.com 은 범위 안이라 남는다(그건 범위 검색 자체의 결과다).
 */
jest.mock('../default-providers', () => ({ ensureDefaultSearchProviders: jest.fn() }));
const search = jest.fn();
jest.mock('../provider-registry', () => ({
    listSearchProviders: () => [{ id: 'fake', logLabel: 'Fake', search }],
    listSearchEscalations: () => [],
}));
jest.mock('../semantic-reranker', () => ({
    rerankBySemantics: async (_q: string, r: unknown) => r,
    logSemanticRerankShadow: async () => undefined,
}));

import { performWebSearch } from '../search-orchestrator';
import { searchGoogleNews } from '../providers';

const doc = (url: string, title = 'Forum') => ({ title, url, snippet: 'community forum discussions', source: 'naver' });
/** 운영 로그의 네이버 웹문서 — site:forum.cosmos.network 을 무시하고 "forum"·"network" 낱말로 고른 문서들 */
const NAVER_FORUM_DOCS = [
    doc('https://forum.cosmos.network/', 'Cosmos Hub Forum'),
    doc('https://stargate.cosmos.network/', 'Cosmos Stargate'),
    doc('https://cosmos.network/', 'Cosmos: The Internet of Blockchains'),
    doc('https://forum.astar.network/', 'Astar Forum'),
    doc('https://forum.xx.network/', 'xx network forum'),
    doc('https://hyra.network/', 'Hyra Network'),
    doc('https://www.pyth.network/', 'Pyth Network'),
    doc('https://zuzu.network/', 'Zuzu Network'),
];

describe('performWebSearch — site: 범위 밖 결과', () => {
    beforeEach(() => search.mockReset());

    it('운영 회귀(질문 B): site:forum.cosmos.network — 범위 밖 웹문서(형제 하위 도메인·다른 .network 사이트)는 빠지고 포럼만 남는다', async () => {
        search.mockResolvedValue([...NAVER_FORUM_DOCS, doc('https://forum.cosmos.network/latest', 'Latest topics - Cosmos Hub Forum')]);
        const urls = (await performWebSearch('site:forum.cosmos.network LT1629', { maxResults: 8 })).map(r => r.url);
        expect(urls.sort()).toEqual(['https://forum.cosmos.network/', 'https://forum.cosmos.network/latest']);
    });

    it('범위 안 결과가 하나도 없으면 빈 결과다 — 범위를 무시한 결과로 채우지 않는다', async () => {
        search.mockResolvedValue(NAVER_FORUM_DOCS.slice(3));
        expect(await performWebSearch('site:forum.cosmos.network recent discussions last month')).toEqual([]);
    });

    it('site:x.com — 하위 도메인(help.x.com)은 연산자 의미대로 범위 안이라 남고, 다른 사이트는 빠진다', async () => {
        const help = (i: number) => doc(`https://help.x.com/ko/using-x/topic-${i}`, `X 도움말 ${i}`);
        search.mockResolvedValue([help(1), doc('https://x.com/cosmoshub', 'Cosmos Hub (@cosmoshub) / X'), doc('https://twstalker.com/cosmoshub', 'cosmoshub twitter viewer')]);
        const urls = (await performWebSearch('site:x.com cosmoshub')).map(r => r.url);
        expect(urls.sort()).toEqual(['https://help.x.com/ko/using-x/topic-1', 'https://x.com/cosmoshub']);
    });

    it('중계 주소 결과(Google News)는 원 게시처(siteUrl)로 범위를 판정한다 — 범위 안 기사는 남는다', async () => {
        const gn = (id: string, siteUrl?: string) => ({ title: `기사 ${id}`, url: `https://news.google.com/rss/articles/${id}?oc=5`, snippet: '출처: 연합뉴스', source: '연합뉴스', ...(siteUrl ? { siteUrl } : {}) });
        search.mockResolvedValue([gn('a', 'https://www.yna.co.kr'), gn('b', 'https://www.chosun.com'), gn('c')]);
        const urls = (await performWebSearch('site:yna.co.kr 속보')).map(r => r.url);
        expect(urls).toEqual(['https://news.google.com/rss/articles/a?oc=5']);
    });

    it('대조: site: 가 없는 검색은 종전대로 모두 남긴다', async () => {
        search.mockResolvedValue(NAVER_FORUM_DOCS);
        expect((await performWebSearch('cosmos forum network', { maxResults: 20 })).map(r => r.url).sort()).toEqual(NAVER_FORUM_DOCS.map(d => d.url).sort());
    });

    it('대조: 제외 연산자 -site: 는 범위가 아니다 — 거르지 않는다', async () => {
        search.mockResolvedValue(NAVER_FORUM_DOCS);
        expect(await performWebSearch('cosmos forum -site:forum.cosmos.network', { maxResults: 20 })).toHaveLength(NAVER_FORUM_DOCS.length);
    });
});

describe('searchGoogleNews — 원 게시처 주소', () => {
    afterEach(() => jest.restoreAllMocks());

    it('<source url> 을 siteUrl 로 싣는다(기사 링크는 news.google.com 중계 주소) — 없으면 싣지 않는다', async () => {
        const xml = `<rss><channel>
<item><title>속보 하나</title><link>https://news.google.com/rss/articles/AAA?oc=5</link><source url="https://www.yna.co.kr">연합뉴스</source></item>
<item><title><![CDATA[속보 둘]]></title><link>https://news.google.com/rss/articles/BBB?oc=5</link><source>출처 미상</source></item>
</channel></rss>`;
        jest.spyOn(global, 'fetch').mockResolvedValue(new Response(xml, { status: 200 }));
        const results = await searchGoogleNews('site:yna.co.kr 속보', 'ko');
        expect(results.map(r => [r.url, r.source, r.siteUrl])).toEqual([
            ['https://news.google.com/rss/articles/AAA?oc=5', '연합뉴스', 'https://www.yna.co.kr'],
            ['https://news.google.com/rss/articles/BBB?oc=5', '출처 미상', undefined],
        ]);
    });
});
