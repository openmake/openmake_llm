/**
 * 페이지 읽기 — extract_webpage 의 본체 (2026-12-15).
 *
 * 종전 extract_webpage 는 정규식으로 태그를 지우고 3000자에서 잘랐다. 메뉴·스크립트 글자가 앞을 채워 본문이 거의 남지 않았고,
 * EUC-KR 페이지는 UTF-8 로 풀려 깨졌고, 긴 글은 뒤를 읽을 방법이 없었다. 여기서는
 *  - 문자셋: 페이지가 선언한 대로 푼다(utils/response-text).
 *  - HTML 은 web_scrape 와 같은 변환(Readability 본문 추출 + turndown Markdown)을 쓴다.
 *  - 긴 본문은 CHUNK_CHARS 씩 잘라 offset 으로 이어 읽게 한다. 변환 결과는 잠시 보관해 이어 읽기가 같은 글을 본다.
 *  - PDF·이미지 같은 비텍스트 응답은 글자로 풀지 않고 알린다.
 * 사이트의 봇 차단은 우회하지 않는다(TLS 위장·챌린지 풀이·다른 수집기 사칭 없음) — 막힌 페이지는 상태 코드와 함께 그대로 알린다.
 * 나가는 요청의 SSRF 가드(safeFetch — hop 마다 검사)는 종전과 같다.
 *
 * @module tools/web-search/page-reader
 */
import { LRUCache } from 'lru-cache';
import { safeFetch } from '../../security/ssrf-guard';
import { browserHeaders } from '../../config/web-scraper';
import { LLM_TIMEOUTS } from '../../config/timeouts';
import { PAGE_READER_LIMITS } from '../../config/addon-tool-limits';
import { parseHtmlToMarkdown } from '../../utils/web-scraper';
import { finalPageUrl } from '../../utils/fetched-page-url';
import { readResponseText } from '../../utils/response-text';

/** 읽은 페이지 — 본문은 HTML 이면 Markdown, 텍스트 응답이면 그대로 */
export interface ReadPage {
    /** 출처로 쓸 주소 — 리디렉션을 따라갔으면 끝 주소 */
    url: string;
    title: string;
    text: string;
    /** HTTP 상태. 2xx 가 아니면 text 는 오류 페이지의 본문이다 */
    status: number;
    ok: boolean;
}

/** 본문의 한 조각 — [start, end) 글자, total 은 전체 글자 수 */
export interface PageChunk {
    part: string;
    start: number;
    end: number;
    total: number;
}

/** HTML 로 다루는 응답 종류(비어 있으면 HTML 로 본다 — 종류를 안 주는 서버가 있다) */
const HTML_TYPES: readonly string[] = ['', 'text/html', 'application/xhtml+xml'];

// 이어 읽기용 보관 — 키는 요청 주소. 첫 읽기(offset 0)는 늘 새로 받아 덮어쓴다.
const pages = new LRUCache<string, ReadPage>({ max: PAGE_READER_LIMITS.CACHE_MAX_PAGES, ttl: PAGE_READER_LIMITS.CACHE_TTL_MS });

/** 시험용 — 보관한 페이지를 비운다 */
export function clearPageCache(): void {
    pages.clear();
}

/** 빈 줄이 셋 이상 이어지면 둘로 — 변환 결과의 빈 블록 정리 */
function tidy(text: string): string {
    return text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// 읽기용 압축 규칙 — Markdown 의 괄호 안 주소는 turndown 이 `\(`·`\)` 로 이스케이프하므로 역슬래시 이스케이프를 한 글자로 본다.
/** 그림 `![alt](주소 "제목")` → alt(없으면 지움) */
const MD_IMAGE = /!\[((?:\\.|[^\]\\])*)\]\((?:\\.|[^)\\])*\)/g;
/** 글자가 빈 링크 `[](주소)` — 그림만 감싸던 링크가 그림을 지운 뒤 남은 것 */
const MD_EMPTY_LINK = /\[\s*\]\((?:\\.|[^)\\])*\)/g;
/** 링크의 제목 속성 `[글](주소 "제목")` → `[글](주소)` */
const MD_LINK_TITLE = /(\[(?:\\.|[^\]\\])*\]\((?:\\.|[^)\s\\])+)\s+"(?:\\.|[^"\\])*"\)/g;
/** turndown 이 Markdown 으로 못 바꾸고 남긴 배치용 HTML 태그(복잡한 표·정보 상자) */
const LEFTOVER_HTML_TAG = /<\/?(?:table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col|div|span|a|img|figure|figcaption|sup|sub|small|abbr|font|center|br|p|b|i|u)\b[^>]*>/gi;
/** 코드(펜스 블록·인라인)는 건드리지 않는다 — 코드 예시 속 `<div>` 같은 글자를 지우지 않게 */
const CODE_SEGMENT = /(```[\s\S]*?```|`[^`\n]*`)/;

/**
 * 모델이 읽을 본문으로 줄인다 — 그림·링크 제목·남은 배치 태그는 글자 상한(CHUNK_CHARS)만 먹고 내용이 없다
 * (2026-12-15 실측: 위키백과 첫 조각의 절반이 정보 상자 HTML·그림 주소였다). 링크 주소는 남긴다 — 다음에 읽을 페이지를 고르는 단서다.
 * web_scrape 는 구조를 그대로 두는 도구라 이 압축을 쓰지 않는다.
 */
export function compactForReading(markdown: string): string {
    return markdown.split(CODE_SEGMENT).map((part, i) => (i % 2 === 1 ? part : part
        .replace(MD_IMAGE, (_m, alt: string) => alt.trim())
        .replace(MD_EMPTY_LINK, '')
        .replace(MD_LINK_TITLE, '$1)')
        .replace(LEFTOVER_HTML_TAG, ' ')
        .replace(/[ \t]{2,}/g, ' '))).join('');
}

/** 페이지를 받아 본문으로 바꾼다. 비텍스트 응답은 Error(사유) — 호출부가 도구 오류로 알린다 */
async function fetchPage(url: string): Promise<ReadPage> {
    const response = await safeFetch(url, {
        headers: browserHeaders(),
        signal: AbortSignal.timeout(LLM_TIMEOUTS.WEB_SCRAPE_TIMEOUT_MS),
    });
    const contentType = (response.headers?.get?.('content-type') ?? '').toLowerCase();
    const mime = contentType.split(';')[0].trim();
    const isHtml = HTML_TYPES.includes(mime);
    if (!isHtml && !PAGE_READER_LIMITS.TEXT_CONTENT_TYPES.some((p) => mime.startsWith(p))) {
        await response.body?.cancel?.().catch(() => undefined);
        throw new Error(`텍스트 페이지가 아니라 읽지 않았습니다 (${mime})`);
    }
    const raw = await readResponseText(response, PAGE_READER_LIMITS.MAX_BODY_BYTES);
    const pageUrl = finalPageUrl(url, response.url);
    const status = response.status ?? 200;
    const ok = response.ok !== false;
    if (!isHtml) return { url: pageUrl, title: '', text: tidy(raw), status, ok };
    const converted = parseHtmlToMarkdown(raw, pageUrl, true);
    return { url: pageUrl, title: converted.title.replace(/\s+/g, ' ').trim(), text: tidy(compactForReading(converted.markdown)), status, ok };
}

/**
 * 페이지를 읽는다. 이어 읽기(offset > 0)는 보관한 변환 결과를 쓰고, 없으면(만료·다른 프로세스) 새로 받는다.
 * 정상 응답만 보관한다(오류 페이지를 이어 읽을 일은 없다).
 */
export async function readPage(url: string, offset: number): Promise<ReadPage> {
    if (offset > 0) {
        const kept = pages.get(url);
        if (kept) return kept;
    }
    const page = await fetchPage(url);
    if (page.ok && page.text) pages.set(url, page);
    return page;
}

/** 본문에서 offset 부터 size 글자 — offset 은 0 이상으로, 끝을 넘으면 빈 조각 */
export function pageChunk(text: string, offset: number, size: number = PAGE_READER_LIMITS.CHUNK_CHARS): PageChunk {
    const total = text.length;
    const start = Math.min(Math.max(0, Math.floor(offset)), total);
    const end = Math.min(total, start + Math.max(1, size));
    return { part: text.slice(start, end), start, end, total };
}

/** 도구 인자 offset — 숫자(또는 숫자 문자열)만, 그 밖은 0 (strict 스키마에서 null 로 올 수 있다) */
export function offsetArg(value: unknown): number {
    const n = typeof value === 'string' ? Number(value) : value;
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
