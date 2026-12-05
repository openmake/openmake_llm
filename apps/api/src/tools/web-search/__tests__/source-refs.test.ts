import { formatSearchSources, sourceRefDomain, toSourceRefs } from '../format-sources';

const results = [
    { title: '첫째', url: 'https://a.example/1', snippet: '가'.repeat(30), source: 'searxng' },
    { title: '둘째 😀', url: 'https://b.example/2', snippet: '😀'.repeat(10), source: 'naver.com' },
    { title: '셋째', url: 'https://c.example/3', snippet: '', source: 'google.com' },
];

describe('toSourceRefs — formatSearchSources 와 같은 번호·캡', () => {
    it('maxResults 캡과 [N] 번호가 포맷 출력과 일치한다', () => {
        const opts = { maxResults: 2, maxSnippetChars: 5 };
        const text = formatSearchSources(results, { ...opts, labeled: true });
        const refs = toSourceRefs(results, opts);
        expect(refs.map((r) => r.n)).toEqual([1, 2]);
        for (const r of refs) {
            expect(text).toContain(`[출처 ${r.n}] ${r.title}`);
            if (r.snippet) expect(text).toContain(r.snippet);
        }
        expect(text).not.toContain('[출처 3]');
    });

    it('snippet 은 code point 기준으로 자르고 접미사를 붙인다(이모지 중간 절단 없음)', () => {
        const refs = toSourceRefs(results, { maxSnippetChars: 3, snippetSuffix: '...' });
        expect(refs[1].snippet).toBe('😀😀😀...');
        expect(refs[2].snippet).toBe('');
    });

    it('source 는 provider 라벨이 아니라 결과 주소의 도메인이다(라벨이 도메인 꼴이어도)', () => {
        const refs = toSourceRefs(results);
        expect(refs.map((r) => r.source)).toEqual(['a.example', 'b.example', 'c.example']);
    });
});

describe('출처 표시 도메인 — 실제 열리는 주소에서 뽑는다 (2026-12-05 운영 라이브: 팝오버 도메인만 provider 도메인)', () => {
    it('라이브 모양 — 원문 기사 주소 + provider 도메인 라벨이면 원문 도메인(앞 www. 제거)', () => {
        const [ref] = toSourceRefs([{ title: '철도노조 총파업 예고', url: 'https://www.huffingtonpost.kr/article/261995', snippet: '', source: 'search-provider.example' }]);
        expect(ref.url).toBe('https://www.huffingtonpost.kr/article/261995');
        expect(ref.source).toBe('huffingtonpost.kr');
    });

    it('호스트는 소문자, 하위 도메인은 www. 만 뗀다', () => {
        expect(sourceRefDomain('https://WWW.Example.COM/a')).toBe('example.com');
        expect(sourceRefDomain('https://n.news.example.com/x')).toBe('n.news.example.com');
        expect(sourceRefDomain('http://www2.example.com/')).toBe('www2.example.com');
    });

    it('주소에 호스트가 없으면(상대 주소·http 아님) 종전 provider 라벨 규칙으로 폴백', () => {
        expect(sourceRefDomain('/knowledge/s1?doc=d')).toBeUndefined();
        expect(sourceRefDomain('mailto:a@example.com')).toBeUndefined();
        const refs = toSourceRefs([
            { title: 'A', url: 'not-a-url', snippet: '', source: 'label.example' },
            { title: 'B', url: 'not-a-url', snippet: '' },
        ]);
        expect(refs[0].source).toBe('label.example');
        expect(refs[1]).not.toHaveProperty('source');
    });

    it('라벨이 없는 결과(읽은 페이지)는 종전대로 source 를 싣지 않는다 — 표시 쪽이 주소에서 뽑는다', () => {
        const [ref] = toSourceRefs([{ title: 'P', url: 'https://www.blog.example/post', snippet: '본문' }]);
        expect(ref).not.toHaveProperty('source');
    });
});

describe('번호 오프셋 — 같은 턴에 먼저 붙은 출처 뒤로 잇는다', () => {
    it('numberOffset 만큼 본문 [N] 과 출처 n 이 함께 밀린다', () => {
        const text = formatSearchSources(results, { numberOffset: 2 });
        const refs = toSourceRefs(results, { numberOffset: 2 });
        expect(refs.map((r) => r.n)).toEqual([3, 4, 5]);
        expect(text).toContain('[3] 첫째');
        expect(text).not.toContain('[1] ');
    });
});
