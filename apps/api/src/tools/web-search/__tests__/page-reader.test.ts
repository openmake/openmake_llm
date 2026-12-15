/**
 * extract_webpage 읽기 (2026-12-15) — 본문 추출·이어 읽기(offset)·문자셋·비텍스트 응답.
 *
 * 배경: 종전은 정규식으로 태그를 지우고 3000자에서 잘라 메뉴·스크립트 글자가 앞을 채웠고, EUC-KR 페이지는 깨졌고,
 * 긴 글의 뒤를 읽을 방법이 없었다.
 */
const mockSafeFetch = jest.fn();

jest.mock('../../../security/ssrf-guard', () => ({
    ...jest.requireActual('../../../security/ssrf-guard'),
    safeFetch: mockSafeFetch,
}));
// HTML→본문 변환 대역(jest 는 실물 jsdom·readability·turndown 을 못 읽는다 — html-standin 머리말). 본문 추출 품질은 실물로 따로 확인한다.
jest.mock('jsdom', () => require('./html-standin').htmlStandin);

import { webSearchTools } from '../tools';
import { clearPageCache, compactForReading, offsetArg, pageChunk } from '../page-reader';
import { decodeBody } from '../../../utils/response-text';
import { PAGE_READER_LIMITS } from '../../../config/addon-tool-limits';

const extract = webSearchTools.find((t) => t.tool.name === 'extract_webpage')!;
const textOf = (r: { content: Array<{ text?: string }> }) => r.content[0].text ?? '';
const URL_A = 'https://example.com/post';

/** 헤더·바이트 본문을 가진 응답 대역 */
function respond(bytes: Uint8Array, contentType: string, init: { status?: number; url?: string } = {}) {
    const status = init.status ?? 200;
    return {
        ok: status >= 200 && status < 300,
        status,
        url: init.url ?? '',
        headers: new Headers({ 'content-type': contentType }),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
}
const utf8 = (s: string) => new TextEncoder().encode(s);
/** ASCII 조각과 원시 바이트를 이어 붙인다 */
const concat = (...parts: Array<string | number[]>) =>
    Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...utf8(p)] : p)));
/** "한글" 의 EUC-KR 바이트 */
const HANGUL_EUC_KR = [0xc7, 0xd1, 0xb1, 0xdb];

describe('extract_webpage 읽기', () => {
    afterEach(() => {
        mockSafeFetch.mockReset();
        clearPageCache();
    });

    it('HTML 은 본문 변환(web_scrape 와 같은 변환)을 거치고 <head> 의 스크립트 글자는 싣지 않는다', async () => {
        mockSafeFetch.mockResolvedValueOnce(respond(utf8(
            '<html><head><title>글 제목</title><script>var tracking = "스크립트 글자";</script></head>'
            + '<body><p>본문 문단</p></body></html>',
        ), 'text/html; charset=utf-8'));
        const text = textOf(await extract.handler({ url: URL_A }));
        expect(text).toBe('본문 문단');
    });

    it('텍스트 응답(text/plain·JSON)은 변환하지 않고 그대로 싣는다', async () => {
        mockSafeFetch.mockResolvedValueOnce(respond(utf8('{"a": "<b>그대로</b>"}'), 'application/json'));
        expect(textOf(await extract.handler({ url: URL_A }))).toBe('{"a": "<b>그대로</b>"}');
    });

    it('긴 본문은 CHUNK_CHARS 만큼 주고 이어 읽을 offset 을 알린다 — offset 으로 다음 조각을 받는다', async () => {
        const body = 'x'.repeat(PAGE_READER_LIMITS.CHUNK_CHARS * 2 + 100);
        mockSafeFetch.mockResolvedValueOnce(respond(utf8(body), 'text/plain'));
        const first = textOf(await extract.handler({ url: URL_A }));
        const total = body.length;
        const end = PAGE_READER_LIMITS.CHUNK_CHARS;
        expect(first).toContain(`[본문 0–${end}자 / 전체 ${total}자 — 이어 읽으려면 offset=${end}]`);
        expect(first.startsWith('x'.repeat(end))).toBe(true);

        // 이어 읽기는 보관한 변환 결과를 쓴다 — 다시 받지 않는다
        const second = textOf(await extract.handler({ url: URL_A, offset: end }));
        expect(mockSafeFetch).toHaveBeenCalledTimes(1);
        expect(second).toContain(`offset=${end * 2}]`);

        const last = textOf(await extract.handler({ url: URL_A, offset: end * 2 }));
        expect(last).toBe('x'.repeat(100));
    });

    it('보관본이 없으면(만료·재시작) 이어 읽기도 새로 받는다', async () => {
        mockSafeFetch.mockResolvedValueOnce(respond(utf8('y'.repeat(PAGE_READER_LIMITS.CHUNK_CHARS + 10)), 'text/plain'));
        const r = textOf(await extract.handler({ url: URL_A, offset: PAGE_READER_LIMITS.CHUNK_CHARS }));
        expect(mockSafeFetch).toHaveBeenCalledTimes(1);
        expect(r).toBe('y'.repeat(10));
    });

    it('offset 이 본문 끝을 넘으면 그렇다고 알린다', async () => {
        mockSafeFetch.mockResolvedValueOnce(respond(utf8('짧은 글'), 'text/plain'));
        expect(textOf(await extract.handler({ url: URL_A, offset: 999 }))).toBe('(offset 이 본문 끝을 넘었습니다)');
    });

    it('Content-Type 의 charset(EUC-KR)으로 푼다', async () => {
        mockSafeFetch.mockResolvedValueOnce(respond(concat('<html><body><p>', HANGUL_EUC_KR, ' body</p></body></html>'), 'text/html; charset=EUC-KR'));
        expect(textOf(await extract.handler({ url: URL_A }))).toContain('한글 body');
    });

    it('헤더에 charset 이 없으면 <meta charset> 을 따른다', async () => {
        mockSafeFetch.mockResolvedValueOnce(respond(concat('<html><head><meta charset="euc-kr"></head><body><p>', HANGUL_EUC_KR, '</p></body></html>'), 'text/html'));
        expect(textOf(await extract.handler({ url: URL_A }))).toContain('한글');
    });

    it('막힌 페이지(본문 없는 403)는 상태만 알린다 — 스크립트 페이지 안내를 붙이지 않는다', async () => {
        mockSafeFetch.mockResolvedValueOnce(respond(new Uint8Array(0), 'text/html', { status: 403 }));
        const r = await extract.handler({ url: URL_A }, { userId: '3', role: 'user', sourceNumberBase: 0 });
        expect(textOf(r)).toBe('HTTP 403 — 페이지를 정상적으로 읽지 못했습니다.');
        expect(r.sources).toBeUndefined();
    });

    it('본문이 빈 정상 페이지는 스크립트로 그리는 페이지일 수 있다고 알린다', async () => {
        mockSafeFetch.mockResolvedValueOnce(respond(utf8('<html><body><div id="root"></div></body></html>'), 'text/html'));
        expect(textOf(await extract.handler({ url: URL_A }))).toContain('스크립트로 내용을 그리는 페이지');
    });

    it('PDF·이미지 같은 비텍스트 응답은 글자로 풀지 않고 오류로 알린다', async () => {
        mockSafeFetch.mockResolvedValueOnce(respond(concat('%PDF-1.7 binary'), 'application/pdf'));
        const r = await extract.handler({ url: URL_A }, { userId: '3', role: 'user', sourceNumberBase: 0 });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('application/pdf');
        expect(r.sources).toBeUndefined();
    });

    it('반복 가드에서 빠지는 페이지 읽기 도구로 선언돼 있다', () => {
        expect(extract.readsPages).toBe(true);
        expect(extract.tool.inputSchema.properties).toHaveProperty('offset');
        expect(extract.tool.inputSchema.required).toEqual(['url']);
    });
});

describe('page-reader 조각·인자', () => {
    it('pageChunk 는 [start,end) 와 전체 길이를 준다', () => {
        expect(pageChunk('abcdef', 2, 3)).toEqual({ part: 'cde', start: 2, end: 5, total: 6 });
        expect(pageChunk('abc', -5, 2)).toEqual({ part: 'ab', start: 0, end: 2, total: 3 });
        expect(pageChunk('abc', 10, 2)).toEqual({ part: '', start: 3, end: 3, total: 3 });
    });

    it('offsetArg 는 양의 정수만 — null·음수·숫자 아닌 값은 0', () => {
        expect(offsetArg(6000)).toBe(6000);
        expect(offsetArg('6000')).toBe(6000);
        expect(offsetArg(12.7)).toBe(12);
        expect(offsetArg(null)).toBe(0);
        expect(offsetArg(-1)).toBe(0);
        expect(offsetArg('abc')).toBe(0);
        expect(offsetArg(undefined)).toBe(0);
    });
});

describe('compactForReading — 글자 상한만 먹는 표기를 걷어낸다', () => {
    it('그림은 alt 만 남기고(없으면 지움), 그림만 감싼 링크도 지운다', () => {
        expect(compactForReading('앞 ![로고](https://x/logo.svg) 뒤')).toBe('앞 로고 뒤');
        expect(compactForReading('앞 ![](https://x/a.svg) 뒤')).toBe('앞 뒤');
        expect(compactForReading('[![](https://x/a.png)](https://x/page "설명") 본문')).toBe(' 본문');
    });

    it('링크 주소는 남기고 제목 속성만 뗀다 — 이스케이프된 괄호가 든 주소도', () => {
        expect(compactForReading('[남한 (십국)](https://ko.wikipedia.org/wiki/%EB%82%A8_\\(%EC%8B%AD\\) "남한 (십국)") 문서'))
            .toBe('[남한 (십국)](https://ko.wikipedia.org/wiki/%EB%82%A8_\\(%EC%8B%AD\\)) 문서');
        expect(compactForReading('[글](https://x/a)')).toBe('[글](https://x/a)');
    });

    it('turndown 이 남긴 배치용 HTML 태그를 지운다', () => {
        expect(compactForReading('<table><tbody><tr><td><span typeof="mw:File">수도</span></td><td>서울</td></tr></tbody></table>'))
            .toBe(' 수도 서울 ');
    });

    it('코드(펜스·인라인) 안은 건드리지 않는다', () => {
        const md = '설명 `<div>` 태그\n\n```html\n<table><tr><td>![x](y)</td></tr></table>\n```\n끝 <span>s</span>';
        expect(compactForReading(md)).toBe('설명 `<div>` 태그\n\n```html\n<table><tr><td>![x](y)</td></tr></table>\n```\n끝 s ');
    });
});

describe('decodeBody', () => {
    it('알 수 없는 charset 선언은 무시하고 UTF-8 로 푼다', () => {
        expect(decodeBody(utf8('본문'), 'text/html; charset=nope-404')).toBe('본문');
    });

    it('헤더 선언이 meta 선언보다 우선한다', () => {
        const bytes = concat('<meta charset="utf-8">', HANGUL_EUC_KR);
        expect(decodeBody(bytes, 'text/html; charset=euc-kr')).toContain('한글');
    });
});
