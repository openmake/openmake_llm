/**
 * Web Search 오케스트레이터
 *
 * 등록된 검색 provider(provider-registry)를 병렬로 돌려 group 우선순위로 합치고 신뢰도 스코어링으로 통합한다.
 * Base 는 기본 provider(default-providers)만 알고, 지역·유료 공급원은 add-on 이 레지스트리에 꽂는다.
 *
 * @module mcp/web-search/search-orchestrator
 */

import { SearchResult } from './types';
import { ensureDefaultSearchProviders } from './default-providers';
import { listSearchEscalations, listSearchProviders, type SearchProviderContext } from './provider-registry';
import { createLogger } from '../../utils/logger';
import { recordCost } from '../../services/cost/cost-ledger-service';
import { SEARCH_ESCALATION, SEARCH_RELIABILITY, WEB_SEARCH_INJECTION } from '../../config/runtime-limits';
import { resolveSearchLanguage } from './search-language';
import { getConfig } from '../../config/env';
import { logSemanticRerankShadow, rerankBySemantics } from './semantic-reranker';

const logger = createLogger('WebSearch');

/**
 * 통합 웹 검색 — 다중 소스 병렬 검색 (Google, Wikipedia, News, DuckDuckGo, Naver)
 *
 * 결과 우선순위: News > Naver > Google > Wiki > DDG
 * URL 정규화를 통해 중복을 제거합니다.
 *
 * @param query - 검색 쿼리
 * @param options.maxResults - 최대 결과 수 (기본값: 30)
 * @param options.globalSearch - 전세계 검색 여부 (기본값: true)
 * @param options.language - 검색 언어 (미지정 시 질의에서 감지 — search-language.ts)
 * @returns 중복 제거된 SearchResult 배열
 */
/**
 * 쿼리 관련성 매칭에서 제외할 지시/불용어 (한국어·영어).
 * "웹 검색 결과를 바탕으로 한 문장으로 알려줘" 같은 지시문 단어가 매칭을 희석하는 것을 막는다.
 */
const QUERY_STOPWORDS = new Set<string>([
    '웹', '검색', '결과', '바탕', '문장', '알려줘', '알려', '말해줘', '설명', '정리',
    '지금', '현재', '오늘', '요즘', '누구', '누구야', '누구인지', '무엇', '뭐야', '어디',
    '언제', '관련', '대해', '대한', '그리고', '하지만', '으로', '한', '좀', '해줘',
    'the', 'what', 'who', 'is', 'are', 'now', 'today', 'about', 'please', 'tell',
    'me', 'a', 'an', 'of', 'in', 'on', 'and', 'to', 'search', 'web', 'result', 'results',
]);

// SearXNG 카테고리 판정은 searxng-categories.ts (기본 provider 가 쓴다) — 종전 import 경로를 위해 재수출
export { detectSearxngCategories } from './searxng-categories';

/** 쿼리를 콘텐츠 단어로 토큰화 — 2자 이상, 불용어 제외, 중복 제거. */
function tokenizeQueryTerms(query: string): string[] {
    return Array.from(
        new Set(
            query
                .toLowerCase()
                .split(/[^0-9a-z가-힣]+/)
                .filter((t) => t.length >= 2 && !QUERY_STOPWORDS.has(t)),
        ),
    );
}

/** 조사 내성 변형 — 3자 이상 단어는 마지막 글자를 뗀 형태도 본다 */
function termVariants(term: string): string[] {
    return term.length >= 3 ? [term, term.slice(0, -1)] : [term];
}

/** 결과 URL 의 호스트(소문자, `www.` 제거) — 파싱 실패면 빈 문자열 */
function resultHost(url: string): string {
    try {
        return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
        return '';
    }
}

/** 백과/레퍼런스 소스(REFERENCE_DOMAINS)인가 */
function isReferenceResult(r: SearchResult): boolean {
    const host = resultHost(r.url);
    return host !== '' && SEARCH_RELIABILITY.REFERENCE_DOMAINS.some(d => host.includes(d));
}

/**
 * 검색어가 `site:` 로 지정한 범위 도메인들(소문자, 앞의 `www.`·`*.`·`.`, 스킴·경로·포트·따옴표를 뗀 것) — 없으면 빈 배열.
 * `site:a.com OR site:b.com` 처럼 여럿이면 모두. 제외 연산자 `-site:` 는 범위가 아니다(SEARCH_RELIABILITY.SITE_SCOPE_OPERATOR).
 */
export function extractSiteScopes(query: string): string[] {
    const scopes: string[] = [];
    for (const m of query.matchAll(new RegExp(SEARCH_RELIABILITY.SITE_SCOPE_OPERATOR.source, 'gi'))) {
        const domain = m[1]
            .replace(/^["']+|["']+$/g, '')
            .replace(/^https?:\/\//i, '')
            .split('/')[0]
            .replace(/:\d+$/, '')
            .replace(/^[*.]+/, '')
            .replace(/^www\./i, '')
            .replace(/[.,;]+$/, '')
            .toLowerCase();
        if (domain && !scopes.includes(domain)) scopes.push(domain);
    }
    return scopes;
}

/** 호스트가 범위 도메인 중 하나이거나 그 하위 도메인인가 (`site:x.com` → `help.x.com` 포함, `terms.naver.com` 제외) */
function inSiteScope(host: string, scopes: readonly string[]): boolean {
    return scopes.some(d => host === d || host.endsWith(`.${d}`));
}

/** 결과가 `site:` 범위 안인가 — 결과 URL 또는 중계 주소의 원 게시처(siteUrl, Google News)가 범위 도메인(하위 포함)이다 */
function resultInSiteScope(r: SearchResult, scopes: readonly string[]): boolean {
    return [r.url, r.siteUrl].some((u) => {
        const host = u ? resultHost(u) : '';
        return host !== '' && inSiteScope(host, scopes);
    });
}

/** 백과를 보장 포함할 만큼 주제와 맞는가 — 제목에 쿼리 단어가 있거나 본문이 쿼리 단어를 충분히 덮는다 */
function isRelevantReference(terms: string[], result: SearchResult): boolean {
    if (terms.length === 0) return true;
    const title = (result.title || '').toLowerCase();
    return terms.some((t) => termVariants(t).some((v) => title.includes(v)))
        || computeTermRelevance(terms, result) >= SEARCH_RELIABILITY.MIN_REFERENCE_TERM_RELEVANCE;
}

/**
 * 결과의 제목/스니펫이 쿼리 단어를 얼마나 포함하는지 0.0~1.0 으로 산출.
 * - 제목 매칭은 강한 신호(1.0), 스니펫만 매칭은 0.5.
 * - 한국어 조사 내성: 3자 이상 단어는 마지막 글자를 뗀 변형도 매칭(예: '대통령이' → '대통령').
 */
function computeTermRelevance(terms: string[], result: SearchResult): number {
    if (terms.length === 0) return 0;
    const title = (result.title || '').toLowerCase();
    const body = `${title} ${(result.snippet || '').toLowerCase()}`;
    let score = 0;
    for (const t of terms) {
        const variants = termVariants(t);
        if (variants.some((v) => title.includes(v))) score += 1.0;
        else if (variants.some((v) => body.includes(v))) score += 0.5;
    }
    return Math.min(1, score / terms.length);
}

export async function performWebSearch(query: string, options: { maxResults?: number; globalSearch?: boolean; language?: string; signal?: AbortSignal; preferRecent?: boolean; /** 쿼리 단어 관련도(0~1) 하한 — 미만인 결과는 버린다(기본 0 = 거르지 않음). 적은 수의 근거만 쓰는 호출부용 */ minTermRelevance?: number; /** 원장 귀속 사용자(F25 PR-4) — 있으면 tool.web_search 1건 기록 */ costUserId?: string } = {}): Promise<SearchResult[]> {
    const { maxResults = 30, globalSearch = true, signal, preferRecent = false, minTermRelevance = 0 } = options;
    const language = resolveSearchLanguage(query, options.language);

    // 쿼리 길이 캡 — 장문 프롬프트 전체가 쿼리로 흘러오면 provider URI 한도에 걸린다
    // (네이버 hub·Daum 414, 2026-08-21 라이브). 단어 경계에서 절단해 실효 질의만 남긴다.
    const queryCap = WEB_SEARCH_INJECTION.QUERY_MAX_CHARS;
    if (queryCap > 0 && query.length > queryCap) {
        const cut = query.slice(0, queryCap);
        const lastSpace = cut.lastIndexOf(' ');
        query = (lastSpace > queryCap / 2 ? cut.slice(0, lastSpace) : cut).trim();
        logger.info(`쿼리 절단: ${query.length}자로 캡 (원문 초과분 제거)`);
    }

    // 고볼륨 모드: maxResults > 15이면 모든 소스에서 병렬 수집 (Deep Research 용)
    const highVolumeMode = maxResults > 15;

    logger.info(`쿼리: ${query} (maxResults: ${maxResults}, highVolume: ${highVolumeMode}, lang: ${language})`);

    // 모든 소스에서 병렬 검색 — 각 provider 는 자체 fetch timeout + 외부 abort signal 로
    // hang 을 방지하므로 Promise.all 이 무한정 멈추지 않는다.
    // provider 목록은 이미 병합 우선순위(group → 등록 순서)로 정렬돼 있다 — 메타 > 뉴스 > 지역 > 웹 > 참고 > 폴백.
    // 지역 provider(add-on)는 applies 로 언어를 거른다(한국어 질의에만 참여).
    ensureDefaultSearchProviders();
    const ctx: SearchProviderContext = { query, language, globalSearch, ...(signal ? { signal } : {}) };
    const active = listSearchProviders().filter((p) => !p.applies || p.applies(ctx));
    const settled = await Promise.all(active.map((p) => p.search(ctx).catch((e: unknown) => {
        // provider 는 자체적으로 빈 배열을 돌려주는 계약이지만, 어긴 하나가 전체 검색을 죽이지 않게 한 번 더 막는다
        logger.error(`검색 provider '${p.id}' 예외:`, e);
        return [] as SearchResult[];
    })));
    if (options.costUserId) recordCost({ userId: options.costUserId, kind: 'tool.web_search', unit: 'call', rateKey: language === 'ko' ? 'ko' : 'global', quantity: 1, costOwner: 'server', ctx: { feature: 'web_search' } });
    // 결과 합치기 — active 가 우선순위 순이라 그대로 이어 붙이면 된다
    const allResults = settled.flat();
    const countsByLabel = new Map<string, number>();
    active.forEach((p, i) => countsByLabel.set(p.logLabel, (countsByLabel.get(p.logLabel) ?? 0) + settled[i].length));
    const newsResults = settled.filter((_, i) => active[i].countsAsNews).flat();

    // 중복 제거 (URL 정규화)
    const seen = new Set<string>();
    const uniqueResults = allResults.filter(r => {
        const normalizedUrl = r.url.replace(/\/$/, '').replace(/^https?:\/\//, '').toLowerCase();
        if (seen.has(normalizedUrl)) return false;
        seen.add(normalizedUrl);
        return true;
    });

    logger.info(`총 ${uniqueResults.length}개 (${[...countsByLabel].map(([label, n]) => `${label}:${n}`).join(', ')})`);

    // Tier 1 escalation — 무료(Tier 0) 수집이 부족할 때만 Exa 공식 API 로 보강한다.
    // 결정적 개수 비교뿐(LLM 판단 아님), EXA_API_KEY 미설정이면 searchExa 가 즉시 빈 배열.
    // 병렬 배치 이후의 직렬 호출이라 TTFT 에 직결 — TIMEOUT_MS 로 지연 상한을 캡한다
    // (초과 시 보강 포기, Tier 0 결과만으로 진행. 뒤늦게 도착한 결과는 버려질 뿐 무해).
    if (SEARCH_ESCALATION.MIN_RESULTS > 0 && uniqueResults.length < SEARCH_ESCALATION.MIN_RESULTS) {
        const tier0Count = uniqueResults.length;
        // 보강 provider 는 add-on 이 등록한다 — 없으면 Tier 0 결과만으로 진행
        const exaPromise = Promise.all(listSearchEscalations().map((p) => p.search(query, SEARCH_ESCALATION.EXA_NUM_RESULTS, signal).catch(() => [] as SearchResult[])))
            .then((lists) => lists.flat());
        const exaResults = SEARCH_ESCALATION.TIMEOUT_MS > 0
            ? await Promise.race([
                exaPromise,
                new Promise<SearchResult[]>((resolve) => {
                    setTimeout(() => resolve([]), SEARCH_ESCALATION.TIMEOUT_MS).unref?.();
                }),
            ])
            : await exaPromise;
        for (const r of exaResults) {
            const normalizedUrl = r.url.replace(/\/$/, '').replace(/^https?:\/\//, '').toLowerCase();
            if (seen.has(normalizedUrl)) continue;
            seen.add(normalizedUrl);
            uniqueResults.push(r);
        }
        if (exaResults.length > 0) {
            logger.info(`Tier1 escalation: Tier0 ${tier0Count}개 부족 → ${exaResults.length}개 보강 (총 ${uniqueResults.length}개)`);
        }
    }

    // 시점 민감 쿼리(preferRecent) 랭킹 보정용 — 뉴스 소스(News/Naver) URL 집합.
    const newsUrlSet = preferRecent
        ? new Set(newsResults.map(r => r.url))
        : null;

    // 쿼리 단어 토큰화 (관련성 매칭용) — 지시/불용어 제거 후 콘텐츠 단어만.
    const queryTerms = tokenizeQueryTerms(query);

    // 신뢰도 스코어링 및 정렬
    const scored = uniqueResults.map((result, index) => {
        const reliability = scoreSearchResult(result);
        result.qualityScore = reliability;
        // 관련도 = 쿼리 단어 매칭(주신호) + 수집 순서(보조) 블렌드.
        // 기존엔 수집 순서(index)뿐이라 쿼리와 무관한 문서가 상위를 점유했다.
        const orderRelevance = 1 - (index / Math.max(uniqueResults.length, 1));
        const termRelevance = computeTermRelevance(queryTerms, result);
        const w = SEARCH_RELIABILITY.TERM_RELEVANCE_WEIGHT;
        const relevance = w * termRelevance + (1 - w) * orderRelevance;
        let combinedScore = relevance * SEARCH_RELIABILITY.RELEVANCE_WEIGHT
            + reliability * SEARCH_RELIABILITY.RELIABILITY_WEIGHT;
        // 관련성 하한 게이트 — 쿼리 단어가 제목·스니펫에 전혀 없으면(termRelevance ≤ 하한) 공식 도메인
        // 부스트만으로 무관 소스가 상위를 점유하는 것을 막는다. (예: '서울 날씨'에 .go.kr 코로나 브리핑)
        if (termRelevance <= SEARCH_RELIABILITY.MIN_TERM_RELEVANCE) {
            combinedScore -= SEARCH_RELIABILITY.IRRELEVANCE_PENALTY;
        }
        // recency 를 combinedScore 레벨로 직접 반영 — scoreSearchResult 내부 recency 는 실효 미미(±0.08).
        // date(또는 스니펫 연도)가 RECENCY_PENALTY_DAYS 를 넘으면 감산해 오래된 문서를 디랭크한다.
        const ageDays = estimateResultAgeDays(result);
        if (ageDays !== null && ageDays > SEARCH_RELIABILITY.RECENCY_PENALTY_DAYS) {
            combinedScore -= preferRecent
                ? SEARCH_RELIABILITY.RECENCY_STALE_PENALTY
                : SEARCH_RELIABILITY.RECENCY_STALE_PENALTY * 0.4;
        }
        // 시점 민감 쿼리: 위키 과거 문서 디랭크 + 최신 뉴스 가산 (현직 인물·직책 정확도 개선)
        if (preferRecent) {
            if (/wikipedia\.org/i.test(result.url)) {
                combinedScore -= SEARCH_RELIABILITY.RECENCY_WIKI_PENALTY;
            } else if (newsUrlSet?.has(result.url)) {
                combinedScore += SEARCH_RELIABILITY.RECENCY_NEWS_BOOST;
            }
        }
        return { result, combinedScore, termRelevance };
    });

    scored.sort((a, b) => b.combinedScore - a.combinedScore);

    const sortedResults = scored
        .filter(s => s.termRelevance >= minTermRelevance)
        .map(s => s.result);
    if (minTermRelevance > 0 && sortedResults.length < scored.length) {
        logger.info(`관련도 ${minTermRelevance} 미만 ${scored.length - sortedResults.length}개 제외`);
    }
    // `site:` 로 범위를 지정한 검색은 범위 밖 결과를 쓰지 않는다 — 결과로도, 아래 백과 보장 풀로도.
    // site: 를 무시하는 provider(네이버·다음 웹문서·백과)는 범위와 무관한 문서를 내고, 결과가 적은 범위 검색에서는 그것이
    // 상한에 걸리지 않고 그대로 출처가 된다 — 백과(2026-12-05 운영 v1.162.4: `site:x.com cosmoshub …` 에 지식백과 "독립신문 1897년(영문)")와
    // 웹문서(v1.162.9: `site:forum.cosmos.network …` 에 forum.astar.network·hyra.network 등 네이버 웹문서 7건) 모두.
    // 범위는 연산자 의미대로 하위 도메인을 포함한다(`site:x.com` → help.x.com 은 범위 안).
    const siteScopes = extractSiteScopes(query);
    const scopedResults = siteScopes.length > 0
        ? sortedResults.filter(r => resultInSiteScope(r, siteScopes))
        : sortedResults;
    if (scopedResults.length < sortedResults.length) {
        logger.info(`site: 범위(${siteScopes.join(', ')}) 밖 ${sortedResults.length - scopedResults.length}개 제외`);
    }
    let ranked = applyPerDomainCap(
        scopedResults,
        maxResults,
        SEARCH_RELIABILITY.MAX_PER_DOMAIN,
    );

    // 의미 리랭킹 — text.embed 배정 모델 임베딩으로 상위 소스 순서를 재정렬한다.
    //  · ENABLED: 실제 적용(동기, 실패 시 기존 랭킹 fallback). critical-path 지연 +0.2~1.4s.
    //  · SHADOW(ENABLED off 시): fire-and-forget 로깅만(실행 무변경) — 개선폭 측정용.
    const rerankCfg = getConfig();
    if (rerankCfg.searchSemanticRerankEnabled) {
        ranked = await rerankBySemantics(query, ranked, options.costUserId);
    } else if (rerankCfg.searchSemanticRerankShadow) {
        void logSemanticRerankShadow(query, ranked, options.costUserId).catch(() => { /* 셰도우는 흐름을 막지 않음 */ });
    }

    // 시점 민감 쿼리(preferRecent)에서는 위키 강제 보장을 건너뛴다 — 위키 srsearch 가 과거
    // 인물/사건 문서(예: '윤석열 정부')를 반환해, penalty 로 디랭크한 위키가 ensureReferenceResults
    // 로 다시 상위 삽입되면 최신 사실(현직 인물)을 가린다. 일반 쿼리는 기존대로 백과 보장.
    if (preferRecent) {
        return ranked;
    }
    // 사실성 보강: 백과/레퍼런스 소스가 컷오프에서 누락되면 보장 포함 (현직 인물·직책 등 사실 질문 정확도)
    return ensureReferenceResults(ranked, scopedResults, maxResults, queryTerms);
}

/**
 * 백과/레퍼런스 소스(REFERENCE_DOMAINS)를 최종 결과에 최소 개수 보장한다.
 *
 * relevance 가 수집 순서 기반이라 백과 결과가 뉴스 가십에 밀려 top-N 컷오프에서 잘리는 문제를
 * 보정한다. 부족분만큼 점수 상위 백과 결과를 **앞쪽**에 삽입(LLM 우선 노출)하고,
 * maxResults 한도를 유지하기 위해 비-레퍼런스 결과를 뒤에서 밀어낸다.
 *
 * @param ranked - applyPerDomainCap 적용 후 최종 후보 (점수 내림차순)
 * @param sortedResults - 점수 내림차순 전체 결과 풀
 * 주제와 무관한 백과 문서는 보장하지 않는다 — 제목에 쿼리 단어가 있거나 본문이 쿼리 단어를 충분히 덮는 것만 넣는다
 * ('주 4일 근무제' 질의에 '대한민국'·'미국 대통령 선거' 문서가 상위를 차지했다, 2026-11-29 실측).
 *
 * @param maxResults - 최종 최대 개수
 * @param queryTerms - 지시어를 뺀 쿼리 단어
 */
function ensureReferenceResults(
    ranked: SearchResult[],
    sortedResults: SearchResult[],
    maxResults: number,
    queryTerms: string[],
): SearchResult[] {
    const min = SEARCH_RELIABILITY.MIN_REFERENCE_RESULTS;
    if (min <= 0) return ranked;

    const have = ranked.filter(isReferenceResult).length;
    if (have >= min) return ranked;

    const inRanked = new Set(ranked.map(r => r.url));
    const additions = sortedResults
        .filter(r => isReferenceResult(r) && !inRanked.has(r.url) && isRelevantReference(queryTerms, r))
        .slice(0, min - have);
    if (additions.length === 0) return ranked;

    // 백과를 앞에 배치 → 비-레퍼런스 결과는 뒤에서 밀려남 (maxResults 유지)
    return [...additions, ...ranked].slice(0, maxResults);
}

/**
 * 도메인당 상한을 적용해 소스 다양성을 보호한다.
 * 단일 도메인(예: news.google.com RSS)이 결과를 도배해 다양성이 붕괴하는 것을 방지.
 *
 * @param sorted - **점수 내림차순으로 정렬된** 결과 (상위부터 도메인별 cap 만큼 채택)
 * @param maxResults - 최종 최대 개수
 * @param cap - 도메인당 상한. 0 이하면 비활성(기존 동작 = 단순 slice)
 * @returns 도메인당 cap 이하로 제한된 상위 결과 (최대 maxResults)
 */
export function applyPerDomainCap(sorted: SearchResult[], maxResults: number, cap: number): SearchResult[] {
    if (cap <= 0) {
        return sorted.slice(0, maxResults);
    }
    const perDomain = new Map<string, number>();
    const selected: SearchResult[] = [];
    for (const result of sorted) {
        if (selected.length >= maxResults) break;
        let domain = '';
        try {
            domain = new URL(result.url).hostname.toLowerCase().replace(/^www\./, '');
        } catch { /* URL 파싱 실패 → 도메인 캡 미적용으로 통과 */ }
        if (domain) {
            const n = perDomain.get(domain) ?? 0;
            if (n >= cap) continue;
            perDomain.set(domain, n + 1);
        }
        selected.push(result);
    }
    return selected;
}

/**
 * 검색 결과의 신선도/신뢰도를 수치화합니다.
 *
 * 도메인 권위와 게시 날짜를 기반으로 0.0~1.0 사이의 점수를 산출합니다.
 * - 공식 도메인(.gov, .edu, .org 등) → 가산
 * - 1년 이내 게시 → 가산
 * - 3년 이상 경과 → 감산
 * - 의미 있는 스니펫 → 가산
 *
 * @param result - 검색 결과 객체
 * @returns 신뢰도 점수 (0.0~1.0)
 */
/**
 * 소스 나이(일) 추정 — 랭킹 recency 디랭크용. date 필드를 우선 파싱하고, 없으면 제목+스니펫의
 * 명시적 4자리 연도에서 추정한다(보수적). 최근(현재연도-1 이상) 연도가 하나라도 있거나 연도가
 * 전혀 없으면 null(중립 — 디랭크하지 않음)로 오탐을 억제한다.
 */
function estimateResultAgeDays(result: SearchResult): number | null {
    if (result.date) {
        const t = Date.parse(result.date);
        if (!Number.isNaN(t)) {
            const days = (Date.now() - t) / 86400000;
            if (days >= 0) return days;
        }
    }
    const nowYear = new Date().getFullYear();
    const text = `${result.title} ${result.snippet}`;
    const years = [...text.matchAll(/\b(19\d\d|20\d\d)\b/g)]
        .map((m) => parseInt(m[1], 10))
        .filter((y) => y >= 1990 && y <= nowYear);
    if (years.length === 0) return null;
    const maxYear = Math.max(...years);
    if (maxYear >= nowYear - 1) return null; // 최근 연도 언급 있으면 최신 문서로 보고 중립
    return (nowYear - maxYear) * 365;
}

function scoreSearchResult(result: SearchResult): number {
    let score = 0.5;

    // 1. 도메인 권위
    try {
        const hostname = new URL(result.url).hostname.toLowerCase();
        const isOfficial = SEARCH_RELIABILITY.OFFICIAL_DOMAINS.some(
            domain => hostname.endsWith(domain)
        );
        if (isOfficial) {
            score += SEARCH_RELIABILITY.OFFICIAL_DOMAIN_BOOST;
        }
    } catch {
        // URL 파싱 실패 무시
    }

    // 2. 날짜 신선도
    if (result.date) {
        try {
            const pubDate = new Date(result.date);
            const daysSince = (Date.now() - pubDate.getTime()) / (1000 * 60 * 60 * 24);
            if (daysSince <= SEARCH_RELIABILITY.RECENCY_BONUS_DAYS) {
                score += 0.2;
            } else if (daysSince > SEARCH_RELIABILITY.RECENCY_PENALTY_DAYS) {
                score -= 0.1;
            }
        } catch {
            // 날짜 파싱 실패 무시
        }
    }

    // 3. 스니펫 품질 (의미 있는 길이)
    if (result.snippet && result.snippet.length > 80) {
        score += 0.1;
    }

    return Math.min(1.0, Math.max(0.0, score));
}

