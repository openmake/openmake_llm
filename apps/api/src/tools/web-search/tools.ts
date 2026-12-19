/**
 * Web Search MCP 도구 정의
 *
 * web_search, fact_check, extract_webpage, research_topic 4개의
 * MCP 도구를 정의합니다.
 *
 * @module mcp/web-search/tools
 */

import { MCPToolDefinition, MCPToolResult } from '../../tool-contract/types';
import { PAGE_READER_LIMITS, WEB_SEARCH_TOOL_LIMITS } from '../../config/addon-tool-limits';
import { performWebSearch } from './search-orchestrator';
import { memoizedWebSearch } from './search-memo';
import { formatSearchSources, toSourceRefs } from './format-sources';
import { registerPageSource } from './page-source';
import { describeFetchError } from './providers';
import { offsetArg, pageChunk, readPage } from './page-reader';
import { isSsrfBlockedError } from '../../security/security-audit';
import { withSsrfBlockedGuidance } from '../../prompts/tool-denial-notices';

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
 * 웹페이지 읽기 MCP 도구 (extract_webpage)
 *
 * URL 의 본문을 Markdown 으로 읽는다(메뉴·광고를 뺀 본문 추출 — page-reader). 한 번에 CHUNK_CHARS 글자,
 * 긴 글은 결과 끝의 안내대로 offset 을 넘겨 이어 읽는다.
 *
 * @param args.url - 읽을 웹페이지 URL (필수)
 * @param args.offset - 이어 읽을 위치(글자, 선택)
 */
export const extractWebpageTool: MCPToolDefinition = {
    tool: {
        name: 'extract_webpage',
        description: `특정 URL의 본문(메뉴·광고 제외)을 Markdown 으로 읽습니다. 검색으로 찾은 페이지나 사용자가 준 링크를 읽을 때 쓰고, URL을 모르면 web_search를 먼저 쓰세요. 한 번에 약 ${PAGE_READER_LIMITS.CHUNK_CHARS}자 — 긴 글은 결과 끝의 offset 으로 이어 읽습니다.`,
        inputSchema: {
            type: 'object',
            properties: {
                url: { type: 'string', description: '읽을 웹페이지의 전체 URL (http/https)' },
                offset: { type: 'number', description: '이어 읽기 — 앞 결과 끝에 적힌 값. 처음엔 넣지 않음' },
            },
            required: ['url']
        }
    },
    // 검색 결과의 여러 페이지를 읽는 것은 조사의 진행이다 — 검색어 갈아 끼우기용 반복 한도를 쓰지 않는다(external-loop-guards)
    readsPages: true,
    handler: async (args, context): Promise<MCPToolResult> => {
        const url = args.url as string;
        const offset = offsetArg(args.offset);
        try {
            const page = await readPage(url, offset);
            const chunk = pageChunk(page.text, offset);
            // 사이트가 막은 페이지(403 등)는 상태만 알린다 — 봇 차단을 우회하지 않는다
            const status = page.ok ? '' : `HTTP ${page.status} — 페이지를 정상적으로 읽지 못했습니다.`;
            const emptyNote = offset > 0
                ? '(offset 이 본문 끝을 넘었습니다)'
                : page.ok ? '(본문 글자를 찾지 못했습니다 — 스크립트로 내용을 그리는 페이지일 수 있습니다)' : '';
            const more = chunk.end < chunk.total
                ? `\n\n[본문 ${chunk.start}–${chunk.end}자 / 전체 ${chunk.total}자 — 이어 읽으려면 offset=${chunk.end}]`
                : '';
            const content = [status, chunk.part || emptyNote].filter(Boolean).join('\n\n') + more;
            // 채팅 턴이면 읽은 페이지를 출처 1건으로 등록 — 번호가 없으면 모델이 이 내용을 검색 결과 번호로 인용한다.
            // 오류 응답(403 등)의 본문은 출처가 아니다 — 번호를 주면 모델이 오류 페이지를 근거처럼 인용한다.
            // 출처 주소는 리디렉션을 따라간 끝 주소(이동이 없으면 요청 주소 그대로), 같은 턴에 이어 읽은 페이지는 처음 받은 번호를 다시 쓴다.
            const pageSource = page.ok && chunk.part ? registerPageSource(context, { title: page.title, url: page.url, text: page.text }) : undefined;
            if (pageSource) return { content: [{ type: 'text', text: `${pageSource.header}\n\n${content}` }], sources: pageSource.sources };
            return { content: [{ type: 'text', text: content }] };
        } catch (e) {
            // undici 의 진짜 원인(error.cause)을 남긴다 — `TypeError: fetch failed` 만으로는 모델이 재시도·대체를 판단할 수 없다
            // SSRF 차단(내부·사설 주소 등)은 다음 줄에 고칠 방법을 붙인다(prompts/tool-denial-notices) — 분류는 오류 머리로 permission
            // 차단이면 정책 거절 표지(ssrf)도 싣는다 — 도구 카드가 실패가 아니라 "거절됨 · 허용되지 않는 주소"로 보인다(글은 그대로)
            const blocked = isSsrfBlockedError(e);
            return {
                content: [{ type: 'text', text: withSsrfBlockedGuidance(`오류: ${describeFetchError(e)}`, blocked) }],
                isError: true,
                ...(blocked ? { denial: { kind: 'ssrf' as const } } : {}),
            };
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
