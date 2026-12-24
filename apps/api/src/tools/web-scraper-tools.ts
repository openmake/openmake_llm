/**
 * ============================================================
 * Web Scraper MCP 도구 — Firecrawl 대체
 * ============================================================
 *
 * 무료 웹 스크래핑/매핑/크롤링 MCP 도구입니다.
 * API 키 불필요 — 항상 사용 가능합니다.
 *
 * @module mcp/web-scraper-tools
 * @description
 * - web_scrape: URL에서 웹 콘텐츠를 마크다운으로 스크래핑
 * - web_map: 웹사이트 URL 구조 매핑
 * - web_crawl: 웹사이트 크롤링 (다중 페이지)
 */

import { MCPToolDefinition, MCPToolResult, UserContext } from '../tool-contract/types';
import { TRUNCATION, TOOL_RESULT_COMPACTION } from '../config/runtime-limits';
import { WEB_SCRAPER_TOOL_DEFAULTS } from '../config/addon-tool-limits';
import { LLM_TIMEOUTS } from '../config/timeouts';
import { SCRAPER_CONFIG } from '../config/web-scraper';
import { scrapePage, mapSiteUrls, crawlSite } from '../utils/web-scraper';
import { validateOutboundUrl } from '../security/ssrf-guard';
import { auditSecurityEvent, isSsrfBlockedError } from '../security/security-audit';
import { auditUrlHost } from '../security/url-host';
import { semanticCompact } from '../services/semantic-compactor';
import { registerPageSource } from './web-search/page-source';
import { withSsrfBlockedGuidance } from '../prompts/tool-denial-notices';

/** SSRF 가드 차단이면 감사로 남긴다(S10, fire-and-forget) — 도구 반환값은 그대로. */
function auditIfSsrfBlocked(e: unknown, url: unknown, toolName: string, context: UserContext | undefined): void {
    if (!isSsrfBlockedError(e)) return;
    void auditSecurityEvent({
        action: 'security.ssrf_blocked',
        userId: context?.userId,
        resourceType: 'url',
        resourceId: auditUrlHost(url),
        details: { tool: toolName, reason: (e as Error).message },
    }).catch(() => undefined);
}

/**
 * 실패 결과 — SSRF 가드가 막았으면 다음 줄 안내(prompts/tool-denial-notices)와 정책 거절 표지(ssrf — 도구 카드의 "거절됨")를 싣는다.
 * 그 밖의 실패(사이트 오류·시간 초과 등)는 표지 없이 종전대로 실패다. 글은 종전과 같다.
 */
function scrapeFailure(failureText: string, error: unknown): MCPToolResult {
    const blocked = isSsrfBlockedError(error);
    return {
        content: [{ type: 'text', text: withSsrfBlockedGuidance(failureText, blocked) }],
        isError: true,
        ...(blocked ? { denial: { kind: 'ssrf' as const } } : {}),
    };
}

/** 모델이 준 타임아웃을 설정 범위로 자른다 — 숫자가 아니거나 0 이하면 기본값. */
function requestTimeoutMs(requested: unknown): number {
    const value = Number(requested);
    if (!Number.isFinite(value) || value <= 0) return LLM_TIMEOUTS.WEB_SCRAPE_TIMEOUT_MS;
    return Math.min(Math.max(value, SCRAPER_CONFIG.REQUEST_TIMEOUT_MIN_MS), SCRAPER_CONFIG.REQUEST_TIMEOUT_MAX_MS);
}

/** 모델이 준 개수·깊이를 1 이상 상한 이하의 정수로 자른다 — 숫자가 아니거나 0 이하면 기본값. */
function boundedCount(requested: unknown, fallback: number, max: number): number {
    const value = Math.floor(Number(requested));
    return Math.min(value >= 1 ? value : fallback, max);
}

/** 크롤링이 다 읽지 못하고 멈춘 까닭 — 모델이 사이트 전체로 읽지 않게 결과에 적는다 */
const CRAWL_STOP_NOTES = {
    time: '시간 제한에 걸려 여기서 멈췄습니다. 읽지 않은 페이지가 더 있습니다.',
    failures: '읽지 못한 페이지가 많아 여기서 멈췄습니다. 읽지 않은 페이지가 더 있습니다.',
} as const;

// ============================================
// web_scrape — 웹 페이지 스크래핑
// ============================================

export const webScrapeTool: MCPToolDefinition = {
    tool: {
        name: 'web_scrape',
        description: '주어진 URL 한 페이지의 본문을 마크다운으로 추출합니다(제목·표·링크 구조 유지, 스크립트로 그리는 SPA 페이지도 렌더링). 보통 페이지는 extract_webpage 가 더 가볍고 긴 글을 나눠 읽을 수 있으니, extract_webpage 가 본문을 찾지 못한 페이지에 사용하세요. URL 을 모르면 먼저 web_search 로 찾으세요. 내부망·사설 주소는 SSRF 가드로 거절됩니다.',
        inputSchema: {
            type: 'object',
            properties: {
                url: {
                    type: 'string',
                    description: '스크래핑할 URL'
                },
                onlyMainContent: {
                    type: 'boolean',
                    description: '메인 콘텐츠만 추출 (nav, footer 제외). 기본값: true'
                },
                timeout: {
                    type: 'number',
                    description: `요청 타임아웃(ms). 기본값: ${LLM_TIMEOUTS.WEB_SCRAPE_TIMEOUT_MS}`
                }
            },
            required: ['url']
        }
    },
    // 여러 페이지를 읽는 것은 조사의 진행이다 — 검색어 갈아 끼우기용 반복 한도를 쓰지 않는다(external-loop-guards)
    readsPages: true,
    async handler(args: Record<string, unknown>, context): Promise<MCPToolResult> {
        try {
            const url = args.url as string;
            await validateOutboundUrl(url);

            const result = await scrapePage(url, {
                onlyMainContent: args.onlyMainContent !== false,
                timeoutMs: requestTimeoutMs(args.timeout),
            });

            // P3-b: LLM Pre-Synthesis — 긴 콘텐츠를 소형 모델로 사전 요약
            let content = result.markdown;
            if (TOOL_RESULT_COMPACTION.USE_SEMANTIC
                && content.length >= TOOL_RESULT_COMPACTION.SEMANTIC_THRESHOLD_CHARS) {
                content = await semanticCompact('web_scrape', content);
            }

            // 채팅 턴이면 읽은 페이지를 출처 1건으로 등록(extract_webpage 와 같은 처리) — 요약(await) 뒤에 번호를 받는다
            // 출처 주소는 가져오기가 리디렉션을 따라간 끝 주소(알 수 없으면 요청 주소 그대로)
            const pageSource = registerPageSource(context, { title: result.title, url: result.finalUrl ?? url, text: result.markdown });
            return {
                content: [{ type: 'text', text: `${pageSource ? `${pageSource.header}\n\n` : ''}**${result.title || url}** 스크래핑 완료\n\n${content}` }],
                isError: false,
                ...(pageSource ? { sources: pageSource.sources } : {})
            };
        } catch (error: unknown) {
            auditIfSsrfBlocked(error, args.url, 'web_scrape', context);
            return scrapeFailure(`스크래핑 실패: ${(error instanceof Error ? error.message : String(error))}`, error);
        }
    }
};

// ============================================
// web_map — URL 매핑
// ============================================

export const webMapTool: MCPToolDefinition = {
    tool: {
        name: 'web_map',
        description: '사이트의 페이지 URL 목록만 수집합니다(sitemap.xml 우선, 없으면 시작 페이지의 링크). 본문은 가져오지 않습니다. 사이트 안에서 읽을 페이지를 고르려 할 때 사용하고, 고른 페이지는 web_scrape 나 extract_webpage 로 읽으세요. 결과는 최대 50개까지만 나열되고 나머지는 개수만 표시됩니다.',
        inputSchema: {
            type: 'object',
            properties: {
                url: {
                    type: 'string',
                    description: '매핑할 웹사이트 URL'
                },
                search: {
                    type: 'string',
                    description: '특정 패턴의 URL만 필터링'
                },
                limit: {
                    type: 'number',
                    description: `최대 URL 수. 기본값: ${WEB_SCRAPER_TOOL_DEFAULTS.MAP_URL_LIMIT}, 상한: ${SCRAPER_CONFIG.MAP_URLS_MAX}`
                }
            },
            required: ['url']
        }
    },
    async handler(args: Record<string, unknown>, context): Promise<MCPToolResult> {
        try {
            const url = args.url as string;
            await validateOutboundUrl(url);

            const urls = await mapSiteUrls(url, {
                search: args.search as string,
                limit: boundedCount(args.limit, WEB_SCRAPER_TOOL_DEFAULTS.MAP_URL_LIMIT, SCRAPER_CONFIG.MAP_URLS_MAX),
            });

            let output = `**${url}** URL 매핑 결과 (${urls.length}개 발견)\n\n`;
            urls.slice(0, TRUNCATION.SCRAPER_MAX_URLS).forEach((link: string, index: number) => {
                output += `${index + 1}. ${link}\n`;
            });

            if (urls.length > TRUNCATION.SCRAPER_MAX_URLS) {
                output += `\n... 외 ${urls.length - TRUNCATION.SCRAPER_MAX_URLS}개 더`;
            }

            return {
                content: [{ type: 'text', text: output }],
                isError: false
            };
        } catch (error: unknown) {
            auditIfSsrfBlocked(error, args.url, 'web_map', context);
            return scrapeFailure(`URL 매핑 실패: ${(error instanceof Error ? error.message : String(error))}`, error);
        }
    }
};

// ============================================
// web_crawl — 웹사이트 크롤링
// ============================================

export const webCrawlTool: MCPToolDefinition = {
    tool: {
        name: 'web_crawl',
        description: '시작 URL 과 같은 origin 안에서 링크를 따라가며 여러 페이지의 본문을 수집합니다(limit·maxDepth 로 범위 제한). 페이지마다 제목·URL 과 본문 앞부분 약 1000자만 반환하므로, 한 페이지의 전문이 필요하면 web_scrape 를 쓰세요. 페이지 수만큼 느려지니 사이트 여러 페이지의 개요가 필요할 때만 사용하세요.',
        inputSchema: {
            type: 'object',
            properties: {
                url: {
                    type: 'string',
                    description: '크롤링 시작 URL'
                },
                limit: {
                    type: 'number',
                    description: `최대 크롤링 페이지 수. 기본값: ${WEB_SCRAPER_TOOL_DEFAULTS.CRAWL_PAGE_LIMIT}, 상한: ${SCRAPER_CONFIG.CRAWL_PAGES_MAX}`
                },
                maxDepth: {
                    type: 'number',
                    description: `최대 크롤링 깊이. 기본값: ${WEB_SCRAPER_TOOL_DEFAULTS.CRAWL_MAX_DEPTH}, 상한: ${SCRAPER_CONFIG.CRAWL_DEPTH_MAX}`
                },
                excludePaths: {
                    type: 'array',
                    items: { type: 'string' },
                    description: '제외할 경로 패턴 (예: ["/admin/*"])'
                }
            },
            required: ['url']
        }
    },
    async handler(args: Record<string, unknown>, context, opts): Promise<MCPToolResult> {
        try {
            const url = args.url as string;
            await validateOutboundUrl(url);

            const { pages, stoppedBy } = await crawlSite(url, {
                limit: boundedCount(args.limit, WEB_SCRAPER_TOOL_DEFAULTS.CRAWL_PAGE_LIMIT, SCRAPER_CONFIG.CRAWL_PAGES_MAX),
                maxDepth: boundedCount(args.maxDepth, WEB_SCRAPER_TOOL_DEFAULTS.CRAWL_MAX_DEPTH, SCRAPER_CONFIG.CRAWL_DEPTH_MAX),
                excludePaths: Array.isArray(args.excludePaths) ? args.excludePaths as string[] : undefined,
                signal: opts?.signal,
            });

            let output = `**${url}** 크롤링 완료 (${pages.length}개 페이지)\n\n`;
            for (const page of pages) {
                output += `### ${page.title || page.url}\n`;
                output += `${page.url}\n`;
                output += `${page.markdown.substring(0, TRUNCATION.SCRAPER_CONTENT_MAX)}`;
                if (page.markdown.length > TRUNCATION.SCRAPER_CONTENT_MAX) {
                    output += '...';
                }
                output += '\n\n---\n\n';
            }
            if (stoppedBy) output += CRAWL_STOP_NOTES[stoppedBy];

            return {
                content: [{ type: 'text', text: output }],
                isError: false
            };
        } catch (error: unknown) {
            auditIfSsrfBlocked(error, args.url, 'web_crawl', context);
            return scrapeFailure(`크롤링 실패: ${(error instanceof Error ? error.message : String(error))}`, error);
        }
    }
};

// ============================================
// Export
// ============================================

export const webScraperTools: MCPToolDefinition[] = [
    webScrapeTool,
    webMapTool,
    webCrawlTool,
];
