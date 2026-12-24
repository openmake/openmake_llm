/**
 * ============================================================
 * Web Scraper - 무료 웹 스크래핑 엔진
 * ============================================================
 *
 * Firecrawl을 대체하는 무료 3단계 fallback 스크래핑 엔진:
 * 1. safeFetch + @mozilla/readability + turndown (정적 사이트)
 * 2. Playwright 렌더링 + Readability (SPA fallback)
 *
 * @module utils/web-scraper
 * @see security/ssrf-guard.ts - SSRF 방어 (safeFetch)
 * @see utils/web-scraper-playwright.ts - 2단계 브라우저 렌더링
 */

import * as crypto from 'crypto';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { safeFetch, validateOutboundUrl } from '../security/ssrf-guard';
import { getKeyValueStore } from '../storage';
import { createLogger } from './logger';
import { LLM_TIMEOUTS } from '../config/timeouts';
import { SCRAPER_CONFIG, browserHeaders } from '../config/web-scraper';
import { WEB_SCRAPE_LIMITS } from '../config/core-runtime-limits';
import { resolveStructuredSource, resolveBlockedSource, tryRssFallback } from './web-scraper-handlers';
import { impersonateFetch } from './impersonate-fetch';
import { renderPageHtml } from './web-scraper-playwright';
import { finalPageUrl } from './fetched-page-url';
import { readResponseText } from './response-text';

/** Cloudflare 등 봇 챌린지 안내 페이지 여부 — 제목 패턴 부분일치 (config 관리). */
export function isBotChallengeResult(result: Pick<ScrapeResult, 'title'>): boolean {
    const t = (result.title || '').toLowerCase();
    return SCRAPER_CONFIG.BOT_CHALLENGE_TITLE_PATTERNS.some((p) => t.includes(p));
}

const logger = createLogger('WebScraper');

// ============================================
// 서킷 브레이커 — 연속 실패 차단
// ============================================

const CIRCUIT_BREAKER_THRESHOLD = 5;
const CIRCUIT_BREAKER_RESET_MS = 5 * 60 * 1000;

const circuitState = {
    isOpen: false,
    consecutiveFailures: 0,
    openedAt: 0,
};

function checkCircuitBreaker(): void {
    if (!circuitState.isOpen) return;

    if (Date.now() - circuitState.openedAt > CIRCUIT_BREAKER_RESET_MS) {
        logger.info(`서킷 브레이커 리셋 (${CIRCUIT_BREAKER_RESET_MS / 1000}초 경과)`);
        circuitState.isOpen = false;
        circuitState.consecutiveFailures = 0;
        return;
    }

    const remainingSec = Math.ceil(
        (CIRCUIT_BREAKER_RESET_MS - (Date.now() - circuitState.openedAt)) / 1000
    );
    throw new Error(
        `웹 스크래퍼 서킷 브레이커 OPEN: 연속 ${circuitState.consecutiveFailures}회 실패. ` +
        `${remainingSec}초 후 자동 리셋`
    );
}

function recordFailure(): void {
    circuitState.consecutiveFailures++;
    if (circuitState.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
        circuitState.isOpen = true;
        circuitState.openedAt = Date.now();
        logger.warn(
            `서킷 브레이커 OPEN: 연속 ${circuitState.consecutiveFailures}회 실패 — ` +
            `${CIRCUIT_BREAKER_RESET_MS / 1000}초간 요청 차단`
        );
    }
}

function recordSuccess(): void {
    if (circuitState.consecutiveFailures > 0 || circuitState.isOpen) {
        if (circuitState.isOpen) {
            logger.info('서킷 브레이커 CLOSED (성공 복구)');
        }
        circuitState.consecutiveFailures = 0;
        circuitState.isOpen = false;
    }
}

// ============================================
// Turndown 설정 (HTML → Markdown 변환)
// ============================================

function createTurndown(): TurndownService {
    const td = new TurndownService({
        headingStyle: 'atx',
        codeBlockStyle: 'fenced',
        bulletListMarker: '-',
    });
    td.use(gfm);
    return td;
}

const turndown = createTurndown();

// ============================================
// Types
// ============================================

export interface ScrapeResult {
    markdown: string;
    title: string;
    links: string[];
    /**
     * 가져오기가 리디렉션을 따라가 다른 주소에서 본문을 받았을 때 그 끝 주소(출처 표기용). 1단계(safeFetch)만 안다 —
     * 다른 단계(구조화·차단우회·Playwright·임퍼소네이션·RSS)와 이동이 없던 가져오기는 비워 둔다(호출부는 요청 주소를 쓴다).
     */
    finalUrl?: string;
}

interface ScrapeOptions {
    timeoutMs?: number;
    onlyMainContent?: boolean;
    signal?: AbortSignal;
}

interface MapOptions {
    limit?: number;
    search?: string;
}

interface CrawlOptions {
    maxDepth?: number;
    limit?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    excludePaths?: string[];
}

// ============================================
// Core: scrapePage
// ============================================

/**
 * URL 정규화 (G4, 2026-08-08) — fragment 제거 + 트래킹 파라미터(SCRAPER_CONFIG.TRACKING_PARAMS)
 * 제거 + 호스트 소문자화. 캐시 키·crawl dedup 의 변형 URL 중복을 줄인다.
 * 파싱 불가 입력은 원문 반환 (검증은 validateOutboundUrl 담당 — 여기선 어휘적 정리만).
 */
export function normalizeScrapeUrl(raw: string): string {
    try {
        const u = new URL(raw);
        u.hash = '';
        for (const key of [...u.searchParams.keys()]) {
            const k = key.toLowerCase();
            const tracked = SCRAPER_CONFIG.TRACKING_PARAMS.some((t) =>
                t.endsWith('*') ? k.startsWith(t.slice(0, -1)) : k === t,
            );
            if (tracked) u.searchParams.delete(key);
        }
        u.hostname = u.hostname.toLowerCase();
        // searchParams 삭제 후 잔여 '?' 정리는 URL 이 처리. 후행 슬래시는 crawl dedup 관례 유지.
        return u.toString();
    } catch {
        return raw;
    }
}

/**
 * URL에서 웹 콘텐츠를 마크다운으로 추출 (KVStore 캐시 래퍼, G1 2026-08-08)
 *
 * 정규화 URL 기준 캐시 조회 → 미스 시 실스크랩(scrapePageLive) → 성공 결과 TTL 캐시.
 * 캐시 히트는 서킷 브레이커·네트워크를 타지 않는다. 캐시 계층 오류는 fail-open.
 *
 * @param url - 스크래핑할 URL
 * @param options - 스크래핑 옵션
 * @returns 마크다운 콘텐츠, 제목, 링크 목록
 */
export async function scrapePage(url: string, options: ScrapeOptions = {}): Promise<ScrapeResult> {
    const normalized = normalizeScrapeUrl(url);
    await validateOutboundUrl(normalized);

    const wantsMain = options.onlyMainContent !== false;
    const cacheKey = `web:scrape:${crypto.createHash('sha256').update(`${normalized}|main=${wantsMain}`).digest('hex')}`;

    if (SCRAPER_CONFIG.CACHE_ENABLED) {
        try {
            const hit = await getKeyValueStore().get<ScrapeResult>(cacheKey);
            // 챌린지 판별 도입 전 캐시된 봇 챌린지 페이지는 히트로 인정하지 않음 (재스크랩 유도)
            if (hit && typeof hit.markdown === 'string' && hit.markdown.trim().length > 0
                && !isBotChallengeResult(hit)) {
                logger.info(`[${normalized}] 스크랩 캐시 히트`);
                return hit;
            }
        } catch (e) {
            logger.warn(`스크랩 캐시 조회 실패(무시): ${e instanceof Error ? e.message : e}`);
        }
    }

    const result = await scrapePageLive(normalized, options);

    if (SCRAPER_CONFIG.CACHE_ENABLED && result.markdown.trim().length > 0) {
        try {
            const size = Buffer.byteLength(result.markdown, 'utf8');
            if (size <= SCRAPER_CONFIG.CACHE_MAX_BYTES) {
                await getKeyValueStore().set(cacheKey, result, SCRAPER_CONFIG.CACHE_TTL_MS);
            }
        } catch (e) {
            logger.warn(`스크랩 캐시 저장 실패(무시): ${e instanceof Error ? e.message : e}`);
        }
    }
    return result;
}

/** 실스크랩 본체 — 0~3단계 fallback. 호출 전 URL 검증·정규화 완료 전제 (scrapePage 래퍼 경유). */
async function scrapePageLive(url: string, options: ScrapeOptions = {}): Promise<ScrapeResult> {
    checkCircuitBreaker();

    const timeoutMs = options.timeoutMs ?? LLM_TIMEOUTS.WEB_SCRAPE_TIMEOUT_MS;
    const onlyMainContent = options.onlyMainContent !== false;

    // 0단계: 구조화 공개 소스 (YouTube oEmbed · HN Algolia) — 매칭 시 우선 사용
    try {
        const structured = await resolveStructuredSource(url);
        if (structured && structured.markdown.trim().length > 0) {
            recordSuccess();
            return structured;
        }
    } catch (error) {
        logger.warn(`[${url}] 구조화 소스 실패: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 0b단계: 차단 사이트 우회 (Reddit 등 — impersonate 활성 시에만, 기본 OFF)
    try {
        const blocked = await resolveBlockedSource(url);
        if (blocked && blocked.markdown.trim().length > 0) {
            recordSuccess();
            return blocked;
        }
    } catch (error) {
        logger.warn(`[${url}] 차단우회 실패: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 1단계: safeFetch + Readability
    try {
        const result = await scrapeWithFetch(url, timeoutMs, onlyMainContent, options.signal);
        if (result.markdown.trim().length > 0 && !isBotChallengeResult(result)) {
            recordSuccess();
            return result;
        }
        logger.info(`[${url}] safeFetch 결과 ${isBotChallengeResult(result) ? '봇 챌린지 페이지' : '비어있음'} → Playwright fallback`);
    } catch (error) {
        logger.warn(`[${url}] safeFetch 실패: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 2단계: Playwright fallback (SPA 사이트)
    // 호출자가 이미 abort 한 경우 브라우저 기동 생략 (고아 Playwright 세션 방지).
    // 취소는 사이트 장애가 아니므로 circuit breaker 실패로 집계하지 않는다.
    if (options.signal?.aborted) {
        throw new Error(`스크래핑 중단됨 (${url})`);
    }
    try {
        const result = await scrapeWithPlaywright(url, timeoutMs, onlyMainContent);
        if (result.markdown.trim().length > 0 && !isBotChallengeResult(result)) {
            recordSuccess();
            return result;
        }
        logger.info(`[${url}] Playwright 결과 ${isBotChallengeResult(result) ? '봇 챌린지 페이지' : '비어있음'} → 임퍼소네이션/RSS 폴백`);
    } catch (error) {
        logger.warn(`[${url}] Playwright 실패: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 2b단계: TLS 임퍼소네이션 폴백 (curl_cffi) — Cloudflare 류 챌린지로 fetch/Playwright 가
    // 막힌 사이트용. 플래그 OFF·비화이트리스트 도메인이면 impersonateFetch 가 null (graceful skip).
    try {
        const imp = await impersonateFetch(url);
        if (imp && imp.status === 200) {
            const result = parseHtmlToMarkdown(imp.body, url, onlyMainContent);
            if (result.markdown.trim().length > 0 && !isBotChallengeResult(result)) {
                logger.info(`[${url}] 임퍼소네이션 폴백 성공 (${result.markdown.length}자)`);
                recordSuccess();
                return result;
            }
        }
    } catch (error) {
        logger.warn(`[${url}] 임퍼소네이션 폴백 실패: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 3단계: RSS 폴백 (본문 추출 전부 실패/빈 결과)
    try {
        const rss = await tryRssFallback(url);
        if (rss && rss.markdown.trim().length > 0) {
            recordSuccess();
            return rss;
        }
    } catch (error) {
        logger.warn(`[${url}] RSS 폴백 실패: ${error instanceof Error ? error.message : String(error)}`);
    }

    recordFailure();
    throw new Error(`스크래핑 실패 (${url}): 모든 단계(구조화·차단우회·fetch·playwright·임퍼소네이션·rss) 실패`);
}

// ============================================
// 1단계: safeFetch + Readability
// ============================================

async function scrapeWithFetch(
    url: string,
    timeoutMs: number,
    onlyMainContent: boolean,
    signal?: AbortSignal
): Promise<ScrapeResult> {
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    // 외부 signal과 내부 타임아웃 결합
    if (signal) {
        if (signal.aborted) throw new Error('ABORTED');
        signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
        const response = await safeFetch(url, {
            headers: browserHeaders(),
            signal: controller.signal,
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        // 페이지가 선언한 문자셋으로 푼다 — text() 는 늘 UTF-8 이라 EUC-KR 페이지가 깨졌다
        const html = await readResponseText(response, SCRAPER_CONFIG.MAX_BODY_BYTES);
        const result = parseHtmlToMarkdown(html, url, onlyMainContent);
        const finalUrl = finalPageUrl(url, response.url);
        return finalUrl === url ? result : { ...result, finalUrl };
    } finally {
        clearTimeout(timeoutHandle);
    }
}

// ============================================
// 2단계: Playwright fallback
// ============================================

async function scrapeWithPlaywright(
    url: string,
    timeoutMs: number,
    onlyMainContent: boolean
): Promise<ScrapeResult> {
    const html = await renderPageHtml(url, timeoutMs);
    return parseHtmlToMarkdown(html, url, onlyMainContent);
}

// ============================================
// HTML → Markdown 변환 (공통)
// ============================================

/** HTML → Markdown — 본문(Readability) 추출 후 turndown 변환. web_scrape 와 extract_webpage(page-reader)가 같은 변환을 쓴다 */
export function parseHtmlToMarkdown(html: string, url: string, onlyMainContent: boolean): ScrapeResult {
    const dom = new JSDOM(html, { url });
    const document = dom.window.document;

    // 링크 수집
    const links: string[] = [];
    const anchors = document.querySelectorAll('a[href]');
    anchors.forEach(anchor => {
        const href = anchor.getAttribute('href');
        if (href && (href.startsWith('http://') || href.startsWith('https://'))) {
            links.push(href);
        }
    });

    let title = document.title || '';
    let markdown: string;

    if (onlyMainContent) {
        // Readability로 메인 콘텐츠 추출
         
        const reader = new Readability(document as any);
        const article = reader.parse();

        if (article && article.content) {
            title = article.title || title;
            markdown = turndown.turndown(article.content);
        } else {
            // Readability 실패 시 body 전체 변환
            markdown = turndown.turndown(document.body?.innerHTML ?? '');
        }
    } else {
        markdown = turndown.turndown(document.body?.innerHTML ?? '');
    }

    return { markdown, title, links };
}

// ============================================
// mapSiteUrls — sitemap.xml + 링크 수집
// ============================================

/**
 * 웹사이트의 URL 구조를 매핑
 *
 * sitemap.xml을 먼저 파싱하고, 없으면 루트 페이지의 링크를 수집합니다.
 *
 * @param url - 매핑할 웹사이트 URL
 * @param options - 매핑 옵션
 * @returns URL 목록
 */
export async function mapSiteUrls(url: string, options: MapOptions = {}): Promise<string[]> {
    checkCircuitBreaker();
    await validateOutboundUrl(url);

    const limit = options.limit ?? WEB_SCRAPE_LIMITS.MAP_DEFAULT_MAX_URLS;
    const urls = new Set<string>();

    const parsedUrl = new URL(url);
    const baseOrigin = parsedUrl.origin;

    // 1. sitemap.xml 시도
    try {
        const sitemapUrl = `${baseOrigin}/sitemap.xml`;
        const response = await safeFetch(sitemapUrl, {
            headers: { 'User-Agent': SCRAPER_CONFIG.USER_AGENT },
            signal: AbortSignal.timeout(SCRAPER_CONFIG.AUX_FETCH_TIMEOUT_MS),
        });

        if (response.ok) {
            const xml = await readResponseText(response, SCRAPER_CONFIG.MAX_BODY_BYTES);
            // 닫는 태그까지 찾지 않는다 — 닫히지 않은 <loc> 가 이어지면 자리마다 끝까지 훑어 서버가 멈춘다
            const locRegex = /<loc>\s*(?:<!\[CDATA\[)?([^<\]]+)/gi;
            let match;
            while ((match = locRegex.exec(xml)) !== null && urls.size < limit) {
                const loc = match[1].trim();
                if (loc && (!options.search || loc.includes(options.search))) {
                    urls.add(loc);
                }
            }
        }
    } catch (error) {
        logger.info(`sitemap.xml 파싱 실패: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 2. 루트 페이지 링크 수집 (sitemap이 충분하지 않으면)
    if (urls.size < limit) {
        try {
            const response = await safeFetch(url, {
                headers: { 'User-Agent': SCRAPER_CONFIG.USER_AGENT },
                signal: AbortSignal.timeout(SCRAPER_CONFIG.AUX_FETCH_TIMEOUT_MS),
            });

            if (response.ok) {
                const html = await readResponseText(response, SCRAPER_CONFIG.MAX_BODY_BYTES);
                const hrefRegex = /href="(https?:\/\/[^"]+)"/gi;
                let match;
                while ((match = hrefRegex.exec(html)) !== null && urls.size < limit) {
                    const href = match[1];
                    if (href.startsWith(baseOrigin)) {
                        if (!options.search || href.includes(options.search)) {
                            urls.add(href);
                        }
                    }
                }
            }
        } catch (error) {
            logger.info(`루트 페이지 링크 수집 실패: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    recordSuccess();
    return Array.from(urls).slice(0, limit);
}

// ============================================
// crawlSite — BFS 크롤러
// ============================================

export interface CrawlResult {
    pages: { url: string; markdown: string; title: string }[];
    /** 더 읽을 페이지가 있는데 멈춘 까닭 — 시간이 다 됐거나 실패가 너무 많다 */
    stoppedBy?: 'time' | 'failures';
}

/**
 * PURE: 경로에 glob 이 들어 있는가(`*` 만 특별하다) — 조각을 앞에서부터 차례로 찾는다.
 * 정규식으로 바꾸지 않는다: `*` 가 몇 개만 이어져도 되추적으로 서버가 멈춘다.
 */
export function pathMatchesGlob(pathname: string, glob: string): boolean {
    let from = 0;
    for (const part of glob.split('*')) {
        const at = pathname.indexOf(part, from);
        if (at < 0) return false;
        from = at + part.length;
    }
    return true;
}

/**
 * 웹사이트를 BFS로 크롤링하여 여러 페이지의 콘텐츠를 수집
 *
 * @param url - 크롤링 시작 URL
 * @param options - 크롤링 옵션
 */
export async function crawlSite(
    url: string,
    options: CrawlOptions = {}
): Promise<CrawlResult> {
    checkCircuitBreaker();
    await validateOutboundUrl(url);

    const maxDepth = options.maxDepth ?? WEB_SCRAPE_LIMITS.CRAWL_DEFAULT_MAX_DEPTH;
    const limit = options.limit ?? WEB_SCRAPE_LIMITS.CRAWL_DEFAULT_MAX_PAGES;
    const timeoutMs = options.timeoutMs ?? LLM_TIMEOUTS.WEB_SCRAPE_TIMEOUT_MS;
    const excludePaths = options.excludePaths ?? [];

    const parsedUrl = new URL(url);
    const baseOrigin = parsedUrl.origin;

    const visited = new Set<string>();
    const results: CrawlResult['pages'] = [];
    const deadline = Date.now() + SCRAPER_CONFIG.CRAWL_TIME_BUDGET_MS;
    let failures = 0;
    const queue: { url: string; depth: number }[] = [{ url, depth: 0 }];

    while (queue.length > 0 && results.length < limit) {
        if (options.signal?.aborted) break;
        if (Date.now() >= deadline) return { pages: results, stoppedBy: 'time' };
        if (failures >= SCRAPER_CONFIG.CRAWL_FAILURES_MAX) return { pages: results, stoppedBy: 'failures' };

        const current = queue.shift()!;
        // G4: 트래킹 파라미터·fragment 변형이 같은 페이지를 중복 방문하지 않도록 정규화 후 dedup
        const normalizedUrl = normalizeScrapeUrl(current.url).replace(/\/$/, '');

        if (visited.has(normalizedUrl)) continue;
        visited.add(normalizedUrl);

        // 제외 경로 체크 — 모델이 준 인자라 문자열이 아닐 수 있다
        const { pathname } = new URL(current.url);
        if (excludePaths.some((pattern) => typeof pattern === 'string' && pathMatchesGlob(pathname, pattern))) continue;

        try {
            const result = await scrapePage(current.url, { timeoutMs, signal: options.signal });
            results.push({
                url: current.url,
                markdown: result.markdown,
                title: result.title,
            });

            // 다음 깊이의 링크를 큐에 추가
            if (current.depth < maxDepth) {
                for (const link of result.links) {
                    const normalizedLink = normalizeScrapeUrl(link);
                    if (normalizedLink.startsWith(baseOrigin) && !visited.has(normalizedLink.replace(/\/$/, ''))) {
                        queue.push({ url: normalizedLink, depth: current.depth + 1 });
                    }
                }
            }
        } catch (error) {
            failures++;
            logger.warn(`크롤링 실패 (${current.url}): ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    return { pages: results };
}
