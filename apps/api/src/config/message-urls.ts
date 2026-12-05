/**
 * 사용자 메시지 속 http(s) 주소 판정 — URL 사전 분석(`services/chat-service/attach-context`)과
 * 사전 웹 검색(`tools/web-search/build-search-context`)·오케스트레이터 검색 작업(`services/orchestrator/orchestrate`)·
 * 채팅 도구 승인(`services/chat-service/external-tool-batch`)이 같은 판정을 쓴다(읽는 주소와 검색어에서 빼는 주소,
 * 사용자가 준 주소로 보는 곳이 어긋나지 않게). 채팅 도구 승인의 "검색 결과 주소와 정확히 같은 주소" 비교(`exactUrlKey`)도 여기 둔다.
 *
 * @module config/message-urls
 */

/**
 * 메시지 본문에서 http(s) URL 을 찾는 패턴.
 * 공백/꺾쇠/따옴표/대괄호 전까지를 URL 로 간주한다.
 * 닫는 괄호 ')' 는 URL 문자로 허용 — 위키피디아류 "..._(city)" 보존,
 * 마크다운 [텍스트](URL) 의 닫는 괄호는 `trimUrlEnd` 가 짝 검사로 제거.
 *
 * 되추적 없음: 고정 접두(`http`·`s?`·`://`) 뒤에 한 문자 묶음의 탐욕 반복 하나뿐이고 그 뒤에 이어 맞출 것이 없어,
 * 시작 위치마다 상수 시간에 판정이 끝난다 — 긴 글에서도 선형.
 * g 플래그 — `String.prototype.match`·`replace` 로만 쓴다(`test`·`exec` 는 lastIndex 를 남겨 다음 호출이 어긋난다).
 */
export const MESSAGE_URL_PATTERN = /https?:\/\/[^\s<>"'\]]+/g;

/**
 * 주소를 뺀 사전 검색어가 이보다 짧으면 사전 검색을 하지 않는다 — 주소만 있던 메시지("https://… 과 https://…")에서
 * 남은 조사 한 글자로 검색하지 않게. 값은 `cleanSearchQuery` 의 과잉 제거 판정(2자)과 같다.
 * 오케스트레이터 검색 작업도 같은 하한으로 "주소를 빼면 검색할 말이 없다" 를 판정한다.
 */
export const URL_STRIPPED_QUERY_MIN_CHARS = 2;

/** URL 끝에 붙은 문장부호 (예: "...com." / "...com,") */
const URL_TRAILING_PUNCT_PATTERN = /[.,;:!?]+$/;
const OPEN_PAREN = /\(/g;
const CLOSE_PAREN = /\)/g;

/**
 * 검색어 안에서 `site:` 연산자의 피연산자 자리 — 이 바로 뒤의 주소는 범위 지정이라 검색어에서 빼지 않는다
 * (`site:https://forum.example.org topics` 는 범위 검색이다. 범위 판정은 search-orchestrator `extractSiteScopes`).
 */
export const SITE_OPERAND_TAIL = /(?:^|[\s(])site:\s*$/i;

/** 주소 범위 판정용 정규화 — 앞의 `www.`·호스트 끝 점·경로 끝 슬래시 */
const WWW_PREFIX = /^www\./;
const HOST_TRAILING_DOT = /\.$/;
const PATH_TRAILING_SLASHES = /\/+$/;

/** `site:` 피연산자 정규화 — 둘레 따옴표·스킴·포트·앞의 `*.`/`.`·`www.`·끝 문장부호(경로는 첫 `/` 에서 자른다) */
const OPERAND_QUOTES = /^["']+|["']+$/g;
const OPERAND_SCHEME = /^https?:\/\//i;
const OPERAND_PORT = /:\d+$/;
const OPERAND_WILDCARD_PREFIX = /^[*.]+/;
const OPERAND_WWW_PREFIX = /^www\./i;
const OPERAND_TRAILING_PUNCT = /[.,;]+$/;

/** PURE: 추출된 URL 끝의 문장부호와 짝이 맞지 않는 닫는 괄호를 제거한다. */
export function trimUrlEnd(raw: string): string {
    let url = raw.replace(URL_TRAILING_PUNCT_PATTERN, '');
    // 괄호 짝 검사: 닫는 괄호가 여는 괄호보다 많을 때만 끝 ')' 제거 (균형 괄호는 URL 일부)
    while (url.endsWith(')') &&
        (url.match(OPEN_PAREN) || []).length < (url.match(CLOSE_PAREN) || []).length) {
        url = url.slice(0, -1).replace(URL_TRAILING_PUNCT_PATTERN, '');
    }
    return url;
}

/** PURE: 메시지에 적힌 http(s) 주소 — 끝 문장부호·짝 없는 괄호를 떼고 중복을 뺀 것(적힌 순서). */
export function messageUrls(message: string | undefined): string[] {
    return [...new Set((message ?? '').match(MESSAGE_URL_PATTERN)?.map(trimUrlEnd) ?? [])];
}

/** 주소의 범위 — 호스트(소문자, `www.`·끝 점 제거, 기본이 아닌 포트 포함) + 경로(소문자, 끝 슬래시 제거 — 첫 화면은 빈 문자열). */
export interface UrlScope { host: string; path: string }

function urlScopeOf(raw: string): UrlScope | null {
    try {
        const u = new URL(trimUrlEnd(raw.trim()));
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        const hostname = u.hostname.toLowerCase().replace(HOST_TRAILING_DOT, '').replace(WWW_PREFIX, '');
        if (!hostname) return null;
        return { host: u.port ? `${hostname}:${u.port}` : hostname, path: u.pathname.replace(PATH_TRAILING_SLASHES, '').toLowerCase() };
    } catch {
        return null;
    }
}

/**
 * PURE: 검색 연산자(`site:` 등)의 피연산자를 범위 도메인으로 — 소문자, 둘레 따옴표·스킴·경로·포트·앞의 `*.`/`.`·`www.`·끝 문장부호를 뗀 것(없으면 빈 문자열).
 * 검색의 `site:` 범위 거르기(`tools/web-search/search-orchestrator` extractSiteScopes)와 채팅 승인의 오염 뒤 검색어 범위 판정(`services/chat-service/chat-taint-rules`)이 같은 정규화를 쓴다.
 */
export function siteOperandDomain(raw: string): string {
    return raw
        .replace(OPERAND_QUOTES, '')
        .replace(OPERAND_SCHEME, '')
        .split('/')[0]
        .replace(OPERAND_PORT, '')
        .replace(OPERAND_WILDCARD_PREFIX, '')
        .replace(OPERAND_WWW_PREFIX, '')
        .replace(OPERAND_TRAILING_PUNCT, '')
        .toLowerCase();
}

/**
 * PURE: `site:` 피연산자의 범위 — 호스트(소문자·punycode, 앞의 `*.`/`.`·`www.`·끝 점 제거)와 경로(소문자, 끝 슬래시 제거 — 없으면 빈 문자열).
 * 정규화는 `siteOperandDomain` 과 같고(둘레 따옴표·스킴·끝 문장부호), 경로를 버리지 않는다(`site:github.com/openmake` → github.com + /openmake).
 * 호스트·경로는 `URL` 로 해석해 읽을 주소와 같은 방식으로 맞춘다(IDN·점 구간 정규화). 해석할 수 없거나 사용자 정보·포트가 든 것은 null.
 * 채팅 승인의 "사용자가 쓴 `site:` 의 사이트 읽기" 완화(`services/chat-service/chat-taint-rules`)가 쓴다.
 */
export function siteOperandScope(raw: string): UrlScope | null {
    const bare = raw
        .replace(OPERAND_QUOTES, '')
        .replace(OPERAND_SCHEME, '')
        .replace(OPERAND_WILDCARD_PREFIX, '')
        .replace(OPERAND_TRAILING_PUNCT, '');
    if (!bare) return null;
    try {
        const u = new URL(`http://${bare}`);
        if (u.username || u.password || u.port) return null;
        const host = u.hostname.toLowerCase().replace(HOST_TRAILING_DOT, '').replace(WWW_PREFIX, '');
        return host ? { host, path: u.pathname.replace(PATH_TRAILING_SLASHES, '').toLowerCase() } : null;
    } catch {
        return null;
    }
}

/**
 * PURE: `url` 이 `site:` 범위 안인가 — 경로 없는 범위는 그 호스트와 하위 도메인의 모든 페이지(검색 엔진의 `site:` 와 같다), 경로를 붙인 범위는
 * **같은 호스트** 의 그 경로와 그 아래(`isWithinMessageUrls` 의 "그 아래" 와 같은 규칙 — 하위 도메인은 아니다). http(s)·기본 포트만이고,
 * 사용자 정보(`user@`)가 든 주소는 false. 경로 비교는 소문자로 한다(`isWithinMessageUrls` 와 같다). 쿼리·조각은 보지 않는다(호출부가 따로 본다).
 */
export function isWithinSiteScope(url: string, scope: UrlScope): boolean {
    let u: URL;
    try {
        u = new URL(trimUrlEnd(url.trim()));
    } catch {
        return false;
    }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase().replace(HOST_TRAILING_DOT, '').replace(WWW_PREFIX, '');
    if (!host) return false;
    if (scope.path === '') return host === scope.host || host.endsWith(`.${scope.host}`);
    const path = u.pathname.replace(PATH_TRAILING_SLASHES, '').toLowerCase();
    return host === scope.host && (path === scope.path || path.startsWith(`${scope.path}/`));
}

/** PURE: 주소의 호스트 — 소문자, `www.`·끝 점 제거(포트 없이). http(s) 가 아니거나 해석할 수 없으면 null. */
export function urlHost(raw: string): string | null {
    const scope = urlScopeOf(raw);
    return scope ? scope.host.replace(OPERAND_PORT, '') : null;
}

/**
 * PURE: 두 주소가 **정확히 같은 주소** 인지 비교하는 열쇠 — 스킴 + 호스트(+기본이 아닌 포트) + 경로 + 쿼리.
 * 정규화는 최소로 한다: 끝 문장부호·짝 없는 괄호(`trimUrlEnd`), 조각(`#…`), 경로 끝 슬래시만 떼고, 호스트 대소문자·기본 포트는 `URL` 이 정한 대로 둔다.
 * 위 `urlScopeOf`(사용자가 준 주소의 범위)와 달리 `www.` 를 떼지 않고 경로 대소문자를 바꾸지 않으며 **쿼리를 그대로 비교** 한다 — 그 차이에 데이터를 실을 수 있다
 * (채팅 승인의 검색 결과 주소 완화 — `config/chat-approval` SEARCH_RESULT_READ_TOOLS).
 * http(s) 가 아니거나 해석할 수 없거나 사용자 정보(`user@`)가 든 주소는 null — 어느 주소와도 같은 주소로 보지 않는다.
 */
export function exactUrlKey(raw: string): string | null {
    try {
        const u = new URL(trimUrlEnd(raw.trim()));
        if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.username || u.password) return null;
        return `${u.protocol}//${u.host}${u.pathname.replace(PATH_TRAILING_SLASHES, '')}${u.search}`;
    } catch {
        return null;
    }
}

/**
 * PURE: `url` 이 사용자가 이 메시지에 적은 주소이거나 그 아래 페이지인가 — 같은 호스트(정확히 같음, 하위 도메인은 다른 곳)이고
 * 경로가 적은 주소의 경로와 같거나 그 아래다. 첫 화면 주소(`https://forum.example.org`)를 적었으면 그 호스트의 모든 페이지,
 * `https://x.com/someone` 을 적었으면 `x.com/someone/…` 만이다(`x.com/other`·`help.x.com` 은 아니다). 쿼리·조각·스킴은 보지 않는다.
 * 해석할 수 없는 주소는 false(보수 판정).
 */
export function isWithinMessageUrls(message: string | undefined, url: string): boolean {
    const target = urlScopeOf(url);
    if (!target) return false;
    return messageUrls(message).some((given) => {
        const scope = urlScopeOf(given);
        return !!scope && scope.host === target.host
            && (target.path === scope.path || target.path.startsWith(`${scope.path}/`));
    });
}
