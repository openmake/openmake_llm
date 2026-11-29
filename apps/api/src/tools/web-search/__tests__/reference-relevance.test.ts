/**
 * 백과 보장·관련도 하한 — 주제와 무관한 문서가 결과 상위나 근거에 실리지 않는다(2026-11-29 토론 출처 실측).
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

const page = (i: number) => ({ title: `주 4일 근무제 도입 사례 ${i}`, url: `https://site${i}.example/a`, snippet: '소규모 회사의 근무제 도입' });
const UNRELATED = { title: '미국 대통령 선거', url: 'https://ko.wikipedia.org/wiki/a', snippet: '선거일은 11월 4일이다' };
const RELATED = { title: '주 4일 근무제', url: 'https://ko.wikipedia.org/wiki/b', snippet: '근무제 도입 논의' };
const QUERY = '소규모 팀 주 4일 근무제 도입';

describe('performWebSearch — 백과 보장의 관련도', () => {
    beforeEach(() => search.mockReset());

    it('무관한 백과는 강제로 넣지 않고 관련 백과는 컷오프 밖이어도 넣는다', async () => {
        search.mockResolvedValue([...[1, 2, 3, 4, 5, 6].map(page), UNRELATED, RELATED]);
        const urls = (await performWebSearch(QUERY, { maxResults: 3 })).map(r => r.url);
        expect(urls).toContain(RELATED.url);
        expect(urls).not.toContain(UNRELATED.url);
        expect(urls).toHaveLength(3);
    });

    it('제목에 쿼리 단어가 하나라도 있는 백과는 보장한다', async () => {
        const einstein = { title: '알베르트 아인슈타인', url: 'https://ko.wikipedia.org/wiki/c', snippet: '물리학자' };
        const blogs = [1, 2, 3].map(i => ({ title: `아인슈타인이 노벨상을 받은 이유 ${i}`, url: `https://b${i}.example/a`, snippet: '' }));
        search.mockResolvedValue([...blogs, einstein]);
        expect((await performWebSearch('아인슈타인이 노벨상을 받은 이유', { maxResults: 3 })).map(r => r.url)).toContain(einstein.url);
    });

    it('minTermRelevance 미만은 버린다 — 남는 것이 없으면 빈 배열', async () => {
        search.mockResolvedValue([UNRELATED, page(1)]);
        expect((await performWebSearch(QUERY, { maxResults: 5, minTermRelevance: 0.3 })).map(r => r.url)).toEqual([page(1).url]);
        search.mockResolvedValue([UNRELATED]);
        expect(await performWebSearch(QUERY, { maxResults: 5, minTermRelevance: 0.3 })).toEqual([]);
    });

    it('하한을 주지 않으면 종전처럼 거르지 않는다', async () => {
        search.mockResolvedValue([UNRELATED, page(1)]);
        expect(await performWebSearch(QUERY, { maxResults: 5 })).toHaveLength(2);
    });
});
