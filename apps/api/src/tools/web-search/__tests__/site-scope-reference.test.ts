/**
 * `site:` 로 범위를 지정한 검색 — 범위 밖 백과(REFERENCE_DOMAINS) 결과를 쓰지 않는다.
 *
 * 배경(2026-12-05 운영 v1.162.4): 모델이 부른 `site:x.com cosmoshub recent tweets last month price impact topics` 결과에
 * 네이버 지식백과 "독립신문 1897년(영문)" 이 섞여 답변 끝 출처로 붙었다. site: 를 무시하는 provider 가 낸 백과 문서가
 * ① 결과가 적은 범위 검색에서는 상한(maxResults)에 걸리지 않고 그대로 남고 ② 상한에 걸려도 백과 보장이 앞에 끼운다 —
 * 보장의 관련도 판정은 `site`·`com` 같은 연산자 조각과 그 변형(`sit`·`co`)이 영어 제목에 부분 일치해 쉽게 통과한다.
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

import { extractSiteScopes, performWebSearch } from '../search-orchestrator';

const X_QUERY = 'site:x.com cosmoshub recent tweets last month price impact topics';
const xHelp = (i: number) => ({ title: `X 고객센터 도움말 ${i}`, url: `https://help.x.com/ko/using-x/topic-${i}`, snippet: 'How to use X — recent posts and topics' });
const xProfile = { title: 'Cosmos Hub (@cosmoshub) / X', url: 'https://x.com/cosmoshub', snippet: 'The Interchain — recent tweets about ATOM price' };
/** 단어만 겹치는 영문 신문 백과 — 'corea' 가 연산자 조각 com 의 변형 co 에 부분 일치한다 */
const independent = (i: number) => ({
    title: `The Independent 1897 (영문) — Corea news ${i}`,
    url: `https://terms.naver.com/entry.naver?docId=${1000 + i}`,
    snippet: 'Last month the price of rice rose; recent topics of the impact on the market.',
});

describe('performWebSearch — site: 범위 밖 백과', () => {
    beforeEach(() => search.mockReset());

    it('운영 회귀: 결과가 적은 site:x.com 검색 — 범위 안 결과만 남고 범위 밖 백과(독립신문 영문)는 빠진다', async () => {
        search.mockResolvedValue([...[1, 2, 3, 4].map(xHelp), xProfile, ...[1, 2, 3, 4].map(independent)]);
        const urls = (await performWebSearch(X_QUERY)).map(r => r.url);
        expect(urls).not.toEqual(expect.arrayContaining([expect.stringContaining('terms.naver.com')]));
        expect(urls).toEqual(expect.arrayContaining([xProfile.url, xHelp(1).url, xHelp(4).url]));
        expect(urls).toHaveLength(5);
    });

    it('상한에 걸린 site: 검색에도 범위 밖 백과를 보장으로 끼우지 않는다', async () => {
        search.mockResolvedValue([...[1, 2, 3, 4].map(xHelp), xProfile, independent(1)]);
        const urls = (await performWebSearch(X_QUERY, { maxResults: 3 })).map(r => r.url);
        expect(urls).toHaveLength(3);
        expect(urls.some(u => u.includes('terms.naver.com'))).toBe(false);
    });

    it('범위 도메인 자체가 백과면 그 안의 백과는 남기고 보장도 한다 — 다른 백과만 뺀다', async () => {
        const namu = { title: '아이유', url: 'https://namu.wiki/w/아이유', snippet: '가수 아이유의 노래' };
        const wiki = { title: '아이유', url: 'https://ko.wikipedia.org/wiki/아이유', snippet: '가수 아이유의 노래' };
        const blogs = [1, 2, 3].map(i => ({ title: `아이유 노래 추천 ${i}`, url: `https://b${i}.example/a`, snippet: '' }));
        search.mockResolvedValue([...blogs, wiki, namu]);
        const urls = (await performWebSearch('site:namu.wiki 아이유 노래', { maxResults: 3 })).map(r => r.url);
        expect(urls).toContain(namu.url);
        expect(urls).not.toContain(wiki.url);
    });

    it('제외 연산자 -site: 나 site: 없는 검색은 종전대로 백과를 남긴다', async () => {
        search.mockResolvedValue([...[1, 2, 3, 4].map(xHelp), xProfile, independent(1)]);
        expect((await performWebSearch('cosmoshub recent tweets price -site:x.com')).map(r => r.url)).toContain(independent(1).url);
        search.mockResolvedValue([...[1, 2, 3, 4].map(xHelp), xProfile, independent(1)]);
        expect((await performWebSearch('cosmoshub recent tweets price')).map(r => r.url)).toContain(independent(1).url);
    });

    it('범위 밖이면 백과가 아닌 결과도 뺀다(2026-12-05 v1.162.9 — 웹문서도 범위를 무시한 provider 의 결과다, site-scope-results.test)', async () => {
        const other = { title: 'Cosmos price news', url: 'https://news.example/cosmos', snippet: 'recent price impact' };
        search.mockResolvedValue([xProfile, other, independent(1)]);
        const urls = (await performWebSearch(X_QUERY)).map(r => r.url);
        expect(urls).not.toContain(other.url);
        expect(urls).not.toContain(independent(1).url);
        expect(urls).toEqual([xProfile.url]);
    });
});

describe('extractSiteScopes', () => {
    it('도메인만 소문자로 — 스킴·www·경로·포트·따옴표·앞의 점을 뗀다', () => {
        expect(extractSiteScopes('site:X.com cosmoshub')).toEqual(['x.com']);
        expect(extractSiteScopes('site:https://www.Forum.Cosmos.Network/t/123 topics')).toEqual(['forum.cosmos.network']);
        expect(extractSiteScopes('site:"example.org:8080" a')).toEqual(['example.org']);
        expect(extractSiteScopes('정책 site:.go.kr')).toEqual(['go.kr']);
        expect(extractSiteScopes('site: namu.wiki 아이유')).toEqual(['namu.wiki']);
    });

    it('OR 로 묶은 여러 범위는 모두, 같은 도메인은 한 번', () => {
        expect(extractSiteScopes('(site:a.com OR site:b.com) site:a.com x')).toEqual(['a.com', 'b.com']);
    });

    it('제외 연산자·단어 중간의 site: 는 범위가 아니다', () => {
        expect(extractSiteScopes('cosmos -site:x.com')).toEqual([]);
        expect(extractSiteScopes('website:x.com 설명')).toEqual([]);
        expect(extractSiteScopes('cosmos hub 소식')).toEqual([]);
    });
});
