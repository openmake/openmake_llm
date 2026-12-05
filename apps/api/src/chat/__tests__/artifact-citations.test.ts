/**
 * 아티팩트 안의 인용 — 2026-12-05 운영 v1.162.9 라이브: "…조사해서 … 요약 정리해서 보고해" 답변의 보고서 아티팩트(kind=markdown)
 * 본문에 `[출처 1]`·`[출처 9]` 가 글자 그대로 남았다(채팅 본문은 칩, 그 턴의 출처는 search_sources 14개).
 * 아티팩트는 채팅 밖(패널·갤러리·게시 뷰어·다운로드·복사)으로 나가므로 저장 전에 문서에 주소를 넣는다.
 */
import { isDocumentArtifact, linkArtifactCitations } from '../artifact-citations';
import type { SearchSourceRef } from '../../tools/web-search/types';

/** 라이브 턴의 마지막 search_sources(14개) — 모양 그대로(source 는 provider 라벨이 실려 왔다) */
const LIVE_SOURCES: SearchSourceRef[] = [
    ['https://forum.cosmos.network/', 'Cosmos Hub Forum'],
    ['https://stargate.cosmos.network/', 'Stargate | Cosmos Network'],
    ['https://cosmos.network/', 'Cosmos | Secure and Performant Blockchain for Institutions'],
    ['https://forum.astar.network/t/astar-shiden-cosmos-bridge-proposal-builders-program-application/1455', 'Astar/Shiden & Cosmos Bridge Proposal'],
    ['https://forum.xx.network/', 'xx network Forum - The Official xx network Forum'],
    ['https://hyra.network/ko', '주권 디지털 시대를위한 분산 AI 인프라 - Hyra Network'],
    ['https://www.pyth.network/price-feeds', 'Real-Time Price Feeds API | Pyth Network'],
    ['https://zuzu.network/pricing-enterprise/', 'ZUZU | 엔터프라이즈 요금제'],
    ['https://help.x.com/ko/using-x/x-issues', 'x.com 관련 도움말 | X 고객센터'],
    ['https://help.x.com/ko/using-x/x-supported-browsers', 'x.com 지원 브라우저 소개 | X 고객센터'],
    ['https://help.x.com/ko/using-x/mobile-x-on-feature-phones', '피처폰에서 mobile.x.com을 사용하는 방법 | X 고객센터'],
    ['https://help.x.com/ko/using-x/mobile-x-faqs', 'mobile.x.com FAQ | X 고객센터'],
    ['https://help.x.com/ja/using-x/x-supported-browsers', 'x.comがサポートしているブラウザ | X ヘルプセンター'],
    ['https://forum.cosmos.network/latest', 'Latest topics - Cosmos Hub Forum'],
].map(([url, title], i) => ({ n: i + 1, url, title, snippet: '', ...(i < 13 ? { source: 'naver.com' } : {}) }));

/** 라이브 아티팩트 본문의 해당 대목(표·번호 목록·밑줄 이름 포함) */
const LIVE_ARTIFACT = [
    '# Cosmos Hub 커뮤니티 토론 동향 보고',
    '',
    '| 순위 | 주제 | 대표 스레드 | 열기(답글/조회) |',
    '|---|---|---|---|',
    '| 3 | blocks_per_year 파라미터 개정 | [DRAFT] Update the blocks_per_year Parameter (12-04) | 25 / 485 |',
    '',
    '## 4. LT1629 조사 결과',
    '- forum.cosmos.network 대상 검색: 관련 게시물 없음 [출처 1]',
    '- x.com/cosmoshub 대상 검색: 관련 게시물 없음(도움말 페이지 외 무관 결과) [출처 9]',
    '- **판정: 확인 불가.**',
    '',
    '## 5. 한계 및 주의',
    '1. 포럼 데이터는 12-04 기준 \'최신\' 목록 중심이다.',
].join('\n');

const md = (content: string, sources: SearchSourceRef[] = LIVE_SOURCES, language = 'ko') =>
    linkArtifactCitations({ kind: 'markdown', lang: null, content, sources, language });

describe('linkArtifactCitations — 라이브 모양', () => {
    it('`[출처 1]`·`[출처 9]` 가 그 턴 출처의 주소 링크가 되고, 문서 끝에 인용된 출처 목록이 붙는다', () => {
        const r = md(LIVE_ARTIFACT);
        expect(r.changed).toBe(true);
        expect(r.linked).toBe(2);
        expect(r.content).not.toMatch(/\[출처\s*\d+\]/);
        expect(r.content).toContain('관련 게시물 없음 [\\[1\\]](https://forum.cosmos.network/)');
        expect(r.content).toContain('무관 결과) [\\[9\\]](https://help.x.com/ko/using-x/x-issues)');
        expect(r.content.endsWith([
            '---',
            '',
            '**출처**',
            '- **1.** [Cosmos Hub Forum](https://forum.cosmos.network/)',
            '- **9.** [x.com 관련 도움말 | X 고객센터](https://help.x.com/ko/using-x/x-issues)',
        ].join('\n'))).toBe(true);
    });

    it('인용이 아닌 대괄호(표의 `[DRAFT]`)·번호 목록·밑줄 이름은 그대로다', () => {
        const r = md(LIVE_ARTIFACT);
        expect(r.content).toContain('| 3 | blocks_per_year 파라미터 개정 | [DRAFT] Update the blocks_per_year Parameter (12-04) | 25 / 485 |');
        expect(r.content).toContain('1. 포럼 데이터는');
    });

    it('두 번 돌려도 같은 결과다(이미 링크인 인용·붙인 목록을 다시 바꾸지 않는다)', () => {
        const once = md(LIVE_ARTIFACT).content;
        const twice = md(once);
        expect(twice.changed).toBe(false);
        expect(twice.content).toBe(once);
    });
});

describe('linkArtifactCitations — 바꾸지 않는 것', () => {
    it('코드 아티팩트의 `arr[1]` 은 그대로다(출처가 있어도)', () => {
        const code = 'const arr = [10, 20];\nconsole.log(arr[1]); // [1]\n';
        const r = linkArtifactCitations({ kind: 'code', lang: 'javascript', content: code, sources: LIVE_SOURCES, language: 'ko' });
        expect(r).toEqual({ content: code, linked: 0, changed: false });
    });

    it('HTML 아티팩트(보고서 템플릿 포함)는 건드리지 않는다', () => {
        const html = '<p>관련 게시물 없음 [출처 1]</p>';
        expect(linkArtifactCitations({ kind: 'html', lang: null, content: html, sources: LIVE_SOURCES }).content).toBe(html);
    });

    it('출처가 없는 턴은 그대로다', () => {
        expect(md(LIVE_ARTIFACT, []).content).toBe(LIVE_ARTIFACT);
        expect(linkArtifactCitations({ kind: 'markdown', lang: null, content: LIVE_ARTIFACT, sources: undefined }).changed).toBe(false);
    });

    it('마크다운 문서 안의 코드펜스·인라인 코드·식별자 첨자 `arr[1]` 은 그대로다', () => {
        const doc = '배열의 두 번째 값은 `arr[1]` 이다. 본문에서 arr[1] 로도 쓴다.\n\n```python\nprint(arr[1])  # [출처 1]\n```\n';
        const r = md(doc);
        expect(r.changed).toBe(false);
        expect(r.content).toBe(doc);
    });

    it('범위 밖 번호(`[출처 15]`·`[0]`·`[2026]`)는 그대로다', () => {
        const doc = '없는 번호 [출처 15], 인덱스 [0], 연도 [2026].';
        expect(md(doc)).toEqual({ content: doc, linked: 0, changed: false });
    });

    it('라벨 인용의 번호가 하나라도 없으면 통째로 둔다(웹 칩과 같은 규칙)', () => {
        const doc = '일부만 있다 [출처 1, 15].';
        expect(md(doc).content).toBe(doc);
    });

    it('참조 정의 `[1]: 주소`·참조형 링크 `[글][1]`·이미 링크인 `[1](…)`·주소 안의 `[1]` 은 그대로다', () => {
        const doc = [
            '참조형 [포럼][1] 과 직접 링크 [1](https://example.com/x) 와 <https://example.com/a/[2]> 와 https://example.com/b/[3] 를 쓴다.',
            '',
            '[1]: https://example.com/ref',
        ].join('\n');
        expect(md(doc)).toEqual({ content: doc, linked: 0, changed: false });
    });
});

describe('linkArtifactCitations — 꼴', () => {
    it('라벨 없는 `[N]` 도 범위 안이면 링크 — 연속 인용 `[1][2]` 는 둘 다', () => {
        const r = md('근거가 있다[3]. 두 곳이다 [1][2].');
        expect(r.content.split('\n')[0]).toBe(
            '근거가 있다[\\[3\\]](https://cosmos.network/). 두 곳이다 [\\[1\\]](https://forum.cosmos.network/)[\\[2\\]](https://stargate.cosmos.network/).',
        );
        expect(r.linked).toBe(3);
    });

    it('복합 라벨 `[출처 3, 8]`·`[Source 1, Source 2]` 는 번호마다 링크', () => {
        expect(md('둘 [출처 3, 8].').content.split('\n')[0])
            .toBe('둘 [\\[3\\]](https://cosmos.network/)[\\[8\\]](https://zuzu.network/pricing-enterprise/).');
        expect(md('two [Source 1, Source 2].', LIVE_SOURCES, 'en').content.split('\n')[0])
            .toBe('two [\\[1\\]](https://forum.cosmos.network/)[\\[2\\]](https://stargate.cosmos.network/).');
    });

    it('목록 머리줄은 답변 언어의 라벨, 항목은 번호 오름차순', () => {
        const r = md('b [Source 9] a [Source 1]', LIVE_SOURCES, 'en');
        expect(r.content).toMatch(/\*\*Source\*\*\n- \*\*1\.\*\* .+\n- \*\*9\.\*\* /);
    });

    it('문서에 이미 출처 머리줄이 있으면 목록은 붙이지 않고 인용만 링크로 바꾼다', () => {
        const doc = '본문 [출처 1]\n\n## 출처\n- Cosmos Hub Forum';
        const r = md(doc);
        expect(r.content).toBe('본문 [\\[1\\]](https://forum.cosmos.network/)\n\n## 출처\n- Cosmos Hub Forum');
    });

    it('긴 ```markdown 펜스로 저장된 code 아티팩트(lang=markdown·md)도 문서형으로 본다', () => {
        expect(isDocumentArtifact('code', 'Markdown')).toBe(true);
        expect(isDocumentArtifact('code', 'md')).toBe(true);
        expect(isDocumentArtifact('code', 'python')).toBe(false);
        expect(isDocumentArtifact('html', null)).toBe(false);
        const r = linkArtifactCitations({ kind: 'code', lang: 'md', content: '본문 [출처 1]', sources: LIVE_SOURCES, language: 'ko' });
        expect(r.content.split('\n')[0]).toBe('본문 [\\[1\\]](https://forum.cosmos.network/)');
    });

    it('주소의 괄호·대괄호·공백은 인코딩하고, 제목의 대괄호는 이스케이프한다', () => {
        const sources: SearchSourceRef[] = [{ n: 1, title: '[속보] 제목', url: 'https://ko.wikipedia.org/wiki/A_(B) [x]', snippet: '' }];
        const r = md('본문 [출처 1]', sources);
        expect(r.content).toContain('[\\[1\\]](https://ko.wikipedia.org/wiki/A_%28B%29%20%5Bx%5D)');
        expect(r.content).toContain('- **1.** [\\[속보\\] 제목](https://ko.wikipedia.org/wiki/A_%28B%29%20%5Bx%5D)');
    });

    it('주소가 웹 주소가 아닌 출처(앱 상대 딥링크)는 인용을 글자로 두고 목록에 제목만 싣는다', () => {
        const sources: SearchSourceRef[] = [
            { n: 1, title: '사내 규정', url: '/knowledge/s1?doc=d', snippet: '', source: '규정 공간' },
            { n: 2, title: '공개 문서', url: 'https://example.com/p', snippet: '' },
        ];
        const r = md('규정 [출처 1], 공개 [출처 2]', sources);
        expect(r.content.split('\n')[0]).toBe('규정 [출처 1], 공개 [\\[2\\]](https://example.com/p)');
        expect(r.content).toContain('- **1.** 사내 규정\n- **2.** [공개 문서](https://example.com/p)');
        expect(r.linked).toBe(1);
    });
});
