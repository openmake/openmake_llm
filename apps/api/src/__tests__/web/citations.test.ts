/** 웹 인용 전처리(apps/web/lib/citations.ts, F19.4) — rootDir 밖이라 require 로 불러온다. */
import { readFileSync } from 'fs';
import { join } from 'path';
import { CITATION_MARKER_SRC } from '../../tools/web-search/citation-markers';
import { WEB_SEARCH_TEMPLATES } from '../../sockets/ws-chat-locales';
import { relayOriginDomain, sourceRefDomain } from '../../tools/web-search/format-sources';
import { SOURCE_RELAY_HOSTS } from '../../config/source-relay-hosts';

const { linkCitations, citationNumber, sourceDomain, CITE_LABELS } = require('../../../../web/lib/citations') as {
    CITE_LABELS: readonly string[];
    linkCitations: (content: string, n: number) => string;
    citationNumber: (href?: string) => number | null;
    sourceDomain: (s: { url: string; source?: string }) => string;
};
const { SOURCE_RELAY_HOSTS: WEB_RELAY_HOSTS } = require('../../../../web/lib/constants/source-relay-hosts') as { SOURCE_RELAY_HOSTS: readonly string[] };
const REPO = join(__dirname, '../../../../..');

describe('web citations', () => {
    it('범위 안 [N] 만 링크로, 범위 밖·0 은 그대로', () => {
        expect(linkCitations('코스피는 2,600 [1] 이고 환율은 [3] 입니다 [0]', 2)).toBe('코스피는 2,600 [1](#cite-1) 이고 환율은 [3] 입니다 [0]');
    });

    it('코드펜스·인라인 코드 안의 [1] 은 바꾸지 않는다', () => {
        const src = '배열 `arr[1]` 과\n```js\nconst x = a[1];\n```\n출처 [1]';
        expect(linkCitations(src, 1)).toBe('배열 `arr[1]` 과\n```js\nconst x = a[1];\n```\n출처 [1](#cite-1)');
    });

    it('스트리밍 중 닫히지 않은 코드펜스 안도 건드리지 않는다', () => {
        expect(linkCitations('앞 [1]\n```py\nprint(a[1])', 1)).toBe('앞 [1](#cite-1)\n```py\nprint(a[1])');
    });

    it('이미 링크인 [1](...) 과 참조형 [텍스트][1] 은 그대로, 연속 인용 [1][2] 는 둘 다', () => {
        expect(linkCitations('[1](https://x.example) [문서][1] [1][2]', 2)).toBe('[1](https://x.example) [문서][1] [1](#cite-1)[2](#cite-2)');
    });

    it('출처가 없으면 원문 그대로', () => {
        expect(linkCitations('[1]', 0)).toBe('[1]');
    });

    it('citationNumber·sourceDomain', () => {
        expect(citationNumber('#cite-3')).toBe(3);
        expect(citationNumber('https://x')).toBeNull();
        expect(citationNumber('#cite-x')).toBeNull();
        expect(sourceDomain({ url: 'https://news.example.com/a' })).toBe('news.example.com');
        expect(sourceDomain({ url: 'x', source: 'naver.com' })).toBe('naver.com');
    });

    describe('번호마다 라벨을 되풀이한 묶음 인용', () => {
        const chips = (...ns: number[]) => ns.map((n) => `[${n}](#cite-${n})`).join('');

        it('[출처 11, 출처 16, 출처 17] 은 번호별 칩으로 바꾼다', () => {
            expect(linkCitations('물가가 올랐다 [출처 11, 출처 16, 출처 17].', 18)).toBe(`물가가 올랐다 ${chips(11, 16, 17)}.`);
        });

        it('다른 언어 라벨·라벨 섞임·공백 없는 꼴도 바꾼다', () => {
            expect(linkCitations('a [Source 1, Source 2]', 5)).toBe(`a ${chips(1, 2)}`);
            expect(linkCitations('a [출처 3, 출처 8, 9]', 9)).toBe(`a ${chips(3, 8, 9)}`);
            expect(linkCitations('a [출처 1,출처 2]', 2)).toBe(`a ${chips(1, 2)}`);
        });

        it('번호 하나라도 범위 밖이면 원문 그대로', () => {
            expect(linkCitations('a [출처 2, 출처 30]', 5)).toBe('a [출처 2, 출처 30]');
        });

        it('코드펜스·인라인 코드 안과 이미 링크인 꼴은 그대로', () => {
            const src = '`[출처 1, 출처 2]`\n```\n[출처 1, 출처 2]\n```\n[출처 1, 출처 2](https://x)';
            expect(linkCitations(src, 2)).toBe(src);
        });

        it('기존 꼴 회귀 — [출처 3, 8]·[출처 3]·[1][2]', () => {
            expect(linkCitations('[출처 3, 8] [출처 3] [1][2]', 8)).toBe(`${chips(3, 8)} ${chips(3)} ${chips(1, 2)}`);
        });

        // 짝 검사: 번호는 1 이상(자릿수 제한 없음), 링크 아님, 출처 수 999 — "변환됨" = 결과가 입력과 다름
        it('웹 CITE_LABELS 는 서버 sourceLabel 집합과 같다', () => {
            const server = new Set(Object.values(WEB_SEARCH_TEMPLATES).map((t) => t.sourceLabel.toLowerCase()));
            expect(new Set(CITE_LABELS.map((l) => l.toLowerCase()))).toEqual(server);
        });

        it.each([
            '[출처 11, 출처 16, 출처 17]', '[Source 1, Source 2]', '[출처 3, 8]', '[출처 3, 출처 8, 9]', '[出典 1、出典 2]',
            '[출처 11 출처 16]', '[출처 1 및 출처 2]', '[출처]', '[来源 1，来源 2]', '[출처 1; 출처 2]',
            '[출처 114]', '[출처 85, 114]', '[Source 100, Source 999]', '[출처 9, 출처 120]',
        ])('웹이 변환한다 ⇔ 서버 CITATION_MARKER_SRC 가 전체를 맞춘다: %s', (s) => {
            const web = linkCitations(s, 999) !== s;
            const server = new RegExp(`^${CITATION_MARKER_SRC}$`, 'i').test(s);
            expect(web).toBe(server);
        });
    });

    // 2026-12-05 운영: 사전 검색 10건 + web_search 30·30·30·14건 = 출처 114건 턴에서 [출처 69]~ 가 칩이 되지 않았다(세 자리는 규칙 자체가 막았다)
    describe('번호가 큰 인용 — 출처 114건 턴', () => {
        const chip = (n: number) => `[${n}](#cite-${n})`;
        const LIVE = '첫째 [출처 85] [출처 92]. 둘째 [출처 56] [출처 69]. 셋째 [출처 48] [출처 114].';

        it('라이브 본문의 인용 6개가 모두 칩이 된다(세 자리 114 포함)', () => {
            expect(linkCitations(LIVE, 114)).toBe(
                `첫째 ${chip(85)} ${chip(92)}. 둘째 ${chip(56)} ${chip(69)}. 셋째 ${chip(48)} ${chip(114)}.`);
        });

        it('묶음·연속 인용도 세 자리까지 — [출처 99, 100]·[출처 100, 출처 114]·[99][100]', () => {
            expect(linkCitations('a [출처 99, 100] b [출처 100, 출처 114] c [99][100]', 114))
                .toBe(`a ${chip(99)}${chip(100)} b ${chip(100)}${chip(114)} c ${chip(99)}${chip(100)}`);
        });

        it('범위 밖 번호는 자릿수와 무관하게 글자 그대로 — [404]·[2026]·[출처 115]·[출처 3, 404]·[0]·[1000]·Number 로 넘치는 긴 숫자', () => {
            const src = '오류 [404] 와 연도 [2026], [출처 115], [출처 3, 404], [0], [1000], [99999999999999999999].';
            expect(linkCitations(src, 114)).toBe(src);
        });

        it('출처가 400건을 넘지 않으면 [404] 는 칩이 아니고, 넘으면 칩이다 — 판정은 범위 검사 하나', () => {
            expect(linkCitations('[404]', 403)).toBe('[404]');
            expect(linkCitations('[404]', 404)).toBe(chip(404));
        });

        it('긴 글·닫히지 않은 긴 묶음에서도 되추적으로 멈추지 않는다', () => {
            const open = `[출처 ${Array.from({ length: 5000 }, (_, i) => i + 1).join(', ')}`;
            const long = `${'뉴스 문단 [출처 12] '.repeat(5000)}${open}`;
            const out = linkCitations(long, 114);
            expect(out.endsWith(open)).toBe(true);
            expect(out.split(chip(12))).toHaveLength(5001);
        });
    });

    describe('중계 주소(Google News)의 표시 도메인 — 서버·웹·iOS 짝', () => {
        /** 세 곳의 도메인 꼴 정규식 원문 — 서버·웹은 `const DOMAIN_SHAPE_RE = /…/`, iOS 는 `domainShapePattern = #"…"#` */
        const patternIn = (file: string, re: RegExp) => re.exec(readFileSync(join(REPO, file), 'utf8'))?.[1];
        const SWIFT = 'apps/ios/Packages/OpenMakeKit/Sources/OpenMakeKit/ChatSources.swift';

        it('중계 호스트 목록은 세 곳이 같다', () => {
            expect([...WEB_RELAY_HOSTS]).toEqual([...SOURCE_RELAY_HOSTS]);
            const swiftList = /static let relayHosts: \[String\] = \[([^\]]*)\]/.exec(readFileSync(join(REPO, SWIFT), 'utf8'))?.[1] ?? '';
            expect([...swiftList.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual([...SOURCE_RELAY_HOSTS]);
            expect(SOURCE_RELAY_HOSTS).toContain('news.google.com');
        });

        it('도메인 꼴 정규식은 세 곳이 같다', () => {
            const server = patternIn('apps/api/src/tools/web-search/format-sources.ts', /const DOMAIN_SHAPE_RE = \/(.+)\/;/);
            expect(server).toBeTruthy();
            expect(patternIn('apps/web/lib/citations.ts', /const DOMAIN_SHAPE_RE = \/(.+)\/;/)).toBe(server);
            expect(patternIn(SWIFT, /static let domainShapePattern = #"(.+)"#/)).toBe(server);
        });

        it('같은 입력에 서버(source 조립)와 웹(표시)이 같은 도메인을 낸다', () => {
            const G = 'https://news.google.com/rss/articles/CBMi1?oc=5';
            const cases: Array<[string, string | undefined, string]> = [
                [G, 'chosun.com', 'chosun.com'],
                [G, 'www.hani.co.kr', 'hani.co.kr'],
                [G, '조선일보', 'news.google.com'],
                [G, 'Chosun.com', 'news.google.com'],
                [G, 'news.google.com', 'news.google.com'],
                [G, undefined, 'news.google.com'],
                ['https://www.huffingtonpost.kr/article/261995', 'naver.com', 'huffingtonpost.kr'],
                ['https://example.com/a', 'chosun.com', 'example.com'],
            ];
            for (const [url, source, expected] of cases) {
                const host = sourceRefDomain(url);
                expect([url, source, relayOriginDomain(host, source) ?? host]).toEqual([url, source, expected]);
                expect([url, source, sourceDomain({ url, source })]).toEqual([url, source, expected]);
            }
        });
    });
});
