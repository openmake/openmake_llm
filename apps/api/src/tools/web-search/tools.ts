/**
 * Web Search MCP 도구 정의
 *
 * web_search, fact_check, extract_webpage, research_topic 4개의
 * MCP 도구를 정의합니다.
 *
 * @module mcp/web-search/tools
 */

import { MCPToolDefinition, MCPToolResult } from '../../tool-contract/types';
import { TRUNCATION } from '../../config/runtime-limits';
import { WEB_SEARCH_TOOL_LIMITS } from '../../config/addon-tool-limits';
import { safeFetch } from '../../security/ssrf-guard';
import { performWebSearch } from './search-orchestrator';
import { memoizedWebSearch } from './search-memo';
import { formatSearchSources, toSourceRefs } from './format-sources';
import { registerPageSource } from './page-source';
import { describeFetchError } from './providers';
import { finalPageUrl } from '../../utils/fetched-page-url';

/**
 * 웹 검색 MCP 도구 (web_search)
 *
 * performWebSearch()를 호출하여 다중 소스에서 웹 검색을 수행합니다.
 *
 * @param args.query - 검색 쿼리 (필수)
 * @returns 번호가 매겨진 검색 결과 목록
 */
const webSearchTool: MCPToolDefinition = {
    tool: {
        name: 'web_search',
        description: '웹에서 최신 정보를 검색합니다. 학습 시점 이후의 최신 정보(뉴스·날씨·시세·최근 사건·버전 등)나 모델이 모르는 사실이 필요할 때 사용하세요. 여러 출처의 제목·URL·요약을 번호 목록으로 반환합니다. 특정 단일 페이지의 본문이 필요하면 extract_webpage를, 주장 진위 교차검증은 fact_check를 사용하세요.',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string', description: '검색어. 핵심 키워드 위주로 간결하게 작성 (예: "2026 환율 전망")' }
            },
            required: ['query']
        }
    },
    handler: async (args, context): Promise<MCPToolResult> => {
        const query = args.query as string;
        const results = await memoizedWebSearch(context, query, () => performWebSearch(query, { maxResults: WEB_SEARCH_TOOL_LIMITS.MAX_RESULTS, costUserId: context?.userId !== undefined ? String(context.userId) : undefined }));

        if (results.length === 0) {
            return { content: [{ type: 'text', text: `검색 결과 없음: "${query}"` }] };
        }

        // MCP 도구 출력(사용자 직접 표시) — 주입 캡 미적용, snippet 100자 요약만 유지.
        // showSource: 결과가 어느 검색엔진(naver.com·google.com 등)에서 왔는지 제목 옆에 표시.
        // 같은 턴에 먼저 붙은 출처(사전 주입 웹검색·문서 근거)가 있으면 번호를 그 뒤부터 — 본문 [N] 이 겹치지 않게
        const numberOffset = context?.sourceNumberBase ?? 0;
        // 같은 턴의 다음 web_search 가 이 뒤 번호를 받게 기준을 민다 — 문맥은 턴 내 공유 객체(런타임이 복제하지 않는다)이고,
        // 결과가 나온 뒤 await 없는 구간이라 병렬 호출끼리도 범위가 겹치지 않는다. 기준이 없는 문맥(채팅 턴 밖)은 그대로 둔다.
        if (context?.sourceNumberBase !== undefined) context.sourceNumberBase = numberOffset + results.length;
        const output = `검색 결과 (${results.length}개)\n\n` +
            formatSearchSources(results, { maxSnippetChars: WEB_SEARCH_TOOL_LIMITS.SNIPPET_CHARS, snippetSuffix: '...', showSource: true, numberOffset });

        return { content: [{ type: 'text', text: output }], sources: toSourceRefs(results, { maxSnippetChars: WEB_SEARCH_TOOL_LIMITS.SNIPPET_CHARS, snippetSuffix: '...', numberOffset }) };
    }
};

/**
 * 사실 검증 MCP 도구 (fact_check)
 *
 * 주장에 대한 검색 결과를 수집하여 사실 검증 자료를 제공합니다.
 *
 * @param args.claim - 검증할 주장 (필수)
 * @returns 검증 근거 검색 결과 목록
 */
const factCheckTool: MCPToolDefinition = {
    tool: {
        name: 'fact_check',
        description: '특정 주장의 진위를 외부 출처로 교차검증합니다. 사용자나 모델이 단정한 사실이 맞는지 근거가 필요할 때 사용하세요. 주장과 관련된 출처 5건의 제목·URL을 반환합니다. 단순 정보 탐색은 web_search를 사용하세요.',
        inputSchema: {
            type: 'object',
            properties: { claim: { type: 'string', description: '검증할 주장 한 문장 (예: "한국의 2025년 합계출산율은 0.7명이다")' } },
            required: ['claim']
        }
    },
    handler: async (args, context): Promise<MCPToolResult> => {
        const claim = args.claim as string;
        const results = await performWebSearch(claim, { maxResults: WEB_SEARCH_TOOL_LIMITS.FACT_CHECK_MAX_RESULTS, costUserId: context?.userId !== undefined ? String(context.userId) : undefined });

        let output = `사실 검증: "${claim}"\n\n`;
        for (const r of results) {
            output += `- ${r.title}\n  ${r.url}\n`;
        }

        return { content: [{ type: 'text', text: output }] };
    }
};

/**
 * 웹페이지 콘텐츠 추출 MCP 도구 (extract_webpage)
 *
 * URL에서 HTML을 가져와 태그를 제거한 텍스트를 반환합니다.
 * 최대 3000자까지 추출합니다.
 *
 * @param args.url - 추출할 웹페이지 URL (필수)
 * @returns 태그 제거된 텍스트 콘텐츠 (최대 3000자)
 */
export const extractWebpageTool: MCPToolDefinition = {
    tool: {
        name: 'extract_webpage',
        description: '이미 알고 있는 특정 URL의 본문 텍스트를 추출합니다(태그 제거, 최대 3000자). 검색으로 찾은 페이지나 사용자가 준 링크의 내용을 읽어야 할 때 사용하세요. 마크다운·SPA 렌더링이 필요하면 web_scrape를, URL을 먼저 찾아야 하면 web_search를 사용하세요.',
        inputSchema: {
            type: 'object',
            properties: { url: { type: 'string', description: '추출할 웹페이지의 전체 URL (http/https)' } },
            required: ['url']
        }
    },
    handler: async (args, context): Promise<MCPToolResult> => {
        const url = args.url as string;
        try {
            const response = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
            const html = await response.text();
            const content = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().substring(0, TRUNCATION.WEB_CONTENT_MAX);
            // 채팅 턴이면 읽은 페이지를 출처 1건으로 등록 — 번호가 없으면 모델이 이 내용을 검색 결과 번호로 인용한다
            const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1].replace(/\s+/g, ' ');
            // 오류 응답(403 등)의 본문은 출처가 아니다 — 번호를 주면 모델이 오류 페이지를 근거처럼 인용한다
            // 출처 주소는 리디렉션을 따라간 끝 주소(이동이 없으면 요청 주소 그대로) — 요청 주소와 둘로 등록하지 않는다
            const pageSource = response.ok === false ? undefined : registerPageSource(context, { title, url: finalPageUrl(url, response.url), text: content });
            if (pageSource) return { content: [{ type: 'text', text: `${pageSource.header}\n\n${content}` }], sources: pageSource.sources };
            return { content: [{ type: 'text', text: content }] };
        } catch (e) {
            // undici 의 진짜 원인(error.cause)을 남긴다 — `TypeError: fetch failed` 만으로는 모델이 재시도·대체를 판단할 수 없다
            return { content: [{ type: 'text', text: `오류: ${describeFetchError(e)}` }], isError: true };
        }
    }
};

/**
 * 주제 연구 MCP 도구 (research_topic)
 *
 * 주제에 대한 통합 웹 검색을 수행하여 연구 자료를 수집합니다.
 *
 * @param args.topic - 연구 주제 (필수)
 * @returns 검색된 연구 자료 목록
 */
const researchTopicTool: MCPToolDefinition = {
    tool: {
        name: 'research_topic',
        // 끝의 모드 안내는 켜진 채팅 모드(add-on)가 기여한다 — 모드가 꺼진 배포에서 없는 모드를 권하지 않게.
        // getter 인 이유: 모듈 로드 시점에 모드 레지스트리를 끌어오면 순환이 된다(도구 목록 직렬화 시점에 평가).
        get description(): string {
            return '한 주제에 대해 다출처 자료를 폭넓게 수집합니다. 개요·배경 조사가 필요한 광범위한 주제일 때 사용하세요. 단발성 사실 조회는 web_search가 더 빠릅니다.'
                + (require('../../services/chat-service/chat-modes') as typeof import('../../services/chat-service/chat-modes')).toolDescriptionHint('research_topic');
        },
        inputSchema: {
            type: 'object',
            properties: { topic: { type: 'string', description: '연구할 주제 (예: "고체 전해질 배터리 상용화 현황")' } },
            required: ['topic']
        }
    },
    handler: async (args, context): Promise<MCPToolResult> => {
        const topic = args.topic as string;
        const results = await performWebSearch(topic, { costUserId: context?.userId !== undefined ? String(context.userId) : undefined });

        let output = `연구: "${topic}"\n\n`;
        for (const r of results) {
            output += `- ${r.title}\n  ${r.url}\n`;
        }

        return { content: [{ type: 'text', text: output }] };
    }
};

/**
 * 웹 검색 관련 전체 MCP 도구 배열
 *
 * - web_search: 통합 웹 검색
 * - fact_check: 사실 검증
 * - extract_webpage: 웹페이지 콘텐츠 추출
 * - research_topic: 주제 연구
 */
export const webSearchTools: MCPToolDefinition[] = [
    webSearchTool,
    factCheckTool,
    extractWebpageTool,
    researchTopicTool
];
