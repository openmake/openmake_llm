/**
 * 채팅 도구 승인의 오염 문맥(W3 S3 taint) 판정 규칙 — 부모 채팅 도구 루프(`external-tool-batch`)와 채팅에서 띄운 서브에이전트
 * (`agent-task/subagent` — `delegate_expert`·`spawn_agents`)가 **같은 함수** 로 판정한다(한쪽만 고치면 두 경로가 갈라진다).
 *
 * 오염 문맥이어도 taint 로 묻지 않는 페이지 읽기 두 가지:
 *  ① 사용자가 이 메시지에 적은 주소(그 아래 페이지)를 읽는다(#2293, `CHAT_TOOL_APPROVAL.USER_URL_READ_TOOLS`).
 *  ② 이 답변에서 **오염 전에 고른 검색어** 의 결과 주소와 정확히 같은 주소를 읽는다(#2298, `CHAT_TOOL_APPROVAL.SEARCH_RESULT_READ_TOOLS`).
 * 서브에이전트에서 ①의 "사용자가 적은 주소" 는 **부모 턴의 사용자 원문** 이다 — 부모 모델이 서브에게 써 준 과제 글은 오염된 모델이 쓸 수 있어 근거가 아니다.
 * ②의 근거는 부모가 오염 전에 모은 결과 주소(서브를 띄울 때의 사본)와 서브 자신이 **오염되지 않은 배치에서** 한 검색의 결과다 —
 * 부모가 오염된 뒤 띄운 서브는 처음부터 오염이라 자신의 검색은 근거가 되지 않는다.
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
import { exactUrlKey, isWithinMessageUrls, messageUrls, siteOperandDomain, urlHost } from '../../config/message-urls';
import { hasCredential, hasEmailAddress } from '../../utils/redact';

/** 완화의 근거 — 사용자가 이 메시지에 쓴 원문과, 이 답변에서 오염 전에 고른 검색어의 결과 주소(`exactUrlKey`). */
export interface TaintRuleContext {
    /** 사용자가 이 메시지에 쓴 글 — 스킬 명령이 펼친 글이 아니라 원문. 서브에이전트는 부모 턴의 원문. */
    said: string;
    searchResultUrls: ReadonlySet<string>;
}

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
 * PURE: 오염 문맥이어도 이 호출에 taint 판정을 적용하는가 — 읽기성 조회 예외(`TAINT_EXEMPT_TOOLS`)와 위 두 페이지 읽기는 적용하지 않는다.
 * 호출부는 오염 여부(`tainted`)·`TAINT_ENABLED` 와 함께 쓴다. 도구 자체의 등급이 정책상 승인 대상이면(정책 all) 이 값과 무관하게 묻는다.
 */
export function taintApplies(name: string, args: Record<string, unknown> | undefined, ctx: TaintRuleContext): boolean {
    return !CHAT_TOOL_APPROVAL.TAINT_EXEMPT_TOOLS.has(name)
        && !readsUserGivenUrl(name, args, ctx.said)
        && !readsSearchResultUrl(name, args, ctx.searchResultUrls);
}

/**
 * 검색 provider 가 돌려준 결과 주소를 이 답변의 근거 주소로 남긴다 — 호출부는 **오염 전에 고른 검색어** 의 결과만 넘긴다(검색 도구는
 * 배치가 시작할 때 오염되지 않았을 때만, 사전 주입 검색·오케스트레이터 검색은 external-provider). 읽은 페이지가 등록한 출처
 * (`readPage` — 리디렉션 끝 주소)는 provider 가 준 결과가 아니라 넣지 않는다.
 */
export function noteSearchResultUrls(target: { searchResultUrls: Set<string> }, sources: Iterable<{ url: string; readPage?: boolean }>): void {
    for (const s of sources) {
        const key = s.readPage === true ? null : exactUrlKey(s.url);
        if (key !== null) target.searchResultUrls.add(key);
    }
}

/** 오염 뒤 검색어가 승인을 받아야 하는 이유 — 거절 문구가 이 값으로 고칠 곳을 알려 준다(prompts/chat-approval). */
export type TaintedQueryRule = 'scope' | 'url' | 'secret' | 'email' | 'length' | 'count';

/** 이 답변의 오염 뒤 검색 수 — 부모 루프와 그 답변에서 띄운 서브에이전트가 같은 객체를 쓴다. */
export interface TaintedQueryBudget { used: number }

/** PURE: 검색어를 provider 로 보내는 도구(TAINTED_QUERY.TOOL_ARGS)의 검색어 — 그 도구가 아니거나 문자열이 아니면 null. */
export function taintedQueryOf(name: string, args: Record<string, unknown> | undefined): string | null {
    const key = CHAT_TOOL_APPROVAL.TAINTED_QUERY.TOOL_ARGS[name];
    const query = key === undefined ? undefined : args?.[key];
    return typeof query === 'string' ? query : null;
}

/** PURE: 오염된 내용이 새로 지목한 곳이 아닌 호스트 — 사용자가 이 메시지에 적은 도메인 꼴 낱말(주소·연산자 안 포함)과 오염 전 검색 결과 주소의 호스트. */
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

/**
 * 배치 하나의 taint 판정 — 부모 채팅 루프와 채팅 서브에이전트가 같이 쓴다. `applies` 는 "지금 오염 문맥이면 이 호출을 taint 로 묻는가"
 * (예외 도구·두 페이지 읽기 완화 + 오염 뒤 검색어 규칙), `queryRule` 은 검색어 규칙에 걸린 이유(거절 문구용).
 */
export function batchTaintJudge<T extends { name: string; args?: unknown }>(
    calls: readonly T[], p: { taintedAtStart: boolean; ctx: TaintRuleContext; budget: TaintedQueryBudget },
): { applies: (call: T) => boolean; queryRule: (call: T) => TaintedQueryRule | undefined } {
    const gated = CHAT_TOOL_APPROVAL.TAINT_ENABLED && p.taintedAtStart ? planTaintedQueries(calls, p.ctx, p.budget) : new Map<T, TaintedQueryRule>();
    return {
        applies: (call) => taintApplies(call.name, call.args as Record<string, unknown> | undefined, p.ctx) || gated.has(call),
        queryRule: (call) => gated.get(call),
    };
}
