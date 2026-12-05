/**
 * 검색 결과 → LLM 컨텍스트/프롬프트 주입용 문자열 포맷터 (단일 지점).
 *
 * 기존에 ws-chat-handler · web-search.routes · 팩트체크 프롬프트 · tools 4곳에
 * 동일한 `[N] title/URL/snippet` 포맷이 중복돼, 주입 캡(결과 수·snippet 길이)이 한 곳에만
 * 적용되는 불일치가 있었다. 이 헬퍼로 포맷과 캡 정책을 한 곳에서 관리한다.
 *
 * @module mcp/web-search/format-sources
 */
import type { SearchResult, SearchSourceRef } from './types';
import { SOURCE_RELAY_HOSTS } from '../../config/source-relay-hosts';

interface FormatSourcesOptions {
    /** 주입할 상위 결과 수 (0/미지정 = 무제한) */
    maxResults?: number;
    /** 결과당 snippet 최대 글자 수 (0/미지정 = 무제한) */
    maxSnippetChars?: number;
    /** true: `[출처 N] … URL: … 내용: …` 라벨형 / false: `[N] … url … snippet` 간결형 */
    labeled?: boolean;
    /** 라벨형의 출처 단어 (기본 '출처', 다국어 라벨 전달용) */
    sourceWord?: string;
    /** 라벨형의 내용 단어 (기본 '내용', 다국어 라벨 전달용) */
    contentWord?: string;
    /** 항목 구분자 (기본 '\n\n') */
    separator?: string;
    /** snippet 이 빈 경우 표시 텍스트 (기본 '') */
    emptySnippet?: string;
    /** 간결형에서 snippet 뒤에 붙일 접미사 (예: '...') */
    snippetSuffix?: string;
    /** true: 제목 뒤에 검색 소스 도메인 표시 (예: `제목 · naver.com`) — 결과가 어느 엔진에서
     *  왔는지 구분용. 기본 false (프롬프트 주입 경로의 기존 포맷·인용 파서 영향 없음). */
    showSource?: boolean;
    /** 번호 시작 오프셋 — 같은 턴에 먼저 붙은 출처가 N 개면 N 을 넘겨 [N+1] 부터 매긴다(기본 0) */
    numberOffset?: number;
}

type SourceLike = Pick<SearchResult, 'title' | 'url' | 'snippet'> & Partial<Pick<SearchResult, 'source' | 'siteUrl'>>;

/**
 * showSource 표시용 라벨 정규화 — source 가 도메인 형태가 아니면(searxng 같은 엔진
 * 식별자) 결과 URL 의 호스트명으로 대체한다. google(displayLink=결과 사이트 도메인) 등
 * 다른 provider 라벨과 표기(도메인)를 일관되게 유지하기 위함.
 */
function displaySourceLabel(source: string | undefined, url: string): string | undefined {
    if (!source) return undefined;
    if (source.includes('.')) return source;
    try {
        return new URL(url).hostname || source;
    } catch {
        return source;
    }
}

/**
 * 구조화 출처의 표시 도메인 — **실제 열리는 주소**(http·https)의 호스트(소문자, 앞 `www.` 제거). 주소에 호스트가 없으면 undefined.
 * 결과의 `source` 는 검색 provider 라벨이라(뉴스 검색이 원문 기사 주소를 주면서 라벨은 provider 도메인) 칩 팝오버의 도메인이
 * 링크와 어긋났다(2026-12-05 운영 라이브). 웹 `lib/citations.ts` `sourceDomain`·iOS `ChatSourceItem.domain` 과 같은 규칙이다.
 */
export function sourceRefDomain(url: string): string | undefined {
    try {
        const u = new URL(url);
        if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname) return u.hostname.toLowerCase().replace(/^www\./, '');
    } catch {
        // 주소가 아니면 호출부가 provider 라벨로 폴백한다
    }
    return undefined;
}

/**
 * 도메인 꼴 — 소문자 호스트 이름(점으로 나뉜 칸, 끝은 글자 TLD). 언론사 이름 글자(`조선일보`)·대문자가 섞인 이름(`Chosun.com`)은
 * 아니다 — 저장된 옛 대화의 Google News 출처 `source` 엔 그런 이름이 들어 있다(#2287 전: 이름에 점이 있으면 이름 그대로).
 * 웹 `lib/citations.ts`·iOS `ChatSourceItem` 의 같은 이름 정규식과 짝이다.
 */
const DOMAIN_SHAPE_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * 중계 주소의 원 출처 도메인 — 열리는 주소의 호스트(`sourceRefDomain`)가 중계 호스트(`SOURCE_RELAY_HOSTS` — Google News 리디렉션)이고
 * 후보가 그 호스트와 다른 도메인 꼴이면 후보(앞 `www.` 제거), 아니면 undefined. #2287 의 "주소 호스트가 먼저" 규칙의 결정적 예외다.
 * 서버는 provider 가 준 원 게시처 주소(`SearchResult.siteUrl`)의 호스트를, 웹 `sourceDomain`·iOS `ChatSourceItem.displayDomain` 은 저장·전송된
 * `source` 를 후보로 같은 규칙을 쓴다.
 */
export function relayOriginDomain(urlHost: string | undefined, candidate: string | undefined): string | undefined {
    if (!urlHost || !candidate || !SOURCE_RELAY_HOSTS.includes(urlHost) || !DOMAIN_SHAPE_RE.test(candidate)) return undefined;
    const domain = candidate.replace(/^www\./, '');
    return domain !== urlHost ? domain : undefined;
}

/** code point 기준 snippet 컷 — formatSearchSources 와 같은 규칙 */
function capSnippet(snippet: string, maxSnippetChars: number, suffix: string): string {
    if (maxSnippetChars > 0 && [...snippet].length > maxSnippetChars) return [...snippet].slice(0, maxSnippetChars).join('') + suffix;
    return snippet && suffix ? snippet + suffix : snippet;
}

/**
 * 구조화 출처(F19.4) — formatSearchSources 에 준 것과 **같은 결과 배열·maxResults·snippet 캡** 을 넘겨야 [N] 번호가 맞는다.
 * `source`(계약: 결과 도메인, 표시용)는 결과 주소의 도메인(`sourceRefDomain`)이고, 주소에 호스트가 없을 때만 provider 라벨이다.
 * 예외: 주소가 중계 주소(Google News 리디렉션)이고 provider 가 원 게시처 주소(`siteUrl` — RSS `<source url>`)를 알려 줬으면 그 호스트(`relayOriginDomain`).
 * 라벨이 없는 결과(읽은 페이지)는 종전대로 `source` 를 싣지 않는다 — 표시 쪽이 주소에서 같은 규칙으로 뽑는다.
 */
export function toSourceRefs(results: SourceLike[], opts: Pick<FormatSourcesOptions, 'maxResults' | 'maxSnippetChars' | 'snippetSuffix' | 'numberOffset'> = {}): SearchSourceRef[] {
    const { maxResults = 0, maxSnippetChars = 0, snippetSuffix = '', numberOffset = 0 } = opts;
    const limited = maxResults > 0 ? results.slice(0, maxResults) : results;
    return limited.map((r, i) => {
        const host = sourceRefDomain(r.url);
        const origin = r.siteUrl ? relayOriginDomain(host, sourceRefDomain(r.siteUrl)) : undefined;
        const source = origin ?? (r.source ? (host ?? displaySourceLabel(r.source, r.url)) : undefined);
        return { n: numberOffset + i + 1, title: r.title, url: r.url, snippet: capSnippet(r.snippet || '', maxSnippetChars, snippetSuffix), ...(source ? { source } : {}) };
    });
}

/** 검색 결과 배열을 주입용 문자열로 포맷 (결과 수·snippet 길이 캡 적용). */
export function formatSearchSources(results: SourceLike[], opts: FormatSourcesOptions = {}): string {
    const {
        maxResults = 0,
        maxSnippetChars = 0,
        labeled = false,
        sourceWord = '출처',
        contentWord = '내용',
        separator = '\n\n',
        emptySnippet = '',
        snippetSuffix = '',
        showSource = false,
        numberOffset = 0,
    } = opts;

    const limited = maxResults > 0 ? results.slice(0, maxResults) : results;
    const lines = limited.map((r, i) => {
        // code point 기준 컷 — UTF-16 code unit slice 는 이모지(surrogate pair) 중간을
        // 잘라 lone surrogate/replacement char 를 남긴다. [...str] 는 code point 이터레이터.
        const snip = capSnippet(r.snippet || '', maxSnippetChars, snippetSuffix);
        const n = numberOffset + i + 1;
        const tag = labeled ? `[${sourceWord} ${n}]` : `[${n}]`;
        const sourceLabel = showSource ? displaySourceLabel(r.source, r.url) : undefined;
        const title = sourceLabel ? `${r.title} · ${sourceLabel}` : r.title;
        const urlLine = labeled ? `   URL: ${r.url}` : `   ${r.url}`;
        // 라벨형이라도 내용이 비면 빈 "내용: " 라벨을 출력하지 않는다(누수 방지).
        const contentText = snip || emptySnippet;
        const contentLine = labeled
            ? (contentText ? `\n   ${contentWord}: ${contentText}` : '')
            : (snip ? `\n   ${snip}` : '');
        return `${tag} ${title}\n${urlLine}${contentLine}`;
    });
    return lines.join(separator);
}

/**
 * formatSearchSources 라벨형(`[출처 N] 제목\n   URL: …`)의 역 — 사전 주입 컨텍스트 문자열에서 번호 → 제목·URL 을 뽑는다.
 * 답변 끝 출처 목록의 번호표와 도구 출처 번호의 기준이 같은 규칙으로 읽도록 한 곳에 둔다. 같은 번호는 먼저 나온 것이 이긴다.
 */
export function parseInjectedSources(text: string): Map<string, { title: string; url: string }> {
    const numToSource = new Map<string, { title: string; url: string }>();
    const re = /\[[^\]]*?(\d+)\]\s*(.+?)\n\s*URL:\s*(\S+)/g;
    let mm: RegExpExecArray | null;
    while ((mm = re.exec(text)) !== null) {
        if (!numToSource.has(mm[1])) {
            numToSource.set(mm[1], { title: mm[2].trim(), url: mm[3].trim() });
        }
    }
    return numToSource;
}

/**
 * 이 턴의 도구 출처 번호 기준 — 호출부가 준 값(웹소켓 경로: 사전 주입 + 통합 출처 수)이 있으면 그 값,
 * 없으면 사전 주입 컨텍스트의 출처 번호 최댓값(REST 경로는 webSearchContext 문자열만 온다), 그것도 없으면 0.
 */
export function resolveSourceNumberBase(explicitBase: number | undefined, webSearchContext: string | undefined): number {
    if (explicitBase !== undefined) return explicitBase;
    return Math.max(0, ...[...parseInjectedSources(webSearchContext ?? '').keys()].map(Number));
}
