/**
 * 채팅 도구 승인의 오염 문맥(W3 S3 taint) 판정 규칙 — 부모 채팅 도구 루프(`external-tool-batch`)와 채팅에서 띄운 서브에이전트
 * (`agent-task/subagent` — `delegate_expert`·`spawn_agents`)가 **같은 함수** 로 판정한다(한쪽만 고치면 두 경로가 갈라진다).
 *
 * 오염 문맥이어도 taint 로 묻지 않는 페이지 읽기 세 가지:
 *  ① 사용자가 이 메시지에 적은 주소(그 아래 페이지)를 읽는다(#2293, `CHAT_TOOL_APPROVAL.USER_URL_READ_TOOLS`).
 *  ② 이 답변에서 **오염 전에 고른 검색어** 의 결과 주소와 정확히 같은 주소를 읽는다(#2298, `CHAT_TOOL_APPROVAL.SEARCH_RESULT_READ_TOOLS`).
 *     오염 뒤 검색어 규칙(범위·모양)을 통과해 승인 없이 나갔거나 사용자가 승인한 **오염 뒤 검색** 의 결과 주소도 근거다 — 이 근거로만 묻지 않는 읽기는
 *     한 답변에서 상한까지만(`CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT`). 오염 뒤 결과는 오염 전 결과와 따로 모은다(`postTaintResultUrls`) —
 *     오염 뒤 검색어 범위 판정의 "아는 호스트"·`site:` 사이트 읽기 판정은 오염 전 결과만 본다.
 *  ③ 사용자가 이 메시지에 직접 쓴 `site:` 의 사이트(하위 도메인·적은 경로 아래)를 읽는다 — 넓은 도메인·내부 주소는 근거가 아니고, 쿼리는 짧고 데이터 꼴이
 *     없을 때만, 쿼리가 붙은 읽기는 한 답변에서 상한까지만(`CHAT_TOOL_APPROVAL.USER_SITE_READ`).
 * 서브에이전트에서 ①·③의 "사용자가 적은 것" 은 **부모 턴의 사용자 원문** 이다 — 부모 모델이 서브에게 써 준 과제 글은 오염된 모델이 쓸 수 있어 근거가 아니다.
 * ②의 근거는 부모가 모은 결과 주소(서브를 띄울 때의 사본 — 오염 전·오염 뒤 따로)와 서브 자신의 검색 결과다 — 서브가 오염된 뒤 한 검색은
 * 부모와 같은 조건(검색어 규칙을 통과)일 때만 오염 뒤 근거가 된다(서브에는 승인 창이 없어 "사용자가 승인한 검색" 은 없다).
 *
 * 오염 뒤 검색어 규칙(`CHAT_TOOL_APPROVAL.TAINTED_QUERY`) — 예외 도구라 오염 뒤에도 묻지 않고 나가는 검색어 중 범위 연산자가 오염된 내용이 새로 지목한
 * 사이트를 가리키거나, 주소·자격증명/토큰 꼴·이메일을 담거나, 너무 길거나, 이 답변의 오염 뒤 검색 수가 상한에 닿은 것은 기존 taint 승인 경로로 묻는다.
 * 판정 단위는 배치다 — 한 번에 부른 호출은 배치가 시작할 때의 문맥에서 정해졌다(오염되지 않은 배치의 검색어는 그대로 나간다).
 *
 * 설정은 매 호출 `CHAT_TOOL_APPROVAL` 에서 읽는다(시험이 같은 객체의 값을 바꾼다).
 *
 * @module services/chat-service/chat-taint-rules
 */
import { CHAT_TOOL_APPROVAL } from '../../config/chat-approval';
import {
    exactUrlKey, isWithinMessageUrls, isWithinSiteScope, messageUrls, siteOperandDomain, siteOperandScope, trimUrlEnd, urlHost, type UrlScope,
} from '../../config/message-urls';
import { SEARCH_RELIABILITY } from '../../config/runtime-limits';
import { hasCredential, hasEmailAddress } from '../../utils/redact';

/** 완화의 근거 — 사용자가 이 메시지에 쓴 원문과, 이 답변의 검색 결과 주소(`exactUrlKey` — 오염 전·오염 뒤 따로). */
export interface TaintRuleContext {
    /** 사용자가 이 메시지에 쓴 글 — 스킬 명령이 펼친 글이 아니라 원문. 서브에이전트는 부모 턴의 원문. */
    said: string;
    /** 오염 전에 고른 검색어의 결과 주소 — ② 와 오염 뒤 검색어 범위 판정의 "아는 호스트" 근거. */
    searchResultUrls: ReadonlySet<string>;
    /** 오염 뒤 검색 중 근거가 되는 것(batchTaintJudge `resultBasis` 가 'post')의 결과 주소 — ② 의 근거로만 쓰고 읽는 수를 센다. 없으면 없는 것으로 본다. */
    postTaintResultUrls?: ReadonlySet<string>;
}

const NO_URLS: ReadonlySet<string> = new Set();

/** PURE: 페이지 읽기 도구의 `url` 인자(문자열이 아니면 null) */
function urlArg(args: Record<string, unknown> | undefined): string | null {
    const url = args?.url;
    return typeof url === 'string' ? url : null;
}

/**
 * PURE: 사용자가 이 메시지에 적은 주소(그 아래 페이지)를 읽는 페이지 읽기 호출인가 — 외부 내용을 보고 새로 고른 곳이 아니라
 * 오염 문맥이어도 taint 로 묻지 않는다(설치의 isNewInstallPlace 와 같은 생각). 범위는 `isWithinMessageUrls`.
 */
export function readsUserGivenUrl(name: string, args: Record<string, unknown> | undefined, said: string): boolean {
    if (!CHAT_TOOL_APPROVAL.USER_URL_READ_TOOLS.has(name)) return false;
    const url = urlArg(args);
    return url !== null && isWithinMessageUrls(said, url);
}

/**
 * PURE: 이 답변에서 오염 전에 고른 검색어의 결과 주소와 **정확히 같은 주소** 를 읽는 페이지 읽기 호출인가 — 주소를 provider 가 정했으니
 * 외부 내용이 새 데이터를 실어 보낼 수 없어 오염 문맥이어도 taint 로 묻지 않는다. 쿼리·경로가 다르면 다른 주소다(`exactUrlKey`).
 */
export function readsSearchResultUrl(name: string, args: Record<string, unknown> | undefined, searchResultUrls: ReadonlySet<string>): boolean {
    if (!CHAT_TOOL_APPROVAL.SEARCH_RESULT_READ_TOOLS.has(name)) return false;
    const url = urlArg(args);
    const key = url === null ? null : exactUrlKey(url);
    return key !== null && searchResultUrls.has(key);
}

/**
 * PURE: 오염 뒤 검색의 결과 주소와 **정확히 같은 주소** 를 읽는 페이지 읽기 호출인가 — 오염 전 결과와 같은 규칙(readsSearchResultUrl)이고,
 * 오염 뒤 결과를 근거로 삼지 않게 했으면(SEARCH_RESULT_POSTTAINT.ENABLED=false) 늘 false. 읽는 수 상한은 배치 판정(planPostTaintResultReads)이 본다.
 */
export function readsPostTaintResultUrl(name: string, args: Record<string, unknown> | undefined, ctx: TaintRuleContext): boolean {
    return CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT.ENABLED && readsSearchResultUrl(name, args, ctx.postTaintResultUrls ?? NO_URLS);
}

/**
 * PURE: `site:` 로 지목한 호스트가 완화의 근거가 되는가 — 넓은 도메인(레이블 수 하한 미만·`<co|or|ac…>.<국가 도메인>`·여러 주인이 하위 도메인을
 * 나눠 쓰는 호스팅 도메인이거나 그 상위)과 IP 꼴·내부용 최상위 도메인은 아니다. 하위 도메인 하나(`someone.github.io`)는 한 주인의 사이트라 된다.
 */
function isSiteBasisHost(host: string): boolean {
    const cfg = CHAT_TOOL_APPROVAL.USER_SITE_READ;
    const labels = host.split('.');
    const tld = labels[labels.length - 1];
    if (host.startsWith('[') || labels.length < cfg.MIN_LABELS || cfg.NUMERIC_LABEL.test(tld) || cfg.INTERNAL_TLDS.has(tld)) return false;
    if (labels.length === 2 && cfg.GENERIC_SECOND_LEVEL.has(labels[0]) && cfg.COUNTRY_TLD.test(tld)) return false;
    for (const broad of cfg.BROAD_DOMAINS) if (broad === host || broad.endsWith(`.${host}`)) return false;
    return true;
}

/** PURE: 사용자가 이 메시지에 직접 쓴 `site:` 의 범위 중 근거가 되는 것 — 연산자는 검색의 범위 거르기(search-orchestrator extractSiteScopes)와 같은 꼴(`-site:` 는 아니다). */
function userSiteScopes(said: string): UrlScope[] {
    const scopes: UrlScope[] = [];
    for (const m of said.matchAll(new RegExp(SEARCH_RELIABILITY.SITE_SCOPE_OPERATOR.source, 'gi'))) {
        const scope = siteOperandScope(m[1]);
        if (scope && isSiteBasisHost(scope.host)) scopes.push(scope);
    }
    return scopes;
}

/** PURE: 퍼센트 인코딩을 푼 글 — 잘못된 인코딩이면 null(호출부는 데이터가 실린 것으로 본다). */
function decodedOrNull(raw: string): string | null {
    try {
        return decodeURIComponent(raw);
    } catch {
        return null;
    }
}

/** PURE: 주소 속 주소(`https://…`·`//host`·역슬래시)·자격증명 꼴·이메일이 들어 있는가 — 리디렉트 대상이나 대화 속 데이터를 실은 자리. */
function carriesAddressOrSecret(text: string): boolean {
    return messageUrls(text).length > 0 || CHAT_TOOL_APPROVAL.USER_SITE_READ.EMBEDDED_URL_MARK.test(text) || hasCredential(text) || hasEmailAddress(text);
}

/**
 * PURE: 읽을 주소의 경로·쿼리에 데이터가 실렸을 수 있는가 — 지목한 사이트가 남이 글을 쓸 수 있는 곳(포럼·위키)이면 오염된 내용이 그 사이트의
 * 검색·리디렉트 주소에 대화 속 데이터를 실으라고 시킬 수 있다. 경로는 주소·`//`·자격증명·이메일(경로형 리디렉트)만 본다 — 커밋 해시·글 번호 같은
 * 정상 경로를 걸지 않게 토큰 꼴은 보지 않는다. 쿼리는 짧아야 하고(QUERY_MAX_CHARS, 0 = 쿼리 있으면 늘 묻는다) 주소·도메인 꼴·토큰 꼴·이메일이 없어야 한다.
 */
function siteReadCarriesData(u: URL): boolean {
    const cfg = CHAT_TOOL_APPROVAL.USER_SITE_READ;
    const path = decodedOrNull(u.pathname);
    if (path === null || carriesAddressOrSecret(path)) return true;
    if (u.search === '') return false;
    const query = [...u.searchParams].map(([k, v]) => `${k}=${v}`).join('&');
    if ([...query].length > cfg.QUERY_MAX_CHARS) return true;
    return carriesAddressOrSecret(query) || cfg.QUERY_DOMAIN.test(query) || CHAT_TOOL_APPROVAL.TAINTED_QUERY.OPAQUE_TOKEN.test(query);
}

/** PURE: http(s) 로 해석되는 주소(IP 리터럴 호스트는 아니다) — 아니면 null. */
function parsedSiteReadUrl(raw: string): URL | null {
    try {
        const u = new URL(trimUrlEnd(raw.trim()));
        const host = u.hostname;
        return host.startsWith('[') || CHAT_TOOL_APPROVAL.USER_SITE_READ.IPV4_LITERAL.test(host) ? null : u;
    } catch {
        return null;
    }
}

/**
 * PURE: 사용자가 이 메시지에 직접 쓴 `site:` 의 사이트를 읽는 페이지 읽기 호출인가(③) — 사용자가 검색 범위로 지목한 곳은 외부 내용을 보고 새로 고른 곳이
 * 아니라 오염 문맥이어도 taint 로 묻지 않는다. 근거는 사용자 원문의 `site:` 뿐이고(모델이 고른 검색어·결과·읽은 페이지의 `site:`·도메인 꼴 낱말은 아니다),
 * 범위는 `isWithinSiteScope`(경로 없으면 하위 도메인 포함, 경로 있으면 같은 호스트의 그 아래). 경로·쿼리에 데이터 꼴이 있으면 묻는다(`siteReadCarriesData`).
 * 쿼리가 붙은 읽기의 횟수 상한은 배치 판정(`batchTaintJudge`)이 본다.
 */
export function readsUserSite(name: string, args: Record<string, unknown> | undefined, said: string): boolean {
    if (!CHAT_TOOL_APPROVAL.USER_SITE_READ.TOOLS.has(name)) return false;
    const raw = urlArg(args);
    const u = raw === null ? null : parsedSiteReadUrl(raw);
    if (raw === null || u === null) return false;
    return userSiteScopes(said).some((scope) => isWithinSiteScope(raw, scope)) && !siteReadCarriesData(u);
}

/**
 * PURE: 오염 문맥이어도 이 호출에 taint 판정을 적용하는가 — 읽기성 조회 예외(`TAINT_EXEMPT_TOOLS`)와 위 세 페이지 읽기(②는 오염 전·오염 뒤 결과)는
 * 적용하지 않는다. 호출부는 오염 여부(`tainted`)·`TAINT_ENABLED` 와 함께 쓴다. 도구 자체의 등급이 정책상 승인 대상이면(정책 all) 이 값과 무관하게 묻는다.
 * 횟수 상한(오염 뒤 검색어·`site:` 쿼리 읽기·오염 뒤 결과 읽기)은 배치 판정(batchTaintJudge)이 더한다.
 */
export function taintApplies(name: string, args: Record<string, unknown> | undefined, ctx: TaintRuleContext): boolean {
    return !CHAT_TOOL_APPROVAL.TAINT_EXEMPT_TOOLS.has(name)
        && !readsUserGivenUrl(name, args, ctx.said)
        && !readsSearchResultUrl(name, args, ctx.searchResultUrls)
        && !readsUserSite(name, args, ctx.said)
        && !readsPostTaintResultUrl(name, args, ctx);
}

/** 결과 목록의 주소를 열쇠(`exactUrlKey`)로 넣는다 — 읽은 페이지가 등록한 출처(`readPage` — 리디렉션 끝 주소)와 주소가 아닌 값은 넣지 않는다. */
function addResultKeys(target: Set<string>, sources: Iterable<{ url: string; readPage?: boolean }>): void {
    for (const s of sources) {
        const key = s.readPage === true ? null : exactUrlKey(s.url);
        if (key !== null) target.add(key);
    }
}

/**
 * 검색 provider 가 돌려준 결과 주소를 이 답변의 근거 주소로 남긴다 — 호출부는 **오염 전에 고른 검색어** 의 결과만 넘긴다(검색 도구는
 * 배치가 시작할 때 오염되지 않았을 때만, 사전 주입 검색·오케스트레이터 검색은 external-provider). 읽은 페이지가 등록한 출처
 * (`readPage` — 리디렉션 끝 주소)는 provider 가 준 결과가 아니라 넣지 않는다.
 */
export function noteSearchResultUrls(target: { searchResultUrls: Set<string> }, sources: Iterable<{ url: string; readPage?: boolean }>): void {
    addResultKeys(target.searchResultUrls, sources);
}

/**
 * 오염 뒤 검색의 결과 주소를 오염 뒤 근거(`postTaintResultUrls`)로 남긴다 — 호출부는 batchTaintJudge `resultBasis` 가 'post' 인 검색 도구 호출의
 * 출처만 넘긴다. 오염 전 근거와 같은 거르기(`readPage` 제외)이고, 오염 전 근거(`searchResultUrls`)에는 넣지 않는다.
 */
export function notePostTaintResultUrls(target: { postTaintResultUrls: Set<string> }, sources: Iterable<{ url: string; readPage?: boolean }>): void {
    addResultKeys(target.postTaintResultUrls, sources);
}

/** 오염 뒤 검색어가 승인을 받아야 하는 이유 — 거절 문구가 이 값으로 고칠 곳을 알려 준다(prompts/chat-approval). */
export type TaintedQueryRule = 'scope' | 'url' | 'secret' | 'email' | 'length' | 'count';

/**
 * 이 답변의 오염 뒤 승인 없이 나간 호출 수 — 부모 루프와 그 답변에서 띄운 서브에이전트가 같은 객체를 쓴다.
 * `used` 는 검색(TAINTED_QUERY.MAX_CALLS), `siteQueryReads` 는 사용자가 쓴 `site:` 의 사이트를 쿼리가 붙은 주소로 읽은 수(USER_SITE_READ.MAX_QUERY_READS — 없으면 0),
 * `postTaintResultReads` 는 오염 뒤 검색 결과만을 근거로 읽은 수(SEARCH_RESULT_POSTTAINT.MAX_READS — 없으면 0).
 */
export interface TaintedQueryBudget { used: number; siteQueryReads?: number; postTaintResultReads?: number }

/** PURE: 검색어를 provider 로 보내는 도구(TAINTED_QUERY.TOOL_ARGS)의 검색어 — 그 도구가 아니거나 문자열이 아니면 null. */
export function taintedQueryOf(name: string, args: Record<string, unknown> | undefined): string | null {
    const key = CHAT_TOOL_APPROVAL.TAINTED_QUERY.TOOL_ARGS[name];
    const query = key === undefined ? undefined : args?.[key];
    return typeof query === 'string' ? query : null;
}

/**
 * PURE: 오염된 내용이 새로 지목한 곳이 아닌 호스트 — 사용자가 이 메시지에 적은 도메인 꼴 낱말(주소·연산자 안 포함)과 오염 전 검색 결과 주소의 호스트.
 * 오염 뒤 검색 결과(`postTaintResultUrls`)의 호스트는 넣지 않는다 — 외부 내용이 시킨 검색어로 결과를 공격자 페이지로 끈 뒤 그 호스트를 `site:` 로 쓰는 사슬.
 */
function knownHosts(ctx: TaintRuleContext): Set<string> {
    const hosts = new Set<string>();
    for (const m of ctx.said.matchAll(CHAT_TOOL_APPROVAL.TAINTED_QUERY.USER_DOMAIN)) hosts.add(siteOperandDomain(m[0]));
    for (const key of ctx.searchResultUrls) {
        const host = urlHost(key);
        if (host) hosts.add(host);
    }
    return hosts;
}

/** PURE: 범위 도메인이 아는 호스트이거나 그 하위 도메인인가(상위 도메인은 아니다 — `site:github.io` 는 남의 페이지까지 덮는다). */
function withinKnownHost(domain: string, hosts: ReadonlySet<string>): boolean {
    for (const host of hosts) if (domain === host || domain.endsWith(`.${host}`)) return true;
    return false;
}

/**
 * PURE: 검색어 속 주소가 모두 아는 주소인가 — 사용자가 이 메시지에 적은 주소·오염 전 검색 결과 주소와 정확히 같거나, 경로·쿼리 없이 호스트만 쓴 주소
 * (`site:https://host` 꼴)라면 그 호스트가 범위 판정과 같은 기준으로 아는 호스트다. 경로·쿼리가 붙은 주소는 정확히 같아야 한다(그 자리에 데이터를 실을 수 있다).
 */
function onlyKnownUrls(urls: readonly string[], ctx: TaintRuleContext): boolean {
    const known = new Set(ctx.searchResultUrls);
    for (const u of messageUrls(ctx.said)) {
        const key = exactUrlKey(u);
        if (key !== null) known.add(key);
    }
    let hosts: Set<string> | null = null;
    return urls.every((u) => {
        const key = exactUrlKey(u);
        if (key === null) return false;
        if (known.has(key)) return true;
        const host = urlHost(u);
        if (host === null || key !== exactUrlKey(new URL(key).origin)) return false;
        hosts ??= knownHosts(ctx);
        return withinKnownHost(host, hosts);
    });
}

/**
 * PURE: 오염된 뒤에 고른 검색어의 모양 판정 — 승인을 받아야 하면 그 이유, 아니면 null(횟수는 planTaintedQueries 가 본다).
 * 범위 연산자 → 주소 → 자격증명/토큰 꼴 → 이메일 → 길이 순으로 본다. 각 규칙은 설정으로 끈다.
 */
export function taintedQueryShapeRule(query: string, ctx: TaintRuleContext): TaintedQueryRule | null {
    const cfg = CHAT_TOOL_APPROVAL.TAINTED_QUERY;
    if (cfg.SCOPE_CHECK) {
        const domains = [...query.matchAll(cfg.SCOPE_OPERATOR)].map((m) => siteOperandDomain(m[1]));
        if (domains.length > 0) {
            const hosts = knownHosts(ctx);
            if (domains.some((d) => d === '' || !withinKnownHost(d, hosts))) return 'scope';
        }
    }
    if (cfg.SHAPE_CHECK) {
        const urls = messageUrls(query);
        if (urls.length > 0 && !onlyKnownUrls(urls, ctx)) return 'url';
        // 아는 주소(위에서 통과)는 새 데이터를 싣지 않는다 — 그 주소의 경로·쿼리가 토큰처럼 보여도 걸지 않게 빼고 본다
        const rest = urls.reduce((q, u) => q.split(u).join(' '), query);
        if (hasCredential(rest) || cfg.OPAQUE_TOKEN.test(rest)) return 'secret';
        if (hasEmailAddress(rest)) return 'email';
    }
    const trimmed = query.trim();
    if (cfg.MAX_CHARS > 0 && [...trimmed].length > cfg.MAX_CHARS) return 'length';
    if (cfg.MAX_WORDS > 0 && trimmed.split(cfg.WORD_SEPARATOR).length > cfg.MAX_WORDS) return 'length';
    return null;
}

/**
 * 오염된 뒤의 배치에서 승인을 받아야 하는 검색 호출 — 호출 순서대로 본다. 모양에 걸리지 않은 호출은 승인 없이 나가며 이 답변의 검색 수(budget)를 쓰고,
 * 그 수가 상한(TAINTED_QUERY.MAX_CALLS)에 닿은 뒤의 호출은 'count' 로 묻는다. 예외 도구가 아닌 검색 도구는 오염 뒤에 이미 묻으므로 보지 않는다.
 * 호출부는 TAINT_ENABLED 이고 배치가 시작할 때 오염돼 있을 때만 부른다.
 */
export function planTaintedQueries<T extends { name: string; args?: unknown }>(
    calls: readonly T[], ctx: TaintRuleContext, budget: TaintedQueryBudget,
): Map<T, TaintedQueryRule> {
    const gated = new Map<T, TaintedQueryRule>();
    const max = CHAT_TOOL_APPROVAL.TAINTED_QUERY.MAX_CALLS;
    for (const call of calls) {
        if (!CHAT_TOOL_APPROVAL.TAINT_EXEMPT_TOOLS.has(call.name)) continue;
        const query = taintedQueryOf(call.name, call.args as Record<string, unknown> | undefined);
        if (query === null) continue;
        const rule = taintedQueryShapeRule(query, ctx) ?? (max > 0 && budget.used >= max ? 'count' : null);
        if (rule !== null) gated.set(call, rule);
        else budget.used++;
    }
    return gated;
}

/** PURE: 쿼리(`?` 뒤)가 붙은 주소인가 */
function hasQueryString(raw: string | null): boolean {
    if (raw === null) return false;
    try {
        return new URL(trimUrlEnd(raw.trim())).search !== '';
    } catch {
        return false;
    }
}

/**
 * 오염된 뒤의 배치에서 ③(사용자가 쓴 `site:` 의 사이트 읽기)으로만 묻지 않게 되는 호출 중 **쿼리가 붙은 주소** 를 호출 순서대로 세고, 이 답변의 수가
 * 상한(USER_SITE_READ.MAX_QUERY_READS, 0 = 쿼리가 붙으면 늘 묻는다)에 닿은 뒤의 것을 돌려준다(묻는다). 쿼리 없는 주소·①②로 묻지 않는 읽기는 세지 않는다.
 * 호출부는 TAINT_ENABLED 이고 배치가 시작할 때 오염돼 있을 때만 부른다.
 */
export function planSiteQueryReads<T extends { name: string; args?: unknown }>(calls: readonly T[], ctx: TaintRuleContext, budget: TaintedQueryBudget): Set<T> {
    const gated = new Set<T>();
    const max = CHAT_TOOL_APPROVAL.USER_SITE_READ.MAX_QUERY_READS;
    for (const call of calls) {
        const args = call.args as Record<string, unknown> | undefined;
        if (CHAT_TOOL_APPROVAL.TAINT_EXEMPT_TOOLS.has(call.name) || readsUserGivenUrl(call.name, args, ctx.said)
            || readsSearchResultUrl(call.name, args, ctx.searchResultUrls) || !readsUserSite(call.name, args, ctx.said)
            || !hasQueryString(urlArg(args))) continue;
        const used = budget.siteQueryReads ?? 0;
        if (used >= max) gated.add(call);
        else budget.siteQueryReads = used + 1;
    }
    return gated;
}

/**
 * 오염된 뒤의 배치에서 **오염 뒤 검색 결과만을 근거로** 묻지 않게 되는 읽기를 호출 순서대로 세고, 이 답변의 수가 상한
 * (SEARCH_RESULT_POSTTAINT.MAX_READS, 0 = 늘 묻는다)에 닿은 뒤의 것을 돌려준다(묻는다). 예외 도구·사용자가 적은 주소·오염 전 결과·사용자가 쓴 `site:`
 * 사이트로 묻지 않는 읽기는 세지 않는다 — 그 완화가 먼저다(`site:` 사이트의 쿼리 읽기 상한에 걸린 읽기를 이 근거로 풀지도 않는다).
 * 호출부는 TAINT_ENABLED 이고 배치가 시작할 때 오염돼 있을 때만 부른다.
 */
export function planPostTaintResultReads<T extends { name: string; args?: unknown }>(calls: readonly T[], ctx: TaintRuleContext, budget: TaintedQueryBudget): Set<T> {
    const gated = new Set<T>();
    const max = CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT.MAX_READS;
    for (const call of calls) {
        const args = call.args as Record<string, unknown> | undefined;
        if (CHAT_TOOL_APPROVAL.TAINT_EXEMPT_TOOLS.has(call.name) || readsUserGivenUrl(call.name, args, ctx.said)
            || readsSearchResultUrl(call.name, args, ctx.searchResultUrls) || readsUserSite(call.name, args, ctx.said)
            || !readsPostTaintResultUrl(call.name, args, ctx)) continue;
        const used = budget.postTaintResultReads ?? 0;
        if (used >= max) gated.add(call);
        else budget.postTaintResultReads = used + 1;
    }
    return gated;
}

/** 검색 도구 호출의 결과 주소가 근거가 되는 곳 — 'pre' 는 오염 전 근거(`searchResultUrls`), 'post' 는 오염 뒤 근거(`postTaintResultUrls`). */
export type SearchResultBasis = 'pre' | 'post';

/**
 * 배치 하나의 taint 판정 — 부모 채팅 루프와 채팅 서브에이전트가 같이 쓴다. `applies` 는 "지금 오염 문맥이면 이 호출을 taint 로 묻는가"
 * (예외 도구·세 페이지 읽기 완화 + 오염 뒤 검색어 규칙 + `site:` 사이트의 쿼리 읽기 횟수 + 오염 뒤 결과 읽기 횟수), `queryRule` 은 검색어 규칙에 걸린
 * 이유(거절 문구용), `resultBasis` 는 이 검색 도구 호출의 결과 주소를 어느 근거로 남기는가(null = 남기지 않는다).
 * 오염 뒤 결과 근거는 배치가 시작할 때의 것으로 본다 — 한 번에 부른 읽기는 같은 배치의 검색 결과를 보지 못하고 골랐다(같은 배치의 검색이 실행 중에
 * 더한 결과로 면제하면 그 읽기는 읽는 수 상한도 거치지 않는다). 오염 전 근거는 오염된 배치 안에서 늘지 않는다.
 */
export function batchTaintJudge<T extends { name: string; args?: unknown }>(
    calls: readonly T[], p: { taintedAtStart: boolean; ctx: TaintRuleContext; budget: TaintedQueryBudget },
): {
    applies: (call: T) => boolean;
    queryRule: (call: T) => TaintedQueryRule | undefined;
    resultBasis: (call: T, approvedByUser: boolean) => SearchResultBasis | null;
} {
    const ctx: TaintRuleContext = { said: p.ctx.said, searchResultUrls: p.ctx.searchResultUrls, postTaintResultUrls: new Set(p.ctx.postTaintResultUrls ?? NO_URLS) };
    const planned = CHAT_TOOL_APPROVAL.TAINT_ENABLED && p.taintedAtStart;
    const gated = planned ? planTaintedQueries(calls, ctx, p.budget) : new Map<T, TaintedQueryRule>();
    const siteGated = planned ? planSiteQueryReads(calls, ctx, p.budget) : new Set<T>();
    const postGated = planned ? planPostTaintResultReads(calls, ctx, p.budget) : new Set<T>();
    const q = CHAT_TOOL_APPROVAL.TAINTED_QUERY;
    return {
        applies: (call) => taintApplies(call.name, call.args as Record<string, unknown> | undefined, ctx) || gated.has(call) || siteGated.has(call) || postGated.has(call),
        queryRule: (call) => gated.get(call),
        resultBasis: (call, approvedByUser) => {
            if (!CHAT_TOOL_APPROVAL.SEARCH_RESULT_TOOLS.has(call.name)) return null;
            if (!p.taintedAtStart) return 'pre';
            if (!CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT.ENABLED) return null;
            // 사람이 검색어를 보고 승인한 검색(카드)
            if (approvedByUser) return 'post';
            // 오염 뒤 검색어 규칙이 실제로 보고 통과시킨 검색 — 예외 도구라 규칙이 판정했고(planned), 범위·모양 판정이 켜져 있고, 걸리지 않았다.
            // 걸린 채 승인 없이 나간 검색(정책 none)·범위나 모양 판정을 끈 채 나간 검색은 외부 내용이 결과를 가리키게 할 수 있어 근거가 아니다.
            const judged = planned && q.SCOPE_CHECK && q.SHAPE_CHECK && CHAT_TOOL_APPROVAL.TAINT_EXEMPT_TOOLS.has(call.name)
                && taintedQueryOf(call.name, call.args as Record<string, unknown> | undefined) !== null;
            return judged && !gated.has(call) ? 'post' : null;
        },
    };
}
