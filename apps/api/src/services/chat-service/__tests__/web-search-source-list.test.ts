/**
 * 웹검색 출처 목록 결정적 첨부 — 사전 주입 검색과 web_search 도구 호출이 한 턴에 함께 일어난 경우.
 *
 * 배경(2026-10-12 로컬 라이브): 도구 출처는 사전 주입 건수 뒤 번호(11~)를 받는데 번호표는 사전 주입
 * 컨텍스트에서만 만들어, 모델이 단 [출처 11]~ 인용이 죽은 마커로 지워지고 무관한 사전 검색 10건 전체가 붙었다.
 */
const mockInfo = jest.fn();
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ info: mockInfo, warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

import { appendDeterministicBlocks } from '../external-deterministic-append';
import { WEB_SEARCH_INJECTION } from '../../../config/runtime-limits';
import { sourceListItem } from '../../../sockets/ws-chat-locales';
import type { ChatMessageRequest } from '../../chat-service-types';
import type { StreamFromExternalContext } from '../external-provider';
import type { SearchSourceRef } from '../../../tools/web-search/types';

/** 사전 주입 컨텍스트(라벨형) — [출처 1]~[출처 count] */
function injectedContext(count: number): string {
    return Array.from({ length: count }, (_, i) => `[출처 ${i + 1}] 사전 ${i + 1}\n   URL: https://pre.example/${i + 1}\n   내용: 요약`).join('\n\n');
}

/** extract_webpage·web_scrape 로 읽은 페이지 1건 — registerPageSource 가 readPage 표시를 단다 */
function readPage(n: number, url: string, title = `읽은 ${n}`): SearchSourceRef[] {
    return [{ n, title, url, snippet: 's', readPage: true }];
}

/** web_search 도구 한 번의 구조화 출처 — 번호 from 부터 count 건 */
function toolSearch(from: number, count: number, host = 'tool'): SearchSourceRef[] {
    return Array.from({ length: count }, (_, i) => ({ n: from + i, title: `도구 ${from + i}`, url: `https://${host}.example/${from + i}`, snippet: 's' }));
}

function run(finalContent: string, opts: { webSearchContext?: string; toolSources?: SearchSourceRef[][] }): { out: string; streamed: string } {
    let streamed = '';
    const out = appendDeterministicBlocks({
        finalContent,
        onToken: (t) => { streamed += t; },
        generatedMediaMarkdowns: [],
        integrationBlocks: {},
        ...(opts.toolSources ? { toolSources: opts.toolSources } : {}),
        req: { message: 'm', userId: '3', webSearchContext: opts.webSearchContext, userLanguagePreference: 'ko' } as unknown as ChatMessageRequest,
        ctx: {} as StreamFromExternalContext,
    });
    return { out, streamed };
}

/** 첨부된 출처 목록의 번호들 — 번호 있는 항목(`- **N.** [제목](url)`)만 */
function listedNums(out: string): number[] {
    const block = out.split('**출처**')[1] ?? '';
    return [...block.matchAll(/^- \*\*(\d+)\.\*\* \[/gm)].map((m) => Number(m[1]));
}

/** 첨부된 출처 목록의 항목 — 번호 있는 꼴과 없는 꼴(`- [제목](url)`) 모두. n 은 번호 없는 항목이면 null */
function listedItems(out: string): Array<{ n: number | null; url: string }> {
    const block = out.split('**출처**')[1] ?? '';
    return [...block.matchAll(/^- (?:\*\*(\d+)\.\*\* )?\[[^\]\n]*\]\((\S+)\)$/gm)].map((m) => ({ n: m[1] ? Number(m[1]) : null, url: m[2] }));
}

/** 인용이 없는 목록 — 항목은 번호 없이 이 URL 들(순서대로)뿐이다 */
function expectUnnumberedList(out: string, urls: string[]): void {
    expect(listedItems(out)).toEqual(urls.map((url) => ({ n: null, url })));
    expect(listedNums(out)).toEqual([]);
}

describe('appendDeterministicBlocks — 사전 주입 + 도구 검색 출처', () => {
    it('도구 출처(11~) 인용은 보존되고 목록에는 인용된 도구 출처만 붙는다', () => {
        const { out, streamed } = run('환율이 올랐다 [출처 11]. 전망은 엇갈린다 [출처 13].', {
            webSearchContext: injectedContext(10),
            toolSources: [toolSearch(11, 10)],
        });
        expect(out).toContain('[출처 11]');
        expect(out).toContain('[출처 13]');
        expect(listedNums(out)).toEqual([11, 13]);
        expect(out).toContain('- **11.** [도구 11](https://tool.example/11)');
        expect(out).not.toContain('https://pre.example/');
        expect(streamed).toContain('- **13.** [도구 13](https://tool.example/13)');
    });

    it('사전 주입과 도구 출처를 섞어 인용하면 둘 다 목록에 붙는다', () => {
        const { out } = run('배경 [출처 2]. 최신 수치 [출처 12, 15].', {
            webSearchContext: injectedContext(10),
            toolSources: [toolSearch(11, 10)],
        });
        expect(listedNums(out)).toEqual([2, 12, 15]);
        expect(out).toContain('- **2.** [사전 2](https://pre.example/2)');
        expect(out).toContain('- **15.** [도구 15](https://tool.example/15)');
    });

    it('어느 쪽에도 없는 번호의 인용은 여전히 지운다', () => {
        const { out } = run('근거 [출처 11]. 지어낸 번호 [출처 40].', {
            webSearchContext: injectedContext(10),
            toolSources: [toolSearch(11, 10)],
        });
        expect(out).toContain('[출처 11]');
        expect(out).not.toContain('[출처 40]');
        expect(listedNums(out)).toEqual([11]);
    });

    it('읽은 페이지가 없는 턴에서 인용이 없으면 종전대로 가장 최근 도구 검색의 상위 N건만 붙는다 — 번호 없이', () => {
        const perSearch = WEB_SEARCH_INJECTION.MAX_RESULTS + 2;
        const first = toolSearch(11, perSearch, 'first');
        const last = toolSearch(11 + perSearch, perSearch, 'last');
        const { out } = run('인용 없이 쓴 답변.', {
            webSearchContext: injectedContext(10),
            toolSources: [first, last],
        });
        expectUnnumberedList(out, last.slice(0, WEB_SEARCH_INJECTION.MAX_RESULTS).map((s) => s.url));
        expect(out).not.toContain('https://pre.example/');
        expect(out).not.toContain('https://first.example/');
    });

    // 2026-12-05 운영: 종전엔 최근 검색 상위 N건에 읽은 페이지를 더해 붙여, 인용하지 않은 검색 결과가 출처로 보였다
    it('인용이 없을 때 검색 뒤에 읽은 페이지가 있으면 읽은 페이지만 붙인다 — 검색 결과·사전 주입은 붙이지 않는다', () => {
        const search = toolSearch(11, 4, 'search');
        const { out } = run('인용 없이 쓴 답변.', { webSearchContext: injectedContext(10), toolSources: [search, readPage(15, 'https://page.example/15')] });
        expectUnnumberedList(out, ['https://page.example/15']);
        expect(out).not.toContain('https://search.example/');
        expect(out).not.toContain('https://pre.example/');
    });

    it('인용이 없고 도구는 페이지 읽기만 했으면 읽은 페이지만 붙인다 — 사전 주입 전체를 붙이지 않는다', () => {
        const { out } = run('인용 없이 쓴 답변.', { webSearchContext: injectedContext(10), toolSources: [readPage(11, 'https://page.example/11')] });
        expectUnnumberedList(out, ['https://page.example/11']);
        expect(out).not.toContain('https://pre.example/');
    });

    it('도구 검색이 없던 턴은 종전대로 — 인용이 없으면 사전 주입 전체(번호 없이), 있으면 인용된 것만(번호 그대로)', () => {
        const none = run('인용 없이 쓴 답변.', { webSearchContext: injectedContext(10) });
        expectUnnumberedList(none.out, Array.from({ length: 10 }, (_, i) => `https://pre.example/${i + 1}`));

        const cited = run('근거 [출처 3]. 지어낸 번호 [출처 11].', { webSearchContext: injectedContext(10), toolSources: [] });
        expect(listedNums(cited.out)).toEqual([3]);
        expect(cited.out).not.toContain('[출처 11]');
    });

    it('모델이 출처 섹션을 직접 썼고 인용·URL 이 없으면 최근 도구 검색 상위 N건의 URL 을 보강한다', () => {
        const { out } = run('답변.\n\n**출처**\n- 도구 11\n- 도구 12', {
            webSearchContext: injectedContext(10),
            toolSources: [toolSearch(11, 3)],
        });
        expect(out).toContain('[11] https://tool.example/11');
        expect(out).toContain('[13] https://tool.example/13');
        expect(out).not.toContain('https://pre.example/');
    });
});

/**
 * 사전 주입 없이 모델이 web_search 도구만 부른 턴 — 번호표는 도구 출처(1~)뿐이다.
 * 인용이 있으면 사전 검색 턴과 같은 규칙으로 붙이고, 인용이 없으면 읽은 페이지만 번호 없이 붙인다.
 * 읽은 페이지도 없으면 아무것도 붙이지 않는다(검색 결과만으로는 근거 표시가 없다 — 검색 결과 10건이 덧붙는 소음 방지).
 */
describe('appendDeterministicBlocks — 도구 검색만 돈 턴', () => {
    it('인용이 있으면 인용된 도구 출처만 목록으로 붙는다', () => {
        const { out, streamed } = run('최신 수치 [출처 1]. 배경 [출처 4, 6].', { toolSources: [toolSearch(1, 10)] });
        expect(listedNums(out)).toEqual([1, 4, 6]);
        expect(out).toContain('- **4.** [도구 4](https://tool.example/4)');
        expect(streamed).toContain('**출처**\n- **1.** [도구 1](https://tool.example/1)');
    });

    it('번호마다 라벨을 되풀이한 묶음 인용 [출처 1, 출처 2] 도 인용으로 센다', () => {
        const { out } = run('최신 수치 [출처 1, 출처 2].', { toolSources: [toolSearch(1, 10)] });
        expect(out).toContain('[출처 1, 출처 2]');
        expect(listedNums(out)).toEqual([1, 2]);
    });

    it('인용이 없으면 아무것도 붙이지 않는다', () => {
        const body = '공식 문서를 읽고 정리한 답변.\n\n출처: [Node.js 릴리스](https://nodejs.org/en/about/previous-releases), [블로그](https://blog.example/a)';
        const { out, streamed } = run(body, { toolSources: [toolSearch(1, 10), toolSearch(11, 10, 'second')] });
        expect(out).toBe(body);
        expect(streamed).toBe('');
    });

    it('목록 밖 번호의 인용 마커는 지운다', () => {
        const { out } = run('근거 [출처 2]. 지어낸 번호 [출처 40].', { toolSources: [toolSearch(1, 10)] });
        expect(out).toContain('[출처 2]');
        expect(out).not.toContain('[출처 40]');
        expect(listedNums(out)).toEqual([2]);
    });

    it('목록 밖 번호만 인용했으면 마커만 지우고 목록은 붙이지 않는다', () => {
        const { out, streamed } = run('지어낸 번호 [출처 40].', { toolSources: [toolSearch(1, 10)] });
        expect(out).toBe('지어낸 번호.');
        expect(streamed).toBe('');
    });

    it('라벨 없는 대괄호 숫자(모델 자체 각주·코드)는 인용으로 보지 않는다', () => {
        const body = 'Bun 1.3 이 나왔다[1]. 예: `arr[3]`.\n\n[1] Bun 공식 블로그 https://bun.sh/blog\n[2] 릴리스 노트 https://github.com/oven-sh/bun/releases';
        const { out, streamed } = run(body, { toolSources: [toolSearch(1, 10)] });
        expect(out).toBe(body);
        expect(streamed).toBe('');
    });

    // 2026-10-12 로컬 라이브: 모델이 읽은 페이지까지 섞어 자기 번호로 `## 출처 목록` 을 쓰자, 도구 출처 번호표
    // 기준의 `🔗 URL` 보강이 같은 번호에 다른 URL 을 덧붙였다. 사전 주입이 없는 턴은 목록 작성 금지 지시도 없다.
    it('모델이 출처 섹션을 직접 썼으면 건드리지 않는다 — 번호가 모델 자체 목록 기준일 수 있다', () => {
        const body = '공식 발표 [출처 1]. 벤치마크 [출처 5]. 후속 [출처 12].\n\n## 출처 목록\n1 Bun Blog — https://bun.com/blog/bun-v1.3\n5 Mashblog — https://mashblog.com/posts/bun\n12 InfoQ — https://www.infoq.com/news/bun';
        const { out, streamed } = run(body, { toolSources: [toolSearch(1, 8)] });
        expect(out).toBe(body);
        expect(streamed).toBe('');
    });

    it('모델이 출처 섹션을 직접 썼고 인용이 없으면 보강하지 않는다', () => {
        const body = '답변.\n\n**출처**\n- 도구 1\n- 도구 2';
        const { out, streamed } = run(body, { toolSources: [toolSearch(1, 5)] });
        expect(out).toBe(body);
        expect(streamed).toBe('');
    });

    // extract_webpage·web_scrape 가 읽은 페이지도 출처 1건으로 등록된다 — 링크를 주고 "요약해줘" 한 턴처럼 읽기 도구만 돈 턴.
    // 라벨 인용이 있으면 번호 목록, 인용이 없거나 라벨 없는 [1] 만 있으면 읽은 페이지를 번호 없이 붙인다(본문은 그대로).
    it('읽은 페이지 1건만 있는 턴 — [출처 1] 로 인용하면 그 페이지가 목록에 붙는다', () => {
        const page: SearchSourceRef[] = [{ n: 1, title: 'Bun 1.3', url: 'https://bun.sh/blog/bun-v1.3', snippet: 's', readPage: true }];
        const { out, streamed } = run('Bun 1.3 이 나왔다 [출처 1].', { toolSources: [page] });
        expect(listedNums(out)).toEqual([1]);
        expect(streamed).toContain('**출처**\n- **1.** [Bun 1.3](https://bun.sh/blog/bun-v1.3)');
    });

    // 2026-12-05 결정 변경: 종전엔 아무것도 붙이지 않았다 — 주소를 준 턴이 사전 검색을 건너뛰면서(#2268) 읽은 글의 출처가 사라졌다
    it('읽은 페이지 1건만 있는 턴 — 인용이 없거나 라벨 없는 [1] 만 있으면 그 페이지를 번호 없이 붙인다', () => {
        const page: SearchSourceRef[] = [{ n: 1, title: 'Bun 1.3', url: 'https://bun.sh/blog/bun-v1.3', snippet: 's', readPage: true }];
        for (const body of ['링크의 글을 요약하면 이렇다.', '요약하면 이렇다 [1].']) {
            const { out, streamed } = run(body, { toolSources: [page] });
            expect(out).toBe(`${body}${streamed}`);
            expect(streamed).toBe('\n\n---\n\n**출처**\n- [Bun 1.3](https://bun.sh/blog/bun-v1.3)');
        }
    });

    it('검색 뒤에 읽은 페이지(검색 결과 뒤 번호)를 인용하면 읽은 페이지가 목록에 붙는다', () => {
        const page: SearchSourceRef[] = [{ n: 11, title: 'Bun 1.3', url: 'https://bun.sh/blog/bun-v1.3', snippet: 's', readPage: true }];
        const { out } = run('공식 발표 [출처 11]. 반응 [출처 2].', { toolSources: [toolSearch(1, 10), page] });
        expect(listedNums(out)).toEqual([11, 2]);
        expect(out).toContain('- **11.** [Bun 1.3](https://bun.sh/blog/bun-v1.3)');
    });

    it('도구 검색이 결과 없이 끝난 턴은 건드리지 않는다', () => {
        const { out, streamed } = run('검색 결과가 없었다 [출처 1].', { toolSources: [[]] });
        expect(out).toBe('검색 결과가 없었다 [출처 1].');
        expect(streamed).toBe('');
    });
});

/**
 * 도구 검색만 돈 턴 — 모델이 쓴 출처 섹션의 판정(2026-10-12).
 * 모델이 섹션을 직접 썼으면 URL 유무와 상관없이 서버는 아무것도 하지 않는다 — 모델이 자기 번호로 목록을 쓰면
 * 도구 번호표 기준의 목록은 번호만 같은 엉뚱한 출처가 된다(로컬 라이브: 모델 1번 = Bun 공식 블로그, 도구 1번 = 무관한 페이지).
 * 섹션 인식은 헤딩·굵은 글씨에 더해 평문 `(수식어) 출처:` 줄까지 — 스테이징에서 `검색 결과 출처:` 평문 줄이 안 걸렸다.
 */
describe('appendDeterministicBlocks — 도구 검색만 돈 턴의 모델 출처 섹션', () => {
    const untouched = (body: string) => {
        const { out, streamed } = run(body, { toolSources: [toolSearch(1, 8)] });
        expect(out).toBe(body);
        expect(streamed).toBe('');
    };

    it('평문 섹션에 URL 이 있으면 건드리지 않는다', () => {
        untouched('공식 발표 [출처 1]. 벤치마크 [출처 5]. 후속 [출처 12].\n\n검색 결과 출처:\n1 Bun Blog — https://bun.com/blog/bun-v1.3\n5 Mashblog — https://mashblog.com/posts/bun\n12 InfoQ — https://www.infoq.com/news/bun');
    });

    it('평문 섹션(URL 있음) 뒤에 맺음말이 와도 건드리지 않는다', () => {
        untouched('공식 발표 [출처 1].\n\n출처:\n- [Bun Blog](https://bun.com/blog/bun-v1.3)\n- [InfoQ](https://www.infoq.com/news/bun)\n\n더 궁금한 점이 있으면 말씀해 주세요.');
    });

    it('답변 마지막 줄의 한 줄 평문 섹션(URL 있음)도 건드리지 않는다', () => {
        untouched('공식 발표 [출처 1].\n\n참고 출처: [Bun Blog](https://bun.com/blog/bun-v1.3), [InfoQ](https://www.infoq.com/news/bun)');
    });

    it('다른 언어 라벨·복수형·전각 콜론의 평문 섹션도 같은 규칙이다', () => {
        untouched('Released [Source 1].\n\nSources:\n1. Bun Blog https://bun.com/blog/bun-v1.3');
        untouched('発表 [出典 1]。\n\n出典：\n- https://bun.com/blog/bun-v1.3');
    });

    it('평문 섹션에 URL 이 없어도 건드리지 않는다 — 목록이 두 번 보이지 않는다', () => {
        untouched('수치 [출처 2]. 배경 [출처 5]. 지어낸 번호 [출처 40].\n\n검색 결과 출처:\n2 nxplace.com — 요약\n5 example.org — 요약');
    });

    it('헤딩·굵은 글씨 섹션에 URL 이 없어도 건드리지 않는다 — 모델 자체 번호일 수 있다', () => {
        untouched('공식 발표 [출처 1]. 보도 [출처 2].\n\n## 출처 목록\n\n1 Bun 공식 블로그 "Bun 1.3" — bun.com/blog/bun-v1.3\n2 InfoQ — infoq.com');
        untouched('수치 [출처 3].\n\n**출처**\n- 도구 3');
    });

    it('본문 중간의 한 줄 "출처: …" 표기는 섹션으로 보지 않는다 — URL 이 있어도 서버 목록이 붙는다', () => {
        const { out } = run('인구는 줄었다 [출처 2].\n출처: 통계청 (https://kostat.go.kr)\n\n다음으로 물가는 올랐다 [출처 4]. 자세한 내용은 https://example.org/cpi 를 보라.', { toolSources: [toolSearch(1, 8)] });
        expect(listedNums(out)).toEqual([2, 4]);
    });

    it('콜론 뒤가 빈 평문 줄이라도 바로 뒤가 목록이 아니면 섹션으로 보지 않는다', () => {
        const { out } = run('인구는 줄었다 [출처 2].\n\n출처:\n통계청이 낸 자료를 보면 https://kostat.go.kr 에 표가 있다.', { toolSources: [toolSearch(1, 8)] });
        expect(listedNums(out)).toEqual([2]);
    });

    it('사전 주입 턴은 평문 섹션을 섹션으로 보지 않는다(종전 그대로) — URL 이 있어도 인용된 출처 목록이 붙는다', () => {
        const { out } = run('근거 [출처 3].\n\n검색 결과 출처:\n3 사전 3 — https://pre.example/3', { webSearchContext: injectedContext(10) });
        expect(listedNums(out)).toEqual([3]);
    });
});

/**
 * 출처 목록에는 본문이 인용한 것과 모델이 직접 읽은 페이지만 (2026-12-05 운영 v1.162.4 신고 — "출처 URL 이 모두 가짜 같다").
 * 사전 검색 18건 + 모델의 web_search 2회 + extract_webpage 로 읽은 포럼 페이지, 본문 인용은 없음(사고 요약 안에만 [출처 11]).
 * 종전엔 인용이 없다는 이유로 가장 최근 web_search 결과(X 도움말·네이버 지식백과 "독립신문(영문)")가 읽은 페이지와 함께 붙었다.
 */
describe('appendDeterministicBlocks — 출처 목록은 인용한 것과 읽은 페이지만', () => {
    /** 운영 대화의 모양 — 번호표: 사전 1~18, forum 검색 19~23, X 검색 24~31, 읽은 페이지 32~38 */
    function liveTurn() {
        const forumSearch: SearchSourceRef[] = [19, 20, 21, 22, 23].map((n) => ({ n, title: `Cosmos forum hit ${n}`, url: `https://forum.cosmos.network/t/hit-${n}`, snippet: 's' }));
        const xSearch: SearchSourceRef[] = [
            ...[24, 25, 26, 27].map((n) => ({ n, title: `X 고객센터 ${n}`, url: `https://help.x.com/ko/using-x/${n}`, snippet: 's' })),
            ...[28, 29, 30, 31].map((n) => ({ n, title: `독립신문 1897년 ${n} (영문)`, url: `https://terms.naver.com/entry.naver?docId=${n}`, snippet: 's' })),
        ];
        const pages = [
            readPage(32, 'https://forum.cosmos.network/top?period=monthly', 'Top topics'),
            readPage(33, 'https://forum.cosmos.network/latest', 'Latest topics'),
            readPage(34, 'https://forum.cosmos.network/t/prop-1013', 'Prop 1013'),
            readPage(35, 'https://forum.cosmos.network/t/atom-tokenomics', 'ATOM tokenomics'),
            readPage(36, 'https://forum.cosmos.network/t/ics-sunset', 'ICS sunset'),
            readPage(37, 'https://forum.cosmos.network/t/liquid-staking', 'Liquid staking'),
            readPage(38, 'https://x.com/cosmoshub', 'Cosmos Hub (@cosmoshub) / X'),
        ];
        return { forumSearch, xSearch, pages };
    }
    const BODY = '## 최근 1개월 주요 주제\n\n1. ATOM 토큰 경제 개편 — [Prop 1013](https://forum.cosmos.network/t/prop-1013) 논의가 가장 활발했다.\n2. ICS 종료 논의.';

    // 2026-12-05 사용자 결정: 인용이 없는 목록을 원래 번호로 쓰면 `32.` 부터 시작해 앞이 빠진 목록처럼 보인다 — 번호 없이 제목과 링크만
    it('운영 회귀: 인용 없이 읽은 페이지로 쓴 답 — 목록은 읽은 페이지 7건뿐(번호 없이), 검색 결과(X 도움말·백과)와 사전 검색은 없다', () => {
        const { forumSearch, xSearch, pages } = liveTurn();
        const { out, streamed } = run(BODY, { webSearchContext: injectedContext(18), toolSources: [forumSearch, xSearch, ...pages] });
        expectUnnumberedList(out, pages.map(([p]) => p.url));
        expect(out).not.toContain('help.x.com');
        expect(out).not.toContain('terms.naver.com');
        expect(out).not.toContain('https://pre.example/');
        expect(out).not.toContain('https://forum.cosmos.network/t/hit-');
        expect(streamed).toContain('**출처**\n- [Top topics](https://forum.cosmos.network/top?period=monthly)\n');
        expect(streamed).toContain('- [Cosmos Hub (@cosmoshub) / X](https://x.com/cosmoshub)');
        expect(streamed).not.toMatch(/\*\*3[2-8]\.\*\*/);
        // 본문은 append-only — 모델이 쓴 글은 그대로다
        expect(out.startsWith(BODY)).toBe(true);
    });

    it('인용이 있으면 인용한 것(인용 순서) 뒤에 인용하지 않은 읽은 페이지를 붙인다 — 번호는 전부 원래 번호, 인용 안 한 검색 결과는 없다', () => {
        const { forumSearch, xSearch, pages } = liveTurn();
        const { out } = run(`${BODY}\n\n토큰 경제 개편이 가격에 가장 큰 영향 [출처 34]. 배경 [출처 3, 20].`, {
            webSearchContext: injectedContext(18), toolSources: [forumSearch, xSearch, ...pages],
        });
        expect(listedNums(out)).toEqual([34, 3, 20, 32, 33, 35, 36, 37, 38]);
        // 한 목록 안에 번호 없는 항목이 섞이지 않는다 — 덧붙은 읽은 페이지도 번호를 둔다
        expect(listedItems(out).every((item) => item.n !== null)).toBe(true);
        expect(listedItems(out)).toHaveLength(9);
        expect(out).toContain('- **34.** [Prop 1013](https://forum.cosmos.network/t/prop-1013)');
        expect(out).not.toContain('help.x.com');
        expect(out).not.toContain('terms.naver.com');
    });

    it('인용한 출처에 URL 이 없어 목록에 인용 항목이 하나도 실리지 않으면 번호 없이 쓴다', () => {
        const noUrl: SearchSourceRef[] = [{ n: 11, title: 'URL 없음 A', url: '', snippet: 's' }, { n: 12, title: 'URL 없음 B', url: '', snippet: 's' }];
        const { out } = run('근거 [출처 11].', { webSearchContext: injectedContext(10), toolSources: [noUrl, readPage(13, 'https://page.example/13')] });
        expect(out).toContain('[출처 11]');
        expectUnnumberedList(out, ['https://page.example/13']);
    });

    it('결과 1건짜리 검색은 읽은 페이지가 아니다 — 읽은 페이지가 있으면 인용 안 한 1건 검색은 붙이지 않는다', () => {
        const oneHit: SearchSourceRef[] = [{ n: 11, title: '검색 1건', url: 'https://one.example/11', snippet: 's' }];
        const { out } = run('인용 없이 쓴 답변.', { webSearchContext: injectedContext(10), toolSources: [oneHit, readPage(12, 'https://page.example/12')] });
        expectUnnumberedList(out, ['https://page.example/12']);
    });

    it('같은 페이지를 두 번 읽어도 목록에는 한 번', () => {
        const { out } = run('인용 없이 쓴 답변.', {
            webSearchContext: injectedContext(10),
            toolSources: [readPage(11, 'https://page.example/a'), readPage(12, 'https://page.example/a'), readPage(13, 'https://page.example/b')],
        });
        expectUnnumberedList(out, ['https://page.example/a', 'https://page.example/b']);
    });

    it('항목 꼴은 템플릿을 따르고, 제목의 자리 표시 같은 글자는 다시 바뀌지 않는다', () => {
        expect(sourceListItem('numbered', { n: '7', title: 'T', url: 'https://u.example' })).toBe('- **7.** [T](https://u.example)');
        expect(sourceListItem('plain', { n: '7', title: 'a {url} b {n}', url: 'https://u.example' })).toBe('- [a {url} b {n}](https://u.example)');
    });

    it('모델이 출처 섹션을 직접 썼고 인용·URL 이 없으면 읽은 페이지의 URL 만 보강한다', () => {
        const { out } = run('답변.\n\n**출처**\n- 포럼 최신 글', {
            webSearchContext: injectedContext(10),
            toolSources: [toolSearch(11, 3), readPage(14, 'https://page.example/14')],
        });
        expect(out).toContain('[14] https://page.example/14');
        expect(out).not.toContain('https://tool.example/');
        expect(out).not.toContain('https://pre.example/');
    });

    // 2026-12-05 결정 변경: 인용이 없을 때 종전엔 아무것도 붙이지 않았다 — 사전 주입 턴과 같이 읽은 페이지만 붙인다
    it('도구 검색만 돈 턴도 인용이 있으면 인용 안 한 읽은 페이지를 붙인다 — 인용이 없으면 읽은 페이지만 번호 없이', () => {
        const cited = run('최신 수치 [출처 2].', { toolSources: [toolSearch(1, 10), readPage(11, 'https://page.example/11')] });
        expect(listedNums(cited.out)).toEqual([2, 11]);

        const none = run('링크의 글을 요약하면 이렇다.', { toolSources: [toolSearch(1, 10), readPage(11, 'https://page.example/11')] });
        expectUnnumberedList(none.out, ['https://page.example/11']);
        expect(none.out).not.toContain('https://tool.example/');
    });
});

/**
 * 사전 주입이 없는 턴의 읽은 페이지 (2026-12-05 운영 v1.162.7 라이브 테스트).
 * 주소를 준 질문은 사전 검색을 건너뛰어(#2268) 도구 검색만 도는 턴이 됐고, "인용이 없으면 읽은 페이지만"(#2267)은
 * 사전 주입 턴에만 걸려 있어 — 포럼을 읽고 쓴 답 끝에 출처 목록이 아예 없었다.
 */
describe('appendDeterministicBlocks — 사전 주입 없는 턴의 읽은 페이지', () => {
    /** 라이브 질문 A 의 모양 — web_search 2회(포럼 검색 1~8, 무관한 X 도움말·백과 9~13) + 읽은 포럼 페이지 14·15 */
    function liveTurnA() {
        const forumSearch: SearchSourceRef[] = Array.from({ length: 8 }, (_, i) => ({ n: i + 1, title: `Cosmos forum hit ${i + 1}`, url: `https://forum.cosmos.network/t/hit-${i + 1}`, snippet: 's' }));
        const xSearch: SearchSourceRef[] = [
            ...[9, 10, 11].map((n) => ({ n, title: `X 고객센터 ${n}`, url: `https://help.x.com/ko/using-x/${n}`, snippet: 's' })),
            ...[12, 13].map((n) => ({ n, title: `독립신문 ${n} (영문)`, url: `https://terms.naver.com/entry.naver?docId=${n}`, snippet: 's' })),
        ];
        const pages = [
            readPage(14, 'https://forum.cosmos.network/top?period=monthly', 'Top topics'),
            readPage(15, 'https://forum.cosmos.network/latest', 'Latest topics'),
        ];
        return [forumSearch, xSearch, ...pages];
    }
    const BODY_A = '## 최근 1개월 주요 주제\n\n1. ATOM 토큰 경제 개편 논의가 가장 활발했다.\n2. ICS 종료 논의.';

    beforeEach(() => mockInfo.mockClear());

    it('① 라이브 A: 검색 2회 + 읽은 페이지 2건, 인용 0 — 읽은 페이지 2건만 번호 없이 붙고 로그를 남긴다', () => {
        const { out, streamed } = run(BODY_A, { toolSources: liveTurnA() });
        expectUnnumberedList(out, ['https://forum.cosmos.network/top?period=monthly', 'https://forum.cosmos.network/latest']);
        expect(streamed).toBe('\n\n---\n\n**출처**\n- [Top topics](https://forum.cosmos.network/top?period=monthly)\n- [Latest topics](https://forum.cosmos.network/latest)');
        expect(out).toBe(`${BODY_A}${streamed}`);
        expect(out).not.toContain('help.x.com');
        expect(out).not.toContain('terms.naver.com');
        expect(out).not.toContain('https://forum.cosmos.network/t/hit-');
        expect(mockInfo).toHaveBeenCalledWith(expect.stringContaining('🔗 웹검색 출처 2개 자동 첨부 (서버 canonical, 읽은 페이지, 인용 0·읽은 페이지 2, 번호 없음)'));
    });

    it('② 라이브 C: 글 하나를 읽고 요약 — 읽은 페이지 1건만 번호 없이 붙는다', () => {
        const url = 'https://forum.cosmos.network/t/cosmos-hub-roadmap-1-of-4/17664';
        const body = '- 첫째 요점.\n- 둘째 요점.\n- 셋째 요점.';
        const { out } = run(body, { toolSources: [readPage(1, url, 'Cosmos Hub Roadmap (1 of 4)')] });
        expectUnnumberedList(out, [url]);
        expect(out.startsWith(body)).toBe(true);
        expect(mockInfo).toHaveBeenCalledWith(expect.stringContaining('🔗 웹검색 출처 1개 자동 첨부'));
    });

    it('③ 읽은 페이지가 없고 인용도 없으면 종전대로 목록이 없다 — 검색 결과는 덧붙이지 않는다', () => {
        const [forumSearch, xSearch] = liveTurnA();
        const { out, streamed } = run(BODY_A, { toolSources: [forumSearch, xSearch] });
        expect(out).toBe(BODY_A);
        expect(streamed).toBe('');
        expect(mockInfo).not.toHaveBeenCalledWith(expect.stringContaining('🔗'));
    });

    it('④ 모델이 출처 섹션을 직접 썼으면 읽은 페이지가 있어도 건드리지 않는다(종전)', () => {
        const bodies = [
            `${BODY_A}\n\n출처:\n- [Top topics](https://forum.cosmos.network/top?period=monthly)\n- [Latest](https://forum.cosmos.network/latest)`,
            `${BODY_A}\n\n참고 출처: Cosmos 포럼 인기 글, 최신 글`,
            `${BODY_A}\n\n## 출처\n- Cosmos 포럼`,
        ];
        for (const body of bodies) {
            const { out, streamed } = run(body, { toolSources: liveTurnA() });
            expect(out).toBe(body);
            expect(streamed).toBe('');
        }
    });

    it('⑤ 라벨 인용이 있으면 종전대로 번호 목록 — 인용한 것 뒤에 인용하지 않은 읽은 페이지, 인용 안 한 검색 결과는 없다', () => {
        const { out } = run(`${BODY_A}\n\n최신 글 목록 기준 [출처 15]. 배경 [출처 3].`, { toolSources: liveTurnA() });
        expect(listedNums(out)).toEqual([15, 3, 14]);
        expect(listedItems(out).every((item) => item.n !== null)).toBe(true);
        expect(out).not.toContain('help.x.com');
    });

    // 판단(2026-12-05): 본문에 이미 링크로 적은 읽은 페이지도 목록에 그대로 싣는다 — 사전 주입 턴(#2267)과 같은 규칙
    it('본문이 읽은 페이지를 링크로 이미 적었어도 목록은 그대로 붙는다(출처 섹션이 아니면 중복을 걸러내지 않는다)', () => {
        const body = '[인기 글](https://forum.cosmos.network/top?period=monthly)과 [최신 글](https://forum.cosmos.network/latest)을 보면 토큰 경제 논의가 가장 많다.';
        const { out } = run(body, { toolSources: liveTurnA() });
        expectUnnumberedList(out, ['https://forum.cosmos.network/top?period=monthly', 'https://forum.cosmos.network/latest']);
    });
});

it('답에 닫히지 않은 대괄호가 많아도 출처 목록을 금방 붙이고, 여러 번호를 단 인용도 모두 센다', () => {
    const started = performance.now();
    const { out } = run(`본문이다 [출처 2, 3]. ${'[1'.repeat(2_000)}`, { webSearchContext: injectedContext(5) });
    expect(performance.now() - started).toBeLessThan(500);
    for (const n of [2, 3]) expect(out).toContain(`https://pre.example/${n}`);
    expect(out).not.toContain('https://pre.example/4');
});
